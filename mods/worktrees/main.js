import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { theme, exec, run, spaces, panes, props, checking, setShared, shared, notify } from "herdr";

// Works on macOS and Linux: the Keychain or the Secret Service keyring (secret-tool),
// open or xdg-open, and pbcopy or wl-copy / xclip / xsel.
let onMac = null;
let platformCheck = null;
const isMac = () => (platformCheck ??= exec("uname", ["-s"])
  .then((r) => (onMac = r.stdout.trim() === "Darwin"))
  .catch(() => (onMac = false)));
const keyStore = () => (onMac ? "Keychain" : "keyring");

async function readKeychain(service) {
  if (await isMac()) return exec("security", ["find-generic-password", "-s", service, "-w"]);
  try {
    return await exec("secret-tool", ["lookup", "service", service]);
  } catch {
    return { code: 1, stdout: "", stderr: "secret-tool isn't installed: sudo apt install libsecret-tools" };
  }
}

async function openUrl(url) {
  return exec((await isMac()) ? "open" : "xdg-open", [url]);
}

const LINUX_COPY = 'if [ -n "$WAYLAND_DISPLAY" ] && command -v wl-copy >/dev/null; then printf %s "$1" | wl-copy; '
  + 'elif command -v xclip >/dev/null; then printf %s "$1" | xclip -selection clipboard; '
  + 'elif command -v xsel >/dev/null; then printf %s "$1" | xsel --clipboard --input; '
  + 'else echo "No clipboard tool: install wl-clipboard (Wayland) or xclip (X11)" >&2; exit 1; fi';

async function copyText(text) {
  return exec("sh", ["-c", (await isMac()) ? 'printf %s "$1" | pbcopy' : LINUX_COPY, "sh", text]);
}

const LOCAL_MS = 60000;
const REMOTE_MS = 180000;
const POLL_MS = 500;
const STARTUP_MS = 4000;
const WATCHER_STALE_MS = 150000;
const DATA_KEY = "worktrees.data";
const COUNTS_KEY = "worktrees.counts";
const REFRESH_KEY = "worktrees.refresh";
const WATCHER_KEY = "worktrees.watcher";
const REPOS_KEY = "worktrees.repos";
const LINEAR_API = "https://api.linear.app/graphql";
const KEYCHAIN_SERVICE = "herdr-linear";
const BRANCH_ICON = "mods/workspace-chrome/git-branch.svg";
const PR_ICON = "mods/workspace-chrome/git-compare.svg";
const FOLDER_ICON = "mods/workspace-chrome/folder.svg";
const SEARCH_ICON = "mods/workspace-chrome/search.svg";
const TERMINAL_ICON = "mods/workspace-chrome/terminal.svg";
const AGENT_ICON = "icons/agent.svg";
const GREEN = "#3fb950";
const RED = "#f85149";
const AMBER = "#d29922";
const PURPLE = "#a371f7";
const PASSED = ["SUCCESS", "NEUTRAL", "COMPLETED"];
const RUNNING = ["PENDING", "QUEUED", "IN_PROGRESS", "WAITING", "EXPECTED"];
const PR_QUERY = `query($q: String!) { search(query: $q, type: ISSUE, first: 100) { nodes { ... on PullRequest {
  number title url state isDraft headRefName reviewDecision mergeable isInMergeQueue
  commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 1) {
    totalCount checkRunCountsByState { state count } statusContextCountsByState { state count } } } } } }
} } } }`;
const FILTERS = [
  { key: "all", label: "All" },
  { key: "active", label: "In progress" },
  { key: "ready", label: "Ready to remove" },
];

const watching = () => props()?.role === "watch";
const pad = (n) => String(n).padStart(2, "0");
const clock = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const basename = (path) => path.replace(/\/+$/, "").split("/").pop();
const inside = (path, dir) => path === dir || path.startsWith(`${dir}/`);

function ago(seconds) {
  const minutes = Math.max(1, Math.round((Date.now() / 1000 - seconds) / 60));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  return days < 60 ? `${days}d` : `${Math.round(days / 30)}mo`;
}

async function git(cwd, args, timeout = 20000) {
  const r = await exec("git", args, { cwd, timeout }).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
  return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}

async function mainCheckout(dir) {
  const r = await git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"], 5000);
  if (!r.ok || !r.out.endsWith("/.git")) return null;
  return r.out.slice(0, -"/.git".length);
}

function issueKey(branch) {
  const match = (branch ?? "").match(/(?:^|\/)([a-z][a-z0-9]*-\d+)(?=-|$)/i);
  return match ? match[1].toUpperCase() : null;
}

function checkCounts(rollup) {
  const contexts = rollup?.contexts;
  if (!contexts?.totalCount) return null;
  const counts = {};
  for (const { state, count } of [...(contexts.checkRunCountsByState ?? []), ...(contexts.statusContextCountsByState ?? [])]) {
    counts[state] = (counts[state] ?? 0) + count;
  }
  const sum = (states) => states.reduce((n, state) => n + (counts[state] ?? 0), 0);
  const skipped = sum(["SKIPPED", "STALE"]);
  const passed = sum(PASSED);
  const running = sum(RUNNING);
  const total = contexts.totalCount - skipped;
  return { passed, running, failed: total - passed - running, total };
}

