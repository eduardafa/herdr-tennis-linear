import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, exec, props, checking, setShared, shared, notify } from "herdr";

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

const KEYCHAIN_SERVICE = "herdr-linear";
const LINEAR_API = "https://api.linear.app/graphql";
const REFRESH_MS = 300000;
const POLL_MS = 500;
const STARTUP_MS = 3000;
const WATCHER_STALE_MS = 600000;
const HISTORY = 6;
const SHOWN_ISSUES = 8;
const DATA_KEY = "releases.data";
const COUNTS_KEY = "releases.counts";
const REFRESH_KEY = "releases.refresh";
const WATCHER_KEY = "releases.watcher";
const REPOS_KEY = "releases.repos";
const WORKTREES_KEY = "worktrees.data";
const ROCKET_ICON = "mods/workspace-chrome/layers.svg";
const PR_ICON = "mods/workspace-chrome/git-compare.svg";
const CLOCK_ICON = "mods/workspace-chrome/clock.svg";
const GREEN = "#3fb950";
const AMBER = "#d29922";
const BLUE = "#58a6ff";
const RED = "#f85149";
const PIPELINES_QUERY = `query { releasePipelines(first: 20) { nodes {
  id name slugId url isProduction
  releases(first: ${HISTORY + 2}, orderBy: createdAt) { nodes { id name version commitSha completedAt canceledAt issueCount url stage { name type } } }
} } }`;
const CUT_RUNS = 12;
const SMOKE_WORDS = { pending: ["testing on staging", AMBER], failure: ["smoke failed", RED], error: ["smoke failed", RED], missing: ["waiting for its staging build", null], success: ["green, waiting for its tested pair", null] };
const RELEASE_ISSUES = `query($id: String!) { release(id: $id) { issues(first: 150) { nodes {
  identifier title url state { name color type } assignee { name isMe } team { key }
  attachments(first: 10) { nodes { sourceType metadata } }
} } } }`;

const watching = () => props()?.role === "watch";
const pad = (n) => String(n).padStart(2, "0");
const clock = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (date) => `${DAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]}`;

function ago(iso) {
  const minutes = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function until(date) {
  const minutes = Math.max(0, Math.round((date - Date.now()) / 60000));
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `in ${hours}h`;
  return `in ${Math.round(hours / 24)} days`;
}

function nextRelease(releases) {
  const all = releases.filter((r) => r.completedAt).map((r) => new Date(r.completedAt));
  if (all.length < 2) return null;
  const tally = new Map();
  for (const d of all) tally.set(d.getUTCDay(), (tally.get(d.getUTCDay()) ?? 0) + 1);
  const regular = [...tally].filter(([, n]) => n >= 2).map(([weekday]) => weekday);
  const weekdays = (regular.length ? regular : [...new Set(all.slice(0, 2).map((d) => d.getUTCDay()))]).sort();
  const done = all.filter((d) => weekdays.includes(d.getUTCDay()));
  const minutes = Math.min(...done.map((d) => d.getUTCHours() * 60 + d.getUTCMinutes()));
  const at = Math.floor(minutes / 30) * 30;
  for (let offset = 0; offset < 8; offset++) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + offset);
    d.setUTCHours(Math.floor(at / 60), at % 60, 0, 0);
    if (d > Date.now() && weekdays.includes(d.getUTCDay())) return { date: d.toISOString(), weekdays, utc: `${pad(Math.floor(at / 60))}:${pad(at % 60)}` };
  }
  return null;
}

function fromSchedule(schedule) {
  const weekdays = (schedule?.days ?? []).map((d) => DAYS.indexOf(String(d).slice(0, 3))).filter((d) => d >= 0);
  const [hours, minutes] = String(schedule?.time ?? "").split(":").map(Number);
  if (!weekdays.length || !Number.isFinite(hours)) return null;
  for (let offset = 0; offset < 8; offset++) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + offset);
    d.setUTCHours(hours, minutes || 0, 0, 0);
    if (d > Date.now() && weekdays.includes(d.getUTCDay())) return { date: d.toISOString(), weekdays, utc: `${pad(hours)}:${pad(minutes || 0)}`, set: true };
  }
  return null;
}

async function linear(query, variables) {
  const key = await readKeychain(KEYCHAIN_SERVICE);
  if (key.code !== 0 || !key.stdout.trim()) throw new Error(`No Linear key in the ${keyStore()}. Connect Linear as the README says, then press Refresh.`);
  const response = await fetch(LINEAR_API, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: key.stdout.trim() },
    body: JSON.stringify({ query, variables }),
  });
  const body = await response.json();
  if (!response.ok || body.errors) throw new Error(body.errors?.[0]?.message ?? `Linear answered ${response.status}`);
  return body.data;
}

