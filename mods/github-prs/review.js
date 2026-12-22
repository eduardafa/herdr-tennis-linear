import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView, TextareaState, Textarea, InputState, Input } from "gpui-base";
import { settings, exec, appHome, notify } from "herdr";
import { mkdir, readFile, writeFile, readdir } from "fs/promises";
import { span, fetchSteps, stepsBox } from "./checks.js";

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

const GUIDE_DIR = "review-guides";
const MODEL = "sonnet";
const MAX_INPUT = 300000;
const MAX_FILE_LINES = 400;
const MAX_REMOVED_LINES = 30;
const MAX_PATCH_LINES = 1000;
const FILE_PREVIEW_LINES = 40;
const MAX_FILE_SHOWN = 400;
const MAX_BODY = 4000;
const GREEN = "#3fb950";
const RED = "#f85149";
const AMBER = "#d29922";
const PURPLE = "#a371f7";
const REVIEW_TABS = [
  { key: "diff", label: "Diff" },
  { key: "description", label: "Description" },
  { key: "comments", label: "Comments" },
];
const COMMENTS_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
    id body headRefOid state isDraft reviewDecision isInMergeQueue autoMergeRequest { enabledAt }
    viewerCanLabel labels(first: 30) { nodes { name color } }
    mergeStateStatus viewerCanUpdateBranch viewerCanEnableAutoMerge viewerCanDisableAutoMerge baseRefName
    mergeQueue { url } mergeQueueEntry { position estimatedTimeToMerge }
    repository { squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed }
    comments(last: 50) { nodes { id author { login __typename } body createdAt url } }
    reviews(last: 30) { nodes { id author { login __typename } state body submittedAt url commit { oid } } }
    requestEvents: timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 40) { nodes { ... on ReviewRequestedEvent { createdAt requestedReviewer { __typename ... on User { login } ... on Team { name } } } } }
    reviewRequests(first: 20) { nodes { asCodeOwner requestedReviewer { __typename ... on User { login } ... on Team { name slug } ... on Bot { login } ... on Mannequin { login } } } }
    latestReviews(first: 30) { nodes { author { login __typename } state submittedAt } }
    latestOpinionatedReviews(first: 30) { nodes { author { login __typename } state submittedAt } }
    commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes { __typename
      ... on CheckRun { databaseId name status conclusion detailsUrl startedAt completedAt checkSuite { app { slug } }
        checkSuite2: checkSuite { workflowRun { workflow { name } } } }
      ... on StatusContext { context state targetUrl description createdAt } } } } } } }
    reviewThreads(first: 80) { nodes { id isResolved path line originalLine first: comments(first: 1) { nodes { diffHunk } } comments(first: 20) { nodes { id author { login __typename } body createdAt url } } } }
  } }
}`;
const PROMPT = `You write a guided review of a pull request, like Linear's Guide tab. Read the PR title, description and diff on stdin, then split the change into sections a reviewer should read in order: the core parts of the implementation first, then supporting changes (tests, docs, config, generated files, deletions of dead code) last.

Answer with JSON only, no prose and no code fence, in this shape:
{"summary": "two or three sentences on what the PR does and why",
 "sections": [{"title": "short title", "why": "two to four sentences: what this part changes, why it exists, and what a reviewer should check", "files": ["exact/path/from/the/diff"], "supporting": false}]}

Rules: every file in the diff appears in exactly one section, with its path spelled exactly as in the "===" header. Three to eight sections; fewer for a small PR. Mark tests, docs, generated files and pure deletions of unused code as "supporting": true. Plain sentences, no markdown headings, no emojis.`;

const REVIEWER_STATES = {
  CHANGES_REQUESTED: { label: "Changes requested", color: RED, order: 0, icon: "mods/workspace-chrome/x.svg" },
  APPROVED: { label: "Approved", color: GREEN, order: 1, icon: "mods/workspace-chrome/check.svg" },
  PENDING: { label: "Waiting", color: AMBER, order: 2, icon: "mods/workspace-chrome/clock.svg" },
  COMMENTED: { label: "Commented", color: "#58a6ff", order: 3, icon: "mods/workspace-chrome/square-pen.svg" },
  DISMISSED: { label: "Dismissed", color: null, order: 4, icon: "mods/workspace-chrome/minus.svg" },
};
const OWNER_COLOR = "#a371f7";
const AVATAR_COLORS = ["#1f6feb", "#8957e5", "#bf4b8a", "#d1242f", "#bc4c00", "#9a6700", "#1a7f37", "#0969da", "#6e40c9", "#0e8a7d"];
const avatarColor = (name) => AVATAR_COLORS[[...name].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 7) % AVATAR_COLORS.length];
const RUN_FAILED = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);
const RUN_SKIPPED = new Set(["SKIPPED", "STALE"]);
const RUN_GROUPS = [
  { key: "failed", label: "Failed", color: RED },
  { key: "running", label: "Running", color: AMBER },
  { key: "passed", label: "Passed", color: GREEN },
  { key: "skipped", label: "Skipped", color: null },
];

const CANDIDATES_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    assignableUsers(first: 100) { nodes { login name } }
    pullRequest(number: $number) { suggestedReviewers { reviewer { login } } }
    owner { ... on Organization { teams(first: 100) { nodes { slug name } } } }
  }
}`;

function candidatesOf(repo) {
  const suggested = new Set((repo?.pullRequest?.suggestedReviewers ?? []).map((x) => x.reviewer?.login).filter(Boolean));
  const users = (repo?.assignableUsers?.nodes ?? []).map((u) => ({ kind: "user", name: u.login, full: u.name ?? "", suggested: suggested.has(u.login) }));
  const teams = (repo?.owner?.teams?.nodes ?? []).map((x) => ({ kind: "team", name: x.slug, full: x.name, suggested: false }));
  return [...users.sort((a, b) => Number(b.suggested) - Number(a.suggested) || a.name.localeCompare(b.name)), ...teams.sort((a, b) => a.name.localeCompare(b.name))];
}

const ageColor = (iso) => {
  const hours = (Date.now() - new Date(iso).getTime()) / 3600000;
  return hours >= 48 ? RED : hours >= 24 ? AMBER : null;
};

const TASK = /^(\s*)[-*+] (?:\[( |x|X)\]|([\u2610\u2611\u2612])) (.*)$/;

function taskBlocks(text) {
  const blocks = [];
  let fence = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = !fence && line.match(TASK);
    if (m) blocks.push({ task: true, indent: Math.floor(m[1].replace(/\t/g, "  ").length / 2), done: m[3] ? m[3] !== "\u2610" : m[2] !== " ", text: m[4] });
    else if (blocks.length && !blocks[blocks.length - 1].task) blocks[blocks.length - 1].text += `\n${line}`;
    else blocks.push({ task: false, text: line });
  }
  return blocks.filter((b) => b.task || b.text.trim());
}

function reviewersOf(node) {
  const people = new Map();
  const askedAt = new Map();
  for (const e of node?.requestEvents?.nodes ?? []) {
    const who = e.requestedReviewer?.login ?? e.requestedReviewer?.name;
    if (who) askedAt.set(who, e.createdAt);
  }
  for (const r of node?.latestReviews?.nodes ?? []) {
    if (!r.author) continue;
    people.set(r.author.login, { name: r.author.login, state: r.state, at: r.submittedAt, bot: r.author.__typename === "Bot", requested: false, codeOwner: false });
  }
  for (const r of node?.latestOpinionatedReviews?.nodes ?? []) {
    const known = r.author && people.get(r.author.login);
    if (!known || known.state === r.state || !["APPROVED", "CHANGES_REQUESTED"].includes(r.state)) continue;
    people.set(r.author.login, { ...known, state: r.state, at: r.submittedAt, commentedSince: known.state === "COMMENTED" ? known.at : null });
  }
  for (const q of node?.reviewRequests?.nodes ?? []) {
    const who = q.requestedReviewer;
    if (!who) continue;
    const name = who.login ?? who.name;
    const known = people.get(name);
    people.set(name, { ...(known ?? { name, at: null, bot: who.__typename === "Bot" }), state: "PENDING", again: Boolean(known), team: who.__typename === "Team", slug: who.slug ?? null, requested: true, codeOwner: q.asCodeOwner, askedAt: askedAt.get(name) ?? null });
  }
  return [...people.values()].sort((a, b) => (REVIEWER_STATES[a.state]?.order ?? 9) - (REVIEWER_STATES[b.state]?.order ?? 9) || a.name.localeCompare(b.name));
}