function parseTrack(track) {
  if (!track) return { gone: false, ahead: 0 };
  return { gone: track.includes("gone"), ahead: Number(track.match(/ahead (\d+)/)?.[1] ?? 0) };
}

async function scanCheckout(block, base, refs) {
  const lines = block.split("\n");
  const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
  if (!path || lines.includes("bare")) return null;
  const branch = lines.find((l) => l.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, "") ?? null;
  const checkout = {
    path,
    branch,
    head: lines.find((l) => l.startsWith("HEAD "))?.slice(5, 15) ?? "",
    locked: lines.some((l) => l.startsWith("locked")),
    missing: lines.some((l) => l.startsWith("prunable")),
    dirty: 0,
    ahead: 0,
    behind: 0,
    unpushed: 0,
    pushed: false,
    gone: false,
    at: 0,
    subject: "",
  };
  if (checkout.missing) return checkout;
  const ref = branch ? refs.get(branch) : null;
  const [status, counts, last] = await Promise.all([
    git(path, ["status", "--porcelain=v1"]),
    git(path, ["rev-list", "--left-right", "--count", `${base}...HEAD`]),
    git(path, ["log", "-1", "--format=%ct%x09%s"]),
  ]);
  checkout.dirty = status.ok && status.out ? status.out.split("\n").length : 0;
  if (counts.ok) [checkout.behind, checkout.ahead] = counts.out.split(/\s+/).map(Number);
  if (last.ok) {
    const [at, ...subject] = last.out.split("\t");
    checkout.at = Number(at) || 0;
    checkout.subject = subject.join("\t");
  }
  if (ref) {
    const track = parseTrack(ref.track);
    checkout.pushed = Boolean(ref.upstream) && !track.gone;
    checkout.gone = track.gone;
    checkout.unpushed = checkout.pushed ? track.ahead : checkout.ahead;
  } else {
    checkout.unpushed = checkout.ahead;
  }
  return checkout;
}

async function scanRepo(main) {
  const [list, refsOut, head, remote] = await Promise.all([
    git(main, ["worktree", "list", "--porcelain"]),
    git(main, ["for-each-ref", "--format=%(refname:short)%09%(upstream:short)%09%(upstream:track)", "refs/heads"]),
    git(main, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]),
    git(main, ["remote", "get-url", "origin"]),
  ]);
  if (!list.ok) throw new Error(list.err || "git worktree list failed");
  const refs = new Map(refsOut.out.split("\n").filter(Boolean).map((line) => {
    const [name, upstream, track] = line.split("\t");
    return [name, { upstream, track }];
  }));
  const base = head.ok ? head.out : "origin/main";
  const checkouts = (await Promise.all(list.out.split(/\n\n+/).map((block) => scanCheckout(block, base, refs)))).filter(Boolean);
  checkouts.forEach((c, i) => { c.main = i === 0; });
  const slug = remote.ok ? remote.out.match(/github\.com[:/](.+?)(?:\.git)?$/)?.[1] ?? null : null;
  return { main, name: basename(main), base, slug, checkouts };
}

async function fetchPrs(slug) {
  const result = await exec("gh", ["api", "graphql", "-f", `query=${PR_QUERY}`, "-f", `q=repo:${slug} author:@me is:pr sort:updated-desc`], { timeout: 60000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "gh api graphql failed");
  const byBranch = {};
  for (const pr of JSON.parse(result.stdout).data?.search?.nodes ?? []) {
    if (!pr?.headRefName || byBranch[pr.headRefName]) continue;
    byBranch[pr.headRefName] = {
      number: pr.number,
      title: pr.title,
      url: pr.url,
      state: pr.state,
      draft: pr.isDraft,
      decision: pr.reviewDecision,
      conflicts: pr.mergeable === "CONFLICTING",
      inQueue: pr.isInMergeQueue,
      checks: checkCounts(pr.commits.nodes[0]?.commit?.statusCheckRollup),
    };
  }
  return byBranch;
}

function titleKey(title) {
  return (title ?? "").match(/\b([A-Z][A-Z0-9]*-\d+)\b/)?.[1] ?? null;
}

async function fetchLinear(keys, urls) {
  const key = await readKeychain(KEYCHAIN_SERVICE);
  if (key.code !== 0 || !key.stdout.trim()) return null;
  if (!keys.length && !urls.length) return { issues: {}, attached: {} };
  const fields = "identifier title url state { name type color }";
  const query = `query { ${[
    ...keys.map((k, i) => `i${i}: issue(id: ${JSON.stringify(k)}) { ${fields} }`),
    ...urls.map((u, i) => `a${i}: attachmentsForURL(url: ${JSON.stringify(u)}) { nodes { issue { ${fields} } } }`),
  ].join(" ")} }`;
  const response = await fetch(LINEAR_API, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: key.stdout.trim() },
    body: JSON.stringify({ query }),
  });
  const body = await response.json();
  const issues = {};
  const attached = {};
  for (const [alias, value] of Object.entries(body.data ?? {})) {
    if (alias.startsWith("i") && value) issues[value.identifier] = value;
    const issue = alias.startsWith("a") ? value?.nodes?.find((n) => n.issue)?.issue : null;
    if (issue) {
      issues[issue.identifier] = issue;
      attached[urls[Number(alias.slice(1))]] = issue.identifier;
    }
  }
  return { issues, attached };
}