async function repoWith(sha, known) {
  const repos = (shared(WORKTREES_KEY)?.repos ?? []).filter((r) => r.slug);
  for (const repo of repos) {
    const r = await exec("git", ["cat-file", "-e", `${sha}^{commit}`], { cwd: repo.main, timeout: 5000 }).catch(() => null);
    if (r?.code === 0) return repo.slug;
  }
  for (const slug of known) {
    const r = await exec("gh", ["api", `repos/${slug}/commits/${sha}`, "--jq", ".sha"], { timeout: 20000 }).catch(() => null);
    if (r?.code === 0) return slug;
  }
  return null;
}

async function mergedSince(slug, from, staged, to = "HEAD") {
  const r = await exec("gh", ["api", `repos/${slug}/compare/${from}...${to}`, "--jq",
    "[.commits[] | {sha, message: (.commit.message | split(\"\\n\")[0]), login: .author.login, date: .commit.author.date}]"], { timeout: 60000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "gh api compare failed");
  const commits = JSON.parse(r.stdout || "[]");
  const cut = staged ? commits.findIndex((c) => c.sha.startsWith(staged)) : -1;
  return commits.map((c, i) => {
    const pr = c.message.match(/\(#(\d+)\)\s*$/)?.[1] ?? null;
    const issue = c.message.match(/\b([A-Z][A-Z0-9]*-\d+)\b/)?.[1] ?? null;
    return {
      sha: c.sha,
      title: c.message.replace(/\s*\(#\d+\)\s*$/, ""),
      pr: pr ? Number(pr) : null,
      issue,
      login: c.login ?? "",
      date: c.date,
      staged: cut >= 0 && i <= cut,
    };
  }).reverse();
}

async function ghJson(path, jq) {
  const r = await exec("gh", ["api", path, "--jq", jq], { timeout: 30000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `gh api ${path} failed`);
  return JSON.parse(r.stdout || "null");
}

async function findCut(slug, config) {
  const runs = await ghJson(`repos/${slug}/actions/workflows/${config.workflow}/runs?branch=main&event=push&status=success&per_page=${CUT_RUNS}`,
    "[.workflow_runs[] | {sha: .head_sha, url: .html_url, at: .created_at}]");
  const passedOver = [];
  let breaker = null;
  for (const run of runs) {
    const statuses = await ghJson(`repos/${slug}/commits/${run.sha}/status`, "[.statuses[] | {context, state, description, url: .target_url, at: .updated_at}]");
    const find = (context) => statuses.find((x) => x.context === context);
    if (!breaker && config.breaker && ["success", "failure"].includes(find(config.breaker)?.state)) breaker = find(config.breaker).state;
    const smoke = find(config.smoke);
    const pair = config.pair ? find(config.pair) : null;
    const paired = pair?.state === "success" && /^[0-9a-f]{40}$/.test(pair.description ?? "") ? pair.description : null;
    if (smoke?.state !== "success") { passedOver.push({ sha: run.sha, reason: `smoke ${smoke?.state ?? "missing"}` }); continue; }
    if (config.pair && !paired) { passedOver.push({ sha: run.sha, reason: "no tested pair" }); continue; }
    return { sha: run.sha, runUrl: run.url, builtAt: run.at, smokeAt: smoke.at, smokeUrl: smoke.url, paired, passedOver, breaker };
  }
  return { sha: null, passedOver, breaker };
}

async function smokeStates(slug, shas, context) {
  const states = {};
  for (const sha of shas.slice(0, CUT_RUNS)) {
    const smoke = await ghJson(`repos/${slug}/commits/${sha}/status`, `[.statuses[] | select(.context == "${context}") | {state, url: .target_url}][0]`).catch(() => null);
    states[sha] = smoke ?? { state: "missing" };
  }
  return states;
}

export default class Releases extends View {
  init(_props, cx) {
    this.scanning = false;
    this.open = new Set();
    this.expanded = new Map(Object.entries(JSON.parse(localStorage.getItem("releases.expanded") ?? "{}")));
    this.details = new Map();
    this.seenRefresh = shared(REFRESH_KEY) ?? 0;
    this.auto = null;
    this.flags = [];
    if (checking()) return;
    if (watching()) {
      this.scan(cx);
      cx.timer.every(REFRESH_MS, (cx) => this.scan(cx));
      cx.timer.every(POLL_MS, (cx) => this.listen(cx));
      return;
    }
    cx.timer.after(STARTUP_MS, (cx) => { if (this.scanner()) this.scan(cx); this.readSwitch(cx); });
    cx.timer.every(REFRESH_MS, (cx) => { if (this.scanner()) this.scan(cx); this.readSwitch(cx); });
    cx.timer.every(60000, (cx) => cx.notify());
  }

  listen(cx) {
    const asked = shared(REFRESH_KEY) ?? 0;
    if (asked > this.seenRefresh) {
      this.seenRefresh = asked;
      this.scan(cx);
    }
  }

  scanner() {
    return watching() || Date.now() - (shared(WATCHER_KEY) ?? 0) > WATCHER_STALE_MS;
  }

  refresh(cx) {
    if (this.scanner() && !watching()) this.scan(cx);
    else setShared(REFRESH_KEY, Date.now());
    this.readSwitch(cx);
  }

  readSwitch(cx) {
    const config = props()?.autoRelease;
    const flags = props()?.flags ?? [];
    if (config?.variable) this.readVariable(config, cx, (value) => { this.auto = value; });
    flags.forEach((flag, i) => { if (flag?.variable) this.readVariable(flag, cx, (value) => { this.flags[i] = { ...value, label: flag.label ?? flag.variable }; }); });
  }

  readVariable(config, cx, store) {
    const pipeline = shared(DATA_KEY)?.pipelines?.find((p) => p.name === config.pipeline) ?? shared(DATA_KEY)?.pipelines?.find((p) => p.repo);
    const repo = config.repo ?? pipeline?.repo;
    if (!repo) {
      cx.timer.after(STARTUP_MS, (cx) => this.readVariable(config, cx, store));
      return;
    }
    cx.spawn(async (cx) => {
      const r = await exec("gh", ["api", `repos/${repo}/actions/variables/${config.variable}`, "--jq", "{value, updated_at}"], { timeout: 20000 })
        .catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      store(r.code === 0
        ? { ...JSON.parse(r.stdout), variable: config.variable, repo }
        : { error: /404|Not Found/.test(r.stderr ?? "") ? `${config.variable} isn't set in ${repo}` : (r.stderr ?? "").trim(), variable: config.variable, repo });
      cx.notify();
    });
  }

  autoOn() {
    if (!this.auto || this.auto.error) return null;
    return String(this.auto.value).trim().toLowerCase() === "true";
  }

  switchBadge(t) {
    return this.variableBadge("rel-switch", this.auto, "Automatic releases", t);
  }

  variableBadge(id, a, label, t) {
    if (!a) return div();
    const on = !a.error && String(a.value).trim().toLowerCase() === "true";
    const color = a.error ? t.dim : on ? GREEN : RED;
    const text = `${label} ${a.error ? "unknown" : on ? "on" : "off"}`;
    const changed = a.updated_at ? `, changed ${day(new Date(a.updated_at))}` : "";
    return h_flex().id(id).flex_none().h(26).px(10).gap(6).items_center().rounded(13).text_size(12).font_weight(700)
      .bg(`${color}1f`).border_1().border_color(`${color}66`).text_color(t.foreground).cursor_pointer()
      .tooltip(a.error ?? `${a.variable} is ${a.value} in ${a.repo}${changed}. Click to open the repo's Actions variables.`)
      .on_click(() => openUrl(`https://github.com/${a.repo}/settings/variables/actions`))
      .child(div().size(8).rounded_full().bg(color))
      .child(text);
  }

  scan(cx) {
    if (this.scanning) return;
    this.scanning = true;
    const before = shared(DATA_KEY);
    if (before) setShared(DATA_KEY, { ...before, scanning: true });
    cx.spawn(async (cx) => {
      try {
        const me = await exec("gh", ["api", "user", "--jq", ".login"], { timeout: 20000 }).then((r) => (r.code === 0 ? r.stdout.trim() : "")).catch(() => "");
        const data = await linear(PIPELINES_QUERY);
        const known = JSON.parse(localStorage.getItem(REPOS_KEY) ?? "{}");
        const config = props()?.cut;
        const pipelines = [];
        const entries = [];
        for (const p of data.releasePipelines.nodes) {
          const releases = p.releases.nodes.filter((r) => !r.canceledAt);
          const live = releases.filter((r) => r.stage?.type === "completed").sort((a, b) => b.completedAt.localeCompare(a.completedAt));
          const upcoming = releases.find((r) => r.stage?.type === "started") ?? null;
          const production = live[0] ?? null;
          const entry = { id: p.id, name: p.name, url: p.url, production, upcoming, live, history: live.slice(1, HISTORY).map((r, i) => ({ ...r, prevSha: live[i + 2]?.commitSha ?? null })), next: nextRelease(live), repo: null, commits: [], issues: [], productionIssues: [], productionCommits: [], cut: null, smoke: {}, error: null };
          try {
            const sha = production?.commitSha ?? upcoming?.commitSha;
            if (sha) {
              entry.repo = known[p.id] ?? await repoWith(sha, Object.values(known));
              if (entry.repo) known[p.id] = entry.repo;
            }
          } catch (e) {
            entry.error = String(e?.message ?? e);
          }
          entries.push(entry);
        }
        const main = config ? entries.find((e) => e.name === config.pipeline && e.repo) : null;
        const pairEntry = config?.pairPipeline ? entries.find((e) => e.name === config.pairPipeline) : null;
        let breaker = null;
        if (main) {
          try {
            const cut = await findCut(main.repo, config);
            breaker = cut.breaker;
            if (cut.sha) {
              main.cut = { sha: cut.sha, runUrl: cut.runUrl, smokeAt: cut.smokeAt, smokeUrl: cut.smokeUrl, paired: cut.paired, passedOver: cut.passedOver };
              if (pairEntry && cut.paired) pairEntry.cut = { sha: cut.paired, pairedWith: cut.sha, smokeAt: cut.smokeAt, smokeUrl: cut.smokeUrl };
            } else main.cut = { sha: null, passedOver: cut.passedOver };
          } catch (e) {
            main.cutError = String(e?.message ?? e);
          }
        }
        for (const entry of entries) {
          const { production, upcoming, live } = entry;
          try {
            if (upcoming) entry.issues = (await linear(RELEASE_ISSUES, { id: upcoming.id })).release.issues.nodes;
            if (entry.repo && production?.commitSha) entry.commits = await mergedSince(entry.repo, production.commitSha, entry.cut?.sha ?? upcoming?.commitSha);
            if (entry === main && config.smoke) entry.smoke = await smokeStates(entry.repo, entry.commits.filter((c) => !c.staged).map((c) => c.sha), config.smoke);
            if (production) entry.productionIssues = (await linear(RELEASE_ISSUES, { id: production.id })).release.issues.nodes;
            if (entry.repo && production?.commitSha && live[1]?.commitSha) entry.productionCommits = await mergedSince(entry.repo, live[1].commitSha, null, production.commitSha);
          } catch (e) {
            entry.error = String(e?.message ?? e);
          }
          delete entry.live;
          pipelines.push(entry);
        }
        localStorage.setItem(REPOS_KEY, JSON.stringify(known));
        setShared(DATA_KEY, { pipelines, me, breaker, updated: Date.now(), scanning: false, error: null });
        if (watching()) setShared(WATCHER_KEY, Date.now());
        const counts = {
          staged: pipelines.reduce((n, p) => n + p.commits.filter((c) => c.staged).length, 0),
          waiting: pipelines.reduce((n, p) => n + p.commits.filter((c) => !c.staged).length, 0),
          next: pipelines.map((p) => (p.next ? new Date(p.next.date).getTime() : null)).filter(Boolean).sort()[0] ?? null,
        };
        if (JSON.stringify(counts) !== JSON.stringify(shared(COUNTS_KEY))) setShared(COUNTS_KEY, counts);
      } catch (e) {
        setShared(DATA_KEY, { ...(shared(DATA_KEY) ?? { pipelines: [] }), scanning: false, error: String(e?.message ?? e) });
      }
      this.scanning = false;
      cx.notify();
    });
  }

  label(text, color, t) {
    return div().flex_none().text_size(10.5).font_weight(800).text_color(color ?? t.dim).child(text);
  }

  shaLink(repo, sha, t, key) {
    if (!sha) return div();
    return div().id(`sha-${key}-${sha}`).flex_none().text_size(11).text_color(t.dim).cursor_pointer()
      .hover((s) => s.text_color(t.foreground))
      .tooltip(repo ? "Open the commit on GitHub" : "Commit")
      .when(Boolean(repo), (el) => el.on_click((_e, cx) => { cx.stop_propagation(); openUrl(`https://github.com/${repo}/commit/${sha}`); }))
      .child(sha.slice(0, 7));
  }

  linearLink(url, text, t, key) {
    return div().id(`lin-${key}`).flex_none().text_size(11).text_color(t.dim).cursor_pointer()
      .hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); openUrl(url); })
      .child(text);
  }

  grouped(issues, commits, repo, keys) {
    const groups = new Map(issues.map((issue) => [issue.identifier, { issue, commits: [] }]));
    const repoName = repo?.split("/")[1];
    const byPr = new Map();
    for (const issue of issues) for (const a of issue.attachments?.nodes ?? []) {
      const m = a.metadata;
      if (a.sourceType === "github" && m?.number && (!m.repoName || m.repoName === repoName)) byPr.set(m.number, issue.identifier);
    }
    const others = new Map();
    const loose = [];
    for (const c of commits) {
      const ids = [...new Set(c.title.match(/\b[A-Z][A-Z0-9]*-\d+\b/g) ?? [])].filter((id) => keys.has(id.split("-")[0]));
      let known = ids.filter((id) => groups.has(id));
      if (!known.length && c.pr && byPr.has(c.pr)) known = [byPr.get(c.pr)];
      if (known.length) for (const id of known) groups.get(id).commits.push(c);
      else if (ids.length) {
        const group = others.get(ids[0]) ?? { issue: { identifier: ids[0], title: c.title, url: null, loose: true }, commits: [] };
        group.commits.push(c);
        others.set(ids[0], group);
      } else loose.push(c);
    }
    return { groups: [...groups.values(), ...others.values()], loose };
  }

  cutTag(key) {
    return div().id(`cut-tag-${key}`).flex_none().px(5).rounded(4).text_size(10).font_weight(800).bg(`${GREEN}26`).text_color(GREEN)
      .tooltip("The release cut: the build the release would ship if it ran now")
      .child("RELEASE CUT");
  }

  groupList(key, title, color, grouping, repo, me, t, smoke = null, cutSha = null) {
    const all = this.open.has(key);
    const looseOpen = this.open.has(`loose-${key}`);
    const holdsCut = (g) => Boolean(cutSha) && g.commits.some((c) => c.sha === cutSha);
    const groups = [...grouping.groups.filter(holdsCut), ...grouping.groups.filter((g) => !holdsCut(g))];
    const shown = all ? groups : groups.slice(0, SHOWN_ISSUES);
    return v_flex().flex_none().gap(1)
      .child(h_flex().flex_none().mt(8).mb(2).gap(6).items_center()
        .child(this.label(title, color, t))
        .child(div().text_size(10.5).font_weight(700).text_color(t.dim).child(String(grouping.groups.length))))
      .when(!grouping.groups.length && !grouping.loose.length, (el) => el.child(div().px(4).text_size(11.5).text_color(t.dim).child("None")))
      .children(shown.map((g) => v_flex().flex_none().gap(0)
        .child(this.issueRow(g.issue, t, key, g.commits.length, Boolean(cutSha) && g.commits.some((c) => c.sha === cutSha)))
        .children(g.commits.map((c) => this.commitRow(c, repo, me, t, `${key}-${g.issue.identifier}`, true, smoke?.[c.sha], c.sha === cutSha)))))
      .when(grouping.groups.length > SHOWN_ISSUES, (el) => el.child(div().id(`more-${key}`).px(4).py(2).text_size(11.5).text_color(t.accent).cursor_pointer()
        .hover((s) => s.opacity(0.8))
        .on_click((_e, cx) => { all ? this.open.delete(key) : this.open.add(key); cx.notify(); })
        .child(all ? "Show fewer" : `Show all ${grouping.groups.length} issues`)))
      .when(grouping.loose.length > 0, (el) => el
        .child(h_flex().id(`loose-${key}`).flex_none().mt(4).h(24).px(4).gap(6).items_center().rounded(5).cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { looseOpen ? this.open.delete(`loose-${key}`) : this.open.add(`loose-${key}`); cx.notify(); })
          .child(svg(`mods/workspace-chrome/chevron-${looseOpen ? "down" : "right"}.svg`).size(10).text_color(t.dim))
          .child(div().text_size(11.5).text_color(t.muted).child(`${plural(grouping.loose.length, "change")} without an issue`))
          .when(Boolean(cutSha) && grouping.loose.some((c) => c.sha === cutSha), (row) => row.child(this.cutTag(`loose-${key}`)))
          .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(this.looseSummary(grouping.loose))))
        .when(looseOpen, (el) => el.children(grouping.loose.map((c) => this.commitRow(c, repo, me, t, `${key}-loose`, true, smoke?.[c.sha], c.sha === cutSha)))));
  }

  looseSummary(loose) {
    const bots = loose.filter((c) => /\[bot\]$/.test(c.login));
    const names = [...new Set(bots.map((c) => c.login.replace(/\[bot\]$/, "")))];
    if (!bots.length) return "";
    return bots.length === loose.length ? `all from ${names.join(" and ")}` : `${bots.length} from ${names.join(" and ")}`;
  }

  issueRow(issue, t, key, prs = 0, cut = false) {
    const mine = Boolean(issue.assignee?.isMe);
    return h_flex().id(`rel-issue-${key}-${issue.identifier}`).flex_none().h(24).px(4).gap(7).items_center().rounded(5)
      .when(Boolean(issue.url), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => openUrl(issue.url)))
      .when(issue.loose, (el) => el.tooltip("Named in a commit, but not on this release in Linear"))
      .child(div().flex_none().size(8).rounded_full().bg(issue.state?.color ?? t.dim))
      .child(div().flex_none().text_size(10.5).font_weight(700).text_color(t.dim).child(issue.identifier))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(issue.loose ? t.muted : t.foreground).child(issue.title))
      .when(cut, (el) => el.child(this.cutTag(`issue-${key}-${issue.identifier}`)))
      .when(!prs && !issue.loose, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child("no PR here")))
      .when(!issue.loose, (el) => el.child(div().flex_none().text_size(10.5).font_weight(mine ? 700 : 400).text_color(mine ? t.accent : t.dim)
        .child(mine ? "You" : issue.assignee?.name?.split(" ")[0] ?? "nobody")));
  }

  commitRow(c, repo, me, t, key, nested = false, smoke = null, cut = false) {
    const mine = Boolean(me) && c.login === me;
    const bot = /\[bot\]$/.test(c.login);
    const url = c.pr ? `https://github.com/${repo}/pull/${c.pr}` : `https://github.com/${repo}/commit/${c.sha}`;
    return h_flex().id(`rel-commit-${key}-${c.sha}`).flex_none().h(24).px(4).gap(7).items_center().rounded(5).cursor_pointer()
      .when(nested, (el) => el.ml(15))
      .hover((s) => s.bg(t.hover)).on_click(() => openUrl(url))
      .child(svg(PR_ICON).size(11).text_color(bot ? t.dim : t.muted))
      .child(div().flex_none().text_size(11).font_weight(700).text_color(t.foreground).child(c.pr ? `#${c.pr}` : c.sha.slice(0, 7)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(bot ? t.muted : t.foreground).child(c.title))
      .when(cut, (el) => el.child(this.cutTag(`commit-${key}-${c.sha}`)))
      .when(Boolean(smoke), (el) => {
        const [word, color] = SMOKE_WORDS[smoke.state] ?? [smoke.state, null];
        return el.child(div().id(`smoke-${key}-${c.sha}`).flex_none().px(5).rounded(4).text_size(10.5).font_weight(600)
          .bg(`${color ?? "#8b949e"}1f`).text_color(color ?? t.dim)
          .when(Boolean(smoke.url), (tag) => tag.cursor_pointer().tooltip("Open the staging smoke run")
            .on_click((_e, cx) => { cx.stop_propagation(); openUrl(smoke.url); }))
          .child(word));
      })
      .child(div().flex_none().text_size(10.5).font_weight(mine ? 700 : 400).text_color(mine ? t.accent : t.dim)
        .child(mine ? "You" : c.login.replace(/\[bot\]$/, "")));
  }

  isOpen(key, fallback) {
    return this.expanded.has(key) ? this.expanded.get(key) : fallback;
  }

  toggle(key, fallback, cx) {
    this.expanded.set(key, !this.isOpen(key, fallback));
    localStorage.setItem("releases.expanded", JSON.stringify(Object.fromEntries(this.expanded)));
    cx.notify();
  }

  chevron(open, t) {
    return svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(10).text_color(t.dim);
  }

  loadRelease(p, r, cx) {
    if (this.details.has(r.id)) return;
    this.details.set(r.id, { loading: true });
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const issues = (await linear(RELEASE_ISSUES, { id: r.id })).release.issues.nodes;
        const commits = p.repo && r.prevSha && r.commitSha ? await mergedSince(p.repo, r.prevSha, null, r.commitSha) : [];
        this.details.set(r.id, { issues, commits });
      } catch (e) {
        this.details.set(r.id, { error: String(e?.message ?? e) });
      }
      cx.notify();
    });
  }

  historyRow(p, r, me, t, keys) {
    const key = `hist-${r.id}`;
    const open = this.isOpen(key, false);
    const detail = this.details.get(r.id);
    return v_flex().flex_none().gap(1)
      .child(h_flex().id(key).flex_none().h(24).px(4).gap(8).items_center().rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.toggle(key, false, cx); if (!open) this.loadRelease(p, r, cx); })
        .child(this.chevron(open, t))
        .child(div().flex_none().w(64).text_size(12).font_weight(700).text_color(t.foreground).child(r.version ?? r.name))
        .child(div().flex_none().text_size(11.5).text_color(t.muted).child(day(new Date(r.completedAt))))
        .child(div().flex_1())
        .child(this.linearLink(r.url, plural(r.issueCount ?? 0, "issue"), t, key)))
      .when(open && (!detail || detail.loading), (el) => el.child(div().ml(18).text_size(11.5).text_color(t.dim).child("Loading...")))
      .when(open && Boolean(detail?.error), (el) => el.child(div().ml(18).text_size(11.5).text_color(t.blocked).child(detail?.error ?? "")))
      .when(open && Boolean(detail?.issues), (el) => el.child(div().ml(14).child(
        this.groupList(key, "ISSUES AND THEIR CHANGES", t.dim, this.grouped(detail.issues, detail.commits, p.repo, keys), p.repo, me, t))));
  }

  cutLine(p, t) {
    const cut = p.cut;
    if (p.cutError) return div().text_size(11.5).text_color(t.blocked).child(`Couldn't work out the release cut: ${p.cutError}`);
    if (!cut) return null;
    if (!cut.sha) {
      const why = cut.passedOver.slice(0, 3).map((x) => `${x.sha.slice(0, 7)} (${x.reason})`).join(", ");
      return div().text_size(11.5).text_color(RED).child(`No build to release: no recent main build has a green staging smoke${cut.passedOver.length ? `. Newest: ${why}` : ""}.`);
    }
    const sha = (key, value, tip) => div().id(`cut-${key}-${p.id}`).flex_none().font_weight(700).text_color(t.foreground).cursor_pointer()
      .hover((s) => s.text_color(t.accent)).tooltip(tip)
      .on_click((_e, cx) => { cx.stop_propagation(); openUrl(`https://github.com/${p.repo}/commit/${value}`); })
      .child(value.slice(0, 7));
    const live = p.production?.commitSha && cut.sha.startsWith(p.production.commitSha.slice(0, 7));
    const linearAt = p.upcoming?.commitSha;
    const differs = linearAt && !cut.sha.startsWith(linearAt.slice(0, 7));
    const newer = (cut.passedOver ?? []).length;
    return v_flex().flex_none().gap(3)
      .child(h_flex().flex_wrap().gap(6).items_center().text_size(11.5).text_color(t.muted)
        .child(div().flex_none().px(5).rounded(4).text_size(10.5).font_weight(800).bg(`${GREEN}26`).text_color(GREEN).child("RELEASE CUT"))
        .child(sha("sha", cut.sha, "The build the release would ship if it ran now. Open the commit on GitHub"))
        .when(Boolean(cut.pairedWith), (el) => el.child(div().child(`the API v2 that platform ${cut.pairedWith.slice(0, 7)} was tested with`)))
        .child(div().id(`cut-smoke-${p.id}`).flex_none().text_color(GREEN).cursor_pointer().hover((s) => s.opacity(0.8))
          .tooltip("Open the staging smoke run")
          .on_click((_e, cx) => { cx.stop_propagation(); if (cut.smokeUrl) openUrl(cut.smokeUrl); })
          .child(`green smoke ${cut.smokeAt ? `${clock(new Date(cut.smokeAt))}, ${ago(cut.smokeAt)}` : ""}`))
        .when(Boolean(cut.paired), (el) => el.child(div().child("with API v2")).child(sha("pair", cut.paired, "The API v2 build it was tested with on staging"))))
      .when(Boolean(live), (el) => el.child(div().text_size(11.5).text_color(t.dim).child("Nothing new: production already runs this build.")))
      .when(Boolean(differs), (el) => el.child(div().text_size(11.5).text_color(AMBER).child(`Linear's open release points at ${linearAt?.slice(0, 7)}; the release would ship ${cut.sha.slice(0, 7)}.`)))
      .when(newer > 0, (el) => el.child(div().text_size(11.5).text_color(t.dim).child(`${plural(newer, "newer build")} passed over: ${cut.passedOver.slice(0, 3).map((x) => `${x.sha.slice(0, 7)} (${x.reason})`).join(", ")}`)));
  }

  box(color, t) {
    return v_flex().flex_none().p(10).gap(4).rounded(8).bg(`${color}12`).border_1().border_color(`${color}55`);
  }

  pipeline(p, me, t, keys) {
    const next = fromSchedule(props()?.schedule) ?? p.next;
    const staged = p.commits.filter((c) => c.staged);
    const waiting = p.commits.filter((c) => !c.staged);
    const mineStaged = staged.filter((c) => me && c.login === me).length;
    return v_flex().id(`pipe-${p.id}`).flex_1().min_w(360).p(12).gap(10).rounded(10).bg(t.chrome).border_1().border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(15).font_weight(800).text_color(t.foreground).child(p.name))
        .when(Boolean(p.repo), (el) => el.child(div().text_size(11).text_color(t.dim).child(p.repo ?? "")))
        .child(div().flex_1())
        .when(this.autoOn() === false, (el) => el.child(h_flex().id(`next-${p.id}`).gap(5).items_center().text_size(11.5).text_color(RED)
          .tooltip(`${this.auto?.variable} is ${this.auto?.value}, so the scheduled release won't run`)
          .child(svg(CLOCK_ICON).size(11))
          .child("No release expected: automatic releases are off")))
        .when(Boolean(next) && this.autoOn() !== false, (el) => el.child(h_flex().id(`next-${p.id}`).gap(5).items_center().text_size(11.5).text_color(t.muted)
          .tooltip(next?.set
            ? `Every ${next.weekdays.map((d) => DAYS[d]).join(" and ")} at ${next.utc} UTC`
            : `Usually on ${next?.weekdays.map((d) => DAYS[d]).join(" and ")} at ${next?.utc} UTC, going by the last releases`)
          .child(svg(CLOCK_ICON).size(11))
          .child(`Expected release ${day(new Date(next.date))} ${clock(new Date(next.date))}, ${until(new Date(next.date))}`)))
        .child(this.linearLink(p.url, "Linear", t, `pipe-${p.id}`)))
      .when(Boolean(p.error), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(p.error ?? "")))
      .when(this.breaker === "failure" && Boolean(p.cut || p.cutError) && !p.cut?.pairedWith, (el) => el.child(div().text_size(11.5).font_weight(700).text_color(RED)
        .child("The staging circuit breaker is open: the staging smoke is red on main, so the release won't run.")))
      .when(Boolean(p.production), (el) => el.child(this.box(GREEN, t)
        .child(h_flex().id(`prod-head-${p.id}`).gap(8).items_center().cursor_pointer()
          .on_click((_e, cx) => this.toggle(`prod-${p.id}`, false, cx))
          .child(this.chevron(this.isOpen(`prod-${p.id}`, false), t))
          .child(this.label("IN PRODUCTION", GREEN, t))
          .child(div().text_size(14).font_weight(800).text_color(t.foreground).child(p.production.version ?? p.production.name))
          .child(div().text_size(11.5).text_color(t.muted).child(`released ${day(new Date(p.production.completedAt))}, ${ago(p.production.completedAt)}`))
          .child(div().flex_1())
          .child(this.shaLink(p.repo, p.production.commitSha, t, `prod-${p.id}`))
          .child(this.linearLink(p.production.url, plural(p.production.issueCount ?? 0, "issue"), t, `prod-${p.id}`)))
        .when(this.isOpen(`prod-${p.id}`, false), (box) => box.child(this.groupList(`prodlist-${p.id}`, "ISSUES AND THEIR CHANGES", t.dim,
          this.grouped(p.productionIssues ?? [], p.productionCommits ?? [], p.repo, keys), p.repo, me, t)))))
      .when(Boolean(p.upcoming), (el) => el.child(this.box(BLUE, t)
        .child(h_flex().id(`next-head-${p.id}`).gap(8).items_center().cursor_pointer()
          .on_click((_e, cx) => this.toggle(`next-${p.id}`, true, cx))
          .child(this.chevron(this.isOpen(`next-${p.id}`, true), t))
          .child(this.label("IN STAGING, SHIPS NEXT", BLUE, t))
          .child(div().text_size(14).font_weight(800).text_color(t.foreground).child(p.upcoming.version ?? p.upcoming.name))
          .child(div().text_size(11.5).text_color(t.muted).child(`${plural(staged.length, "change")}${mineStaged ? `, ${mineStaged} yours` : ""}`))
          .child(div().flex_1())
          .child(this.shaLink(p.repo, p.upcoming.commitSha, t, `next-${p.id}`))
          .child(this.linearLink(p.upcoming.url, plural(p.upcoming.issueCount ?? p.issues.length, "issue"), t, `next-${p.id}`)))
        .when(Boolean(this.cutLine(p, t)), (box) => box.child(this.cutLine(p, t)))
        .when(this.isOpen(`next-${p.id}`, true), (box) => box.child(this.groupList(`staged-${p.id}`, "ISSUES AND THEIR CHANGES", t.dim, this.grouped(p.issues, staged, p.repo, keys), p.repo, me, t, null, p.cut?.sha ?? null)))))
      .when(waiting.length > 0, (el) => el.child(this.box(AMBER, t)
        .child(h_flex().id(`wait-head-${p.id}`).gap(8).items_center().cursor_pointer()
          .on_click((_e, cx) => this.toggle(`wait-${p.id}`, true, cx))
          .child(this.chevron(this.isOpen(`wait-${p.id}`, true), t))
          .child(this.label("ON MAIN, NOT IN STAGING YET", AMBER, t))
          .child(div().text_size(11.5).text_color(t.muted).child(p.cut?.pairedWith ? "waiting for a platform build to pass the staging smoke with them" : "waiting for a green staging smoke")))
        .when(this.isOpen(`wait-${p.id}`, true), (box) => box.child(this.groupList(`waiting-${p.id}`, "ISSUES AND THEIR CHANGES", t.dim, this.grouped([], waiting, p.repo, keys), p.repo, me, t, p.smoke)))))
      .when(p.history.length > 0, (el) => el.child(v_flex().flex_none().gap(1)
        .child(div().mt(2).mb(2).child(this.label("EARLIER RELEASES", t.dim, t)))
        .children(p.history.map((r) => this.historyRow(p, r, me, t, keys)))));
  }

  render() {
    if (watching()) return div();
    const t = theme();
    const data = shared(DATA_KEY) ?? null;
    const status = data?.scanning ? "Refreshing..." : data?.updated ? `${data.error ? "Refresh failed, last" : "Updated"} ${clock(new Date(data.updated))}` : "";
    const root = v_flex().id("releases").size_full().min_h(0).bg(t.background).text_size(13)
      .child(h_flex().h(48).flex_none().px(20).gap(10).items_center().text_size(12).text_color(t.dim)
        .child(svg(ROCKET_ICON).size(14).text_color(t.accent))
        .child(div().text_size(15).font_weight(700).text_color(t.foreground).child("Releases"))
        .child(div().text_size(12).text_color(t.dim).child("What's in production, in staging, and waiting"))
        .child(this.switchBadge(t))
        .children(this.flags.map((f, i) => f ? this.variableBadge(`rel-flag-${i}`, f, f.label, t) : div()))
        .child(div().flex_1())
        .child(div().child(status))
        .child(div().id("rel-refresh").px(8).py(3).rounded(5).cursor_pointer().bg(t.raised).text_color(t.foreground)
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.refresh(cx)).child("Refresh")));
    if (!data) return root.child(div().px(20).py(14).text_size(12.5).text_color(t.dim).child("Loading your release pipelines..."));
    if (data.error && !data.pipelines.length) {
      return root.child(v_flex().px(20).py(14).gap(4).text_size(12.5)
        .child(div().text_color(t.blocked).child("Couldn't load your releases."))
        .child(div().text_color(t.muted).child(data.error)));
    }
    if (!data.pipelines.length) return root.child(div().px(20).py(14).text_size(12.5).text_color(t.dim).child("Your Linear workspace has no release pipelines."));
    const keys = new Set(data.pipelines.flatMap((p) => p.issues.map((i) => i.team?.key ?? i.identifier.split("-")[0])));
    this.breaker = data.breaker ?? null;
    return root.child(v_flex().id("rel-list").flex_1().min_h(0).overflow_y_scrollbar()
      .child(h_flex().w_full().px(64).pb(20).gap(14).items_start()
        .children(data.pipelines.map((p) => this.pipeline(p, data.me, t, keys)))));
  }
}
