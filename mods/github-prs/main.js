import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, exec, notify, setShared, shared, checking, props, run, spaces, openOverlay } from "herdr";
import {
  ChecksPanel, fetchChecks, checkCounts as checksTally, DATA_KEY as CHECKS_KEY, COUNTS_KEY as CHECK_COUNTS_KEY, REFRESH_KEY as CHECKS_REFRESH_KEY,
  WATCHER_KEY as CHECKS_WATCHER_KEY, PROBLEMS_KEY, problemsOf, IDLE_MS, BUSY_MS, POLL_MS, STARTUP_MS, WATCHER_STALE_MS, TICK_MS,
} from "./checks.js";
import { ReviewPanel, reviewKey } from "./review.js";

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

const REFRESH_MS = 180000;
const MENTIONS_MS = 60000;
const MENTIONS_KEY = "github.mentions";
const MENTION_REASONS = { mention: "you", team_mention: "your team" };
const COUNTS_KEY = "github.counts";
const FRESH_KEY = "github.fresh";
const VIEW = { stack: "tennis-views", child: "tennis-github" };
const TERMINALS = { stack: "tennis-views", child: "tennis-play" };
const WORKTREES_KEY = "worktrees.data";
const PR_ICON = "mods/workspace-chrome/git-compare.svg";
const BRANCH_ICON = "mods/workspace-chrome/git-branch.svg";
const BOT_ICON = "icons/agent.svg";
const GREEN = "#3fb950";
const RED = "#f85149";
const AMBER = "#d29922";
const TABS = [
  { key: "mine", label: "My PRs", icon: BRANCH_ICON, empty: "You have no open pull requests, and none are assigned to you." },
  { key: "reviews", label: "Review requests", icon: PR_ICON, empty: "Nobody is waiting on your review." },
  { key: "merged", label: "Merged", icon: "mods/workspace-chrome/check.svg", empty: "You merged no pull requests in the last 14 days." },
];
const MERGED_DAYS = 14;
const MERGED_STALE_MS = 300000;
const RELEASES_KEY = "releases.data";
const mergedQuery = (since) => `query { merged: search(query: "author:@me is:pr is:merged merged:>=${since} archived:false", type: ISSUE, first: 100) { nodes { ... on PullRequest {
  id number title url mergedAt createdAt updatedAt headRefName headRefOid additions deletions changedFiles mergeCommit { oid } repository { nameWithOwner } author { login } } } } }`;
const FIELDS = `
  ... on PullRequest {
    id number title url isDraft createdAt updatedAt additions deletions changedFiles reviewDecision headRefName headRefOid
    mergeable isInMergeQueue autoMergeRequest { enabledAt }
    author { login __typename }
    repository { nameWithOwner }
    labels(first: 6) { nodes { name color } }
    commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 1) {
      totalCount checkRunCountsByState { state count } statusContextCountsByState { state count } } } } } }
    reviewThreads(first: 100) { nodes { isResolved } }
    reviewRequests(first: 20) { totalCount nodes { asCodeOwner requestedReviewer { __typename ... on User { login } ... on Team { name } } } }
    timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 20) {
      nodes { ... on ReviewRequestedEvent { createdAt requestedReviewer { __typename ... on User { login } ... on Team { name } } } }
    }
  }`;
const AGAIN_FIELDS = `
  ... on PullRequest {
    reviews(last: 30) { nodes { author { login } state submittedAt } }
    lastCommit: commits(last: 1) { nodes { commit { committedDate } } }
  }`;
const BOT_FIELDS = `
  ... on PullRequest {
    botRuns: commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes { __typename
      ... on CheckRun { name status conclusion title detailsUrl } ... on StatusContext { context state description targetUrl } } } } } } }
  }`;
const search = (alias, query, first = 100, extra = "") => `${alias}: search(query: "${query} is:pr is:open archived:false", type: ISSUE, first: ${first}) { nodes { ${FIELDS} ${extra} } }`;
const QUERY = `query {
  viewer { login }
  ${search("reviews", "review-requested:@me", 100, BOT_FIELDS)}
  ${search("mine", "author:@me", 100, BOT_FIELDS)}
  ${search("assigned", "assignee:@me", 100, BOT_FIELDS)}
  ${search("again", "reviewed-by:@me -author:@me -is:draft", 40, AGAIN_FIELDS)}
}`;
const PASSED = ["SUCCESS", "NEUTRAL", "COMPLETED"];
const RUNNING = ["PENDING", "QUEUED", "IN_PROGRESS", "WAITING", "EXPECTED"];

const pad = (n) => String(n).padStart(2, "0");
const clock = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;

const ageColor = (iso) => {
  const hours = (Date.now() - new Date(iso).getTime()) / 3600000;
  return hours >= 48 ? RED : hours >= 24 ? AMBER : null;
};

function ago(iso) {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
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
  return { passed, running, failed: total - passed - running, skipped, total };
}

function againOf(pr, me) {
  if (pr.reviewDecision === "APPROVED" || pr.isDraft) return null;
  const mine = (pr.reviews?.nodes ?? []).filter((r) => r.author?.login === me && ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state));
  const last = mine[mine.length - 1];
  if (!last) return null;
  const pushed = pr.lastCommit?.nodes?.[0]?.commit?.committedDate ?? null;
  if (last.state === "DISMISSED") return { reason: "dismissed", since: pushed && pushed > last.submittedAt ? pushed : last.submittedAt };
  if (last.state === "CHANGES_REQUESTED" && pushed && pushed > last.submittedAt) return { reason: "updated", since: pushed };
  return null;
}

const BOT_FAILED = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);

function botsOf(pr, config) {
  if (!Array.isArray(config) || !config.length || !pr.botRuns) return [];
  const contexts = pr.botRuns.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [];
  return config.map((b) => {
    const c = b.check ? contexts.find((x) => (x.name ?? x.context) === b.check) : null;
    const state = !c ? null : c.__typename === "CheckRun"
      ? (c.status !== "COMPLETED" ? "running" : BOT_FAILED.has(c.conclusion) ? "failed" : c.conclusion === "SKIPPED" ? "skipped" : "passed")
      : (["PENDING", "EXPECTED"].includes(c.state) ? "running" : BOT_FAILED.has(c.state) ? "failed" : "passed");
    return { name: b.name, author: b.author ?? null, state, title: c?.title ?? c?.description ?? null, url: c?.detailsUrl ?? c?.targetUrl ?? null };
  });
}

function toRow(pr, me) {
  const requests = pr.reviewRequests.nodes.filter((r) => r.requestedReviewer);
  const mine = requests.find((r) => r.requestedReviewer.login === me);
  const viaTeam = mine ? null : requests.find((r) => r.requestedReviewer.__typename === "Team");
  const team = viaTeam?.requestedReviewer.name ?? null;
  const asked = pr.timelineItems.nodes
    .filter((e) => (mine ? e.requestedReviewer?.login === me : e.requestedReviewer?.name === team))
    .map((e) => e.createdAt)
    .pop();
  const [owner, repo] = pr.repository.nameWithOwner.split("/");
  const pending = new Set(requests.map((r) => r.requestedReviewer.login ?? r.requestedReviewer.name));
  const requestedAt = new Map();
  for (const e of pr.timelineItems.nodes) {
    const who = e.requestedReviewer?.login ?? e.requestedReviewer?.name;
    if (who && pending.has(who)) requestedAt.set(who, e.createdAt);
  }
  const waits = [...requestedAt.values()].sort();
  return {
    id: pr.id,
    owner,
    repo,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    draft: pr.isDraft,
    createdAt: pr.createdAt,
    updatedAt: pr.updatedAt,
    askedAt: asked ?? pr.createdAt,
    author: pr.author?.login ?? "ghost",
    yours: pr.author?.login === me,
    bot: pr.author?.__typename === "Bot" || /\[bot\]$/.test(pr.author?.login ?? ""),
    team,
    codeOwner: Boolean((mine ?? viaTeam)?.asCodeOwner),
    checks: checkCounts(pr.commits.nodes[0]?.commit?.statusCheckRollup),
    additions: pr.additions,
    deletions: pr.deletions,
    files: pr.changedFiles,
    decision: pr.reviewDecision,
    waitingOn: pr.reviewRequests.totalCount,
    waitSince: waits[0] ?? null,
    openThreads: pr.reviewThreads.nodes.filter((thread) => !thread.isResolved).length,
    conflicts: pr.mergeable === "CONFLICTING",
    inQueue: pr.isInMergeQueue,
    autoMerge: Boolean(pr.autoMergeRequest),
    branch: pr.headRefName,
    head: pr.headRefOid,
    labels: pr.labels.nodes,
    bots: botsOf(pr, props()?.bots),
  };
}