export default class Worktrees extends View {
  init(_props, cx) {
    this.filter = localStorage.getItem("worktrees.filter") ?? "all";
    this.folded = new Set(JSON.parse(localStorage.getItem("worktrees.folded") ?? "[]"));
    this.roots = new Map();
    this.scanning = false;
    this.remoteAt = 0;
    this.prs = {};
    this.issues = {};
    this.links = {};
    this.linear = false;
    this.error = null;
    this.confirm = null;
    this.busy = new Set();
    this.seenRefresh = shared(REFRESH_KEY) ?? 0;
    if (checking()) return;
    if (watching()) {
      this.scan(cx, true);
      cx.timer.every(LOCAL_MS, (cx) => this.scan(cx, false));
      cx.timer.every(POLL_MS, (cx) => {
        const asked = shared(REFRESH_KEY) ?? 0;
        if (asked > this.seenRefresh) {
          this.seenRefresh = asked;
          this.scan(cx, true);
        }
      });
      return;
    }
    this.search = InputState.new({ placeholder: "Search folder, branch, PR, issue or commit" });
    this.search.on("change", (_e, cx) => cx.notify());
    cx.timer.after(STARTUP_MS, (cx) => { if (this.scanner()) this.scan(cx, true); });
    cx.timer.every(LOCAL_MS, (cx) => { if (this.scanner()) this.scan(cx, false); });
  }

  scanner() {
    return watching() || Date.now() - (shared(WATCHER_KEY) ?? 0) > WATCHER_STALE_MS;
  }

  refresh(cx) {
    if (this.scanner() && !watching()) this.scan(cx, true);
    else setShared(REFRESH_KEY, Date.now());
  }

  async repoList() {
    const local = new Set(spaces().filter((s) => !s.machine).flatMap((s) => (s.tabs ?? []).map((tab) => tab.id)));
    const dirs = new Set([
      ...spaces().filter((s) => !s.machine).map((s) => s.folder),
      ...panes().filter((p) => local.has(p.tab)).map((p) => p.cwd),
      ...(props()?.repos ?? []),
      ...JSON.parse(localStorage.getItem(REPOS_KEY) ?? "[]"),
    ].filter(Boolean));
    await Promise.all([...dirs].filter((dir) => !this.roots.has(dir)).map(async (dir) => {
      this.roots.set(dir, await mainCheckout(dir));
    }));
    const mains = [...new Set([...dirs].map((dir) => this.roots.get(dir)).filter(Boolean))];
    localStorage.setItem(REPOS_KEY, JSON.stringify(mains));
    return mains;
  }

  scan(cx, withRemote) {
    if (this.scanning) return;
    this.scanning = true;
    this.publishState({ scanning: true });
    cx.spawn(async (cx) => {
      try {
        const repos = (await Promise.all((await this.repoList()).map((main) => scanRepo(main).catch(() => null)))).filter(Boolean);
        repos.sort((a, b) => b.checkouts.length - a.checkouts.length || a.name.localeCompare(b.name));
        if (withRemote || Date.now() - this.remoteAt > REMOTE_MS) {
          this.remoteAt = Date.now();
          const prs = await Promise.all(repos.filter((r) => r.slug).map(async (r) => [r.slug, await fetchPrs(r.slug).catch(() => this.prs[r.slug] ?? {})]));
          this.prs = Object.fromEntries(prs);
          const found = repos.flatMap((r) => r.checkouts.map((c) => {
            const pr = c.branch && r.slug ? this.prs[r.slug]?.[c.branch] : null;
            const fromBranch = issueKey(c.branch);
            const fromTitle = fromBranch ? null : titleKey(pr?.title);
            return { path: c.path, id: fromBranch ?? fromTitle, via: fromBranch ? "branch" : fromTitle ? "title" : pr ? "pr" : null, url: pr?.url };
          }));
          const keys = [...new Set(found.map((f) => f.id).filter(Boolean))];
          const urls = found.filter((f) => !f.id && f.url).map((f) => f.url);
          const linear = await fetchLinear(keys, urls).catch(() => undefined);
          if (linear !== undefined) {
            this.linear = Boolean(linear);
            this.issues = linear?.issues ?? {};
            this.links = Object.fromEntries(found.map((f) => [f.path, f.id
              ? { id: f.id, via: f.via }
              : linear?.attached[f.url] ? { id: linear.attached[f.url], via: "pr" } : null]).filter(([, link]) => link));
          }
        }
        this.error = null;
        this.publish(repos);
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.publishState({ error: this.error });
      }
      this.scanning = false;
      this.publishState({ scanning: false });
      cx.notify();
    });
  }

