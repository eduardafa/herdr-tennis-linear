import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, exec, notify, setShared, shared, checking, props } from "herdr";
import {
  ChecksPanel, fetchChecks, checkCounts as checksTally, DATA_KEY as CHECKS_KEY, COUNTS_KEY as CHECK_COUNTS_KEY, REFRESH_KEY as CHECKS_REFRESH_KEY,
  WATCHER_KEY as CHECKS_WATCHER_KEY, PROBLEMS_KEY, problemsOf, IDLE_MS, BUSY_MS, POLL_MS, STARTUP_MS, WATCHER_STALE_MS, TICK_MS,
} from "./checks.js";
import { ReviewPanel, reviewKey } from "./review.js";

const REFRESH_MS = 180000;
const MENTIONS_MS = 60000;
const MENTIONS_KEY = "github.mentions";
const MENTION_REASONS = { mention: "you", team_mention: "your team" };
const COUNTS_KEY = "github.counts";
const FRESH_KEY = "github.fresh";
const VIEW = { stack: "tennis-views", child: "tennis-github" };
const PR_ICON = "mods/workspace-chrome/git-compare.svg";
const BRANCH_ICON = "mods/workspace-chrome/git-branch.svg";
const BOT_ICON = "icons/agent.svg";
const GREEN = "#3fb950";
const RED = "#f85149";
const AMBER = "#d29922";
const TABS = [
  { key: "mine", label: "My PRs", icon: BRANCH_ICON, empty: "You have no open pull requests, and none are assigned to you." },
  { key: "reviews", label: "Review requests", icon: PR_ICON, empty: "Nobody is waiting on your review." },
];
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
const search = (alias, query, first = 100, extra = "") => `${alias}: search(query: "${query} is:pr is:open archived:false", type: ISSUE, first: ${first}) { nodes { ${FIELDS} ${extra} } }`;
const QUERY = `query {
  viewer { login }
  ${search("reviews", "review-requested:@me")}
  ${search("mine", "author:@me")}
  ${search("assigned", "assignee:@me")}
  ${search("again", "reviewed-by:@me -author:@me -is:draft", 40, AGAIN_FIELDS)}
}`;
const PASSED = ["SUCCESS", "NEUTRAL", "COMPLETED"];
const RUNNING = ["PENDING", "QUEUED", "IN_PROGRESS", "WAITING", "EXPECTED"];

const pad = (n) => String(n).padStart(2, "0");
const clock = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;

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
    openThreads: pr.reviewThreads.nodes.filter((thread) => !thread.isResolved).length,
    conflicts: pr.mergeable === "CONFLICTING",
    inQueue: pr.isInMergeQueue,
    autoMerge: Boolean(pr.autoMergeRequest),
    branch: pr.headRefName,
    head: pr.headRefOid,
    labels: pr.labels.nodes,
  };
}