const watching = () => props()?.role === "watch";
const LINEAR_API = "https://api.linear.app/graphql";
const linearIdOf = (branch) => branch?.match(/(?:^|\/)([a-z][a-z0-9]*-\d+)(?=-|$)/i)?.[1]?.toUpperCase() ?? null;

async function linearIssues(ids) {
  const key = await readKeychain("herdr-linear");
  if (key.code !== 0 || !key.stdout.trim()) return null;
  const response = await fetch(LINEAR_API, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: key.stdout.trim() },
    body: JSON.stringify({ query: "query($ids: [ID!]) { issues(filter: { id: { in: $ids } }, first: 100) { nodes { identifier title url state { name color type } } } }", variables: { ids } }),
  });
  const body = await response.json();
  return body.data?.issues?.nodes ?? null;
}
const htmlUrl = (apiUrl) => apiUrl?.replace("https://api.github.com/repos/", "https://github.com/").replace("/pulls/", "/pull/") ?? null;
const oneLine = (text) => (text ?? "").replace(/\s+/g, " ").trim();

export default class GitHub extends View {
  init(_props, cx) {
    this.data = null;
    this.error = null;
    this.loading = false;
    this.updated = null;
    this.tab = localStorage.getItem("github.tab") ?? "mine";
    this.openBots = new Set(JSON.parse(localStorage.getItem("github.openBots") ?? "[]"));
    this.foldedRepos = new Set(JSON.parse(localStorage.getItem("github.foldedRepos") ?? "[]"));
    this.seen = new Set(JSON.parse(localStorage.getItem("github.seen") ?? "[]"));
    this.published = null;
    this.mentionSeen = new Set(JSON.parse(localStorage.getItem("github.mentionSeen") ?? "[]"));
    this.mentionsLoaded = false;
    this.ownerOrder = JSON.parse(localStorage.getItem("github.ownerOrder") ?? "[]");
    this.ordering = false;
    this.checks = new ChecksPanel();
    this.review = new ReviewPanel();
    this.handle = cx.focus_handle();
    this.cursorId = null;
    this.listHidden = localStorage.getItem("github.listHidden") === "1";
    this.review.requestRefresh = (cx) => { this.refresh(cx); this.refreshChecks(cx); };
    this.review.fixWithClaude = (row, reasons) => this.fixWithClaude(row, reasons);
    this.openRow = null;
    this.checks.requestRefresh = (cx) => this.refreshChecks(cx);
    this.checksOpen = new Map();
    this.failingOnly = false;
    this.repoFilter = localStorage.getItem("github.repoFilter") || null;
    this.linear = new Map();
    this.merged = null;
    this.mergedAt = 0;
    this.mergedLoading = false;
    this.mergedError = null;
    this.shipped = new Map();
    this.scanningChecks = false;
    this.seenChecksRefresh = shared(CHECKS_REFRESH_KEY) ?? 0;
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(REFRESH_MS, (cx) => this.refresh(cx));
    if (watching()) {
      this.pollMentions(cx);
      cx.timer.every(MENTIONS_MS, (cx) => this.pollMentions(cx));
      this.scanChecks(cx);
      cx.timer.every(BUSY_MS, (cx) => {
        const data = shared(CHECKS_KEY);
        const busy = data?.prs?.some((pr) => pr.state === "running" || pr.queue);
        if (busy || Date.now() - (data?.updated ?? 0) >= IDLE_MS - 1000) this.scanChecks(cx);
      });
      cx.timer.every(POLL_MS, (cx) => {
        const asked = shared(CHECKS_REFRESH_KEY) ?? 0;
        if (asked > this.seenChecksRefresh) {
          this.seenChecksRefresh = asked;
          this.scanChecks(cx);
        }
      });
      return;
    }
    this.review.loadCache(cx);
    if (this.tab === "merged") this.loadMerged(cx);
    cx.timer.every(1000, (cx) => { if ([...this.review.guides.values()].some((g) => g.running)) cx.notify(); });
    cx.timer.after(STARTUP_MS, (cx) => { if (this.checksScanner()) this.scanChecks(cx); });
    cx.timer.every(IDLE_MS, (cx) => { if (this.checksScanner()) this.scanChecks(cx); });
    cx.timer.every(TICK_MS, (cx) => { if (shared(CHECKS_KEY)?.prs?.some((pr) => pr.state === "running" || pr.queue)) cx.notify(); });
  }

  checksScanner() {
    return watching() || Date.now() - (shared(CHECKS_WATCHER_KEY) ?? 0) > WATCHER_STALE_MS;
  }

  refreshChecks(cx) {
    if (this.checksScanner() && !watching()) this.scanChecks(cx);
    else setShared(CHECKS_REFRESH_KEY, Date.now());
  }

  scanChecks(cx) {
    if (this.scanningChecks) return;
    this.scanningChecks = true;
    cx.spawn(async (cx) => {
      try {
        const prs = await fetchChecks();
        if (watching()) this.checks.announce(prs);
        setShared(CHECKS_KEY, { prs, updated: Date.now(), error: null });
        if (watching()) setShared(CHECKS_WATCHER_KEY, Date.now());
        const problems = problemsOf(prs);
        if (JSON.stringify(problems) !== JSON.stringify(shared(PROBLEMS_KEY) ?? [])) setShared(PROBLEMS_KEY, problems);
        const counts = checksTally(prs);
        if (JSON.stringify(counts) !== JSON.stringify(shared(CHECK_COUNTS_KEY))) setShared(CHECK_COUNTS_KEY, counts);
      } catch (e) {
        setShared(CHECKS_KEY, { ...(shared(CHECKS_KEY) ?? { prs: [] }), error: String(e?.message ?? e) });
      }
      this.scanningChecks = false;
      cx.notify();
    });
  }

  checksFor(row) {
    return this.ciById?.get(row.id) ?? null;
  }

  checksShown(ci) {
    return this.checksOpen.get(ci.id) ?? (ci.state === "failed" || Boolean(ci.queue));
  }

  failing(row) {
    const ci = this.checksFor(row);
    return Boolean(ci) && (ci.state === "failed" || ci.queue?.overall === "failed");
  }

  conflicting(row) {
    return Boolean(this.checksFor(row)?.conflicts ?? row.conflicts);
  }

  needsFix(row) {
    return this.conflicting(row) || this.failing(row);
  }

  pollMentions(cx) {
    if (this.pollingMentions) return;
    this.pollingMentions = true;
    cx.spawn(async () => {
      try {
        const result = await exec("gh", ["api", "notifications?participating=true&all=false&per_page=50"], { timeout: 30000 });
        if (result.code !== 0) throw new Error(result.stderr.trim());
        const threads = JSON.parse(result.stdout)
          .filter((n) => MENTION_REASONS[n.reason] && n.subject?.type === "PullRequest");
        const mentions = [];
        let toasted = 0;
        for (const n of threads) {
          const key = `${n.id}@${n.updated_at}`;
          const known = (shared(MENTIONS_KEY) ?? []).find((m) => m.key === key);
          const mention = known ?? await this.describeMention(n, key);
          mentions.push(mention);
          if (this.mentionsLoaded && !this.mentionSeen.has(key) && toasted++ < 3) {
            notify({
              title: `${mention.who ?? "Someone"} mentioned ${MENTION_REASONS[n.reason]} in ${mention.repo} #${mention.number}`,
              body: mention.snippet || mention.title,
              level: "info",
              action: { name: "layout.select", args: VIEW },
            });
          }
        }
        this.mentionSeen = new Set([...mentions.map((m) => m.key), ...this.mentionSeen].slice(0, 300));
        localStorage.setItem("github.mentionSeen", JSON.stringify([...this.mentionSeen]));
        this.mentionsLoaded = true;
        if (JSON.stringify(mentions) !== JSON.stringify(shared(MENTIONS_KEY) ?? [])) setShared(MENTIONS_KEY, mentions);
      } catch (_e) {
        this.mentionsLoaded = true;
      }
      this.pollingMentions = false;
    });
  }