  publishState(change) {
    const data = shared(DATA_KEY);
    if (data) setShared(DATA_KEY, { ...data, ...change });
    else if (change.error) setShared(DATA_KEY, { repos: [], prs: {}, issues: {}, ...change });
  }

  publish(repos) {
    const data = { repos, prs: this.prs, issues: this.issues, links: this.links, linear: this.linear, updated: Date.now(), scanning: false, error: null };
    setShared(DATA_KEY, data);
    if (watching()) setShared(WATCHER_KEY, Date.now());
    const all = repos.flatMap((r) => r.checkouts.map((c) => ({ c, pr: this.prFor(data, r, c) })));
    const counts = {
      total: all.length,
      ready: all.filter(({ c, pr }) => this.readiness(c, pr).ready).length,
      dirty: all.filter(({ c }) => c.dirty > 0).length,
    };
    if (JSON.stringify(counts) !== JSON.stringify(shared(COUNTS_KEY))) setShared(COUNTS_KEY, counts);
  }

  prFor(data, repo, checkout) {
    return checkout.branch && repo.slug ? data.prs?.[repo.slug]?.[checkout.branch] ?? null : null;
  }

  linkFor(data, c) {
    const link = data.links?.[c.path];
    const issue = link ? data.issues?.[link.id] : null;
    return issue ? { issue, via: link.via } : null;
  }

  readiness(c, pr) {
    if (c.main) return { ready: false };
    if (c.missing) return { ready: true, why: "Its folder is gone" };
    const done = pr && (pr.state === "MERGED" || pr.state === "CLOSED");
    const clean = c.dirty === 0;
    if (done && clean) return { ready: true, why: pr.state === "MERGED" ? "Its PR is merged" : "Its PR is closed" };
    if (c.gone && clean && c.unpushed === 0) return { ready: true, why: "Its remote branch was deleted" };
    return { ready: false };
  }

  derive(data) {
    const paneList = panes();
    const firsts = spaces().filter((s) => !s.machine).map((space) => {
      const tabs = new Set((space.tabs ?? []).map((tab) => tab.id));
      return { space, cwd: paneList.find((p) => tabs.has(p.tab) && p.cwd)?.cwd ?? space.folder };
    });
    const agentPanes = paneList.filter((p) => p.terminal && p.status && p.cwd);
    const words = this.query().split(/\s+/).filter(Boolean);
    return data.repos.flatMap((repo) => {
      const owner = (cwd) => {
        let best = null;
        if (cwd) for (const c of repo.checkouts) if (inside(cwd, c.path) && (!best || c.path.length > best.path.length)) best = c;
        return best?.path ?? null;
      };
      const spaceAt = new Map();
      for (const { space, cwd } of firsts) {
        const at = owner(cwd);
        if (at && !spaceAt.has(at)) spaceAt.set(at, space);
      }
      const agentsAt = new Map();
      for (const pane of agentPanes) {
        const at = owner(pane.cwd);
        if (at) agentsAt.set(at, [...(agentsAt.get(at) ?? []), pane]);
      }
      return repo.checkouts.map((c) => {
        const pr = this.prFor(data, repo, c);
        const link = this.linkFor(data, c);
        const live = { space: spaceAt.get(c.path) ?? null, agents: agentsAt.get(c.path) ?? [] };
        const text = [repo.name, c.path, c.branch, c.subject, pr && `#${pr.number} ${pr.title}`,
          link && `${link.issue.identifier} ${link.issue.title} ${link.issue.state?.name}`, live.space?.name]
          .filter(Boolean).join(" ").toLowerCase();
        return {
          repo, c, pr, link, live,
          readiness: this.readiness(c, pr),
          active: c.main || c.dirty > 0 || c.unpushed > 0 || pr?.state === "OPEN" || (!pr && !c.gone && !c.missing),
          found: words.every((word) => text.includes(word)),
        };
      });
    });
  }

  open(checkout, withClaude, live) {
    const { stack, terminals } = props() ?? {};
    if (live.space && !withClaude) run("space.select", { id: live.space.id });
    else if (live.space) run("tab.new", { space: live.space.id, name: "Claude", folder: checkout.path, argv: ["claude"] });
    else run("space.new", { name: basename(checkout.path), folder: checkout.path, focus: true, ...(withClaude ? { tab: "Claude", argv: ["claude"] } : {}) });
    if (stack && terminals) run("layout.select", { stack, child: terminals });
  }

  copy(text, title) {
    copyText(text)
      .then((r) => notify(r.code === 0
        ? { title, body: text, level: "success", timeout: 3000 }
        : { title: "Couldn't copy", body: r.stderr.trim(), level: "error" }));
  }

  removalPlan(repo, c, pr) {
    const dropBranch = Boolean(c.branch) && pr?.state === "MERGED" && c.unpushed === 0;
    return { repo, checkout: c, dropBranch };
  }