const watching = () => props()?.role === "watch";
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
    this.review.requestRefresh = (cx) => { this.refresh(cx); this.refreshChecks(cx); };
    this.openRow = null;
    this.checks.requestRefresh = (cx) => this.refreshChecks(cx);
    this.checksOpen = new Map();
    this.failingOnly = false;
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
    return !row.draft && (this.conflicting(row) || this.failing(row));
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
    exec("open", [mention.url]);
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

  copyBranch(row) {
    exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", row.branch])
      .then((r) => notify(r.code === 0
        ? { title: "Branch copied", body: row.branch, level: "success", timeout: 3000 }
        : { title: "Couldn't copy the branch", body: r.stderr.trim(), level: "error" }));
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

  statusBadges(row, kind, t) {
    const badges = [];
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
        badges.push(this.badge(row.waitingOn ? `Waiting on ${row.waitingOn} reviewer${row.waitingOn === 1 ? "" : "s"}` : "Needs a reviewer", AMBER, t));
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
    return h_flex().id(`pr-${kind}-${row.id}`).flex_none().w_full().pl(8).pr(14).py(10).gap(10).items_start().rounded(8).cursor_pointer()
      .tooltip(row.draft ? "Draft" : "Ready for review")
      .when(!row.draft, (el) => el.bg(t.background).border_1().border_color(t.border))
      .when(row.draft, (el) => el.border_1().border_dashed().border_color(t.muted).opacity(0.6))
      .when(kind === "mine" && this.needsFix(row), (el) => el.bg(`${RED}12`).border_color(`${RED}99`))
      .when(fresh, (el) => el.bg(`${GREEN}14`).border_color(`${GREEN}99`))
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
          .child(div().flex_none().text_size(11).text_color(t.dim).child(when)))
        .child(h_flex().gap(8).flex_wrap().items_center().text_size(11).text_color(t.muted)
          .child(div().flex_none().font_weight(600).child(`#${row.number}`))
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
      .child(div().id(`branch-${kind}-${row.id}`).flex_none().mt(1).px(7).py(2).rounded(5).text_size(11).text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.copyBranch(row); })
        .child("Copy branch"));
  }

  openReview(row, cx) {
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
      .bg(on ? t.selected : t.background).border_1().border_color(on ? t.accent : fix ? `${RED}99` : fresh ? `${GREEN}99` : t.border)
      .when(row.draft, (el) => el.opacity(0.6))
      .hover((s) => s.border_color(t.accent))
      .on_click((_e, cx) => this.openReview(row, cx))
      .child(h_flex().gap(7).items_center()
        .child(div().flex_none().size(8).rounded_full().bg(dot))
        .when(fresh, (el) => el.child(div().flex_none().px(5).rounded(4).bg(GREEN).text_color("#0d1117").text_size(10).font_weight(800).child("NEW")))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_weight(on ? 700 : 600).text_color(t.foreground).child(row.title)))
      .child(h_flex().gap(7).items_center().text_size(11).text_color(t.dim)
        .child(div().flex_none().font_weight(600).child(`#${row.number}`))
        .when(!row.yours, (el) => el.child(div().flex_none().max_w(110).truncate().child(row.author)))
        .child(div().flex_none().text_color(GREEN).child(`+${row.additions}`))
        .child(div().flex_none().text_color(RED).child(`-${row.deletions}`))
        .when(Boolean(row.checks), (el) => el.child(this.checksLabel(row, t)))
        .when(Boolean(row.again), (el) => el.child(div().flex_none().text_color(AMBER).child(row.again === "dismissed" ? "Approval dismissed" : "Updated")))
        .when(this.conflicting(row), (el) => el.child(div().flex_none().text_color(RED).child("Conflicts")))
        .when(fix && this.failing(row), (el) => el.child(div().flex_none().text_color(RED).child("Checks failing")))
        .when(this.review.hasGuide(row), (el) => el.child(div().flex_none().px(5).rounded(4).bg("#a371f726").text_color("#a371f7").font_weight(700).child("Guide")))
        .child(div().flex_1())
        .child(div().flex_none().child(kind === "reviews" ? `waiting ${ago(row.askedAt)}` : `${ago(row.updatedAt)} ago`)));
  }

  prBlock(row, kind, t) {
    if (this.openRow) return this.compactRow(row, kind, t);
    const ci = kind === "mine" ? this.checksFor(row) : null;
    if (!ci || !this.checksShown(ci)) return this.row(row, kind, t);
    return v_flex().flex_none().w_full().gap(6)
      .child(this.row(row, kind, t))
      .child(div().flex_none().w_full().pl(13).child(this.checks.details(ci, Date.now(), t)));
  }

  repoGroup(name, rows, kind, t) {
    const splitBots = kind === "reviews";
    const people = splitBots ? rows.filter((row) => !row.bot) : rows;
    const bots = splitBots ? rows.filter((row) => row.bot) : [];
    const key = `${kind}:${name}`;
    const folded = this.foldedRepos.has(key);
    const botsOpen = this.openBots.has(key);
    const owned = rows.filter((row) => row.codeOwner).length;
    return v_flex().flex_none().mt(14).p(12).gap(8).rounded(10).bg(t.chrome).border_1().border_color(t.border)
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
            this.tab = tab.key;
            localStorage.setItem("github.tab", tab.key);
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
    if (!this.data) return div().py(14).text_size(12.5).text_color(t.dim).child("Loading your pull requests...");
    const tab = TABS.find((x) => x.key === this.tab) ?? TABS[0];
    const rows = this.failingOnly && tab.key === "mine" ? this.data.mine.filter((row) => this.needsFix(row)) : this.data[tab.key];
    if (!rows.length) return div().py(14).text_size(12.5).text_color(t.dim).child(this.failingOnly && tab.key === "mine" ? "None of your PRs has merge conflicts or failing checks." : tab.empty);
    const people = (list) => list.filter((row) => !row.bot).length;
    return v_flex().pb(20).children(this.owners().filter((owner) => rows.some((row) => row.owner === owner)).map((owner) => {
      const repos = new Map();
      for (const row of rows.filter((r) => r.owner === owner)) {
        const name = `${row.owner}/${row.repo}`;
        if (!repos.has(name)) repos.set(name, []);
        repos.get(name).push(row);
      }
      const ordered = [...repos.entries()].sort(([a, ra], [b, rb]) => (people(rb) > 0) - (people(ra) > 0) || a.localeCompare(b));
      const count = rows.filter((row) => row.owner === owner).length;
      return v_flex().flex_none()
        .child(h_flex().mt(18).gap(6).items_center()
          .child(div().text_size(10.5).font_weight(800).text_color(t.dim).child(owner.toUpperCase()))
          .child(div().text_size(10.5).text_color(t.dim).child(String(count))))
        .children(ordered.map(([name, list]) => this.repoGroup(name, list, tab.key, t)));
    }));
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
      .child(h_flex().h(52).flex_none().px(20).gap(8).items_center().text_size(12).text_color(t.dim)
        .child(svg(PR_ICON).size(14).text_color(t.accent))
        .child(div().text_size(15).font_weight(700).text_color(t.foreground).child("Pull requests"))
        .child(div().w(10))
        .child(this.tabs(t)).child(this.failingButton(t)).child(this.orderButton(t))
        .child(div().flex_1())
        .child(div().child(status))
        .child(div().id("github-refresh").px(8).py(3).rounded(5).cursor_pointer().bg(t.raised).text_color(t.foreground)
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.refresh(cx); this.refreshChecks(cx); })
          .child("Refresh")))
      .when(Boolean(this.mentionsBox(t)), (el) => el.child(h_flex().flex_none().w_full().px(20).justify_center().child(this.mentionsBox(t))))
      .when(this.ordering, (el) => el.child(h_flex().flex_none().w_full().px(20).justify_center().child(this.orderPanel(t))))
      .when(!this.openRow, (el) => el.child(v_flex().id("github-list").flex_1().min_h(0).mt(4).overflow_y_scrollbar()
        .child(h_flex().w_full().px(20).justify_center().child(v_flex().w_full().max_w(920).child(this.body(t))))))
      .when(Boolean(this.openRow), (el) => {
        const row = this.openRow;
        const ci = this.checksFor(row);
        const checks = row.yours || this.data?.mine.some((r) => r.id === row.id) ? ci : null;
        return el.child(h_flex().flex_1().min_h(0).mt(8).px(20).pb(14).gap(12).items_start()
          .child(v_flex().id("github-list").w(440).flex_none().h_full().min_h(0).overflow_y_scrollbar().child(this.body(t)))
          .child(this.review.panel(row, t, (cx) => { this.openRow = null; cx.notify(); }, props()?.linear === true,
            checks ? { label: this.checks.summary(checks).text, draw: () => this.checks.details(checks, Date.now(), t) } : null,
            [...(this.data?.mine ?? []), ...(this.data?.reviews ?? [])].some((r) => r.id === row.id))));
      })
      .when(Boolean(this.checks.confirm), (el) => el.child(this.checks.confirmDialog(t)))
      .when(Boolean(this.review.asking), (el) => el.child(this.review.askDialog(t)));
  }
}