  async describeMention(n, key) {
    const prUrl = htmlUrl(n.subject.url);
    const mention = {
      key,
      thread: n.id,
      reason: n.reason,
      repo: n.repository.name,
      number: Number(n.subject.url?.split("/").pop()),
      title: n.subject.title,
      url: prUrl,
      at: n.updated_at,
      who: null,
      snippet: "",
    };
    const comment = n.subject.latest_comment_url;
    if (!comment || comment === n.subject.url) return mention;
    const result = await exec("gh", ["api", comment], { timeout: 20000 }).catch(() => null);
    if (result?.code !== 0) return mention;
    const body = JSON.parse(result.stdout);
    const snippet = oneLine(body.body);
    return {
      ...mention,
      who: body.user?.login ?? null,
      url: body.html_url ?? prUrl,
      snippet: snippet.length > 140 ? `${snippet.slice(0, 140)}...` : snippet,
    };
  }

  openMention(mention, cx) {
    openUrl(mention.url);
    exec("gh", ["api", "-X", "PATCH", `notifications/threads/${mention.thread}`]);
    setShared(MENTIONS_KEY, (shared(MENTIONS_KEY) ?? []).filter((m) => m.key !== mention.key));
    cx.notify();
  }

  mentionsBox(t) {
    const mentions = shared(MENTIONS_KEY) ?? [];
    if (!mentions.length) return null;
    return v_flex().flex_none().w_full().max_w(920).mt(10).p(12).gap(6).rounded(10)
      .bg(`${t.accent}14`).border_1().border_color(`${t.accent}66`)
      .child(h_flex().gap(6).items_center()
        .child(div().text_size(10.5).font_weight(800).text_color(t.accent).child("MENTIONS"))
        .child(div().text_size(10.5).text_color(t.dim).child(String(mentions.length)))
        .child(div().flex_1())
        .child(div().text_size(10.5).text_color(t.dim).child("Click one to open it and mark it read")))
      .children(mentions.map((m) => h_flex().id(`mention-${m.thread}`).gap(10).px(8).py(6).items_start().rounded(6).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.openMention(m, cx))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(h_flex().gap(6).items_center().text_size(12.5)
            .child(div().flex_none().font_weight(700).text_color(t.foreground).child(m.who ?? "Someone"))
            .child(div().flex_none().text_color(t.muted).child(`mentioned ${MENTION_REASONS[m.reason] ?? "you"} in`))
            .child(div().flex_none().font_weight(600).text_color(t.foreground).child(`${m.repo} #${m.number}`))
            .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(m.title)))
          .when(Boolean(m.snippet), (el) => el.child(div().truncate().text_size(11.5).text_color(t.muted).child(m.snippet))))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(`${ago(m.at)} ago`))));
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const result = await exec("gh", ["api", "graphql", "-f", `query=${QUERY}`], { timeout: 60000 });
        if (result.code !== 0) throw new Error(result.stderr.trim() || "gh api graphql failed");
        const body = JSON.parse(result.stdout);
        if (body.errors?.length && !body.data) throw new Error(body.errors[0].message);
        const me = body.data.viewer.login;
        const rows = (key) => (body.data[key]?.nodes ?? []).filter((pr) => pr?.id).map((pr) => toRow(pr, me));
        const mine = new Map([...rows("mine"), ...rows("assigned")].map((row) => [row.id, row]));
        const asked = rows("reviews");
        const askedIds = new Set(asked.map((row) => row.id));
        const again = (body.data.again?.nodes ?? []).filter((pr) => pr?.id && !askedIds.has(pr.id))
          .map((pr) => ({ pr, again: againOf(pr, me) })).filter((x) => x.again)
          .map(({ pr, again }) => ({ ...toRow(pr, me), again: again.reason, askedAt: again.since }));
        const data = {
          reviews: [...asked, ...again].sort((a, b) => a.askedAt.localeCompare(b.askedAt)),
          mine: [...mine.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
        };
        this.announce(data.reviews);
        this.data = data;
        if (props()?.linear === true && !watching()) this.loadLinear([...data.mine, ...data.reviews], cx);
        this.review.me = me;
        if (this.openRow && !watching()) {
          const fresh = [...data.mine, ...data.reviews].find((row) => row.id === this.openRow.id);
          if (fresh) {
            this.openRow = fresh;
            if (this.review.details.get(reviewKey(fresh))?.head !== fresh.head) this.review.open(fresh, cx);
          }
        }
        this.error = null;
        this.updated = new Date();
        this.publish();
      } catch (e) {
        const message = String(e?.message ?? e);
        this.error = /not found|ENOENT|No such file/i.test(message)
          ? "The GitHub CLI (gh) isn't installed. Install it with: brew install gh"
          : /auth|login|401/i.test(message) ? "gh isn't signed in. In a terminal, run: gh auth login" : message;
      }
      this.loading = false;
      cx.notify();
    });
  }

  loadLinear(rows, cx) {
    const ids = [...new Set(rows.map((row) => linearIdOf(row.branch)).filter(Boolean))];
    if (!ids.length) return;
    cx.spawn(async (cx) => {
      const issues = await linearIssues(ids).catch(() => null);
      for (const i of issues ?? []) this.linear.set(i.identifier, i);
      cx.notify();
    });
  }

  loadMerged(cx, force = false) {
    if (this.mergedLoading || (!force && this.merged && Date.now() - this.mergedAt < MERGED_STALE_MS)) return;
    this.mergedLoading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const since = new Date(Date.now() - MERGED_DAYS * 86400000).toISOString().slice(0, 10);
        const r = await exec("gh", ["api", "graphql", "-f", `query=${mergedQuery(since)}`], { timeout: 60000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || "gh api graphql failed");
        const nodes = JSON.parse(r.stdout).data?.merged?.nodes ?? [];
        const rows = nodes.filter((pr) => pr?.id).map((pr) => {
          const [owner, repo] = pr.repository.nameWithOwner.split("/");
          return { id: pr.id, owner, repo, number: pr.number, title: pr.title, url: pr.url, draft: false, createdAt: pr.createdAt, updatedAt: pr.updatedAt,
            mergedAt: pr.mergedAt, merge: pr.mergeCommit?.oid ?? null, author: pr.author?.login ?? "ghost", yours: true, bot: false, team: null, codeOwner: false,
            checks: null, additions: pr.additions, deletions: pr.deletions, files: pr.changedFiles, decision: null, waitingOn: 0, waitSince: null, openThreads: 0,
            conflicts: false, inQueue: false, autoMerge: false, branch: pr.headRefName, head: pr.headRefOid, labels: [], bots: [], merged: true };
        }).sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
        const pipelines = shared(RELEASES_KEY)?.pipelines ?? [];
        const old = new Map((this.merged ?? []).map((row) => [row.id, row.release]));
        for (const row of rows) row.release = pipelines.length ? old.get(row.id) : null;
        this.merged = rows;
        this.mergedAt = Date.now();
        cx.notify();
        if (props()?.linear === true) this.loadLinear(rows.filter((row) => !this.linear.has(linearIdOf(row.branch))), cx);
        this.mergedError = null;
        cx.notify();
        for (let i = 0; i < rows.length; i += 6) {
          await Promise.all(rows.slice(i, i + 6).map(async (row) => { row.release = await this.releaseOf(row, pipelines).catch(() => null); }));
          cx.notify();
        }
      } catch (e) {
        this.mergedError = String(e?.message ?? e);
      }
      this.mergedLoading = false;
      cx.notify();
    });
  }

  async contains(repo, merge, sha) {
    const key = `${repo}:${merge}:${sha}`;
    if (this.shipped.has(key)) return this.shipped.get(key);
    const r = await exec("gh", ["api", `repos/${repo}/compare/${merge}...${sha}`, "--jq", ".status"], { timeout: 30000 });
    const status = r.stdout.trim();
    if (r.code !== 0 || !status) return null;
    const yes = status === "ahead" || status === "identical";
    this.shipped.set(key, yes);
    return yes;
  }

  async releaseOf(row, pipelines) {
    const repo = `${row.owner}/${row.repo}`;
    const mine = pipelines.filter((p) => p.repo === repo);
    if (!row.merge || !mine.length) return null;
    let best = { stage: "main" };
    for (const p of mine) {
      const prod = p.production?.commitSha;
      if (prod && await this.contains(repo, row.merge, prod)) return { stage: "production", pipeline: p.name, version: p.production.version ?? p.production.name };
      const staged = p.cut?.sha ?? p.upcoming?.commitSha;
      if (staged && best.stage === "main" && await this.contains(repo, row.merge, staged)) best = { stage: "staging", pipeline: p.name, version: p.upcoming?.version ?? p.upcoming?.name ?? null };
    }
    return best;
  }

  mergedRow(row, t, compact) {
    const on = this.openRow?.id === row.id;
    const r = row.release;
    const [label, color] = r === undefined ? ["Checking the release...", t.dim] : !r ? [null, null]
      : r.stage === "production" ? [`In production${r.version ? `, ${r.version}` : ""}`, GREEN]
      : r.stage === "staging" ? [`In staging${r.version ? `, ships with ${r.version}` : ""}`, AMBER]
      : ["On main, not released yet", t.muted];
    return v_flex().id(`merged-${row.id}`).flex_none().w_full().px(compact ? 10 : 14).py(compact ? 7 : 10).gap(4).rounded(compact ? 7 : 8).cursor_pointer()
      .bg(on ? t.selected : t.background).border_1().border_color(on || this.cursorId === row.id ? t.accent : t.border)
      .hover((s) => s.border_color(t.accent))
      .on_click((_e, cx) => this.openReview(row, cx))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(compact ? 12.5 : 13.5).font_weight(600).text_color(t.foreground).child(row.title))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(`merged ${ago(row.mergedAt)} ago`)))
      .child(h_flex().gap(8).flex_wrap().items_center().text_size(11).text_color(t.muted)
        .child(div().flex_none().font_weight(600).child(`${row.repo} #${row.number}`))
        .when(Boolean(this.linearChip(row, t, compact)), (el) => el.child(this.linearChip(row, t, compact)))
        .when(!compact, (el) => el.child(div().flex_none().text_color(GREEN).child(`+${row.additions}`)).child(div().flex_none().text_color(RED).child(`-${row.deletions}`)))
        .when(Boolean(label), (el) => el.child(div().id(`release-${row.id}`).flex_none().px(6).rounded(4).font_weight(700).bg(`${color}26`).text_color(color)
          .tooltip(r?.pipeline ? `Release pipeline: ${r.pipeline}` : "").child(label ?? ""))));
  }

  mergedBody(t) {
    if (this.mergedError && !this.merged) {
      return v_flex().gap(4).py(14).text_size(12.5)
        .child(div().text_color(t.blocked).child("Couldn't load your merged pull requests."))
        .child(div().text_color(t.muted).child(this.mergedError));
    }
    if (!this.merged) return div().py(14).text_size(12.5).text_color(t.dim).child("Loading what you merged in the last 14 days...");
    const rows = this.tabRows("merged");
    if (!rows.length) return div().py(14).text_size(12.5).text_color(t.dim).child(this.repoFilter && this.merged.length ? `Nothing merged in ${this.repoFilter.split("/")[1]}.` : TABS[2].empty);
    const releases = Boolean(shared(RELEASES_KEY)?.pipelines?.length);
    return v_flex().pt(this.openRow ? 0 : 14).pb(20).gap(8)
      .when(!releases && !this.openRow && props()?.linear === true, (el) => el.child(div().text_size(11.5).text_color(t.dim).child("Release state shows when the Releases page has loaded its pipelines.")))
      .children(rows.map((row) => this.mergedRow(row, t, Boolean(this.openRow))));
  }

  announce(rows) {
    if (this.data && watching()) {
      for (const row of rows.filter((r) => !r.bot && !this.seen.has(r.id)).slice(0, 3)) {
        notify({
          title: `${row.again === "dismissed" ? "Your approval was dismissed" : row.again === "updated" ? "Updated since you requested changes" : "Review requested"}: ${row.repo} #${row.number}`,
          body: `${row.title}, by ${row.author}`,
          level: "info",
          action: { name: "layout.select", args: VIEW },
        });
      }
    }
    this.seen = new Set(rows.map((row) => row.id));
    localStorage.setItem("github.seen", JSON.stringify([...this.seen]));
  }

  publish() {
    const people = this.data.reviews.filter((row) => !row.bot).length;
    const value = {
      reviews: people,
      bots: this.data.reviews.length - people,
      mine: this.data.mine.length,
      ids: [...this.data.mine, ...this.data.reviews.filter((row) => !row.bot)].map((row) => row.id),
      view: VIEW,
    };
    const json = JSON.stringify(value);
    if (json === this.published) return;
    this.published = json;
    setShared(COUNTS_KEY, value);
  }

  toggle(set, key, storageKey, cx) {
    set.has(key) ? set.delete(key) : set.add(key);
    localStorage.setItem(storageKey, JSON.stringify([...set]));
    cx.notify();
  }

  fixReasons(row) {
    return { conflicts: this.conflicting(row), failing: this.failing(row) };
  }

  fixWithClaude(row, reasons) {
    const what = reasons.thread ? [this.threadTask(reasons.thread)] : [
      reasons.conflicts ? "it has merge conflicts with its base branch: merge the base branch into it and resolve them" : null,
      reasons.failing ? `its checks are failing: read the failed jobs with gh pr checks ${row.number} and gh run view --log-failed, then fix the cause` : null,
    ].filter(Boolean);
    const prompt = `Pull request ${row.owner}/${row.repo}#${row.number} (branch ${row.branch}) needs fixing: ${what.join("; and ") || "check why it can't merge"}. `
      + "Work on this branch, and validate your own change before showing it to me: "
      + "1. Confirm the problem first: a failing test, the failed job's error, or the code the comment points at. If it isn't real, stop and tell me why. "
      + "2. Fix the cause, not the symptom. "
      + "3. Run the relevant tests, lint and type checks, and confirm the problem is gone and nothing else broke. "
      + "4. Re-read your whole diff against the problem, then run /code-review on it and fix what it finds. "
      + "5. Tell me what you checked and the results, including anything you couldn't verify, and show me the change. "
      + "Don't commit or push until I say so."
      + (reasons.thread ? this.threadReply(reasons.thread) : "");
    const name = reasons.thread ? `Fix #${row.number} ${reasons.thread.path.split("/").pop()}` : `Fix #${row.number}`;
    const argv = ["claude", prompt];
    const repo = (shared(WORKTREES_KEY)?.repos ?? []).find((r) => r.slug === `${row.owner}/${row.repo}`);
    const checkout = repo?.checkouts?.find((c) => c.branch === row.branch && !c.missing);
    if (!repo) {
      notify({ title: "No local copy of this repo", body: `Fix with Claude needs ${row.owner}/${row.repo} cloned here, as one of the repos the Worktrees page lists.`, level: "error" });
      return;
    }
    if (checkout) {
      const space = spaces().find((x) => !x.machine && x.folder === checkout.path);
      if (space) {
        run("tab.new", { space: space.id, name, folder: checkout.path, argv });
        run("space.select", { id: space.id });
      } else run("space.new", { name: checkout.path.split("/").pop(), folder: checkout.path, focus: true, tab: name, argv });
      run("layout.select", TERMINALS);
      return;
    }
    exec("git", ["-C", repo.main, "fetch", "origin", `${row.branch}:${row.branch}`], { timeout: 120000 }).then(async (r) => {
      const local = await exec("git", ["-C", repo.main, "show-ref", "--verify", "--quiet", `refs/heads/${row.branch}`]);
      if (local.code !== 0) {
        notify({ title: `Couldn't fetch ${row.branch}`, body: (r.stderr || r.stdout).trim(), level: "error" });
        return;
      }
      await exec("git", ["-C", repo.main, "branch", `--set-upstream-to=origin/${row.branch}`, row.branch]);
      openOverlay({ mod: "worktree", kind: "dialog", width: 440, height: 260, props: { folder: repo.main, branch: row.branch, tab: name, argv } });
      run("layout.select", TERMINALS);
    });
  }

  threadTask(th) {
    const comments = th.comments.nodes.map((c) => `${c.author?.login ?? "ghost"} wrote:\n${c.body ?? ""}`).join("\n\n");
    const where = th.line ? `${th.path} line ${th.line}` : `${th.path} (outdated, was line ${th.originalLine ?? "unknown"})`;
    return `a review thread on ${where} raises a problem. Check whether it is right; if it is, fix it, and if it is not, tell me why. The thread:\n\n${comments}\n\n`;
  }

  threadReply(th) {
    const mutation = "mutation($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) { comment { url } } }";
    return " Then reply to the thread. With the change, also show me the reply you will post. "
      + "Once I say to commit and push and the push is done, post it; if the comment turned out wrong, post the reply once I agree with you. "
      + "The reply says what changed and the commit sha, or why nothing needed changing; brief and plain, all lowercase, no apostrophes (thats, cant), code names keep their case. "
      + `Post it with: gh api graphql -f query='${mutation}' -f id=${th.id} -f body='<reply>'. `
      + "Don't resolve the thread: the reviewer resolves it.";
  }

  copyBranch(row) {
    copyText(row.branch)
      .then((r) => notify(r.code === 0
        ? { title: "Branch copied", body: row.branch, level: "success", timeout: 3000 }
        : { title: "Couldn't copy the branch", body: r.stderr.trim(), level: "error" }));
  }

  linearChip(row, t, compact = false) {
    const issue = this.linear.get(linearIdOf(row.branch));
    if (!issue) return null;
    const color = issue.state?.color ?? t.muted;
    return h_flex().id(`linear-${row.id}`).flex_none().gap(4).items_center().px(compact ? 0 : 6).rounded(4).cursor_pointer()
      .when(!compact, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .tooltip(`${issue.identifier}: ${issue.title} (${issue.state?.name ?? ""}). Click to open it in Linear.`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); openUrl(issue.url); })
      .child(div().size(7).rounded_full().bg(color))
      .child(div().text_size(10.5).font_weight(700).text_color(t.foreground).child(issue.identifier))
      .when(!compact, (el) => el.child(div().text_size(10.5).text_color(t.muted).child(issue.state?.name ?? "")));
  }

  badge(text, color, t) {
    return div().flex_none().px(6).rounded(4).text_size(10.5).font_weight(700)
      .bg(color ? `${color}26` : t.raised).text_color(color ?? t.muted).child(text);
  }

  checksLabel(row, t) {
    const { passed, running, failed, skipped, total } = row.checks;
    if (!total) {
      return div().id(`checks-${row.id}`).flex_none().text_color(t.dim).tooltip("Every check was skipped").child(`${skipped} skipped`);
    }
    const color = failed ? RED : running ? AMBER : GREEN;
    const parts = [`${passed} passed`];
    if (failed) parts.push(`${failed} failed or cancelled`);
    if (running) parts.push(`${running} running`);
    if (skipped) parts.push(`${skipped} skipped`);
    return div().id(`checks-${row.id}`).flex_none().font_weight(700).text_color(color).tooltip(parts.join(", "))
      .child(`${passed}/${total} checks`);
  }

  botBadges(row, t) {
    return (row.bots ?? []).filter((b) => b.state === "failed").map((b) => [`${b.name}: ${b.title || "failed"}`, RED, b.url]).map(([text, color, url], i) => div().id(`bot-${row.id}-${i}`).flex_none().px(6).rounded(4).text_size(10.5).font_weight(700)
      .bg(`${color}26`).text_color(color)
      .when(Boolean(url), (el) => el.cursor_pointer().hover((s) => s.bg(`${color}40`)).tooltip("Open the check on GitHub")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); openUrl(url); }))
      .child(text));
  }

  statusBadges(row, kind, t) {
    const badges = [...this.botBadges(row, t)];
    if (kind === "reviews" && row.again) badges.push(this.badge(row.again === "dismissed" ? "Your approval was dismissed" : "Updated since you requested changes", AMBER, t));
    if (kind === "reviews") {
      if (row.codeOwner) badges.push(this.badge("Code owner", t.accent, t));
      if (row.team) badges.push(this.badge(`via ${row.team}`, null, t));
      if (row.decision === "APPROVED") badges.push(this.badge("Approved by others", GREEN, t));
      if (row.decision === "CHANGES_REQUESTED") badges.push(this.badge("Changes requested", RED, t));
    } else {
      if (!row.yours) badges.push(this.badge("Assigned to you", t.accent, t));
      if (row.decision === "APPROVED") badges.push(this.badge("Approved", GREEN, t));
      if (row.decision === "CHANGES_REQUESTED") badges.push(this.badge("Changes requested", RED, t));
      if (row.decision === "REVIEW_REQUIRED" || (!row.decision && row.waitingOn)) {
        const since = row.waitingOn && row.waitSince ? `, oldest asked ${ago(row.waitSince)} ago` : "";
        badges.push(this.badge(row.waitingOn ? `Waiting on ${row.waitingOn} reviewer${row.waitingOn === 1 ? "" : "s"}${since}` : "Needs a reviewer",
          row.waitSince && ageColor(row.waitSince) === RED ? RED : AMBER, t));
      }
      if (row.openThreads) badges.push(this.badge(`${row.openThreads} open thread${row.openThreads === 1 ? "" : "s"}`, AMBER, t));
      if (this.conflicting(row)) badges.push(this.badge("Merge conflicts", RED, t));
      if (row.inQueue) badges.push(this.badge("In merge queue", t.accent, t));
      else if (row.autoMerge) badges.push(this.badge("Auto-merge on", t.accent, t));
    }
    return badges;
  }

  row(row, kind, t) {
    const dot = row.checks ? (row.checks.failed ? RED : row.checks.running ? AMBER : row.checks.total ? GREEN : t.dim) : t.dim;
    const fresh = (shared(FRESH_KEY) ?? []).includes(row.id);
    const when = kind === "reviews" ? `waiting ${ago(row.askedAt)}` : `updated ${ago(row.updatedAt)} ago`;
    const whenColor = kind === "reviews" ? ageColor(row.askedAt) : null;
    return h_flex().id(`pr-${kind}-${row.id}`).flex_none().w_full().pl(8).pr(14).py(10).gap(10).items_start().rounded(8).cursor_pointer()
      .tooltip(row.draft ? "Draft" : "Ready for review")
      .when(!row.draft, (el) => el.bg(t.background).border_1().border_color(t.border))
      .when(row.draft, (el) => el.border_1().border_dashed().border_color(t.muted).opacity(0.6))
      .when(kind === "mine" && this.needsFix(row), (el) => el.bg(`${RED}12`).border_color(`${RED}99`))
      .when(fresh, (el) => el.bg(`${GREEN}14`).border_color(`${GREEN}99`))
      .when(this.cursorId === row.id, (el) => el.border_color(t.accent))
      .child(div().w(3).flex_none().self_stretch().rounded(2).bg(row.draft ? "#00000000" : GREEN))
      .hover((s) => s.border_color(t.accent))
      .tooltip("Open the review: guide, diff, comments and approve")
      .on_click((_e, cx) => this.openReview(row, cx))
      .child(div().mt(5).size(9).flex_none().rounded(5).bg(dot))
      .child(v_flex().flex_1().min_w(0).gap(4)
        .child(h_flex().gap(8).items_center()
          .when(fresh, (el) => el.child(div().flex_none().px(6).rounded(4).bg(GREEN).text_color("#0d1117")
            .text_size(10.5).font_weight(800).child("NEW")))
          .child(div().flex_1().min_w(0).truncate().text_size(13.5).font_weight(600)
            .text_color(row.draft ? t.muted : t.foreground).child(row.title))
          .child(div().id(`when-${kind}-${row.id}`).flex_none().text_size(11).font_weight(whenColor ? 700 : 400).text_color(whenColor ?? t.dim)
            .when(Boolean(whenColor), (el) => el.tooltip(whenColor === RED ? "Waiting more than two days" : "Waiting more than a day"))
            .child(when)))
        .child(h_flex().gap(8).flex_wrap().items_center().text_size(11).text_color(t.muted)
          .child(div().flex_none().font_weight(600).child(`#${row.number}`))
          .when(Boolean(this.linearChip(row, t)), (el) => el.child(this.linearChip(row, t)))
          .when(!row.yours, (el) => el.child(div().flex_none().child(`by ${row.author}`)))
          .child(div().flex_none().text_color(t.dim).child(`opened ${ago(row.createdAt)} ago`))
          .child(h_flex().flex_none().gap(4)
            .child(div().text_color(GREEN).child(`+${row.additions}`))
            .child(div().text_color(RED).child(`-${row.deletions}`))
            .child(div().text_color(t.dim).child(`${row.files} file${row.files === 1 ? "" : "s"}`)))
          .when(Boolean(row.checks), (el) => el.child(this.checksLabel(row, t)))
          .children(this.statusBadges(row, kind, t))
          .children(row.labels.map((label) => this.badge(label.name, `#${label.color}`, t)))))
      .when(kind === "mine" && Boolean(this.checksFor(row)), (el) => {
        const ci = this.checksFor(row);
        const shown = this.checksShown(ci);
        const summary = this.checks.summary(ci);
        return el.child(h_flex().id(`checks-toggle-${row.id}`).flex_none().mt(1).px(7).py(2).gap(5).items_center().rounded(5).text_size(11)
          .font_weight(600).text_color(summary.color)
          .hover((s) => s.bg(t.hover))
          .tooltip(shown ? "Hide the checks" : "Show the checks: workflows, failed job logs, re-runs and the merge queue")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.checksOpen.set(ci.id, !shown); cx.notify(); })
          .child(summary.text)
          .child(svg(`mods/workspace-chrome/chevron-${shown ? "down" : "right"}.svg`).size(10).text_color(t.dim)));
      })
      .when(kind === "mine" && row.yours && this.needsFix(row), (el) => el.child(div().id(`fix-${row.id}`).flex_none().mt(1).px(7).py(2).rounded(5).text_size(11)
        .font_weight(700).text_color(t.accent).hover((s) => s.bg(t.hover))
        .tooltip("Open this branch's worktree with a new Claude session told what to fix")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.fixWithClaude(row, this.fixReasons(row)); })
        .child("Fix with Claude")))
      .child(div().id(`branch-${kind}-${row.id}`).flex_none().mt(1).px(7).py(2).rounded(5).text_size(11).text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.copyBranch(row); })
        .child("Copy branch"));
  }

  visibleRows() {
    if (this.tab === "merged") return this.tabRows("merged").map((row) => ({ row, kind: "merged" }));
    if (!this.data) return [];
    const kind = this.tab === "reviews" ? "reviews" : "mine";
    const out = [];
    for (const { repos } of this.groups(this.tabRows(kind))) {
      for (const [name, list] of repos) {
        const key = `${kind}:${name}`;
        if (this.foldedRepos.has(key)) continue;
        const people = kind === "reviews" ? list.filter((row) => !row.bot) : list;
        const bots = kind === "reviews" && this.openBots.has(key) ? list.filter((row) => row.bot) : [];
        for (const row of [...people, ...bots]) out.push({ row, kind });
      }
    }
    return out;
  }

  onKey(e, cx) {
    if (!this.handle.is_focused() || this.review.asking || this.review.mergeAsk || this.checks.confirm) return;
    if (e.key === "escape") {
      if (this.openRow) { this.openRow = null; cx.stop_propagation(); cx.notify(); }
      return;
    }
    const rows = this.visibleRows();
    if (!rows.length) return;
    const at = rows.findIndex((x) => x.row.id === this.cursorId);
    if (e.key === "down" || e.key === "up") {
      cx.stop_propagation();
      const next = rows[e.key === "down" ? Math.min(rows.length - 1, at + 1) : Math.max(0, at === -1 ? 0 : at - 1)];
      this.cursorId = next.row.id;
      if (this.openRow && this.openRow.id !== next.row.id) {
        this.openRow = next.row;
        this.review.open(next.row, cx);
      }
      cx.notify();
      return;
    }
    if (e.key === "enter" && at !== -1) {
      cx.stop_propagation();
      this.openReview(rows[at].row, cx);
    }
  }

  openReview(row, cx) {
    this.cursorId = row.id;
    this.handle.focus();
    if (this.openRow?.id === row.id) {
      this.openRow = null;
      cx.notify();
      return;
    }
    this.openRow = row;
    this.review.open(row, cx);
    cx.notify();
  }

  compactRow(row, kind, t) {
    const on = this.openRow?.id === row.id;
    const fix = kind === "mine" && this.needsFix(row);
    const fresh = (shared(FRESH_KEY) ?? []).includes(row.id);
    const dot = row.checks ? (row.checks.failed ? RED : row.checks.running ? AMBER : row.checks.total ? GREEN : t.dim) : t.dim;
    return v_flex().id(`prc-${kind}-${row.id}`).flex_none().w_full().px(10).py(7).gap(3).rounded(7).cursor_pointer()
      .bg(on ? t.selected : t.background).border_1().border_color(on || this.cursorId === row.id ? t.accent : fix ? `${RED}99` : fresh ? `${GREEN}99` : t.border)
      .when(row.draft, (el) => el.opacity(0.6))
      .hover((s) => s.border_color(t.accent))
      .on_click((_e, cx) => this.openReview(row, cx))
      .child(h_flex().gap(7).items_center()
        .child(div().flex_none().size(8).rounded_full().bg(dot))
        .when(fresh, (el) => el.child(div().flex_none().px(5).rounded(4).bg(GREEN).text_color("#0d1117").text_size(10).font_weight(800).child("NEW")))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_weight(on ? 700 : 600).text_color(t.foreground).child(row.title)))
      .child(h_flex().gap(7).items_center().text_size(11).text_color(t.dim)
        .child(div().flex_none().font_weight(600).child(`#${row.number}`))
        .when(Boolean(this.linearChip(row, t, true)), (el) => el.child(this.linearChip(row, t, true)))
        .when(!row.yours, (el) => el.child(div().flex_none().max_w(110).truncate().child(row.author)))
        .child(div().flex_none().text_color(GREEN).child(`+${row.additions}`))
        .child(div().flex_none().text_color(RED).child(`-${row.deletions}`))
        .when(Boolean(row.checks), (el) => el.child(this.checksLabel(row, t)))
        .when(Boolean(row.again), (el) => el.child(div().flex_none().text_color(AMBER).child(row.again === "dismissed" ? "Approval dismissed" : "Updated")))
        .when(this.conflicting(row), (el) => el.child(div().flex_none().text_color(RED).child("Conflicts")))
        .when(fix && this.failing(row), (el) => el.child(div().flex_none().text_color(RED).child("Checks failing")))
        .when(this.review.hasGuide(row), (el) => el.child(div().flex_none().px(5).rounded(4).bg("#a371f726").text_color("#a371f7").font_weight(700).child("Guide")))
        .child(div().flex_1())
        .child(div().flex_none().font_weight(kind === "reviews" && ageColor(row.askedAt) ? 700 : 400)
          .text_color((kind === "reviews" && ageColor(row.askedAt)) || t.dim).child(kind === "reviews" ? `waiting ${ago(row.askedAt)}` : `${ago(row.updatedAt)} ago`)));
  }

  prBlock(row, kind, t) {
    if (this.openRow) return this.compactRow(row, kind, t);
    const ci = kind === "mine" ? this.checksFor(row) : null;
    if (!ci || !this.checksShown(ci)) return this.row(row, kind, t);
    return v_flex().flex_none().w_full().gap(6)
      .child(this.row(row, kind, t))
      .child(div().flex_none().w_full().pl(13).child(this.checks.details(ci, Date.now(), t)));
  }

  repoGroup(name, rows, kind, t, first = false) {
    const splitBots = kind === "reviews";
    const people = splitBots ? rows.filter((row) => !row.bot) : rows;
    const bots = splitBots ? rows.filter((row) => row.bot) : [];
    const key = `${kind}:${name}`;
    const folded = this.foldedRepos.has(key);
    const botsOpen = this.openBots.has(key);
    const owned = rows.filter((row) => row.codeOwner).length;
    return v_flex().flex_none().mt(first ? 0 : 14).p(12).gap(8).rounded(10).bg(t.chrome).border_1().border_color(t.border)
      .child(h_flex().id(`repo-${key}`).gap(8).items_center().cursor_pointer()
        .on_click((_e, cx) => this.toggle(this.foldedRepos, key, "github.foldedRepos", cx))
        .child(svg(PR_ICON).size(13).text_color(t.accent))
        .child(div().text_size(13.5).font_weight(800).text_color(t.foreground).child(name.split("/")[1]))
        .child(div().text_size(11).text_color(t.dim).child(name.split("/")[0]))
        .child(div().flex_1())
        .when(kind === "reviews" && owned > 0, (el) => el.child(this.badge(`Code owner on ${owned}`, t.accent, t)))
        .child(h_flex().gap(4).items_center().text_size(11.5).font_weight(700)
          .text_color(people.length ? t.foreground : t.dim).tooltip(splitBots ? "PRs from people" : "Pull requests")
          .child(svg(PR_ICON).size(11)).child(String(people.length)))
        .when(splitBots, (el) => el.child(h_flex().gap(4).items_center().text_size(11.5).font_weight(700)
          .text_color(bots.length ? t.muted : t.dim).tooltip("Bot PRs")
          .child(svg(BOT_ICON).size(11)).child(String(bots.length))))
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).text_color(t.dim)))
      .when(!folded, (el) => el
        .children(people.map((row) => this.prBlock(row, kind, t)))
        .when(splitBots && !people.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("No people waiting here, only bots.")))
        .when(bots.length > 0, (el) => el
          .child(h_flex().id(`bots-${key}`).mt(2).gap(6).items_center().cursor_pointer().text_size(11).text_color(t.dim)
            .hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => this.toggle(this.openBots, key, "github.openBots", cx))
            .child(svg(`mods/workspace-chrome/chevron-${botsOpen ? "down" : "right"}.svg`).size(10))
            .child(svg(BOT_ICON).size(11))
            .child(div().font_weight(700).child(`${bots.length} bot PR${bots.length === 1 ? "" : "s"}`)))
          .when(botsOpen, (el) => el.children(bots.map((row) => (this.openRow ? this.compactRow(row, kind, t) : this.row(row, kind, t)))))));
  }

  tabCount(key) {
    if (key === "merged") return this.merged ? String(this.merged.length) : "";
    if (!this.data) return "";
    if (key !== "reviews") return String(this.data[key].length);
    const people = this.data.reviews.filter((row) => !row.bot).length;
    return String(people);
  }

  tabs(t) {
    return h_flex().p(3).gap(3).items_center().rounded(9).bg(t.chrome).border_1().border_color(t.border)
      .children(TABS.map((tab) => {
        const on = this.tab === tab.key;
        return h_flex().id(`tab-${tab.key}`).h(28).px(12).gap(6).items_center().rounded(7).cursor_pointer()
          .text_size(12).font_weight(on ? 700 : 500)
          .bg(on ? t.accent : "#00000000").text_color(on ? t.accent_foreground : t.muted)
          .when(!on, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
          .on_click((_e, cx) => {
            this.handle.focus();
            this.tab = tab.key;
            localStorage.setItem("github.tab", tab.key);
            if (tab.key === "merged") this.loadMerged(cx);
            cx.notify();
          })
          .child(svg(tab.icon).size(12))
          .child(tab.label)
          .child(div().font_weight(800).child(this.tabCount(tab.key)));
      }));
  }

  body(t) {
    if (this.error && !this.data) {
      return v_flex().gap(4).py(14).text_size(12.5)
        .child(div().text_color(t.blocked).child("Couldn't load your pull requests."))
        .child(div().text_color(t.muted).child(this.error));
    }
    if (this.tab === "merged") return this.mergedBody(t);
    if (!this.data) return div().py(14).text_size(12.5).text_color(t.dim).child("Loading your pull requests...");
    const tab = TABS.find((x) => x.key === this.tab) ?? TABS[0];
    const rows = this.tabRows(tab.key);
    if (!rows.length) {
      const why = this.failingOnly && tab.key === "mine" ? "None of your PRs has merge conflicts or failing checks."
        : this.repoFilter && this.data[tab.key].length ? `Nothing here in ${this.repoFilter.split("/")[1]}.` : tab.empty;
      return div().py(14).text_size(12.5).text_color(t.dim).child(why);
    }
    if (this.openRow) {
      const repos = this.groups(rows).flatMap((g) => g.repos);
      return v_flex().pb(20).children(repos.map(([name, list], i) => this.repoGroup(name, list, tab.key, t, i === 0)));
    }
    return v_flex().pb(20).children(this.groups(rows).map(({ owner, repos: ordered, count }) => {
      return v_flex().flex_none()
        .child(h_flex().mt(18).gap(6).items_center()
          .child(div().text_size(10.5).font_weight(800).text_color(t.dim).child(owner.toUpperCase()))
          .child(div().text_size(10.5).text_color(t.dim).child(String(count))))
        .children(ordered.map(([name, list]) => this.repoGroup(name, list, tab.key, t)));
    }));
  }

  tabRows(key) {
    let rows = key === "merged" ? this.merged ?? [] : this.data?.[key] ?? [];
    if (this.failingOnly && key === "mine") rows = rows.filter((row) => this.needsFix(row));
    if (this.repoFilter) rows = rows.filter((row) => `${row.owner}/${row.repo}` === this.repoFilter);
    return rows;
  }

  groups(rows) {
    const people = (list) => list.filter((row) => !row.bot).length;
    return this.owners().filter((owner) => rows.some((row) => row.owner === owner)).map((owner) => {
      const repos = new Map();
      for (const row of rows.filter((r) => r.owner === owner)) {
        const name = `${row.owner}/${row.repo}`;
        if (!repos.has(name)) repos.set(name, []);
        repos.get(name).push(row);
      }
      const ordered = [...repos.entries()].sort(([a, ra], [b, rb]) => (people(rb) > 0) - (people(ra) > 0) || a.localeCompare(b));
      return { owner, repos: ordered, count: rows.filter((row) => row.owner === owner).length };
    });
  }

  repoNames() {
    const names = new Set();
    for (const list of [this.data?.mine ?? [], this.data?.reviews ?? [], this.merged ?? []]) for (const row of list) names.add(`${row.owner}/${row.repo}`);
    return [...names].sort((a, b) => a.split("/")[1].localeCompare(b.split("/")[1]));
  }

  repoButtons(t) {
    const names = this.repoNames();
    if (names.length < 2 && !this.repoFilter) return null;
    const pick = (name) => (cx) => {
      this.repoFilter = name;
      if (name) localStorage.setItem("github.repoFilter", name);
      else localStorage.removeItem("github.repoFilter");
      cx.notify();
    };
    const chip = (id, label, on, onClick, tip) => div().id(id).flex_none().h(28).px(10).flex().items_center().rounded(7).cursor_pointer()
      .text_size(12).font_weight(on ? 700 : 500).bg(on ? `${t.accent}33` : "#00000000").text_color(on ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click((_e, cx) => onClick(cx)).child(label);
    return h_flex().flex_none().p(3).gap(2).items_center().rounded(9).bg(t.chrome).border_1().border_color(t.border)
      .child(chip("repo-all", "All repos", !this.repoFilter, pick(null), "Show PRs from every repository"))
      .children(names.map((name) => chip(`repo-only-${name}`, name.split("/")[1], this.repoFilter === name, pick(name), `Show only ${name}`)));
  }

  owners() {
    const seen = new Set();
    for (const list of Object.values(this.data ?? {})) for (const row of list) seen.add(row.owner);
    const rank = (owner) => {
      const i = this.ownerOrder.indexOf(owner);
      return i === -1 ? Infinity : i;
    };
    return [...seen].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  }

  moveOwner(owner, step, cx) {
    const list = this.owners();
    const from = list.indexOf(owner);
    const to = from + step;
    if (from === -1 || to < 0 || to >= list.length) return;
    [list[from], list[to]] = [list[to], list[from]];
    this.ownerOrder = list;
    localStorage.setItem("github.ownerOrder", JSON.stringify(list));
    cx.notify();
  }

  failingButton(t) {
    const on = this.failingOnly;
    const count = (this.data?.mine ?? []).filter((row) => this.needsFix(row)).length;
    const color = count ? RED : t.dim;
    return h_flex().id("github-failing").flex_none().h(34).px(12).gap(6).items_center().rounded(8).cursor_pointer()
      .bg(on ? `${RED}26` : t.raised).border_1().border_color(on ? RED : t.border)
      .text_size(12).font_weight(700).text_color(t.foreground)
      .hover((s) => s.bg(t.hover))
      .tooltip("Show only your PRs with merge conflicts or failing checks (drafts left out)")
      .on_click((_e, cx) => {
        this.failingOnly = !on;
        if (this.failingOnly) { this.tab = "mine"; localStorage.setItem("github.tab", "mine"); }
        cx.notify();
      })
      .child(div().size(8).rounded_full().bg(color))
      .child("Needs fixing")
      .child(div().font_weight(800).text_color(color).child(String(count)));
  }

  orderButton(t) {
    const on = this.ordering;
    return h_flex().id("github-order").flex_none().h(34).px(12).gap(6).items_center().rounded(8).cursor_pointer()
      .bg(on ? `${t.accent}33` : t.raised).border_1().border_color(on ? t.accent : t.border)
      .text_size(12).font_weight(700).text_color(t.foreground)
      .hover((s) => s.bg(t.hover))
      .tooltip("Choose which accounts' PRs show first on this machine")
      .on_click((_e, cx) => { this.ordering = !on; cx.notify(); })
      .child(svg("mods/workspace-chrome/settings.svg").size(12))
      .child("Order")
      .child(svg(on ? "mods/github-prs/chevron-up.svg" : "mods/workspace-chrome/chevron-down.svg").size(11));
  }

  orderPanel(t) {
    const owners = this.owners();
    const arrow = (id, icon, enabled, onClick) => div().id(id).p(4).rounded(4).flex_none()
      .text_color(enabled ? t.foreground : t.dim)
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)))
      .child(svg(icon).size(12));
    return v_flex().flex_none().w(360).mt(8).p(10).gap(4).rounded(10).bg(t.chrome).border_1().border_color(t.border)
      .child(div().text_size(11.5).text_color(t.muted).child("Show first, top to bottom. Saved on this machine only."))
      .when(!owners.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("No pull requests loaded yet.")))
      .children(owners.map((owner, i) => h_flex().h(30).px(8).gap(8).items_center().rounded(6).bg(t.background)
        .child(div().w(16).text_size(11).font_weight(800).text_color(t.dim).child(String(i + 1)))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_weight(600).text_color(t.foreground).child(owner))
        .child(arrow(`owner-up-${owner}`, "mods/github-prs/chevron-up.svg", i > 0, (cx) => this.moveOwner(owner, -1, cx)))
        .child(arrow(`owner-down-${owner}`, "mods/workspace-chrome/chevron-down.svg", i < owners.length - 1, (cx) => this.moveOwner(owner, 1, cx)))));
  }

  render() {
    if (watching()) return div();
    const t = theme();
    const status = this.loading ? "Refreshing..." : this.updated ? `${this.error ? "Refresh failed, last" : "Updated"} ${clock(this.updated)}` : "";
    this.ciById = new Map((shared(CHECKS_KEY)?.prs ?? []).map((pr) => [pr.id, pr]));
    return v_flex().id("github").relative().size_full().min_h(0).bg(t.background).text_size(13)
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.onKey(e, cx))
      .child(h_flex().h(52).flex_none().px(20).gap(8).items_center().text_size(12).text_color(t.dim)
        .child(svg(PR_ICON).size(14).text_color(t.accent))
        .child(div().text_size(15).font_weight(700).text_color(t.foreground).child("Pull requests"))
        .child(div().w(10))
        .child(this.tabs(t)).child(this.failingButton(t))
        .when(Boolean(this.repoButtons(t)), (el) => el.child(this.repoButtons(t)))
        .child(this.orderButton(t))
        .child(div().flex_1())
        .child(div().child(status))
        .child(div().id("github-refresh").px(8).py(3).rounded(5).cursor_pointer().bg(t.raised).text_color(t.foreground)
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.refresh(cx); this.refreshChecks(cx); if (this.tab === "merged") this.loadMerged(cx, true); })
          .child("Refresh")))
      .when(Boolean(this.mentionsBox(t)), (el) => el.child(h_flex().flex_none().w_full().px(20).justify_center().child(this.mentionsBox(t))))
      .when(this.ordering, (el) => el.child(h_flex().flex_none().w_full().px(20).justify_center().child(this.orderPanel(t))))
      .when(!this.openRow, (el) => el.child(v_flex().id("github-list").flex_1().min_h(0).mt(4).overflow_y_scrollbar()
        .child(h_flex().w_full().px(20).justify_center().child(v_flex().w_full().max_w(920).child(this.body(t))))))
      .when(Boolean(this.openRow), (el) => {
        const row = this.openRow;
        const ci = this.checksFor(row);
        const checks = row.yours || this.data?.mine.some((r) => r.id === row.id) ? ci : null;
        const hidden = this.listHidden;
        return el.child(h_flex().flex_1().min_h(0).mt(8).px(20).pb(14).gap(6).items_start()
          .when(!hidden, (row) => row.child(v_flex().id("github-list").w(440).flex_none().h_full().min_h(0).overflow_y_scrollbar().child(this.body(t))))
          .child(v_flex().id("github-list-toggle").flex_none().w(22).h_full().pt(12).gap(8).items_center().rounded(6).cursor_pointer()
            .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip(hidden ? "Show the pull request list" : "Hide the pull request list")
            .on_click((_e, cx) => {
              this.listHidden = !hidden;
              localStorage.setItem("github.listHidden", this.listHidden ? "1" : "0");
              cx.notify();
            })
            .child(svg("mods/workspace-chrome/panel-left.svg").size(13))
            .child(svg(`mods/workspace-chrome/chevron-${hidden ? "right" : "left"}.svg`).size(12)))
          .child(this.review.panel(row, t, (cx) => { this.openRow = null; cx.notify(); }, props()?.linear === true,
            checks ? { label: this.checks.summary(checks).text, draw: () => this.checks.details(checks, Date.now(), t) } : null,
            [...(this.data?.mine ?? []), ...(this.data?.reviews ?? [])].some((r) => r.id === row.id))));
      })
      .when(Boolean(this.checks.confirm), (el) => el.child(this.checks.confirmDialog(t)))
      .when(Boolean(this.review.asking), (el) => el.child(this.review.askDialog(t)))
      .when(Boolean(this.review.mergeAsk), (el) => el.child(this.review.mergeDialog(t)));
  }
}