  remove(plans, cx) {
    this.confirm = null;
    for (const plan of plans) this.busy.add(plan.checkout.path);
    cx.notify();
    cx.spawn(async (cx) => {
      const failed = [];
      for (const { repo, checkout, dropBranch } of plans) {
        const r = checkout.missing
          ? await git(repo.main, ["worktree", "prune"])
          : await git(repo.main, ["worktree", "remove", checkout.path], 60000);
        if (!r.ok) failed.push(`${basename(checkout.path)}: ${r.err.split("\n")[0]}`);
        else if (dropBranch) await git(repo.main, ["branch", "-D", checkout.branch]);
        this.busy.delete(checkout.path);
      }
      const done = plans.length - failed.length;
      if (done) notify({ title: `Removed ${plural(done, "worktree")}`, level: "success", timeout: 4000 });
      if (failed.length) notify({ title: `Couldn't remove ${plural(failed.length, "worktree")}`, body: failed.join("\n"), level: "error" });
      this.refresh(cx);
      cx.notify();
    });
  }

  badge(text, color, t, tip) {
    return div().id(`badge-${text}-${color}`).flex_none().px(6).py(0.5).rounded(4).text_size(10.5).font_weight(700)
      .bg(`${color}22`).text_color(color).border_1().border_color(`${color}55`)
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .child(text);
  }