function runsOf(node) {
  const contexts = node?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [];
  const latest = new Map();
  for (const c of contexts) {
    const run = c.__typename === "CheckRun"
      ? { name: c.name, workflow: c.checkSuite2?.workflowRun?.workflow?.name ?? "", url: c.detailsUrl, at: c.startedAt ?? "", end: c.completedAt ?? null,
        job: c.checkSuite?.app?.slug === "github-actions" ? c.databaseId : null,
        group: c.status !== "COMPLETED" ? "running" : RUN_FAILED.has(c.conclusion) ? "failed" : RUN_SKIPPED.has(c.conclusion) ? "skipped" : "passed" }
      : { name: c.context, workflow: c.description ?? "", url: c.targetUrl, at: c.createdAt ?? "",
        group: c.state === "PENDING" || c.state === "EXPECTED" ? "running" : RUN_FAILED.has(c.state) ? "failed" : "passed" };
    const key = `${run.workflow}/${run.name}`;
    const seen = latest.get(key);
    if (!seen || (seen.group === "skipped" && run.group !== "skipped") || (run.group !== "skipped" && run.at > seen.at)) latest.set(key, run);
  }
  return [...latest.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const USAGE_FILE = "usage.json";
const tokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
const dollars = (n) => `$${n.toFixed(2)}`;

function usageOf(out) {
  const u = out.usage ?? {};
  const cacheWrite = u.cache_creation_input_tokens ?? 0;
  const cacheRead = u.cache_read_input_tokens ?? 0;
  const fresh = u.input_tokens ?? 0;
  return {
    input: fresh + cacheWrite + cacheRead, fresh, cacheWrite, cacheRead, output: u.output_tokens ?? 0,
    cost: Number(out.total_cost_usd) || 0, ms: out.duration_ms ?? 0, model: Object.keys(out.modelUsage ?? {})[0] ?? MODEL,
  };
}

const keyOf = (pr) => `${pr.owner}/${pr.repo}#${pr.number}`;
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const isBot = (author) => author?.__typename === "Bot" || /\[bot\]$|^(coderabbitai|sonarqubecloud|github-actions|linear|devin-ai-integration|posthog|graphite-app)$/i.test(author?.login ?? "");

function ago(iso) {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function parsePatch(text) {
  const lines = [];
  let oldNo = 0, newNo = 0;
  for (const raw of (text ?? "").split("\n")) {
    if (raw.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(raw);
      if (m) { oldNo = Number(m[1]); newNo = Number(m[2]); }
      lines.push({ kind: "hunk", text: m?.[3] ? `@@ ${m[3]}` : raw });
    } else if (raw.startsWith("+")) {
      lines.push({ kind: "add", newNo: newNo++, text: raw.slice(1) });
    } else if (raw.startsWith("-")) {
      lines.push({ kind: "del", oldNo: oldNo++, text: raw.slice(1) });
    } else if (raw.startsWith(" ")) {
      lines.push({ kind: "same", oldNo: oldNo++, newNo: newNo++, text: raw.slice(1) });
    } else if (raw.startsWith("\\")) {
      lines.push({ kind: "note", text: raw });
    }
  }
  return lines;
}

function guideInput(pr, files) {
  const parts = files.map((f) => {
    let lines = (f.patch ?? "").split("\n");
    if (!f.patch) lines = ["(no text diff: binary or too large)"];
    else if (f.status === "removed" && lines.length > MAX_REMOVED_LINES) lines = [...lines.slice(0, MAX_REMOVED_LINES), `... (${lines.length - MAX_REMOVED_LINES} more removed lines)`];
    else if (lines.length > MAX_FILE_LINES) lines = [...lines.slice(0, MAX_FILE_LINES), `... (${lines.length - MAX_FILE_LINES} more lines)`];
    const from = f.previous_filename ? `, renamed from ${f.previous_filename}` : "";
    return `=== ${f.filename} (${f.status}${from}, +${f.additions} -${f.deletions})\n${lines.join("\n")}`;
  });
  return `Title: ${pr.title}\n\nDescription:\n${pr.body}\n\nDiff:\n${parts.join("\n\n")}`.slice(0, MAX_INPUT);
}

function reconcile(raw, files) {
  const text = raw.trim().replace(/^```(?:json)?\s*/, "").replace(/```\s*$/, "");
  const start = text.indexOf("{");
  const parsed = JSON.parse(text.slice(start, text.lastIndexOf("}") + 1));
  const paths = new Set(files.map((f) => f.filename));
  const byName = new Map();
  for (const f of files) {
    const name = f.filename.split("/").pop();
    byName.set(name, byName.has(name) ? null : f.filename);
  }
  const used = new Set();
  const sections = (parsed.sections ?? []).map((s) => {
    const own = [];
    for (const p of s.files ?? []) {
      const path = paths.has(p) ? p : byName.get(String(p).split("/").pop());
      if (path && !used.has(path)) { used.add(path); own.push(path); }
    }
    return { title: String(s.title ?? "Changes"), why: String(s.why ?? ""), files: own, supporting: Boolean(s.supporting) };
  }).filter((s) => s.files.length);
  const left = files.map((f) => f.filename).filter((p) => !used.has(p));
  if (left.length) sections.push({ title: "Other changes", why: "Files the guide did not place in a section.", files: left, supporting: true });
  sections.sort((a, b) => Number(a.supporting) - Number(b.supporting));
  return { summary: String(parsed.summary ?? ""), sections };
}

const THREAD_CONTEXT = 6;
const EVENTS = {
  APPROVE: { label: "Approve", verb: "approve", done: "You approved", color: GREEN },
  REQUEST_CHANGES: { label: "Request changes", verb: "request changes on", done: "You requested changes", color: RED },
  COMMENT: { label: "Comment", verb: "comment on", done: "You commented", color: null },
};

export class ReviewPanel {
  constructor() {
    this.tab = "diff";
    this.details = new Map();
    this.guides = new Map();
    this.cached = new Set();
    this.file = null;
    this.folded = new Set();
    this.openComments = new Set();
    this.openFiles = new Set();
    this.usage = [];
    this.asking = null;
    this.sending = false;
    this.reviewBox = TextareaState.new({ placeholder: "Add a comment (optional when approving)", rows: 3 });
    this.reviewBox.set_auto_grow(3, 10);
    this.requestRefresh = null;
    this.me = null;
    this.drafting = null;
    this.lineBox = TextareaState.new({ placeholder: "Comment on this line", rows: 2 });
    this.lineBox.set_auto_grow(2, 8);
    this.pending = new Map();
    this.postingLine = false;
    this.deleteAsk = null;
    this.deleting = null;
    this.editing = null;
    this.editBox = TextareaState.new({ placeholder: "Comment", rows: 2 });
    this.editBox.set_auto_grow(2, 10);
    this.saving = false;
    this.resolving = null;
    this.draftSwitching = null;
    this.pickerFor = null;
    this.candidates = new Map();
    this.reviewerSearch = InputState.new({ placeholder: "Search people and teams" });
    this.reviewerSearch.on("change", (_e, cx) => cx.notify());
    this.changingReviewer = null;
    this.labelPickerFor = null;
    this.mergeAsk = null;
    this.since = new Map();
    this.sinceView = new Map();
    this.oldGuides = new Map();
    this.repoLabels = new Map();
    this.labelSearch = InputState.new({ placeholder: "Search labels" });
    this.labelSearch.on("change", (_e, cx) => cx.notify());
    this.changingLabel = null;
  }

  toggleLabelPicker(pr, cx) {
    const key = keyOf(pr);
    const repo = `${pr.owner}/${pr.repo}`;
    this.labelPickerFor = this.labelPickerFor === key ? null : key;
    this.labelSearch.set_value("");
    cx.notify();
    if (!this.labelPickerFor || this.repoLabels.get(repo)?.list) return;
    this.repoLabels.set(repo, { loading: true });
    cx.spawn(async (cx) => {
      const query = "query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { labels(first: 100, orderBy: { field: NAME, direction: ASC }) { nodes { name color description } } } }";
      const r = await exec("gh", ["api", "graphql", "-f", `query=${query}`, "-F", `owner=${pr.owner}`, "-F", `repo=${pr.repo}`], { timeout: 30000 });
      const parsed = r.code === 0 ? JSON.parse(r.stdout || "{}") : null;
      const nodes = parsed?.data?.repository?.labels?.nodes;
      this.repoLabels.set(repo, nodes ? { list: nodes } : { error: (parsed?.errors?.[0]?.message ?? (r.stderr || r.stdout)).trim().replace(/^gh: /, "") });
      cx.notify();
    });
  }

  changeLabel(pr, name, add, cx) {
    if (this.changingLabel) return;
    this.changingLabel = name;
    cx.notify();
    const base = `repos/${pr.owner}/${pr.repo}/issues/${pr.number}/labels`;
    const args = add ? ["api", "--method", "POST", base, "-f", `labels[]=${name}`] : ["api", "--method", "DELETE", `${base}/${encodeURIComponent(name)}`];
    cx.spawn(async (cx) => {
      const r = await exec("gh", args, { timeout: 30000 });
      if (r.code !== 0) {
        const body = (() => { try { return JSON.parse(r.stdout).message; } catch { return null; } })() ?? (r.stderr || r.stdout).trim().replace(/^gh: /, "");
        notify({ title: add ? `Couldn't add the ${name} label` : `Couldn't remove the ${name} label`, body, level: "error" });
      } else {
        const detail = this.details.get(keyOf(pr));
        if (detail?.live) {
          const color = (this.repoLabels.get(`${pr.owner}/${pr.repo}`)?.list ?? []).find((l) => l.name === name)?.color ?? "8b949e";
          const labels = add ? [...detail.live.labels, { name, color }] : detail.live.labels.filter((l) => l.name !== name);
          this.details.set(keyOf(pr), { ...detail, live: { ...detail.live, labels } });
        }
        if (add) this.labelSearch.set_value("");
        this.requestRefresh?.(cx);
      }
      this.changingLabel = null;
      cx.notify();
    });
  }

  mergeActions(pr, live) {
    if (!live || live.state !== "OPEN" || live.draft || !pr.yours) return [];
    const actions = [];
    if (live.inQueue) actions.push({ key: "dequeue", label: "Remove from merge queue", color: RED,
      ask: "It leaves the merge queue and won't merge until it's added again." });
    else if (live.queue && live.mergeState === "CLEAN" && !live.autoMerge) actions.push({ key: "enqueue", label: "Add to merge queue", color: GREEN, primary: true,
      ask: `It joins the merge queue for ${live.base} now. Once its queue checks pass, GitHub merges it.` });
    if (!live.inQueue && live.autoMerge && live.canStopAuto) actions.push({ key: "stop-auto", label: live.queue ? "Cancel merge when ready" : "Cancel auto-merge", color: RED,
      ask: "It stays open and won't merge on its own." });
    else if (!live.inQueue && !live.autoMerge && live.canAuto && (live.queue || live.method)) actions.push({ key: "auto", label: live.queue ? "Merge when ready" : "Enable auto-merge", color: GREEN, primary: !(live.queue && live.mergeState === "CLEAN"),
      ask: live.queue ? `GitHub adds it to the merge queue for ${live.base} once its reviews and required checks pass, then merges it.`
        : `GitHub merges it into ${live.base} (${live.method.toLowerCase()}) as soon as its reviews and checks pass.` });
    if (!live.inQueue && live.mergeState === "BEHIND" && live.canUpdate) actions.push({ key: "update", label: "Update branch", color: null,
      ask: `GitHub merges ${live.base} into this branch and pushes the merge commit, which starts its checks again.` });
    return actions;
  }

  runMerge(cx) {
    const ask = this.mergeAsk;
    if (!ask || ask.sending) return;
    const { pr, action } = ask;
    const detail = this.details.get(keyOf(pr));
    const live = detail?.live;
    const id = live?.id ?? pr.id;
    const head = detail?.head ?? pr.head;
    const calls = {
      enqueue: ["mutation($id: ID!, $head: GitObjectID) { enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) { clientMutationId } }", true],
      dequeue: ["mutation($id: ID!) { dequeuePullRequest(input: { id: $id }) { clientMutationId } }", false],
      auto: [`mutation($id: ID!, $head: GitObjectID) { enablePullRequestAutoMerge(input: { pullRequestId: $id, expectedHeadOid: $head${live?.queue ? "" : `, mergeMethod: ${live?.method ?? "SQUASH"}`} }) { clientMutationId } }`, true],
      "stop-auto": ["mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId } }", false],
      update: ["mutation($id: ID!, $head: GitObjectID) { updatePullRequestBranch(input: { pullRequestId: $id, expectedHeadOid: $head }) { clientMutationId } }", true],
    };
    const [mutation, withHead] = calls[action.key];
    this.mergeAsk = { ...ask, sending: true, error: null };
    cx.notify();
    cx.spawn(async (cx) => {
      const args = ["api", "graphql", "-f", `query=${mutation}`, "-f", `id=${id}`, ...(withHead ? ["-f", `head=${head}`] : [])];
      const r = await exec("gh", args, { timeout: 30000 });
      const parsed = (() => { try { return JSON.parse(r.stdout || "{}"); } catch { return {}; } })();
      const error = parsed.errors?.[0]?.message ?? (r.code !== 0 ? (r.stderr || r.stdout).trim().replace(/^gh: /, "") : null);
      if (error) this.mergeAsk = { ...this.mergeAsk, sending: false, error };
      else {
        this.mergeAsk = null;
        notify({ title: `${action.label}: ${pr.repo} #${pr.number}`, body: pr.title, level: "success", timeout: 4000 });
        this.loadDetails(pr, cx);
        this.requestRefresh?.(cx);
      }
      cx.notify();
    });
  }

  mergeRow(pr, live, t) {
    if (!live || !pr.yours || live.state !== "OPEN") return null;
    const actions = this.mergeActions(pr, live);
    const state = live.draft ? null
      : live.inQueue ? [`In the merge queue${live.queueEntry?.position ? `, position ${live.queueEntry.position}` : ""}${live.queueEntry?.estimatedTimeToMerge ? `, about ${Math.max(1, Math.round(live.queueEntry.estimatedTimeToMerge / 60))} min to merge` : ""}`, t.accent]
      : live.mergeState === "DIRTY" ? [`Merge conflicts with ${live.base}`, RED]
      : live.mergeState === "BEHIND" ? [`Behind ${live.base}`, AMBER]
      : live.mergeState === "BLOCKED" ? ["Blocked: waiting on reviews or required checks", AMBER]
      : live.mergeState === "UNSTABLE" ? ["Some checks are failing", RED]
      : live.mergeState === "CLEAN" ? ["Ready to merge", GREEN]
      : null;
    const reasons = { conflicts: live.mergeState === "DIRTY", failing: Boolean(pr.checks?.failed) };
    const fixable = (reasons.conflicts || reasons.failing) && Boolean(this.fixWithClaude);
    if (!actions.length && !state && !fixable) return null;
    return h_flex().gap(6).flex_wrap().items_center()
      .children(actions.map((a) => this.button(`merge-${a.key}`, a.label, t, (cx) => { this.mergeAsk = { pr, action: a, error: null }; cx.notify(); },
        { primary: Boolean(a.primary), color: a.color ?? t.foreground })))
      .when(fixable, (el) => el.child(this.button("merge-fix-claude", "Fix with Claude", t, () => this.fixWithClaude(pr, reasons),
        { color: t.accent, tip: "Open this branch's worktree with a new Claude session told what to fix" })))
      .when(Boolean(state), (el) => el.child(div().flex_none().text_size(11.5).font_weight(600).text_color(state[1]).child(state[0])));
  }

  mergeDialog(t) {
    const { pr, action, error, sending } = this.mergeAsk;
    const cancel = (cx) => { if (!sending) { this.mergeAsk = null; cx.notify(); } };
    const head = (this.details.get(keyOf(pr))?.head ?? pr.head ?? "").slice(0, 7);
    return div().absolute().top(0).left(0).size_full().bg("#00000080").flex().items_center().justify_center()
      .id("merge-ask-backdrop")
      .on_mouse_down("left", (_e, cx) => cancel(cx))
      .child(v_flex().id("merge-ask").w(480).p(18).gap(12).rounded(10).bg(t.chrome).border_1().border_color(t.border).shadow_lg()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(div().text_size(15).font_weight(700).text_color(t.foreground).child(`${action.label}: ${pr.owner}/${pr.repo} #${pr.number}?`))
        .child(div().text_size(12.5).text_color(t.muted).child(`${pr.title}. ${action.ask}`))
        .when(["enqueue", "auto", "update"].includes(action.key), (el) => el.child(div().text_size(12).text_color(t.dim)
          .child(`Only if the branch is still at commit ${head}; if someone pushed since, GitHub refuses and the panel reloads.`)))
        .when(Boolean(error), (el) => el.child(div().p(8).rounded(6).bg(`${RED}1f`).text_size(12).text_color(RED).child(error ?? "")))
        .child(h_flex().gap(8).justify_end()
          .child(this.button("merge-ask-cancel", "Cancel", t, cancel))
          .child(this.button("merge-ask-send", sending ? "Sending..." : action.label, t, (cx) => this.runMerge(cx),
            { primary: true, color: action.color ?? t.accent }))));
  }

  botsRow(pr, t) {
    const threads = this.details.get(keyOf(pr))?.threads ?? [];
    const bots = (pr.bots ?? []).map((b) => ({ ...b, open: b.author ? threads.filter((th) => !th.isResolved && th.comments?.nodes?.[0]?.author?.login === b.author).length : 0 }))
      .filter((b) => b.state || b.open);
    if (!bots.length) return null;
    const look = { passed: [GREEN, "passed"], failed: [RED, "failed"], running: [AMBER, "running"], skipped: [null, "skipped"] };
    return h_flex().gap(6).flex_wrap().items_center().text_size(11.5)
      .child(div().flex_none().text_size(10.5).font_weight(800).text_color(t.dim).child("BOTS"))
      .children(bots.map((b) => {
        const [color, word] = look[b.state] ?? [null, "no check yet"];
        const tint = color ?? "#8b949e";
        return h_flex().id(`bot-chip-${b.name}`).flex_none().h(22).px(8).gap(6).items_center().rounded(11)
          .bg(`${tint}1f`).border_1().border_color(`${tint}66`)
          .when(Boolean(b.url), (el) => el.cursor_pointer().hover((s) => s.bg(`${tint}33`)).tooltip("Open the check on GitHub")
            .on_click(() => openUrl(b.url)))
          .child(div().font_weight(700).text_color(color ?? t.muted).child(b.name))
          .child(div().text_color(t.muted).child(b.title || word))
          .when(b.open > 0, (el) => el.child(div().id(`bot-threads-${b.name}`).flex_none().px(6).rounded(8).bg(`${AMBER}33`).font_weight(700).text_color(AMBER)
            .cursor_pointer().tooltip("Show them in the Comments tab")
            .on_click((_e, cx) => { cx.stop_propagation(); this.tab = "comments"; cx.notify(); })
            .child(`${b.open} open`)));
      }));
  }

  labelsRow(pr, live, t) {
    const labels = live?.labels ?? pr.labels ?? [];
    const editable = Boolean(live?.canLabel) && live.state === "OPEN";
    if (!labels.length && !editable) return null;
    const key = keyOf(pr);
    const open = this.labelPickerFor === key;
    const row = h_flex().gap(6).flex_wrap().items_center()
      .children(labels.map((l) => h_flex().id(`label-${l.name}`).flex_none().h(20).pl(7).pr(editable ? 3 : 7).gap(4).items_center().rounded(10)
        .bg(`#${l.color}26`).border_1().border_color(`#${l.color}66`)
        .child(div().text_size(11).font_weight(700).text_color(`#${l.color}`).child(l.name))
        .when(editable, (el) => el.child(div().id(`label-remove-${l.name}`).flex_none().size(14).rounded_full().cursor_pointer()
          .flex().items_center().justify_center().text_color(`#${l.color}`).hover((s) => s.bg(`#${l.color}40`))
          .tooltip(this.changingLabel === l.name ? "Removing..." : "Remove this label")
          .on_click((_e, cx) => this.changeLabel(pr, l.name, false, cx))
          .child(svg("mods/workspace-chrome/x.svg").size(9))))))
      .when(editable, (el) => el.child(h_flex().id("label-add").flex_none().h(20).px(8).gap(4).items_center().rounded(10).cursor_pointer()
        .border_1().border_dashed().border_color(open ? t.accent : t.border).text_size(11).font_weight(600).text_color(open ? t.accent : t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.toggleLabelPicker(pr, cx))
        .child(open ? "Done" : "+ Label")));
    if (!open) return row;
    const state = this.repoLabels.get(`${pr.owner}/${pr.repo}`);
    const q = (this.labelSearch.value() ?? "").trim().toLowerCase();
    const have = new Set(labels.map((l) => l.name));
    const list = (state?.list ?? []).filter((l) => !have.has(l.name) && (!q || l.name.toLowerCase().includes(q) || (l.description ?? "").toLowerCase().includes(q)));
    const note = (text, color = t.dim) => div().px(4).py(6).text_size(12).text_color(color).child(text);
    return v_flex().gap(8).child(row)
      .child(v_flex().gap(6).p(8).rounded(8).border_1().border_color(t.border).bg(t.raised)
        .child(h_flex().h(30).px(8).gap(7).items_center().rounded(6).border_1().border_color(t.border).bg(t.background)
          .child(svg("mods/workspace-chrome/search.svg").size(12).flex_none().text_color(t.dim))
          .child(div().flex_1().min_w(0).h_full().flex().items_center().child(Input.new(this.labelSearch).h_full().w_full().text_size(12.5).text_color(t.foreground))))
        .child(state?.loading ? note("Loading the labels...") : state?.error ? note(state.error, RED) : !list.length ? note(q ? `No label matches "${q}".` : "Every label is already on it.")
          : v_flex().id(`label-candidates-${key}`).max_h(220).overflow_y_scrollbar().children(list.map((l) => h_flex().id(`label-pick-${l.name}`).flex_none().h(30).px(8).gap(8)
            .items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.changeLabel(pr, l.name, true, cx))
            .child(div().flex_none().size(10).rounded_full().bg(`#${l.color}`))
            .child(div().flex_none().text_size(12.5).font_weight(600).text_color(t.foreground).child(l.name))
            .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(l.description ?? ""))
            .when(this.changingLabel === l.name, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child("Adding...")))))));
  }

  togglePicker(pr, cx) {
    const key = keyOf(pr);
    this.pickerFor = this.pickerFor === key ? null : key;
    this.reviewerSearch.set_value("");
    cx.notify();
    if (!this.pickerFor || this.candidates.get(key)?.list) return;
    this.candidates.set(key, { loading: true });
    cx.spawn(async (cx) => {
      const r = await exec("gh", ["api", "graphql", "-f", `query=${CANDIDATES_QUERY}`, "-F", `owner=${pr.owner}`, "-F", `repo=${pr.repo}`, "-F", `number=${pr.number}`], { timeout: 30000 });
      const parsed = r.code === 0 ? JSON.parse(r.stdout || "{}") : null;
      const repo = parsed?.data?.repository;
      this.candidates.set(key, repo ? { list: candidatesOf(repo) } : { error: (parsed?.errors?.[0]?.message ?? (r.stderr || r.stdout)).trim().replace(/^gh: /, "") });
      cx.notify();
    });
  }

  changeReviewer(pr, who, add, cx) {
    if (this.changingReviewer) return;
    this.changingReviewer = `${who.kind}:${who.name}`;
    cx.notify();
    const field = who.kind === "team" ? "team_reviewers[]" : "reviewers[]";
    cx.spawn(async (cx) => {
      const r = await exec("gh", ["api", "--method", add ? "POST" : "DELETE", `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/requested_reviewers`, "-f", `${field}=${who.name}`], { timeout: 30000 });
      if (r.code !== 0) {
        const body = (() => { try { return JSON.parse(r.stdout).message; } catch { return null; } })() ?? (r.stderr || r.stdout).trim().replace(/^gh: /, "");
        notify({ title: add ? `Couldn't ask ${who.name} for a review` : `Couldn't remove ${who.name}'s request`, body, level: "error" });
      } else {
        notify({ title: add ? `Asked ${who.name} for a review` : `Removed ${who.name}'s request`, body: `${pr.repo} #${pr.number}: ${pr.title}`, level: "success", timeout: 4000 });
        if (add) this.reviewerSearch.set_value("");
        this.loadDetails(pr, cx);
        this.requestRefresh?.(cx);
      }
      this.changingReviewer = null;
      cx.notify();
    });
  }

  reviewerPicker(pr, detail, t) {
    const key = keyOf(pr);
    const open = this.pickerFor === key;
    const bar = h_flex().gap(8).items_center()
      .child(this.button("reviewer-add", open ? "Done" : "Request a review", t, (cx) => this.togglePicker(pr, cx), open ? {} : { primary: true, color: t.accent }));
    if (!open) return bar;
    const state = this.candidates.get(key);
    const q = (this.reviewerSearch.value() ?? "").trim().toLowerCase();
    const people = detail?.reviewers ?? [];
    const waiting = new Set(people.filter((p) => p.state === "PENDING").map((p) => (p.team ? `team:${p.slug}` : `user:${p.name}`)));
    const reviewed = new Set(people.filter((p) => p.state !== "PENDING").map((p) => p.name));
    const list = (state?.list ?? []).filter((c) => c.name !== pr.author && !(pr.yours && c.name === this.me) && !waiting.has(`${c.kind}:${c.name}`)
      && (!q || c.name.toLowerCase().includes(q) || c.full.toLowerCase().includes(q)));
    const note = (text, color = t.dim) => div().px(4).py(6).text_size(12).text_color(color).child(text);
    return v_flex().gap(8)
      .child(bar)
      .child(v_flex().gap(6).p(8).rounded(8).border_1().border_color(t.border).bg(t.raised)
        .child(h_flex().h(30).px(8).gap(7).items_center().rounded(6).border_1().border_color(t.border).bg(t.background)
          .child(svg("mods/workspace-chrome/search.svg").size(12).flex_none().text_color(t.dim))
          .child(div().flex_1().min_w(0).h_full().flex().items_center().child(Input.new(this.reviewerSearch).h_full().w_full().text_size(12.5).text_color(t.foreground))))
        .child(state?.loading ? note("Loading people and teams...") : state?.error ? note(state.error, RED) : !list.length ? note(q ? `No one matches "${q}".` : "Everyone is already asked.")
          : v_flex().id(`reviewer-candidates-${key}`).max_h(260).overflow_y_scrollbar().children(list.map((c) => {
            const busy = this.changingReviewer === `${c.kind}:${c.name}`;
            const tags = [c.suggested ? ["Suggested", t.accent] : null, c.kind === "team" ? ["Team", null] : null, reviewed.has(c.name) ? ["Reviewed, asks again", null] : null].filter(Boolean);
            return h_flex().id(`candidate-${c.kind}-${c.name}`).flex_none().h(32).px(8).gap(8).items_center().rounded(6).cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.changeReviewer(pr, c, true, cx))
              .child(div().flex_none().size(20).rounded_full().bg(c.kind === "team" ? t.background : avatarColor(c.name)).flex().items_center().justify_center()
                .text_size(10).font_weight(800).text_color(c.kind === "team" ? t.muted : "#ffffff").child(c.name.slice(0, 1).toUpperCase()))
              .child(div().flex_none().text_size(12.5).font_weight(600).text_color(t.foreground).child(c.name))
              .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(c.full === c.name ? "" : c.full))
              .children(tags.map(([tag, tint]) => div().flex_none().px(6).py(1).rounded(4).text_size(10.5).font_weight(700)
                .bg(tint ? `${tint}26` : t.background).border_1().border_color(tint ? `${tint}66` : t.border).text_color(tint ?? t.muted).child(tag)))
              .when(busy, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child("Asking...")));
          }))));
  }

  setDraft(pr, draft, cx) {
    if (this.draftSwitching) return;
    const id = this.details.get(keyOf(pr))?.live?.id ?? pr.id;
    if (!id) return;
    const field = draft ? "convertPullRequestToDraft" : "markPullRequestReadyForReview";
    this.draftSwitching = keyOf(pr);
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("gh", ["api", "graphql", "-f", `query=mutation($id: ID!) { ${field}(input: { pullRequestId: $id }) { pullRequest { isDraft } } }`, "-f", `id=${id}`], { timeout: 30000 });
      const error = r.code !== 0 ? (r.stderr || r.stdout).trim() : JSON.parse(r.stdout || "{}").errors?.[0]?.message;
      if (error) notify({ title: draft ? "Couldn't convert it to a draft" : "Couldn't mark it ready for review", body: error.replace(/^gh: /, ""), level: "error" });
      else {
        const detail = this.details.get(keyOf(pr));
        if (detail?.live) this.details.set(keyOf(pr), { ...detail, live: { ...detail.live, draft } });
        notify({ title: `${draft ? "Converted to draft" : "Ready for review"}: ${pr.repo} #${pr.number}`, body: pr.title, level: "success", timeout: 4000 });
        this.requestRefresh?.(cx);
      }
      this.draftSwitching = null;
      cx.notify();
    });
  }

  resolve(th, cx) {
    const pr = this.commentPr;
    if (!pr || this.resolving) return;
    const field = th.isResolved ? "unresolveReviewThread" : "resolveReviewThread";
    this.resolving = th.id;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("gh", ["api", "graphql", "-f", `query=mutation($id: ID!) { ${field}(input: { threadId: $id }) { thread { isResolved } } }`, "-f", `id=${th.id}`], { timeout: 30000 });
      const error = r.code !== 0 ? (r.stderr || r.stdout).trim() : JSON.parse(r.stdout || "{}").errors?.[0]?.message;
      if (error) notify({ title: `Couldn't ${th.isResolved ? "unresolve" : "resolve"} the thread`, body: error.replace(/^gh: /, ""), level: "error" });
      else {
        const detail = this.details.get(keyOf(pr));
        if (detail) this.details.set(keyOf(pr), { ...detail, threads: detail.threads.map((x) => (x.id === th.id ? { ...x, isResolved: !th.isResolved } : x)) });
      }
      this.resolving = null;
      cx.notify();
    });
  }

  resolveButton(th, t) {
    if (!this.commentPr) return null;
    const busy = this.resolving === th.id;
    return div().id(`resolve-${th.id}`).flex_none().h(22).px(8).flex().items_center().rounded(5).text_size(11).font_weight(600)
      .border_1().border_color(th.isResolved ? t.border : `${GREEN}80`).text_color(th.isResolved ? t.muted : GREEN).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.resolve(th, cx); })
      .child(busy ? (th.isResolved ? "Unresolving..." : "Resolving...") : th.isResolved ? "Unresolve" : "Resolve conversation");
  }

  threadActions(th, t) {
    const pr = this.commentPr;
    if (!pr) return null;
    const fixable = pr.yours && !th.isResolved && Boolean(this.fixWithClaude);
    return h_flex().flex_none().gap(6).items_center()
      .when(fixable, (el) => el.child(div().id(`fix-th-${th.id}`).flex_none().h(22).px(8).flex().items_center().rounded(5).text_size(11).font_weight(600)
        .border_1().border_color(`${t.accent}80`).text_color(t.accent).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .tooltip("Open this branch's worktree with a new Claude session told to check and fix what this thread raises")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.fixWithClaude(pr, { thread: th }); })
        .child("Fix with Claude")))
      .child(this.resolveButton(th, t));
  }

  startEdit(c, cx) {
    this.editing = { id: c.id, kind: c.pendingOf ? "pending" : c.kind === "comment" ? "comment" : "line", pr: c.pendingOf ?? this.commentPr, error: null };
    this.editBox.set_value(c.body ?? "");
    this.deleteAsk = null;
    cx.notify();
  }

  saveEdit(cx) {
    const e = this.editing;
    const body = (this.editBox.value() ?? "").trim();
    if (!body) { this.editing = { ...e, error: "A comment can't be empty. Delete it instead." }; cx.notify(); return; }
    if (e.kind === "pending") {
      this.pending.set(keyOf(e.pr), this.pendingFor(e.pr).map((c) => (c.id === e.id ? { ...c, body } : c)));
      this.editing = null;
      cx.notify();
      return;
    }
    const mutation = e.kind === "comment"
      ? "mutation($id: ID!, $body: String!) { updateIssueComment(input: { id: $id, body: $body }) { clientMutationId } }"
      : "mutation($id: ID!, $body: String!) { updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $body }) { clientMutationId } }";
    this.saving = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("gh", ["api", "graphql", "-f", `query=${mutation}`, "-f", `id=${e.id}`, "-f", `body=${body}`], { timeout: 30000 });
      const error = r.code !== 0 ? (r.stderr || r.stdout).trim() : JSON.parse(r.stdout || "{}").errors?.[0]?.message;
      this.saving = false;
      if (error) this.editing = this.editing?.id === e.id ? { ...this.editing, error: error.replace(/^gh: /, "") } : this.editing;
      else {
        if (this.editing?.id === e.id) this.editing = null;
        this.loadDetails(e.pr, cx);
      }
      cx.notify();
    });
  }

  editArea(c, t) {
    if (this.editing?.id !== c.id) return null;
    return v_flex().id(`edit-${c.id}`).flex_none().w_full().gap(6).font_family(".SystemUIFont")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(div().id(`edit-box-${c.id}`).w_full().p(6).rounded(5).bg(t.background).border_1().border_color(t.accent).cursor_text()
        .child(Textarea.new(this.editBox).w_full().text_size(12.5).text_color(t.foreground)))
      .when(Boolean(this.editing.error), (el) => el.child(div().text_size(11.5).text_color(RED).child(this.editing.error ?? "")))
      .child(h_flex().gap(6).justify_end()
        .child(this.button(`edit-cancel-${c.id}`, "Cancel", t, (cx) => { this.editing = null; cx.notify(); }))
        .child(this.button(`edit-save-${c.id}`, this.saving ? "Saving..." : "Save", t, (cx) => { if (!this.saving) this.saveEdit(cx); }, { primary: true, color: t.accent })));
  }

  deleteComment(c, cx) {
    const pr = this.commentPr;
    if (!pr || this.deleting) return;
    const mutation = c.kind === "comment"
      ? "mutation($id: ID!) { deleteIssueComment(input: { id: $id }) { clientMutationId } }"
      : "mutation($id: ID!) { deletePullRequestReviewComment(input: { id: $id }) { clientMutationId } }";
    this.deleting = c.id;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("gh", ["api", "graphql", "-f", `query=${mutation}`, "-f", `id=${c.id}`], { timeout: 30000 });
      const error = r.code !== 0 ? (r.stderr || r.stdout).trim() : JSON.parse(r.stdout || "{}").errors?.[0]?.message;
      if (error) notify({ title: "Couldn't delete the comment", body: error.replace(/^gh: /, ""), level: "error" });
      else notify({ title: `Comment deleted: ${pr.repo} #${pr.number}`, level: "success", timeout: 3000 });
      this.deleting = null;
      this.deleteAsk = null;
      if (!error) this.loadDetails(pr, cx);
      cx.notify();
    });
  }

  deleteControl(c, t) {
    if (!this.me || c.author?.login !== this.me || c.kind === "review" || !this.commentPr) return null;
    if (this.deleting === c.id) return div().flex_none().text_size(11).text_color(t.dim).child("Deleting...");
    if (this.editing?.id === c.id) return null;
    if (this.deleteAsk === c.id) return h_flex().flex_none().gap(6).items_center()
      .child(div().text_size(11).text_color(RED).child("Delete it for good?"))
      .child(this.smallButton(`del-yes-${c.id}`, t, (cx) => this.deleteComment(c, cx), { label: "Delete", color: RED, tip: "Delete this comment on GitHub" }))
      .child(this.smallButton(`del-no-${c.id}`, t, (cx) => { this.deleteAsk = null; cx.notify(); }, { label: "Keep" }));
    return h_flex().flex_none().gap(4).items_center()
      .child(this.smallButton(`edit-${c.id}-link`, t, (cx) => this.startEdit(c, cx), { icon: "mods/workspace-chrome/square-pen.svg", tip: "Edit" }))
      .child(this.smallButton(`del-${c.id}`, t, (cx) => { this.deleteAsk = c.id; cx.notify(); }, { icon: "mods/github-prs/trash.svg", tip: "Delete", danger: true }));
  }

  smallButton(id, t, onClick, { icon, label, color, tip, danger } = {}) {
    return h_flex().id(id).flex_none().h(22).gap(4).items_center().justify_center().rounded(5).cursor_pointer()
      .when(Boolean(icon) && !label, (el) => el.w(22))
      .when(Boolean(label), (el) => el.px(8))
      .bg(t.raised).border_1().border_color(color ? `${color}80` : t.border).text_color(color ?? t.muted)
      .hover((s) => s.bg(t.hover).text_color(danger ? RED : color ?? t.foreground).border_color(danger ? `${RED}80` : t.accent))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .when(Boolean(icon), (el) => el.child(svg(icon).size(12)))
      .when(Boolean(label), (el) => el.child(div().text_size(11).font_weight(600).child(label)));
  }

  pendingFor(pr) {
    return this.pending.get(keyOf(pr)) ?? [];
  }

  startLine(pr, path, at, shift, cx) {
    const key = `${keyOf(pr)}|${path}|${at.side}|${at.line}`;
    const d = this.drafting;
    if (shift && d && keyOf(d.pr) === keyOf(pr) && d.path === path) {
      const anchor = d.anchor;
      if (anchor.hunk !== at.hunk) {
        this.drafting = { ...d, error: "A comment can only cover lines in one hunk." };
        cx.notify();
        return;
      }
      const [first, last] = anchor.idx <= at.idx ? [anchor, at] : [at, anchor];
      this.drafting = { ...d, key: `${keyOf(pr)}|${path}|${last.side}|${last.line}`, line: last.line, side: last.side, idx: last.idx,
        start: first.idx === last.idx ? null : first, error: null };
      cx.notify();
      return;
    }
    if (d?.key === key && !d.start) return;
    this.drafting = { key, pr, path, line: at.line, side: at.side, idx: at.idx, start: null, anchor: at, error: null };
    this.lineBox.set_value("");
    cx.notify();
  }

  rangeText(c) {
    return c.start ? `lines ${c.start.line} to ${c.line}` : `line ${c.line}`;
  }

  queueLine(cx) {
    const d = this.drafting;
    const body = (this.lineBox.value() ?? "").trim();
    if (!body) { this.drafting = { ...d, error: "Write a comment first." }; cx.notify(); return; }
    this.pending.set(keyOf(d.pr), [...this.pendingFor(d.pr), { id: `${Date.now()}`, path: d.path, line: d.line, side: d.side, start: d.start, body }]);
    this.drafting = null;
    cx.notify();
  }

  dropPending(pr, id, cx) {
    this.pending.set(keyOf(pr), this.pendingFor(pr).filter((c) => c.id !== id));
    cx.notify();
  }

  postLine(cx) {
    const d = this.drafting;
    const body = (this.lineBox.value() ?? "").trim();
    const head = this.details.get(keyOf(d.pr))?.head;
    if (!body) { this.drafting = { ...d, error: "Write a comment first." }; cx.notify(); return; }
    if (!head) return;
    this.postingLine = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const range = d.start ? ["-F", `start_line=${d.start.line}`, "-f", `start_side=${d.start.side}`] : [];
        const r = await exec("gh", ["api", "-X", "POST", `repos/${d.pr.owner}/${d.pr.repo}/pulls/${d.pr.number}/comments`,
          "-f", `body=${body}`, "-f", `commit_id=${head}`, "-f", `path=${d.path}`, ...range, "-F", `line=${d.line}`, "-f", `side=${d.side}`], { timeout: 30000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "GitHub refused the comment");
        notify({ title: `Comment posted: ${d.pr.repo} #${d.pr.number}`, body: `${d.path}, ${this.rangeText(d)}`, level: "success", timeout: 3000 });
        if (this.drafting?.key === d.key) this.drafting = null;
        this.loadDetails(d.pr, cx);
      } catch (e) {
        if (this.drafting?.key === d.key) this.drafting = { ...this.drafting, error: String(e?.message ?? e).replace(/^gh: /, "") };
      } finally {
        this.postingLine = false;
        cx.notify();
      }
    });
  }

  lineExtras(pr, path, t) {
    if (!pr || !path) return null;
    const detail = this.details.get(keyOf(pr));
    const threads = new Map();
    for (const th of detail?.threads ?? []) {
      if (th.path !== path || th.isResolved || !th.line) continue;
      threads.set(th.line, [...(threads.get(th.line) ?? []), th]);
    }
    const pending = new Map();
    for (const c of this.pendingFor(pr)) {
      if (c.path !== path) continue;
      const k = `${c.side}|${c.line}`;
      pending.set(k, [...(pending.get(k) ?? []), c]);
    }
    return { pr, path, threads, pending };
  }

  lineNotes(extras, line, t) {
    const side = line.kind === "del" ? "LEFT" : "RIGHT";
    const no = side === "LEFT" ? line.oldNo : line.newNo;
    const key = `${keyOf(extras.pr)}|${extras.path}|${side}|${no}`;
    const threads = side === "RIGHT" ? extras.threads.get(no) ?? [] : [];
    const pending = extras.pending.get(`${side}|${no}`) ?? [];
    const drafting = this.drafting?.key === key;
    if (!threads.length && !pending.length && !drafting) return null;
    const note = (id, who, text, color, extra, editing = null) => v_flex().id(id).flex_none().mx(10).my(3).rounded(6).bg(t.background).border_1().border_color(color ?? t.border)
      .font_family(".SystemUIFont").text_size(12)
      .child(h_flex().flex_none().px(8).py(5).gap(6).items_center().rounded_tl(6).rounded_tr(6).bg(t.chrome).border_b(1).border_color(color ?? t.border)
        .child(div().text_size(11).font_weight(800).text_color(color ? AMBER : t.accent).child(who))
        .child(div().flex_1())
        .when(Boolean(extra), (el) => el.child(extra)))
      .child(div().flex_none().w_full().px(10).py(7)
        .when(Boolean(editing), (el) => el.child(editing))
        .when(!editing, (el) => el.child(div().w_full().text_size(12.5).text_color(t.foreground).child(this.richBody(`${id}-body`, text, t)))));
    return v_flex().flex_none().py(2)
      .children(threads.flatMap((th) => [...th.comments.nodes.map((c) => note(`ln-th-${c.id}`, c.author?.login ?? "ghost", c.body ?? "", null,
        h_flex().gap(8).items_center()
          .when(Boolean(this.deleteControl(c, t)), (el) => el.child(this.deleteControl(c, t)))
          .child(div().text_size(10.5).text_color(t.dim).child(ago(c.createdAt))), this.editArea(c, t))),
        h_flex().flex_none().mx(10).mb(4).justify_end().font_family(".SystemUIFont").child(this.threadActions(th, t))]))
      .children(pending.map((c) => note(`ln-pend-${c.id}`, c.start ? `You, pending, ${this.rangeText(c)}` : "You, pending", c.body, `${AMBER}99`,
        this.editing?.id === c.id ? null : h_flex().gap(4).items_center()
          .child(this.smallButton(`ln-edit-${c.id}`, t, (cx) => this.startEdit({ ...c, pendingOf: extras.pr }, cx), { icon: "mods/workspace-chrome/square-pen.svg", tip: "Edit" }))
          .child(this.smallButton(`ln-drop-${c.id}`, t, (cx) => this.dropPending(extras.pr, c.id, cx), { icon: "mods/github-prs/trash.svg", tip: "Remove from your review", danger: true })),
        this.editArea(c, t))))
      .when(drafting, (el) => el.child(v_flex().id("ln-draft").flex_none().mx(10).my(4).p(8).gap(6).rounded(6).bg(t.chrome).border_1().border_color(t.accent)
        .font_family(".SystemUIFont").text_size(12)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(div().text_size(11).text_color(t.dim).child(`${extras.path}, ${this.rangeText(this.drafting)}${side === "LEFT" && !this.drafting.start ? " (removed)" : ""}${this.drafting.start ? "" : ". Shift-click another line to cover several."}`))
        .child(div().id("ln-draft-box").w_full().p(6).rounded(5).bg(t.background).border_1().border_color(t.input).cursor_text()
          .child(Textarea.new(this.lineBox).w_full().text_size(12.5).text_color(t.foreground)))
        .when(Boolean(this.drafting?.error), (box) => box.child(div().text_size(11.5).text_color(RED).child(this.drafting?.error ?? "")))
        .child(h_flex().gap(6).justify_end()
          .child(this.button("ln-cancel", "Cancel", t, (cx) => { this.drafting = null; cx.notify(); }))
          .child(this.button("ln-now", this.postingLine ? "Posting..." : "Comment now", t, (cx) => { if (!this.postingLine) this.postLine(cx); },
            { tip: "Post this comment on its own, right away" }))
          .child(this.button("ln-queue", "Add to review", t, (cx) => this.queueLine(cx),
            { primary: true, color: t.accent, tip: "Keep it until you Approve, Request changes or Comment; it's posted with that review" })))));
  }

  loadCache(cx) {
    cx.spawn(async (cx) => {
      const names = await readdir(`${appHome()}/${GUIDE_DIR}`).catch(() => []);
      this.usage = JSON.parse((await readFile(`${appHome()}/${GUIDE_DIR}/${USAGE_FILE}`, "utf8").catch(() => null)) ?? "[]");
      this.cached = new Set(names);
      cx.notify();
    });
  }

  hasGuide(pr) {
    return Boolean(pr.head) && this.cached.has(this.guidePath(pr).split("/").pop());
  }

  open(pr, cx) {
    this.file = null;
    if (this.details.get(keyOf(pr))?.head !== pr.head) this.loadDetails(pr, cx);
    this.loadGuide(pr, cx);
    this.loadOldGuide(pr, cx);
  }

  guidePath(pr) {
    return `${appHome()}/${GUIDE_DIR}/${pr.owner}-${pr.repo}-${pr.number}-${pr.head.slice(0, 12)}.json`;
  }

  loadDetails(pr, cx) {
    const key = keyOf(pr);
    this.details.set(key, { head: pr.head, loading: true, files: [], threads: [], comments: [] });
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const [filesOut, commentsOut] = await Promise.all([
          exec("gh", ["api", `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/files?per_page=100`, "--paginate", "--jq",
            ".[] | {filename, status, additions, deletions, patch, previous_filename}"], { timeout: 60000 }),
          exec("gh", ["api", "graphql", "-f", `query=${COMMENTS_QUERY}`, "-f", `owner=${pr.owner}`, "-f", `repo=${pr.repo}`, "-F", `number=${pr.number}`], { timeout: 60000 }),
        ]);
        if (filesOut.code !== 0) throw new Error(filesOut.stderr.trim() || "Could not load the files");
        const files = filesOut.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line))
          .map((f) => ({ ...f, lines: parsePatch(f.patch) }));
        const node = commentsOut.code === 0 ? JSON.parse(commentsOut.stdout).data?.repository?.pullRequest : null;
        const body = node?.body ?? "";
      const live = node ? { id: node.id, state: node.state, draft: node.isDraft, canLabel: node.viewerCanLabel, labels: node.labels?.nodes ?? [],
        mergeState: node.mergeStateStatus, canUpdate: node.viewerCanUpdateBranch, canAuto: node.viewerCanEnableAutoMerge, canStopAuto: node.viewerCanDisableAutoMerge,
        base: node.baseRefName, queue: Boolean(node.mergeQueue), queueEntry: node.mergeQueueEntry,
        method: node.repository?.squashMergeAllowed ? "SQUASH" : node.repository?.mergeCommitAllowed ? "MERGE" : node.repository?.rebaseMergeAllowed ? "REBASE" : null, decision: node.reviewDecision, inQueue: node.isInMergeQueue, autoMerge: Boolean(node.autoMergeRequest) } : null;
        const comments = [
          ...(node?.comments.nodes ?? []).map((c) => ({ ...c, at: c.createdAt, kind: "comment" })),
          ...(node?.reviews.nodes ?? []).filter((r) => r.body || r.state !== "COMMENTED").map((r) => ({ ...r, at: r.submittedAt, kind: "review" })),
        ].sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
        const threads = (node?.reviewThreads.nodes ?? []).filter((th) => th.comments.nodes.length);
        const reviewers = reviewersOf(node).filter((r) => r.name !== pr.author);
        this.details.set(key, { head: pr.head, loading: false, files, comments, threads, body, live, reviewers, runs: runsOf(node), error: null });
        const reviewed = this.reviewBase(pr, this.details.get(key));
        if (reviewed) this.loadSince(pr, reviewed, cx);
      } catch (e) {
        this.details.set(key, { head: pr.head, loading: false, files: [], comments: [], threads: [], error: String(e?.message ?? e) });
      }
      cx.notify();
    });
  }

  reviewBase(pr, detail) {
    const oid = this.myReview(detail)?.commit?.oid;
    return oid && oid !== pr.head ? oid : null;
  }

  sinceKey(pr, base) {
    return `${keyOf(pr)}@${base}..${pr.head}`;
  }

  loadSince(pr, base, cx) {
    const key = this.sinceKey(pr, base);
    if (!base || base === pr.head || this.since.has(key)) return;
    this.since.set(key, { loading: true });
    cx.spawn(async (cx) => {
      const r = await exec("gh", ["api", `repos/${pr.owner}/${pr.repo}/compare/${base}...${pr.head}`, "--jq",
        "{status, ahead_by, files: [.files[]? | {filename, status, additions, deletions, patch, previous_filename}]}"], { timeout: 60000 });
      let entry;
      if (r.code !== 0) entry = /404|not found|no common ancestor/i.test(r.stderr + r.stdout) ? { rewritten: true } : { error: (r.stderr || r.stdout).trim().replace(/^gh: /, "") };
      else {
        const d = JSON.parse(r.stdout);
        entry = d.status === "diverged" ? { rewritten: true } : d.files.length >= 300 ? { capped: true, commits: d.ahead_by }
          : { commits: d.ahead_by, files: d.files.map((f) => ({ ...f, lines: parsePatch(f.patch) })) };
      }
      this.since.set(key, entry);
      cx.notify();
    });
  }

  changedSince(pr, detail, base) {
    const entry = base ? this.since.get(this.sinceKey(pr, base)) : null;
    if (!entry?.files) return entry ?? null;
    const own = new Set((detail?.files ?? []).map((f) => f.filename));
    return { ...entry, files: entry.files.filter((f) => own.has(f.filename) || own.has(f.previous_filename)) };
  }

  loadOldGuide(pr, cx) {
    const key = `${keyOf(pr)}@${pr.head}`;
    if (this.oldGuides.has(key) || !pr.head) return;
    const prefix = `${pr.owner}-${pr.repo}-${pr.number}-`;
    const current = this.guidePath(pr).split("/").pop();
    const names = [...this.cached].filter((n) => n.startsWith(prefix) && n !== current);
    if (!names.length) return;
    this.oldGuides.set(key, null);
    cx.spawn(async (cx) => {
      let best = null;
      for (const name of names) {
        const path = `${appHome()}/${GUIDE_DIR}/${name}`;
        try {
          const guide = JSON.parse(await readFile(path, "utf8"));
          if (guide?.sections && guide.head && (!best || (guide.made ?? "") > (best.guide.made ?? ""))) best = { guide, path };
        } catch (_e) {}
      }
      this.oldGuides.set(key, best);
      if (best) this.loadSince(pr, best.guide.head, cx);
      cx.notify();
    });
  }

  loadGuide(pr, cx) {
    const path = this.guidePath(pr);
    if (this.guides.has(path)) return;
    cx.spawn(async (cx) => {
      const text = await readFile(path, "utf8").catch(() => null);
      if (!text) return;
      try {
        this.guides.set(path, { guide: JSON.parse(text) });
      } catch (_e) {
        this.guides.delete(path);
      }
      cx.notify();
    });
  }

  generate(pr, cx) {
    const path = this.guidePath(pr);
    const detail = this.details.get(keyOf(pr));
    if (!detail?.files.length || this.guides.get(path)?.running) return;
    this.guides.set(path, { running: true, started: Date.now() });
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const input = guideInput({ ...pr, body: detail.body ?? "" }, detail.files);
        const r = await exec("sh", ["-c", 'printf "%s" "$2" | claude -p "$1" --model "$3" --tools "" --strict-mcp-config --no-session-persistence --output-format json',
          "sh", PROMPT, input, MODEL], { timeout: 600000, cwd: appHome() });
        const out = JSON.parse(r.stdout || "{}");
        if (r.code !== 0 || out.is_error || !out.result) throw new Error(out.result || r.stderr.trim() || "Claude did not answer");
        const usage = usageOf(out);
        const guide = { ...reconcile(out.result, detail.files), head: pr.head, made: new Date().toISOString(), model: usage.model, usage };
        await mkdir(`${appHome()}/${GUIDE_DIR}`, { recursive: true });
        await writeFile(path, JSON.stringify(guide, null, 2));
        const ledger = `${appHome()}/${GUIDE_DIR}/${USAGE_FILE}`;
        const past = JSON.parse((await readFile(ledger, "utf8").catch(() => null)) ?? "[]");
        this.usage = [...past, { pr: keyOf(pr), head: pr.head, made: guide.made, input: usage.input, output: usage.output, cost: usage.cost }];
        await writeFile(ledger, JSON.stringify(this.usage, null, 2));
        this.cached.add(path.split("/").pop());
        this.guides.set(path, { guide });
      } catch (e) {
        this.guides.set(path, { error: String(e?.message ?? e) });
      }
      cx.notify();
    });
  }

  toggle(set, key, cx) {
    if (set.has(key)) set.delete(key);
    else set.add(key);
    cx.notify();
  }

  draftButton(pr, t) {
    const busy = this.draftSwitching === keyOf(pr);
    if (pr.draft) return this.button("review-ready", busy ? "Marking ready..." : "Ready for review", t, (cx) => this.setDraft(pr, false, cx),
      { primary: true, color: GREEN, tip: "Marks this draft ready for review; GitHub asks its reviewers and code owners" });
    return this.button("review-to-draft", busy ? "Converting..." : "Convert to draft", t, (cx) => this.setDraft(pr, true, cx),
      { tip: pr.inQueue ? "Converts it back to a draft; GitHub takes it out of the merge queue" : "Converts it back to a draft; it can't merge until it's ready again" });
  }

  button(id, label, t, onClick, opts = {}) {
    const color = opts.color ?? t.foreground;
    return h_flex().id(id).flex_none().h(26).px(10).gap(6).items_center().rounded(6).cursor_pointer()
      .border_1().border_color(opts.primary ? color : t.border).bg(opts.primary ? `${color}22` : t.background)
      .hover((s) => s.bg(t.hover))
      .when(Boolean(opts.tip), (el) => el.tooltip(opts.tip))
      .on_click((_e, cx) => onClick(cx))
      .child(div().text_size(12).font_weight(600).text_color(color).child(label));
  }

  usageLine(guide, t) {
    const u = guide.usage;
    if (!u) return div().text_size(11).text_color(t.dim).child(`Made by Claude ${ago(guide.made)}, usage not recorded`);
    const tip = [
      `Model: ${u.model}`,
      `Input: ${u.input.toLocaleString()} tokens (${u.cacheWrite.toLocaleString()} written to cache, ${u.cacheRead.toLocaleString()} read from cache, ${u.fresh.toLocaleString()} uncached)`,
      `Output: ${u.output.toLocaleString()} tokens`,
      `About ${dollars(u.cost)} at API prices. On a Claude subscription it counts toward your plan's usage limits instead of being billed.`,
    ].join("\n");
    return h_flex().id("guide-usage").gap(8).items_center().text_size(11).text_color(t.dim).tooltip(tip)
      .child(div().child(`Made by Claude ${ago(guide.made)}`))
      .child(div().font_weight(700).text_color(t.muted).child(`${tokens(u.input)} in, ${tokens(u.output)} out`))
      .child(div().child(`${Math.round(u.ms / 1000)}s`));
  }

  patchLines(lines, limit, t, more = null, extras = null) {
    const font = settings().font_family ?? "JetBrains Mono";
    const size = Math.max(11, Math.min(14, Number(settings().font_size) || 12.5) - 0.5);
    const num = (n, on = false) => div().w(42).flex_none().text_right().pr(8).text_color(on ? t.accent_foreground : t.dim)
      .when(on, (el) => el.bg(t.accent).font_weight(700)).child(n === undefined ? "" : String(n));
    const commentable = extras && extras.pr && !extras.closed;
    const d = commentable && this.drafting && keyOf(this.drafting.pr) === keyOf(extras.pr) && this.drafting.path === extras.path ? this.drafting : null;
    const from = d ? (d.start ?? d).idx : -1;
    const to = d ? d.idx : -1;
    let hunk = 0;
    const hunks = lines.map((line) => (line.kind === "hunk" ? ++hunk : hunk));
    return v_flex().flex_none().py(4).font_family(font).text_size(size)
      .children(lines.slice(0, limit).map((line, idx) => {
        if (line.kind === "hunk") return div().flex_none().px(10).py(2).mt(4).bg(`${t.accent}14`).text_color(t.muted).truncate().child(line.text);
        if (line.kind === "note") return div().flex_none().px(10).text_color(t.dim).child(line.text);
        const bg = line.kind === "add" ? `${GREEN}24` : line.kind === "del" ? `${RED}24` : null;
        const fg = line.kind === "add" ? GREEN : line.kind === "del" ? RED : t.dim;
        const picked = idx >= from && idx <= to;
        const row = h_flex().flex_none().items_start().when(Boolean(bg) && !picked, (el) => el.bg(bg))
          .when(picked, (el) => el.bg(`${t.accent}59`))
          .child(num(line.oldNo, picked))
          .child(num(line.newNo, picked))
          .child(div().w(14).flex_none().text_color(fg).child(line.kind === "add" ? "+" : line.kind === "del" ? "-" : ""))
          .child(div().flex_1().min_w(0).pr(10).whitespace_normal().text_color(t.foreground).child(line.text.replace(/\t/g, "  ") || " "));
        if (!commentable) return row;
        const side = line.kind === "del" ? "LEFT" : "RIGHT";
        const no = side === "LEFT" ? line.oldNo : line.newNo;
        const notes = this.lineNotes(extras, line, t);
        const clickable = row.id(`ln-${extras.path}-${side}-${no}`).cursor_pointer()
          .when(!picked, (el) => el.hover((s) => s.bg(`${t.accent}1f`)))
          .on_click((e, cx) => this.startLine(extras.pr, extras.path, { line: no, side, idx, hunk: hunks[idx] }, Boolean(e?.modifiers?.shift), cx));
        return notes ? v_flex().flex_none().child(clickable).child(notes) : clickable;
      }))
      .when(Boolean(more), (el) => el.child(h_flex().px(10).py(6).child(more)))
      .when(!more && lines.length > limit, (el) => el.child(div().px(10).py(6).text_size(12).text_color(t.dim)
        .child(`${lines.length - limit} more lines not shown here.${limit < MAX_PATCH_LINES ? " Open the file in the Diff tab to see them." : ""}`)));
  }

  fileHeader(f, t, extra) {
    const status = { added: ["Added", GREEN], removed: ["Deleted", RED], renamed: ["Renamed", AMBER] }[f.status];
    return h_flex().flex_none().px(10).py(6).gap(8).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(12).font_weight(700).text_color(t.foreground).child(f.filename))
      .when(Boolean(status), (el) => el.child(div().flex_none().px(6).rounded(4).bg(`${status[1]}26`).text_size(10.5).font_weight(700).text_color(status[1]).child(status[0])))
      .child(div().flex_none().text_size(11).text_color(GREEN).child(`+${f.additions}`))
      .child(div().flex_none().text_size(11).text_color(RED).child(`-${f.deletions}`))
      .when(Boolean(extra), (el) => el.child(extra));
  }

  guideTab(pr, detail, t) {
    const path = this.guidePath(pr);
    const state = this.guides.get(path);
    const intro = (title, text, action) => v_flex().flex_none().m(16).p(16).gap(10).rounded(8).border_1().border_color(t.border).bg(t.chrome)
      .child(div().text_size(14).font_weight(700).text_color(t.foreground).child(title))
      .child(div().text_size(12.5).text_color(t.muted).child(text))
      .when(Boolean(action), (el) => el.child(h_flex().gap(8).child(action)));
    if (detail?.loading) return intro("Loading the diff...", "Fetching the changed files from GitHub.");
    if (detail?.error) return intro("Could not load this pull request", detail.error,
      this.button("guide-reload", "Try again", t, (cx) => this.loadDetails(pr, cx)));
    if (state?.running) {
      const secs = Math.round((Date.now() - state.started) / 1000);
      return intro(`Writing the guide... ${secs}s`, `Claude (${MODEL}) is reading ${plural(detail.files.length, "file")} and grouping them into sections. This usually takes under a minute.`);
    }
    const old = !state?.guide && !state?.running ? this.oldGuides.get(`${keyOf(pr)}@${pr.head}`) : null;
    if (old?.guide) return this.guideBody(pr, detail, old.guide, old.path, t, true);
    if (!state?.guide) {
      const text = `Claude reads this PR's description and diff, splits the change into sections in reading order, and explains why each part exists and what to check. The guide is saved for commit ${pr.head.slice(0, 7)} and made again only after a new push.`;
      return v_flex().flex_none()
        .child(intro("No guide for this commit yet", text,
          this.button("guide-generate", "Generate guide", t, (cx) => this.generate(pr, cx), { primary: true, color: PURPLE })))
        .when(Boolean(state?.error), (el) => el.child(div().mx(16).p(10).rounded(6).bg(`${RED}1f`).text_size(12).text_color(RED).child(`The guide failed: ${state.error}`)));
    }
    return this.guideBody(pr, detail, state.guide, path, t, false);
  }

  guideBody(pr, detail, guide, path, t, stale) {
    const files = new Map((detail?.files ?? []).map((f) => [f.filename, f]));
    const base = stale ? guide.head : this.reviewBase(pr, detail);
    const since = this.changedSince(pr, detail, base);
    const changed = new Set((since?.files ?? []).map((f) => f.filename));
    const tag = stale ? "Changed since the guide" : "Changed since your review";
    const banner = !stale ? null : v_flex().flex_none().gap(8).p(12).rounded(8).bg(`${AMBER}1f`).border_1().border_color(`${AMBER}66`)
      .child(div().text_size(12.5).font_weight(700).text_color(AMBER).child(`This guide was made for commit ${guide.head.slice(0, 7)}, before the latest push.`))
      .child(div().text_size(12).text_color(t.muted).child(since?.loading ? "Checking what changed since..."
        : since?.rewritten ? "The branch was rewritten since (a force push), so its changes can't be matched to this guide."
        : since?.capped ? `${plural(since.commits ?? 0, "new commit")} since, too many changed files for GitHub to list, so changed files aren't marked.`
        : since?.files ? `${plural(since.commits ?? 0, "new commit")} since, changing ${plural(since.files.length, "file")} of this PR again; they're marked "${tag}" below.`
        : since?.error ?? ""))
      .child(h_flex().gap(8).child(this.button("guide-refresh-stale", "Make a guide for the latest commit", t, (cx) => this.generate(pr, cx), { primary: true, color: PURPLE })));
    return v_flex().flex_none().p(16).gap(14)
      .when(Boolean(banner), (el) => el.child(banner))
      .child(v_flex().flex_none().gap(8).p(14).rounded(8).bg(`${PURPLE}14`).border_1().border_color(`${PURPLE}55`)
        .child(h_flex().gap(8).items_center()
          .child(div().text_size(10.5).font_weight(800).text_color(PURPLE).child("SUMMARY"))
          .child(div().flex_1())
          .child(this.usageLine(guide, t))
          .when(!stale, (el) => el.child(this.button("guide-again", "Make again", t, (cx) => { this.guides.delete(path); this.generate(pr, cx); }, { tip: "Write a new guide for this commit" }))))
        .child(div().text_size(13).text_color(t.foreground).child(guide.summary)))
      .children(guide.sections.map((s, i) => {
        const key = `${path}:${i}`;
        const open = s.supporting ? this.folded.has(key) : !this.folded.has(key);
        const adds = s.files.reduce((n, p) => n + (files.get(p)?.additions ?? 0), 0);
        const dels = s.files.reduce((n, p) => n + (files.get(p)?.deletions ?? 0), 0);
        return v_flex().flex_none().rounded(8).border_1().border_color(t.border).bg(t.background)
          .child(h_flex().id(`section-${i}`).flex_none().px(12).py(10).gap(10).items_center().cursor_pointer().rounded_tl(8).rounded_tr(8)
            .bg(t.chrome).hover((st) => st.bg(t.hover))
            .on_click((_e, cx) => this.toggle(this.folded, key, cx))
            .child(svg(`mods/workspace-chrome/${open ? "chevron-down" : "chevron-right"}.svg`).size(14).text_color(t.dim))
            .child(div().flex_none().size(22).rounded_full().bg(s.supporting ? t.hover : `${PURPLE}33`).flex().items_center().justify_center()
              .text_size(11).font_weight(800).text_color(s.supporting ? t.dim : PURPLE).child(String(i + 1)))
            .child(div().flex_1().min_w(0).text_size(13).font_weight(700).text_color(t.foreground).child(s.title))
            .when(s.supporting, (el) => el.child(div().flex_none().px(6).rounded(4).bg(t.hover).text_size(10.5).font_weight(700).text_color(t.dim).child("Supporting")))
            .child(div().flex_none().text_size(11).text_color(t.dim).child(plural(s.files.length, "file")))
            .child(div().flex_none().text_size(11).text_color(GREEN).child(`+${adds}`))
            .child(div().flex_none().text_size(11).text_color(RED).child(`-${dels}`)))
          .child(div().flex_none().px(12).py(10).text_size(12.5).text_color(t.muted).child(s.why))
          .when(open, (el) => el.children(s.files.map((p) => files.get(p)).filter(Boolean).map((f) => {
            const fileKey = `${path}:${f.filename}`;
            const whole = this.openFiles.has(fileKey);
            const limit = whole ? MAX_FILE_SHOWN : FILE_PREVIEW_LINES;
            const jumpButton = this.button(`guide-open-${f.filename}`, "Open in Diff", t, (cx) => { this.tab = "diff"; this.file = f.filename; cx.notify(); });
            const jump = changed.has(f.filename) ? h_flex().flex_none().gap(8).items_center()
              .child(div().flex_none().px(6).rounded(4).bg(`${AMBER}26`).text_size(10.5).font_weight(700).text_color(AMBER).child(tag)).child(jumpButton) : jumpButton;
            return v_flex().flex_none().border_t(1).border_color(t.border)
              .child(this.fileHeader(f, t, jump))
              .when(!f.patch, (x) => x.child(div().px(10).pb(8).text_size(12).text_color(t.dim).child("No text diff: binary or too large to show.")))
              .when(Boolean(f.patch), (x) => x.child(this.patchLines(f.lines, limit, t, f.lines.length > limit && limit < MAX_FILE_SHOWN
                ? this.button(`guide-more-${f.filename}`, `Show ${Math.min(f.lines.length, MAX_FILE_SHOWN) - limit} more lines`, t, (cx) => this.toggle(this.openFiles, fileKey, cx))
                : null)));
          })));
      }));
  }

  diffTab(pr, detail, t) {
    const all = detail?.files ?? [];
    if (detail?.loading) return div().p(16).text_size(12).text_color(t.dim).child("Loading the diff...");
    if (!all.length) return div().p(16).text_size(12).text_color(t.dim).child(detail?.error ?? "No changed files.");
    const base = this.reviewBase(pr, detail);
    const since = this.changedSince(pr, detail, base);
    const k = keyOf(pr);
    const sinceOn = Boolean(base) && (this.sinceView.has(k) ? this.sinceView.get(k) : Boolean(pr.again));
    const narrowed = sinceOn && Boolean(since?.files?.length);
    const files = narrowed ? since.files : all;
    const commentPr = narrowed ? null : this.commentPr;
    const hint = commentPr ? "Click a line to comment; Shift-click another to cover several."
      : narrowed ? "Only what changed since your review. Switch to All changes to comment." : null;
    const selected = files.find((f) => f.filename === this.file) ?? files[0];
    const pill = (id, label, on, onClick) => div().id(id).flex_none().h(26).px(10).flex().items_center().rounded(6).cursor_pointer().text_size(12)
      .font_weight(on ? 700 : 500).bg(on ? `${t.accent}33` : "#00000000").text_color(on ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)).child(label);
    const sinceLabel = !since || since.loading ? "Since your review: checking..."
      : since.rewritten ? "Since your review: branch rewritten"
      : since.capped ? "Since your review: too many changes to compare"
      : since.error ? "Since your review: couldn't compare"
      : `Since your review on ${base.slice(0, 7)} · ${plural(since.files.length, "file")}`;
    const bar = !base ? null : h_flex().flex_none().mx(12).mt(10).p(3).gap(3).items_center().rounded(8).bg(t.chrome).border_1().border_color(t.border)
      .child(pill("diff-all", `All changes · ${plural(all.length, "file")}`, !sinceOn, (cx) => { this.sinceView.set(k, false); this.file = null; cx.notify(); }))
      .child(pill("diff-since", sinceLabel, sinceOn, (cx) => { this.sinceView.set(k, true); this.file = null; cx.notify(); }))
      .when(sinceOn && Boolean(since?.rewritten), (el) => el.child(div().px(8).text_size(11.5).text_color(AMBER).child("A force push replaced the commit you reviewed, so this shows all changes.")))
      .when(sinceOn && Boolean(since?.files) && !since.files.length, (el) => el.child(div().px(8).text_size(11.5).text_color(t.dim).child("None of this PR's files changed since; the new commits only brought in the base branch.")));
    const row = (f) => {
      const on = f === selected;
      const name = f.filename.split("/").pop();
      const dir = f.filename.slice(0, f.filename.length - name.length);
      return v_flex().id(`file-${f.filename}`).flex_none().px(8).py(5).rounded(6).cursor_pointer()
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => { this.file = f.filename; cx.notify(); })
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(12).font_weight(on ? 700 : 500).text_color(f.status === "removed" ? t.dim : t.foreground).child(name))
          .child(div().flex_none().text_size(10.5).text_color(GREEN).child(`+${f.additions}`))
          .child(div().flex_none().text_size(10.5).text_color(RED).child(`-${f.deletions}`)))
        .when(Boolean(dir), (el) => el.child(div().truncate().text_size(10.5).text_color(t.dim).child(dir)));
    };
    const body = h_flex().flex_1().min_h(0).items_start().p(12).gap(10).h_full()
      .child(v_flex().w(280).flex_none().h_full().min_h(0).id("review-files").overflow_y_scrollbar().gap(2).pr(6).children(files.map(row)))
      .child(v_flex().flex_1().min_w(0).h_full().min_h(0).rounded(8).border_1().border_color(t.border).bg(t.background)
        .child(div().flex_none().border_b(1).border_color(t.border).child(this.fileHeader(selected, t, hint ? div().flex_none().text_size(11).text_color(t.dim).child(hint) : null)))
        .child(v_flex().id(`review-patch-${selected.filename}`).flex_1().min_h(0).overflow_y_scrollbar()
          .when(!selected.patch, (el) => el.child(div().p(10).text_size(12).text_color(t.dim).child("No text diff: binary or too large to show.")))
          .when(Boolean(selected.patch), (el) => el.child(this.patchLines(selected.lines, MAX_PATCH_LINES, t, null, this.lineExtras(commentPr, selected.filename, t))))));
    return bar ? v_flex().flex_1().min_h(0).h_full().child(bar).child(body) : body;
  }

  richBody(id, text, t) {
    const blocks = taskBlocks(text);
    const tasks = blocks.filter((b) => b.task);
    if (!tasks.length) return TextView.markdown(id, text).selectable(true);
    const done = tasks.filter((b) => b.done).length;
    return v_flex().w_full().gap(6)
      .child(h_flex().flex_none().gap(8).items_center()
        .child(div().w(90).h(5).rounded(3).bg(t.hover).child(div().h_full().rounded(3).bg(GREEN).w(Math.round((90 * done) / tasks.length))))
        .child(div().text_size(11.5).font_weight(700).text_color(done === tasks.length ? GREEN : t.muted).child(`${done} of ${tasks.length} done`)))
      .children(blocks.map((b, i) => (!b.task ? TextView.markdown(`${id}-${i}`, b.text).selectable(true)
        : h_flex().flex_none().w_full().pl(b.indent * 18).gap(8).items_start()
          .child(div().flex_none().mt(1).size(16).rounded(4).flex().items_center().justify_center()
            .when(b.done, (el) => el.bg(GREEN).border_1().border_color(GREEN).child(svg("mods/workspace-chrome/check.svg").size(12).text_color("#0d1117")))
            .when(!b.done, (el) => el.border_2().border_color(t.muted)))
          .child(div().flex_1().min_w(0).text_color(b.done ? t.muted : t.foreground).child(TextView.markdown(`${id}-${i}`, b.text).selectable(true))))));
  }

  descriptionTab(pr, detail, t) {
    const note = (text) => div().p(16).text_size(12.5).text_color(t.dim).child(text);
    if (!detail || detail.loading) return note("Loading the description...");
    const body = (detail.body ?? "").replace(/<!--[\s\S]*?-->/g, "").trim();
    if (!body) return note(detail.error ? "Couldn't load this pull request." : "No description.");
    return div().p(16).child(v_flex().rounded(8).border_1().border_color(t.border).bg(t.background)
      .child(h_flex().flex_none().px(12).py(6).gap(8).items_center().rounded_tl(8).rounded_tr(8).bg(t.chrome).border_b(1).border_color(t.border)
        .child(div().flex_none().text_size(11.5).font_weight(800).text_color(t.accent).child(pr.yours ? "You" : pr.author))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(`opened ${ago(pr.createdAt)}`))
        .child(div().flex_1())
        .child(this.button("description-github", "Edit on GitHub", t, () => openUrl(pr.url)))
      )
      .child(div().flex_none().px(14).py(12).w_full().text_size(13).text_color(t.foreground).child(this.richBody(`pr-body-${keyOf(pr)}`, body, t))));
  }

  commentCard(c, t, where) {
    const bot = isBot(c.author);
    const open = !bot || this.openComments.has(c.id);
    const state = c.kind === "review" ? { APPROVED: ["Approved", GREEN], CHANGES_REQUESTED: ["Changes requested", RED], DISMISSED: ["Dismissed", t.dim] }[c.state] : null;
    const body = (c.body ?? "").length > MAX_BODY ? `${c.body.slice(0, MAX_BODY)}\n\n...` : (c.body ?? "");
    return v_flex().flex_none().rounded(8).border_1().border_color(t.border).bg(t.background)
      .child(h_flex().id(`comment-${c.id}`).flex_none().px(12).py(6).gap(8).items_center().rounded_tl(8).rounded_tr(8).bg(t.chrome)
        .when(open, (el) => el.border_b(1).border_color(t.border))
        .when(bot, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.toggle(this.openComments, c.id, cx)))
        .when(bot, (el) => el.child(svg(`mods/workspace-chrome/${open ? "chevron-down" : "chevron-right"}.svg`).size(13).text_color(t.dim)))
        .child(div().flex_none().text_size(11.5).font_weight(800).text_color(bot ? t.muted : t.accent).child(c.author?.login ?? "ghost"))
        .when(bot, (el) => el.child(div().flex_none().px(5).rounded(4).bg(t.hover).text_size(10).font_weight(700).text_color(t.dim).child("Bot")))
        .when(Boolean(state), (el) => el.child(div().flex_none().px(6).rounded(4).bg(`${state[1]}26`).text_size(10.5).font_weight(700).text_color(state[1]).child(state[0])))
        .when(Boolean(where), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(where)))
        .when(!where, (el) => el.child(div().flex_1()))
        .when(Boolean(this.deleteControl(c, t)), (el) => el.child(this.deleteControl(c, t)))
        .when(Boolean(c.at ?? c.createdAt), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(ago(c.at ?? c.createdAt)))))
      .when(Boolean(this.editArea(c, t)), (el) => el.child(div().flex_none().px(12).py(10).w_full().child(this.editArea(c, t))))
      .when(!this.editArea(c, t) && open && Boolean(body.trim()), (el) => el.child(div().flex_none().px(12).py(10).w_full().text_size(12.5).text_color(t.foreground)
        .child(this.richBody(`review-body-${c.id}`, body, t))));
  }

  commentsTab(detail, t) {
    if (detail?.loading) return div().p(16).text_size(12).text_color(t.dim).child("Loading comments...");
    const comments = detail?.comments ?? [];
    const threads = detail?.threads ?? [];
    const open = threads.filter((th) => !th.isResolved);
    const resolved = threads.filter((th) => th.isResolved);
    const context = (th) => {
      const hunk = th.first?.nodes?.[0]?.diffHunk;
      if (!hunk) return null;
      const lines = parsePatch(hunk).filter((l) => l.kind !== "hunk").slice(-THREAD_CONTEXT);
      return v_flex().flex_none().rounded(8).border_1().border_color(t.border).bg(t.background)
        .child(h_flex().flex_none().px(10).py(5).gap(8).items_center().border_b(1).border_color(t.border)
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_weight(700).text_color(t.foreground).child(th.path))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(th.line ? `line ${th.line}` : th.originalLine ? `line ${th.originalLine}, outdated` : "outdated")))
        .child(this.patchLines(lines, THREAD_CONTEXT, t));
    };
    const thread = (th) => v_flex().flex_none().gap(6)
      .when(Boolean(context(th)), (el) => el.child(context(th)))
      .child(v_flex().flex_none().gap(6).when(th.isResolved, (el) => el.opacity(0.6))
        .children(th.comments.nodes.map((c, i) => this.commentCard(c, t, i === 0 ? `${th.path}${th.line ? `:${th.line}` : ""}${th.isResolved ? " (resolved)" : ""}` : null))))
      .when(Boolean(this.threadActions(th, t)), (el) => el.child(h_flex().justify_end().child(this.threadActions(th, t))));
    const heading = (text, n) => h_flex().flex_none().mt(6).gap(6).items_center()
      .child(div().text_size(10.5).font_weight(800).text_color(t.dim).child(text))
      .child(div().text_size(10.5).text_color(t.dim).child(String(n)));
    if (!comments.length && !threads.length) return div().p(16).text_size(12).text_color(t.dim).child("No comments yet.");
    return v_flex().flex_none().p(16).gap(8)
      .when(open.length > 0, (el) => el.child(heading("OPEN THREADS", open.length)).children(open.map(thread)))
      .when(comments.length > 0, (el) => el.child(heading("CONVERSATION", comments.length)).children(comments.map((c) => this.commentCard(c, t, null))))
      .when(resolved.length > 0, (el) => el.child(heading("RESOLVED THREADS", resolved.length)).children(resolved.map(thread)));
  }


  myReview(detail) {
    if (!this.me) return null;
    return (detail?.comments ?? []).filter((c) => c.kind === "review" && c.author?.login === this.me && c.state !== "PENDING")
      .sort((a, b) => (a.at ?? "").localeCompare(b.at ?? "")).pop() ?? null;
  }

  ask(pr, event, cx) {
    this.asking = { pr, event, error: null };
    this.reviewBox.set_value("");
    cx.notify();
  }

  send(cx) {
    const { pr, event } = this.asking;
    const body = (this.reviewBox.value() ?? "").trim();
    const lineComments = this.pendingFor(pr);
    if (event !== "APPROVE" && !body && !(event === "COMMENT" && lineComments.length)) {
      this.asking = { ...this.asking, error: "Write a comment first." };
      cx.notify();
      return;
    }
    const detail = this.details.get(keyOf(pr));
    this.sending = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const now = await exec("gh", ["api", `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}`, "--jq", ".head.sha"], { timeout: 30000 });
        if (now.code !== 0) throw new Error(now.stderr.trim() || "Could not read the pull request");
        const head = now.stdout.trim();
        if (!detail?.head || head !== detail.head) {
          this.asking = { ...this.asking, error: `New commits were pushed (now ${head.slice(0, 7)}, you read ${(detail?.head ?? "").slice(0, 7)}). The diff is reloading; look again before you ${EVENTS[event].verb.split(" ")[0]}.` };
          this.loadDetails({ ...pr, head }, cx);
          this.requestRefresh?.(cx);
          return;
        }
        const payload = { event, commit_id: head, ...(body ? { body } : {}), ...(lineComments.length ? { comments: lineComments.map((c) => ({ path: c.path, line: c.line, side: c.side, ...(c.start ? { start_line: c.start.line, start_side: c.start.side } : {}), body: c.body })) } : {}) };
        const file = `${appHome()}/${GUIDE_DIR}/.review-${pr.owner}-${pr.repo}-${pr.number}.json`;
        await mkdir(`${appHome()}/${GUIDE_DIR}`, { recursive: true });
        await writeFile(file, JSON.stringify(payload));
        const r = await exec("gh", ["api", "-X", "POST", `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/reviews`, "--input", file], { timeout: 30000 });
        await writeFile(file, "{}");
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "GitHub refused the review");
        notify({ title: `${EVENTS[event].done}: ${pr.repo} #${pr.number}`, body: pr.title, level: "success", timeout: 4000 });
        this.asking = null;
        this.pending.delete(keyOf(pr));
        this.loadDetails(pr, cx);
        this.requestRefresh?.(cx);
      } catch (e) {
        if (this.asking) this.asking = { ...this.asking, error: String(e?.message ?? e).replace(/^gh: /, "") };
      } finally {
        this.sending = false;
        cx.notify();
      }
    });
  }

  askDialog(t) {
    const { pr, event, error } = this.asking;
    const info = EVENTS[event];
    const merges = event === "APPROVE" && (pr.inQueue || pr.autoMerge);
    const cancel = (cx) => { if (!this.sending) { this.asking = null; cx.notify(); } };
    return div().absolute().top(0).left(0).size_full().bg("#00000080").flex().items_center().justify_center()
      .id("review-ask-backdrop")
      .on_mouse_down("left", (_e, cx) => cancel(cx))
      .child(v_flex().id("review-ask").w(520).p(18).gap(12).rounded(10).bg(t.chrome).border_1().border_color(t.border).shadow_lg()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(div().text_size(15).font_weight(700).text_color(t.foreground).child(`${info.label}: ${pr.owner}/${pr.repo} #${pr.number}?`))
        .child(div().text_size(12.5).text_color(t.muted).child(`${pr.title}, by ${pr.author}. Your review goes on commit ${(this.details.get(keyOf(pr))?.head ?? pr.head ?? "").slice(0, 7)}, the one whose diff you have open.`))
        .when(this.pendingFor(pr).length > 0, (el) => el.child(div().text_size(12).text_color(t.foreground)
          .child(`${plural(this.pendingFor(pr).length, "line comment")} will be posted with it.`)))
        .when(merges, (el) => el.child(div().p(8).rounded(6).bg(`${AMBER}1f`).text_size(12).text_color(AMBER)
          .child(pr.inQueue ? "It's in the merge queue: approving may let it merge." : "Auto-merge is on: approving may merge it right away.")))
        .child(div().id("review-ask-box").w_full().p(8).rounded(6).bg(t.background).border_1().border_color(t.input).cursor_text()
          .child(Textarea.new(this.reviewBox).w_full().text_size(12.5).text_color(t.foreground)))
        .when(Boolean(error), (el) => el.child(div().p(8).rounded(6).bg(`${RED}1f`).text_size(12).text_color(RED).child(error ?? "")))
        .child(h_flex().gap(8).justify_end()
          .child(this.button("review-ask-cancel", "Cancel", t, cancel))
          .child(this.button("review-ask-send", this.sending ? "Sending..." : info.label, t, (cx) => { if (!this.sending) this.send(cx); },
            { primary: true, color: info.color ?? t.accent }))));
  }

  panel(row, t, onClose, linear, checks = null, listed = true) {
    const detail = this.details.get(keyOf(row));
    const live = detail?.live;
    const pr = live ? { ...row, draft: live.draft, decision: live.decision, inQueue: live.inQueue, autoMerge: live.autoMerge } : row;
    const closed = live && live.state !== "OPEN";
    const state = this.guides.get(this.guidePath(pr));
    const counts = {
      guide: state?.guide ? String(state.guide.sections.length) : "",
      diff: String(detail?.files.length ?? pr.files),
      comments: String((detail?.comments.length ?? 0) + (detail?.threads.length ?? 0)),
      checks: checks?.label ?? this.runsLabel(detail?.runs),
      reviewers: detail?.reviewers?.length ? String(detail.reviewers.length) : "",
    };
    const tabs = h_flex().flex_none().px(16).gap(4).items_end().border_b(1).border_color(t.border)
      .children([...REVIEW_TABS, { key: "reviewers", label: "Reviewers" }, { key: "checks", label: "Checks" }, { key: "guide", label: "Guide" }].map((tab) => {
        const on = this.tab === tab.key;
        return h_flex().id(`review-tab-${tab.key}`).flex_none().px(12).py(8).gap(6).items_center().cursor_pointer()
          .border_b(2).border_color(on ? t.accent : `${t.background}00`)
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.tab = tab.key; cx.notify(); })
          .child(div().text_size(12.5).font_weight(on ? 700 : 500).text_color(on ? t.foreground : t.muted).child(tab.label))
          .when(tab.key === "checks" && Boolean(this.checksBadge(pr, detail, t)), (el) => el.child(this.checksBadge(pr, detail, t)))
          .when(tab.key !== "checks" && Boolean(counts[tab.key]), (el) => el.child(div().text_size(11).text_color(t.dim).child(counts[tab.key])));
      }))
      .child(div().flex_1())
      .when(this.usage.length > 0, (el) => el.child(this.spentLabel(t)));
    const decision = { APPROVED: ["Approved", GREEN], CHANGES_REQUESTED: ["Changes requested", RED], REVIEW_REQUIRED: ["Review required", AMBER] }[pr.decision];
    const mine = this.myReview(detail);
    const mineInfo = mine ? { APPROVED: ["You approved", GREEN], CHANGES_REQUESTED: ["You requested changes", RED], COMMENTED: ["You commented", null], DISMISSED: ["Your review was dismissed", null] }[mine.state] : null;
    const canReview = !pr.yours && !pr.draft && !closed;
    this.commentPr = closed ? null : pr;
    const queued = this.pendingFor(pr).length;
    const header = v_flex().flex_none().px(16).pt(12).pb(10).gap(6)
      .child(h_flex().gap(8).items_start()
        .child(div().flex_1().min_w(0).text_size(16).font_weight(700).text_color(t.foreground).child(pr.title))
        .when(pr.yours && !closed, (el) => el.child(this.draftButton(pr, t)))
        .child(this.button("review-github", "Open on GitHub", t, () => openUrl(pr.url)))
        .when(linear, (el) => el.child(this.button("review-linear", "Open in Linear", t, () => openUrl(`https://linear.review/${pr.owner}/${pr.repo}/pull/${pr.number}`),
          { tip: "Opens this PR in Linear Reviews, with Linear's own Guide tab" })))
        .child(div().id("review-close").flex_none().p(5).rounded(5).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Close").on_click((_e, cx) => onClose(cx))
          .child(svg("mods/workspace-chrome/x.svg").size(13))))
      .child(h_flex().gap(8).flex_wrap().items_center().text_size(12).text_color(t.dim)
        .child(div().flex_none().child(`${pr.owner}/${pr.repo}#${pr.number}`))
        .child(div().flex_none().child(pr.yours ? "by you" : `by ${pr.author}`))
        .child(div().flex_none().max_w(260).truncate().child(pr.branch ?? ""))
        .child(div().flex_none().text_color(GREEN).child(`+${pr.additions}`))
        .child(div().flex_none().text_color(RED).child(`-${pr.deletions}`))
        .child(div().flex_none().child(plural(pr.files, "file")))
        .when(pr.draft, (el) => el.child(div().flex_none().px(6).rounded(4).bg(t.hover).child("Draft")))
        .when(Boolean(decision), (el) => el.child(div().flex_none().px(6).rounded(4).bg(`${decision[1]}26`).font_weight(700).text_color(decision[1]).child(decision[0])))
        .when(pr.inQueue, (el) => el.child(div().flex_none().px(6).rounded(4).bg(`${t.accent}26`).font_weight(700).text_color(t.accent).child("In merge queue")))
        .when(!pr.inQueue && pr.autoMerge, (el) => el.child(div().flex_none().px(6).rounded(4).bg(`${t.accent}26`).font_weight(700).text_color(t.accent).child("Auto-merge on")))
        .when(Boolean(closed), (el) => el.child(div().flex_none().px(6).rounded(4).bg(t.hover).font_weight(700).text_color(t.muted).child(live?.state === "MERGED" ? "Merged" : "Closed")))
        .when(!listed && !closed, (el) => el.child(div().flex_none().text_color(t.dim).child("No longer waiting on your review")))
        .when(Boolean(mineInfo), (el) => el.child(div().id("review-mine").flex_none().px(6).rounded(4).bg(`${mineInfo?.[1] ?? "#8b949e"}26`).font_weight(700)
          .text_color(mineInfo?.[1] ?? t.muted).tooltip(`Your latest review, ${ago(mine.at)}`).child(mineInfo?.[0] ?? ""))))
      .when(Boolean(this.botsRow(pr, t)), (el) => el.child(this.botsRow(pr, t)))
      .when(Boolean(this.labelsRow(pr, live, t)), (el) => el.child(this.labelsRow(pr, live, t)))
      .when(Boolean(this.mergeRow(pr, live, t)), (el) => el.child(this.mergeRow(pr, live, t)))
      .when(!canReview && pr.yours && queued > 0, (el) => el.child(h_flex().gap(6).items_center()
        .child(this.button("review-post-own", `Post ${plural(queued, "comment")}`, t, (cx) => this.ask(pr, "COMMENT", cx), { primary: true, color: t.accent }))))
      .when(canReview, (el) => el.child(h_flex().gap(6).items_center()
        .child(this.button("review-approve", "Approve", t, (cx) => this.ask(pr, "APPROVE", cx), { primary: true, color: GREEN }))
        .child(this.button("review-changes", "Request changes", t, (cx) => this.ask(pr, "REQUEST_CHANGES", cx), { color: RED }))
        .child(this.button("review-comment", "Comment", t, (cx) => this.ask(pr, "COMMENT", cx)))
        .when(queued > 0, (row) => row.child(div().text_size(11.5).text_color(AMBER).child(`${plural(queued, "line comment")} waiting to go with your review`)))
        .when(Boolean(detail?.head) && detail.head !== pr.head, (row) => row.child(div().text_size(11.5).text_color(AMBER).child("New commits since this diff loaded; it's reloading.")))));
    const body = this.tab === "diff"
      ? v_flex().flex_1().min_h(0).child(this.diffTab(pr, detail, t))
      : v_flex().id(`review-scroll-${this.tab}-${keyOf(pr)}`).flex_1().min_h(0).overflow_y_scrollbar()
        .child(this.tab === "guide" ? this.guideTab(pr, detail, t) : this.tab === "checks" ? div().p(16).child(checks ? checks.draw() : this.runsList(pr, detail, t))
          : this.tab === "reviewers" ? div().p(16).child(this.reviewersRow(pr, detail, t, pr.yours && !closed))
          : this.tab === "description" ? this.descriptionTab(pr, detail, t) : this.commentsTab(detail, t));
    return v_flex().id("review-panel").flex_1().min_w(0).h_full().min_h(0).rounded(10).bg(t.background).border_1().border_color(t.border)
      .child(header).child(tabs).child(body);
  }

  reviewersRow(pr, detail, t, editable) {
    const list = this.reviewersList(pr, detail, t, editable);
    return editable ? v_flex().gap(12).child(this.reviewerPicker(pr, detail, t)).child(list) : list;
  }

  reviewersList(pr, detail, t, editable) {
    const people = detail?.reviewers;
    const note = (text) => div().text_size(12.5).text_color(t.dim).child(text);
    if (!people) return note(detail?.loading ? "Loading the reviewers..." : "Could not load the reviewers.");
    if (!people.length) return note("No one has reviewed or been asked yet.");
    const tally = Object.entries(REVIEWER_STATES).map(([state, info]) => [people.filter((p) => p.state === state).length, info])
      .filter(([n]) => n > 0);
    return v_flex().gap(8)
      .child(h_flex().gap(12).items_center().text_size(12)
        .children(tally.map(([n, info]) => h_flex().gap(5).items_center()
          .child(svg(info.icon).size(11).text_color(info.color ?? t.muted))
          .child(div().font_weight(700).text_color(info.color ?? t.muted).child(`${n} ${info.label.toLowerCase()}`)))))
      .child(v_flex().rounded(8).border_1().border_color(t.border).children(people.map((p, i) => {
        const info = REVIEWER_STATES[p.state] ?? { label: p.state, color: null, icon: "mods/workspace-chrome/minus.svg" };
        const color = info.color ?? t.muted;
        const label = p.state === "PENDING" && p.again ? "Asked again" : info.label;
        const when = p.state === "PENDING" ? `${p.again ? "asked again" : "asked"}${p.askedAt ? ` ${ago(p.askedAt)}` : ""}` : ago(p.at);
        const waitColor = p.state === "PENDING" && p.askedAt ? ageColor(p.askedAt) : null;
        const tags = [p.codeOwner ? ["Code owner", OWNER_COLOR] : null, p.team ? ["Team", null] : null, p.bot ? ["Bot", null] : null].filter(Boolean);
        const later = p.commentedSince ? `, and commented ${ago(p.commentedSince)}` : "";
        return h_flex().id(`reviewer-${p.name}`).h(40).px(12).gap(10).items_center()
          .when(i > 0, (el) => el.border_t(1).border_color(t.border))
          .child(div().flex_none().size(24).rounded_full().bg(p.team ? t.raised : avatarColor(p.name)).flex().items_center().justify_center()
            .text_size(11).font_weight(800).text_color(p.team ? t.muted : "#ffffff").child(p.name.slice(0, 1).toUpperCase()))
          .child(div().flex_none().text_size(13).font_weight(600).text_color(p.bot ? t.muted : t.foreground).child(p.name))
          .children(tags.map(([tag, tint]) => div().flex_none().px(6).py(1).rounded(4).text_size(10.5).font_weight(700)
            .bg(tint ? `${tint}26` : t.raised).border_1().border_color(tint ? `${tint}66` : t.border).text_color(tint ?? t.muted).child(tag)))
          .child(div().flex_1())
          .child(div().flex_none().text_size(11.5).font_weight(waitColor ? 700 : 400).text_color(waitColor ?? t.dim).child(`${when}${later}`))
          .when(editable && p.requested && !p.bot, (el) => {
            const who = { kind: p.team ? "team" : "user", name: p.team ? p.slug : p.name };
            const busy = this.changingReviewer === `${who.kind}:${who.name}`;
            return el.child(div().id(`reviewer-remove-${p.name}`).flex_none().size(22).rounded(5).border_1().border_color(t.border).cursor_pointer()
              .flex().items_center().justify_center().text_color(busy ? t.dim : t.muted)
              .hover((s) => s.bg(`${RED}1f`).border_color(`${RED}66`).text_color(RED))
              .tooltip(busy ? "Removing..." : "Remove the request")
              .on_click((_e, cx) => this.changeReviewer(pr, who, false, cx))
              .child(svg("mods/workspace-chrome/x.svg").size(11)));
          })
          .child(h_flex().flex_none().w(170).justify_end()
            .child(h_flex().flex_none().gap(5).items_center().px(8).py(2).rounded(10).bg(`${info.color ?? "#8b949e"}1f`).border_1().border_color(`${info.color ?? "#8b949e"}66`)
              .child(svg(info.icon).size(11).text_color(color))
              .child(div().text_size(11.5).font_weight(700).text_color(color).child(label))));
      })));
  }

  runTime(r, now) {
    if (!r.at || r.group === "skipped") return null;
    if (r.end) return { text: span(new Date(r.end) - new Date(r.at)), ms: new Date(r.end) - new Date(r.at) };
    if (r.group === "running") return { text: `${span(now - new Date(r.at))} so far`, ms: now - new Date(r.at) };
    return null;
  }

  toggleRunSteps(pr, r, cx) {
    const key = String(r.job);
    this.runSteps ??= new Map();
    if (this.runSteps.has(key)) {
      this.runSteps.delete(key);
      cx.notify();
      return;
    }
    this.runSteps.set(key, { loading: true });
    cx.notify();
    cx.spawn(async (cx) => {
      const entry = await fetchSteps(`${pr.owner}/${pr.repo}`, key);
      if (!this.runSteps.has(key)) return;
      this.runSteps.set(key, entry);
      cx.notify();
    });
  }

  checksBadge(pr, detail, t) {
    const runs = detail?.runs;
    const tally = runs?.length
      ? { failed: runs.filter((r) => r.group === "failed").length, running: runs.filter((r) => r.group === "running").length,
          passed: runs.filter((r) => r.group === "passed").length, skipped: runs.filter((r) => r.group === "skipped").length }
      : pr.checks ? { failed: pr.checks.failed, running: pr.checks.running, passed: pr.checks.passed, skipped: pr.checks.skipped } : null;
    if (!tally || tally.failed + tally.running + tally.passed === 0) return null;
    const [color, icon, text, tip] = tally.failed
      ? [RED, "x", String(tally.failed), `${plural(tally.failed, "check")} failing${tally.running ? `, ${tally.running} running` : ""}`]
      : tally.running ? [AMBER, "clock", String(tally.running), `${plural(tally.running, "check")} running, ${tally.passed} passed so far`]
      : [GREEN, "check", String(tally.passed), `All ${plural(tally.passed, "check")} passed${tally.skipped ? ` (${tally.skipped} skipped)` : ""}`];
    return h_flex().id("checks-tab-badge").flex_none().h(18).px(6).gap(4).items_center().rounded(9).bg(`${color}26`).border_1().border_color(`${color}66`)
      .tooltip(tip)
      .child(svg(`mods/workspace-chrome/${icon}.svg`).size(11).text_color(color))
      .child(div().text_size(11).font_weight(800).text_color(color).child(text));
  }

  runsLabel(runs) {
    if (!runs?.length) return "";
    const running = runs.filter((r) => r.group === "running").length;
    const failed = runs.filter((r) => r.group === "failed").length;
    if (failed) return `${failed} failed`;
    if (running) return `${running} running`;
    const done = runs.filter((r) => r.group === "passed").length;
    const counted = runs.filter((r) => r.group !== "skipped").length;
    return `${done}/${counted}`;
  }

  runsList(pr, detail, t) {
    const runs = detail?.runs;
    if (!runs) return div().text_size(12.5).text_color(t.dim).child(detail?.loading ? "Loading the checks..." : "Could not load the checks.");
    if (!runs.length) return div().text_size(12.5).text_color(t.dim).child("No checks on the latest commit.");
    this.runsOpen ??= new Set();
    const now = Date.now();
    const timed = runs.filter((r) => r.at && r.group !== "skipped");
    const first = timed.map((r) => r.at).sort()[0];
    const still = timed.some((r) => !r.end);
    const last = timed.map((r) => r.end).filter(Boolean).sort().pop();
    const longest = timed.map((r) => ({ r, time: this.runTime(r, now) })).filter((x) => x.time).sort((a, b) => b.time.ms - a.time.ms)[0];
    const overall = first ? (still ? `Running for ${span(now - new Date(first))}` : last ? `Took ${span(new Date(last) - new Date(first))} from first start to last finish` : null) : null;
    return v_flex().gap(12)
      .when(Boolean(overall), (el) => el.child(h_flex().gap(10).items_center().px(10).py(7).rounded(7).bg(t.chrome).border_1().border_color(t.border).text_size(12)
        .child(svg("mods/workspace-chrome/clock.svg").size(12).text_color(still ? AMBER : t.muted))
        .child(div().font_weight(700).text_color(still ? AMBER : t.foreground).child(overall))
        .when(Boolean(longest), (row) => row.child(div().text_color(t.dim).child(`longest: ${longest.r.name}, ${longest.time.text}`)))))
      .children(RUN_GROUPS.map((g) => {
      const items = runs.filter((r) => r.group === g.key);
      if (!items.length) return null;
      const key = `${keyOf(pr)}:${g.key}`;
      const open = g.key === "failed" || g.key === "running" ? !this.runsOpen.has(key) : this.runsOpen.has(key);
      const color = g.color ?? t.muted;
      return v_flex().gap(4)
        .child(h_flex().id(`runs-${g.key}`).gap(6).items_center().cursor_pointer().text_size(11.5).font_weight(800).text_color(color)
          .on_click((_e, cx) => { if (this.runsOpen.has(key)) this.runsOpen.delete(key); else this.runsOpen.add(key); cx.notify(); })
          .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(10).text_color(t.dim))
          .child(div().child(`${g.label.toUpperCase()} ${items.length}`)))
        .when(open, (el) => el.children(items.map((r, i) => {
          const shown = Boolean(r.job) && (this.runSteps?.has(String(r.job)) ?? false);
          return v_flex().gap(2).child(h_flex().id(`run-${g.key}-${i}`).gap(8).items_center().px(8).py(5).rounded(6)
          .bg(t.chrome).border_1().border_color(t.border)
          .when(Boolean(r.job), (row) => row.cursor_pointer().hover((s) => s.border_color(t.accent)).tooltip(shown ? "Hide the steps" : "Show the steps")
            .on_click((_e, cx) => this.toggleRunSteps(pr, r, cx)))
          .when(!r.job && Boolean(r.url), (row) => row.cursor_pointer().hover((s) => s.border_color(t.accent)).tooltip("Open on GitHub")
            .on_click(() => openUrl(r.url)))
          .when(Boolean(r.job), (row) => row.child(svg(`mods/workspace-chrome/chevron-${shown ? "down" : "right"}.svg`).size(9).text_color(t.dim)))
          .child(div().flex_none().size(8).rounded_full().bg(color))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(r.name))
          .when(Boolean(r.workflow), (row) => row.child(div().flex_none().max_w(220).truncate().text_size(11).text_color(t.dim).child(r.workflow)))
          .child(div().flex_none().w(96).text_size(11.5).font_weight(600).text_right()
            .text_color(r.group === "running" ? AMBER : t.muted).child(this.runTime(r, now)?.text ?? ""))
          .when(Boolean(r.job) && Boolean(r.url), (row) => row.child(div().id(`run-open-${g.key}-${i}`).flex_none().px(8).py(2).rounded(5).cursor_pointer()
            .border_1().border_color(t.border).text_size(11).font_weight(600).text_color(t.foreground).hover((s) => s.bg(t.hover)).tooltip("Open on GitHub")
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); openUrl(r.url); })
            .child("Open"))))
          .when(shown, (col) => col.child(stepsBox(`run-steps-${r.job}`, this.runSteps.get(String(r.job)), now, t)));
        })));
    }).filter(Boolean));
  }

  spentLabel(t) {
    const total = this.usage.reduce((n, u) => n + (u.cost ?? 0), 0);
    const month = new Date().toISOString().slice(0, 7);
    const now = this.usage.filter((u) => (u.made ?? "").startsWith(month));
    const monthCost = now.reduce((n, u) => n + (u.cost ?? 0), 0);
    const monthIo = now.reduce((n, u) => n + (u.input ?? 0) + (u.output ?? 0), 0);
    const io = this.usage.reduce((n, u) => n + (u.input ?? 0) + (u.output ?? 0), 0);
    return div().id("review-spent").flex_none().pb(8).text_size(11).text_color(t.dim)
      .tooltip(`This month: about ${dollars(monthCost)} at API prices. In all: ${plural(this.usage.length, "guide")}, ${tokens(io)} tokens, about ${dollars(total)} at API prices.\nOn a Claude subscription, guides count toward your plan's usage limits instead of being billed.`)
      .child(`Guides this month: ${now.length} · ${tokens(monthIo)} tokens`);
  }
}

export { keyOf as reviewKey };