  button(id, text, icon, t, onClick, options = {}) {
    const { danger = false, enabled = true, tip = null, primary = false } = options;
    return h_flex().id(id).flex_none().h(24).px(8).gap(5).items_center().rounded(5).text_size(11.5).font_weight(600)
      .bg(primary ? t.accent : t.raised).border_1().border_color(primary ? t.accent : t.border)
      .text_color(!enabled ? t.dim : primary ? t.accent_foreground : danger ? RED : t.foreground)
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(primary ? t.accent : t.hover)))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); if (enabled) onClick(cx); })
      .when(Boolean(icon), (el) => el.child(svg(icon).size(11)))
      .child(text);
  }

  checksText(checks) {
    if (checks.failed > 0) return { text: `${checks.failed} failing`, color: RED };
    if (checks.running > 0) return { text: `${checks.running} running`, color: AMBER };
    return { text: `${checks.passed}/${checks.total} passed`, color: GREEN };
  }

  prLine(pr, t) {
    const state = pr.state === "MERGED" ? { text: "Merged", color: PURPLE }
      : pr.state === "CLOSED" ? { text: "Closed", color: RED }
      : pr.draft ? { text: "Draft", color: t.dim }
      : { text: "Open", color: GREEN };
    const checks = pr.state === "OPEN" && pr.checks?.total ? this.checksText(pr.checks) : null;
    return h_flex().id(`pr-${pr.url}`).flex_none().min_w(0).gap(6).items_center().px(6).py(2).rounded(5).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(`Open PR #${pr.number} on GitHub`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); openUrl(pr.url); })
      .child(svg(PR_ICON).size(11).text_color(state.color))
      .child(div().flex_none().text_size(11.5).font_weight(700).text_color(t.foreground).child(`#${pr.number}`))
      .child(this.badge(state.text, state.color, t))
      .when(Boolean(checks), (el) => el.child(div().flex_none().text_size(11).font_weight(600).text_color(checks.color).child(checks.text)))
      .when(pr.state === "OPEN" && pr.decision === "APPROVED", (el) => el.child(div().flex_none().text_size(11).text_color(GREEN).child("approved")))
      .when(pr.state === "OPEN" && pr.decision === "CHANGES_REQUESTED", (el) => el.child(div().flex_none().text_size(11).text_color(RED).child("changes requested")))
      .when(pr.state === "OPEN" && pr.conflicts, (el) => el.child(div().flex_none().text_size(11).text_color(RED).child("conflicts")))
      .when(pr.state === "OPEN" && pr.inQueue, (el) => el.child(div().flex_none().text_size(11).text_color(AMBER).child("in merge queue")));
  }

  issueChip(link, t) {
    const { issue, via } = link;
    const color = issue.state?.color ?? t.dim;
    const how = via === "branch" ? "its branch name" : via === "title" ? "its PR title" : "its PR, linked in Linear";
    return h_flex().id(`issue-chip-${issue.identifier}`).flex_none().gap(5).items_center().px(6).py(0.5).rounded(4).cursor_pointer()
      .bg(`${color}1f`).border_1().border_color(`${color}66`)
      .hover((s) => s.bg(`${color}33`))
      .tooltip(`${issue.identifier} ${issue.state?.name ?? ""}: ${issue.title}. Found from ${how}. Click to open it in Linear.`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); openUrl(issue.url); })
      .child(div().size(7).rounded_full().bg(color))
      .child(div().text_size(10.5).font_weight(700).text_color(t.foreground).child(issue.identifier));
  }

  issueLine(issue, t) {
    const color = issue.state?.color ?? t.dim;
    return h_flex().id(`issue-${issue.identifier}`).flex_1().min_w(0).gap(6).items_center().px(6).py(2).rounded(5).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(`Open ${issue.identifier} in Linear`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); openUrl(issue.url); })
      .child(div().flex_none().size(8).rounded_full().bg(color))
      .child(div().flex_none().text_size(11.5).font_weight(700).text_color(t.foreground).child(issue.identifier))
      .child(div().flex_none().text_size(11).text_color(color).child(issue.state?.name ?? ""))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(issue.title));
  }

  row(entry, data, t) {
    const { repo, c, pr, link, live, readiness } = entry;
    const issue = link?.issue ?? null;
    const busy = this.busy.has(c.path);
    const folder = c.main ? repo.name : basename(c.path);
    const working = live.agents.filter((p) => p.status === "working").length;
    const waiting = live.agents.filter((p) => p.status === "blocked" || p.status === "done").length;
    const removeTip = c.main ? null
      : c.dirty ? `Has ${plural(c.dirty, "uncommitted file")}: commit or discard them first`
      : live.space ? `Close the space "${live.space.name}" first`
      : c.locked ? "This worktree is locked (git worktree unlock)"
      : null;
    const facts = [];
    if (c.missing) facts.push(div().text_color(RED).child("Folder is missing"));
    else {
      if (c.dirty) facts.push(div().text_color(AMBER).font_weight(600).child(`${c.dirty} uncommitted`));
      if (!c.main || c.ahead) facts.push(div().child(`${c.ahead} ahead, ${c.behind} behind ${repo.base.replace(/^origin\//, "")}`));
      if (c.unpushed && !c.pushed) facts.push(div().text_color(AMBER).child("never pushed"));
      else if (c.unpushed) facts.push(div().text_color(AMBER).child(`${c.unpushed} not pushed`));
      if (c.gone) facts.push(div().text_color(t.dim).child("remote branch deleted"));
      if (c.at) facts.push(h_flex().min_w(0).gap(4).child(div().flex_none().text_color(t.dim).child(`${ago(c.at)} ago`))
        .child(div().min_w(0).truncate().text_color(t.dim).child(c.subject)));
    }
    return v_flex().id(`wt-${c.path}`).flex_none().p(10).gap(6).rounded(8).bg(t.background).border_1()
      .border_color(readiness.ready ? `${GREEN}66` : t.border)
      .child(h_flex().gap(8).items_center()
        .child(svg(c.main ? FOLDER_ICON : BRANCH_ICON).size(13).text_color(c.main ? t.accent : t.muted))
        .child(div().flex_none().text_size(13).font_weight(800).text_color(t.foreground).child(folder))
        .child(div().id(`branch-${c.path}`).min_w(0).truncate().text_size(11.5).text_color(t.muted).cursor_pointer()
          .tooltip("Copy the branch name")
          .hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); if (c.branch) this.copy(c.branch, "Branch copied"); })
          .child(c.branch ?? `detached at ${c.head}`))
        .when(Boolean(link), (el) => el.child(this.issueChip(link, t)))
        .when(!link && !c.main && Boolean(data.linear), (el) => el.child(div().id(`no-issue-${c.path}`).flex_none().px(6).py(0.5).rounded(4)
          .text_size(10.5).text_color(t.dim).border_1().border_color(t.border)
          .tooltip("No Linear issue: none in the branch name or PR title, and its PR isn't linked in Linear")
          .child("No Linear issue")))
        .child(div().flex_1())
        .when(readiness.ready, (el) => el.child(this.badge("Ready to remove", GREEN, t, readiness.why)))
        .when(Boolean(live.space), (el) => el.child(h_flex().flex_none().gap(4).items_center().text_size(11).text_color(t.muted)
          .child(svg(TERMINAL_ICON).size(11)).child(div().max_w(160).truncate().child(live.space.name))))
        .when(working > 0, (el) => el.child(h_flex().flex_none().gap(3).items_center().text_size(11).font_weight(700).text_color(t.accent)
          .tooltip(`${plural(working, "agent")} working here`)
          .child(svg(AGENT_ICON).size(11)).child(String(working))))
        .when(waiting > 0, (el) => el.child(h_flex().flex_none().gap(3).items_center().text_size(11).font_weight(700).text_color(AMBER)
          .tooltip(`${plural(waiting, "agent")} waiting on you here`)
          .child(svg(AGENT_ICON).size(11)).child(String(waiting)))))
      .child(h_flex().gap(10).flex_wrap().items_center().text_size(11.5).text_color(t.muted).children(facts))
      .when(Boolean(pr) || Boolean(issue), (el) => el.child(h_flex().gap(6).items_center().min_w(0)
        .when(Boolean(pr), (row) => row.child(this.prLine(pr, t)))
        .when(Boolean(issue), (row) => row.child(this.issueLine(issue, t)))))
      .child(h_flex().gap(6).items_center()
        .when(!c.missing, (el) => el
          .child(this.button(`open-${c.path}`, live.space ? "Go to space" : "Open", TERMINAL_ICON, t, () => this.open(c, false, live), { primary: true,
            tip: live.space ? `Switch to the space "${live.space.name}"` : "Open a new space in this folder" }))
          .child(this.button(`claude-${c.path}`, "New Claude", AGENT_ICON, t, () => this.open(c, true, live), {
            tip: live.space ? "Start Claude in a new tab of its space" : "Open a new space here running Claude" }))
          .child(this.button(`copy-${c.path}`, "Copy path", FOLDER_ICON, t, () => this.copy(c.path, "Path copied"))))
        .child(div().flex_1())
        .when(!c.main, (el) => el.child(this.button(`remove-${c.path}`, busy ? "Removing..." : c.missing ? "Prune" : "Remove", null, t,
          (cx) => { this.confirm = [this.removalPlan(repo, c, pr)]; cx.notify(); },
          { danger: true, enabled: !busy && !removeTip, tip: removeTip ?? (c.missing ? "Forget this worktree in git" : "Delete this checkout's folder") }))));
  }

  query() {
    return (this.search?.value() ?? "").trim().toLowerCase();
  }

  visible(entry, filter = this.filter) {
    if (!entry.found) return false;
    if (filter === "ready") return entry.readiness.ready;
    if (filter === "active") return entry.active;
    return true;
  }

  readyPlans(entries) {
    return entries
      .filter((e) => e.readiness.ready && !this.busy.has(e.c.path) && !e.live.space && !e.c.locked)
      .map((e) => this.removalPlan(e.repo, e.c, e.pr));
  }

  repoGroup(repo, entries, data, t) {
    const shown = entries.filter((e) => e.repo === repo && this.visible(e))
      .sort((a, b) => b.c.main - a.c.main || b.c.at - a.c.at);
    if (!shown.length) return null;
    const folded = this.folded.has(repo.main);
    return v_flex().flex_none().mt(14).p(12).gap(8).rounded(10).bg(t.chrome).border_1().border_color(t.border)
      .child(h_flex().id(`repo-${repo.main}`).gap(8).items_center().cursor_pointer()
        .on_click((_e, cx) => {
          folded ? this.folded.delete(repo.main) : this.folded.add(repo.main);
          localStorage.setItem("worktrees.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .child(svg(FOLDER_ICON).size(13).text_color(t.accent))
        .child(div().text_size(13.5).font_weight(800).text_color(t.foreground).child(repo.name))
        .child(div().text_size(11).text_color(t.dim).child(repo.slug ?? repo.main))
        .child(div().flex_1())
        .child(div().text_size(11.5).font_weight(700).text_color(t.muted).child(plural(shown.length, "checkout")))
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).text_color(t.dim)))
      .when(!folded || Boolean(this.query()), (el) => el.children(shown.map((e) => this.row(e, data, t))));
  }

  filters(entries, t) {
    const count = (key) => entries.filter((e) => this.visible(e, key)).length;
    return h_flex().p(3).gap(3).items_center().rounded(9).bg(t.chrome).border_1().border_color(t.border)
      .children(FILTERS.map((f) => {
        const on = this.filter === f.key;
        return h_flex().id(`filter-${f.key}`).h(28).px(12).gap(6).items_center().rounded(7).cursor_pointer()
          .text_size(12).font_weight(on ? 700 : 500)
          .bg(on ? t.accent : "#00000000").text_color(on ? t.accent_foreground : t.muted)
          .when(!on, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
          .on_click((_e, cx) => { this.filter = f.key; localStorage.setItem("worktrees.filter", f.key); cx.notify(); })
          .child(f.label)
          .child(div().font_weight(800).child(String(count(f.key))));
      }));
  }

  confirmDialog(t) {
    const plans = this.confirm;
    const single = plans.length === 1 ? plans[0] : null;
    const title = single ? `Remove ${basename(single.checkout.path)}?` : `Remove ${plural(plans.length, "worktree")}?`;
    const branches = plans.filter((p) => p.dropBranch).length;
    const lines = single
      ? [single.checkout.missing ? "Git forgets this worktree. Its folder is already gone." : `Deletes the folder ${single.checkout.path}.`,
        single.dropBranch ? `Deletes the local branch ${single.checkout.branch}, as its PR is merged.` : single.checkout.branch ? `Keeps the branch ${single.checkout.branch}.` : null]
      : [`Deletes ${plural(plans.length, "folder")}, none with uncommitted changes.`,
        branches ? `Deletes ${plural(branches, "local branch", "local branches")} whose PRs are merged. Other branches stay.` : "Keeps their branches."];
    lines.push("Files git ignores, like node_modules or .env files, are deleted with the folders.");
    const button = (id, text, danger, onClick) => div().id(id).px(12).py(5).rounded(6).cursor_pointer().text_size(12).font_weight(600)
      .bg(danger ? RED : t.hover).text_color(danger ? "#ffffff" : t.foreground)
      .hover((s) => s.bg(danger ? "#da3633" : t.border))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(text);
    return h_flex().id("wt-confirm").absolute().top(0).left(0).right(0).bottom(0).items_center().justify_center().bg("#00000080")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.confirm = null; cx.notify(); })
      .child(v_flex().id("wt-confirm-card").w(420).max_w_full().p(16).gap(10).rounded(10).bg(t.raised).border_1().border_color(t.border).shadow_lg()
        .on_click((_e, cx) => cx.stop_propagation())
        .child(div().text_size(14).font_weight(700).text_color(t.foreground).child(title))
        .children(lines.filter(Boolean).map((line) => div().text_size(12).text_color(t.muted).child(line)))
        .when(!single, (el) => el.child(v_flex().id("wt-confirm-list").flex_none().max_h(180).py(4).px(8).gap(3).rounded(6)
          .bg(t.background).overflow_y_scrollbar()
          .children(plans.map((p) => h_flex().flex_none().gap(8).items_center().text_size(11.5)
            .child(div().flex_none().text_color(t.foreground).child(basename(p.checkout.path)))
            .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(p.repo.name))
            .when(p.dropBranch, (row) => row.child(div().flex_none().text_color(t.dim).child("and its branch")))))))
        .child(h_flex().gap(8).justify_end()
          .child(button("wt-cancel", "Cancel", false, (cx) => { this.confirm = null; cx.notify(); }))
          .child(button("wt-ok", "Remove", true, (cx) => this.remove(plans, cx)))));
  }

  body(data, entries, t) {
    if (!data) return div().py(14).text_size(12.5).text_color(t.dim).child("Looking for worktrees...");
    if (data.error && !data.repos.length) {
      return v_flex().gap(4).py(14).text_size(12.5)
        .child(div().text_color(t.blocked).child("Couldn't read the worktrees."))
        .child(div().text_color(t.muted).child(data.error));
    }
    if (!data.repos.length) return div().py(14).text_size(12.5).text_color(t.dim).child("No git repos are open in any space yet.");
    const groups = data.repos.map((repo) => this.repoGroup(repo, entries, data, t)).filter(Boolean);
    if (!groups.length) {
      const empty = this.query() ? `No worktrees match "${this.search.value().trim()}".`
        : this.filter === "ready" ? "Nothing to remove: every worktree still has work in it." : "No worktrees match.";
      return div().py(14).text_size(12.5).text_color(t.dim).child(empty);
    }
    return v_flex().pb(20).children(groups);
  }

  render() {
    if (watching()) return div();
    const t = theme();
    const data = shared(DATA_KEY) ?? null;
    const status = data?.scanning ? "Refreshing..." : data?.updated ? `Updated ${clock(new Date(data.updated))}` : "";
    const entries = data ? this.derive(data) : [];
    const ready = this.readyPlans(entries);
    const readyTotal = shared(COUNTS_KEY)?.ready ?? ready.length;
    const held = readyTotal - ready.length;
    return v_flex().id("worktrees").relative().size_full().min_h(0).bg(t.background).text_size(13)
      .child(h_flex().h(48).flex_none().px(20).gap(10).items_center().text_size(12).text_color(t.dim)
        .child(svg(BRANCH_ICON).size(14).text_color(t.accent))
        .child(div().text_size(15).font_weight(700).text_color(t.foreground).child("Worktrees"))
        .child(div().flex_1())
        .child(div().child(status))
        .child(div().id("worktrees-refresh").px(8).py(3).rounded(5).cursor_pointer().bg(t.raised).text_color(t.foreground)
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.refresh(cx))
          .child("Refresh")))
      .when(Boolean(data), (el) => el.child(h_flex().flex_none().w_full().px(20).mt(6).gap(8).items_center().justify_center()
        .child(this.filters(entries, t))
        .child(h_flex().id("worktrees-search").flex_none().w(280).h(34).px(10).gap(7).items_center().rounded(8)
          .bg(t.background).border_1().border_color(t.input).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(svg(SEARCH_ICON).size(12).text_color(t.dim))
          .child(div().flex_1().min_w(0).h_full().flex().items_center().child(Input.new(this.search).h_full().w_full().text_size(12.5).text_color(t.foreground)))
          .when(Boolean(this.query()), (el) => el.child(div().id("worktrees-search-clear").flex_none().p(2).rounded(4).cursor_pointer().text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip("Clear the search")
            .on_click((_e, cx) => { this.search.set_value(""); cx.notify(); })
            .child(svg("mods/workspace-chrome/x.svg").size(11)))))
        .when(ready.length > 0, (row) => row.child(this.button("remove-ready", `Remove ${ready.length} ready`, null, t,
          (cx) => { this.confirm = ready; cx.notify(); },
          { danger: true, tip: held > 0
            ? `Remove the worktrees whose PR is merged or closed and that have no uncommitted changes. ${plural(held, "other")} ${held === 1 ? "has" : "have"} a space open or ${held === 1 ? "is" : "are"} locked, so ${held === 1 ? "it stays" : "they stay"}.`
            : "Remove every worktree whose PR is merged or closed and that has no uncommitted changes" })))))
      .child(v_flex().id("worktrees-list").flex_1().min_h(0).mt(4).overflow_y_scrollbar()
        .child(h_flex().w_full().px(20).justify_center().child(v_flex().w_full().max_w(920).child(this.body(data, entries, t)))))
      .when(Boolean(this.confirm), (el) => el.child(this.confirmDialog(t)));
  }
}
