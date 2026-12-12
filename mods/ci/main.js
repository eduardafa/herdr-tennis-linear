import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, exec, props, checking, setShared, shared, notify, settings } from "herdr";

const IDLE_MS = 60000;
const BUSY_MS = 30000;
const POLL_MS = 500;
const STARTUP_MS = 4000;
const WATCHER_STALE_MS = 150000;
const AFTER_ACTION_MS = 4000;
const TICK_MS = 5000;
const DATA_KEY = "ci.data";
const COUNTS_KEY = "ci.counts";
const REFRESH_KEY = "ci.refresh";
const WATCHER_KEY = "ci.watcher";
const STATES_KEY = "ci.states";
const VIEW = { stack: "tennis-views", child: "tennis-ci" };
const PR_ICON = "mods/workspace-chrome/git-compare.svg";
const CHECK_ICON = "mods/workspace-chrome/check.svg";
const X_ICON = "mods/workspace-chrome/x.svg";
const CLOCK_ICON = "mods/workspace-chrome/clock.svg";
const CIRCLE_ICON = "mods/workspace-chrome/circle-check.svg";
const MINUS_ICON = "mods/workspace-chrome/minus.svg";
const LAYERS_ICON = "mods/workspace-chrome/layers.svg";
const GREEN = "#3fb950";
const RED = "#f85149";
const AMBER = "#d29922";
const LOG_LINES = 14;
const ERROR_LINES = 12;
const SUITES = `checkSuites(first: 30) { nodes { status conclusion app { name }
  workflowRun { databaseId url event createdAt workflow { name } }
  checkRuns(first: 30) { nodes { databaseId name status conclusion startedAt completedAt detailsUrl } } } }`;
const QUERY = `query { search(query: "author:@me is:pr is:open archived:false", type: ISSUE, first: 30) { nodes { ... on PullRequest {
  id number title url isDraft updatedAt headRefName repository { nameWithOwner }
  mergeQueueEntry { position state estimatedTimeToMerge headCommit { ${SUITES} } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } ${SUITES} } } }
} } } }`;
const FILTERS = [
  { key: "all", label: "All" },
  { key: "failed", label: "Failing" },
  { key: "running", label: "Running" },
  { key: "passed", label: "Passed" },
];
const STYLE = {
  failed: { color: RED, icon: X_ICON, word: "failed" },
  running: { color: AMBER, icon: CLOCK_ICON, word: "running" },
  queued: { color: AMBER, icon: CLOCK_ICON, word: "queued" },
  cancelled: { color: "#8b949e", icon: MINUS_ICON, word: "cancelled" },
  passed: { color: GREEN, icon: CHECK_ICON, word: "passed" },
  skipped: { color: "#8b949e", icon: MINUS_ICON, word: "skipped" },
  none: { color: "#8b949e", icon: MINUS_ICON, word: "no checks" },
};
const RANK = { failed: 0, running: 1, queued: 1, cancelled: 2, passed: 3, none: 4 };

const watching = () => props()?.role === "watch";
const pad = (n) => String(n).padStart(2, "0");
const clock = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

function span(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${pad(seconds % 60)}s`;
  return `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m`;
}

function stateOf(status, conclusion) {
  if (status !== "COMPLETED") return ["QUEUED", "REQUESTED", "WAITING", "PENDING"].includes(status) ? "queued" : "running";
  if (conclusion === "SUCCESS" || conclusion === "NEUTRAL") return "passed";
  if (conclusion === "SKIPPED") return "skipped";
  if (conclusion === "CANCELLED") return "cancelled";
  return "failed";
}

function workflowsOf(commit, replaced = []) {
  const groups = new Map();
  for (const suite of commit?.checkSuites?.nodes ?? []) {
    const runs = suite.checkRuns?.nodes ?? [];
    if (!runs.length) continue;
    const run = suite.workflowRun;
    const jobs = runs.map((job) => ({
      id: job.databaseId,
      name: job.name,
      state: stateOf(job.status, job.conclusion),
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      url: job.detailsUrl,
    }));
    const started = jobs.map((j) => j.startedAt).filter(Boolean).sort()[0] ?? null;
    const ended = jobs.every((j) => j.completedAt) ? jobs.map((j) => j.completedAt).sort().pop() : null;
    const entry = {
      name: run?.workflow?.name ?? suite.app?.name ?? "Check",
      app: run ? null : suite.app?.name ?? null,
      runId: run?.databaseId ?? null,
      url: run?.url ?? jobs[0]?.url ?? null,
      createdAt: run?.createdAt ?? started ?? "",
      state: stateOf(suite.status, suite.conclusion),
      started,
      ended,
      jobs,
    };
    const prev = groups.get(entry.name);
    const skipped = (w) => w.state === "skipped";
    const wins = !prev || (skipped(prev) && !skipped(entry)) || (skipped(prev) === skipped(entry) && entry.createdAt > prev.createdAt);
    const loser = !prev ? null : wins ? prev : entry;
    if (loser && (loser.state === "failed" || loser.state === "cancelled") && !skipped(wins ? entry : prev)) replaced.push({ name: entry.name, state: loser.state });
    if (wins) groups.set(entry.name, entry);
  }
  return [...groups.values()].sort((a, b) => RANK[a.state] - RANK[b.state] || a.name.localeCompare(b.name));
}

function overall(workflows) {
  const has = (state) => workflows.some((w) => w.state === state);
  if (has("failed")) return "failed";
  if (has("running") || has("queued")) return "running";
  if (has("cancelled")) return "cancelled";
  if (has("passed")) return "passed";
  return "none";
}

function toPr(node) {
  const commit = node.commits?.nodes?.[0]?.commit;
  const replaced = [];
  const workflows = workflowsOf(commit, replaced);
  const queue = node.mergeQueueEntry;
  const queueWorkflows = queue ? workflowsOf(queue.headCommit) : [];
  return {
    id: node.id,
    repo: node.repository.nameWithOwner,
    number: node.number,
    title: node.title,
    url: node.url,
    draft: node.isDraft,
    branch: node.headRefName,
    updatedAt: node.updatedAt,
    workflows,
    state: overall(workflows),
    githubState: commit?.statusCheckRollup?.state ?? null,
    replaced,
    queue: queue ? { position: queue.position, state: queue.state, eta: queue.estimatedTimeToMerge, workflows: queueWorkflows, overall: overall(queueWorkflows) } : null,
  };
}

function cleanLog(raw) {
  const lines = raw.split("\n").map((line) => line
    .replace(/^[^\t]*\t[^\t]*\t/, "")
    .replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "")
    .replace(/\u001b\[[\d;]*m|\^\[\[[\d;]*m/g, ""));
  const errors = [...new Set(lines.filter((line) => line.includes("##[error]")).map((line) => line.replace(/^.*##\[error\]/, "")))];
  const first = lines.findIndex((line) => line.includes("##[error]"));
  const cleanup = lines.findIndex((line) => /Post job cleanup|Cleaning up orphan processes/.test(line));
  const end = first >= 0 ? first : cleanup >= 0 ? cleanup : lines.length;
  const before = lines.slice(Math.max(0, end - LOG_LINES), end).filter((line) => line.trim() && !line.startsWith("##[group]") && !line.startsWith("##[endgroup]"));
  return { errors: errors.slice(0, ERROR_LINES), more: Math.max(0, errors.length - ERROR_LINES), before };
}

export default class Ci extends View {
  init(_props, cx) {
    this.filter = localStorage.getItem("ci.filter") ?? "all";
    this.open = new Set();
    this.logs = new Map();
    this.scanning = false;
    this.confirm = null;
    this.busy = new Set();
    this.states = null;
    this.seenRefresh = shared(REFRESH_KEY) ?? 0;
    if (checking()) return;
    if (watching()) {
      this.scan(cx);
      this.schedule(cx);
      cx.timer.every(POLL_MS, (cx) => {
        const asked = shared(REFRESH_KEY) ?? 0;
        if (asked > this.seenRefresh) {
          this.seenRefresh = asked;
          this.scan(cx);
        }
      });
      return;
    }
    cx.timer.after(STARTUP_MS, (cx) => { if (this.scanner()) this.scan(cx); });
    cx.timer.every(TICK_MS, (cx) => { if (shared(DATA_KEY)?.prs?.some((pr) => pr.state === "running" || pr.queue)) cx.notify(); });
    cx.timer.every(IDLE_MS, (cx) => { if (this.scanner()) this.scan(cx); });
  }

  schedule(cx) {
    cx.timer.every(BUSY_MS, (cx) => {
      const data = shared(DATA_KEY);
      const busy = data?.prs?.some((pr) => pr.state === "running" || pr.queue);
      const stale = Date.now() - (data?.updated ?? 0) >= IDLE_MS - 1000;
      if (busy || stale) this.scan(cx);
    });
  }

  scanner() {
    return watching() || Date.now() - (shared(WATCHER_KEY) ?? 0) > WATCHER_STALE_MS;
  }

  refresh(cx) {
    if (this.scanner() && !watching()) this.scan(cx);
    else setShared(REFRESH_KEY, Date.now());
  }

  scan(cx) {
    if (this.scanning) return;
    this.scanning = true;
    const before = shared(DATA_KEY);
    if (before) setShared(DATA_KEY, { ...before, scanning: true });
    cx.spawn(async (cx) => {
      try {
        const result = await exec("gh", ["api", "graphql", "-f", `query=${QUERY}`], { timeout: 60000 });
        if (result.code !== 0) throw new Error(result.stderr.trim() || "gh api graphql failed");
        const body = JSON.parse(result.stdout);
        if (body.errors?.length && !body.data) throw new Error(body.errors[0].message);
        const prs = (body.data?.search?.nodes ?? []).filter((n) => n?.id).map(toPr)
          .sort((a, b) => RANK[a.state] - RANK[b.state] || b.updatedAt.localeCompare(a.updatedAt));
        if (watching()) this.announce(prs);
        setShared(DATA_KEY, { prs, updated: Date.now(), scanning: false, error: null });
        if (watching()) setShared(WATCHER_KEY, Date.now());
        const counts = {
          failed: prs.filter((pr) => pr.state === "failed").length,
          running: prs.filter((pr) => pr.state === "running").length,
          passed: prs.filter((pr) => pr.state === "passed").length,
        };
        if (JSON.stringify(counts) !== JSON.stringify(shared(COUNTS_KEY))) setShared(COUNTS_KEY, counts);
      } catch (e) {
        const message = String(e?.message ?? e);
        const error = /not found|ENOENT|No such file/i.test(message)
          ? "The GitHub CLI (gh) isn't installed. Install it with: brew install gh"
          : /auth|login|401/i.test(message) ? "gh isn't signed in. In a terminal, run: gh auth login" : message;
        setShared(DATA_KEY, { ...(shared(DATA_KEY) ?? { prs: [] }), scanning: false, error });
      }
      this.scanning = false;
      cx.notify();
    });
  }

  announce(prs) {
    const previous = this.states ?? JSON.parse(localStorage.getItem(STATES_KEY) ?? "null");
    const now = Object.fromEntries(prs.map((pr) => [pr.id, pr.state]));
    if (previous) {
      for (const pr of prs.filter((p) => previous[p.id] === "running" && p.state !== "running").slice(0, 3)) {
        const failing = pr.workflows.filter((w) => w.state === "failed").map((w) => w.name);
        notify({
          title: pr.state === "failed" ? `Checks failed: ${pr.repo.split("/")[1]} #${pr.number}` : `Checks ${STYLE[pr.state].word}: ${pr.repo.split("/")[1]} #${pr.number}`,
          body: failing.length ? `${failing.slice(0, 3).join(", ")}${failing.length > 3 ? ` and ${failing.length - 3} more` : ""}` : pr.title,
          level: pr.state === "failed" ? "error" : pr.state === "passed" ? "success" : "info",
          action: { name: "layout.select", args: VIEW },
        });
      }
    }
    this.states = now;
    localStorage.setItem(STATES_KEY, JSON.stringify(now));
  }

  act(key, args, done, cx) {
    this.busy.add(key);
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("gh", args, { timeout: 60000 }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      this.busy.delete(key);
      notify(r.code === 0 ? { title: done, level: "success", timeout: 4000 } : { title: "GitHub refused it", body: (r.stderr ?? "").trim(), level: "error" });
      cx.timer.after(AFTER_ACTION_MS, (cx) => this.refresh(cx));
      cx.notify();
    });
  }

  rerun(pr, w, cx) {
    const failedOnly = w.state === "failed";
    this.act(`rerun-${w.runId}`, ["run", "rerun", String(w.runId), ...(failedOnly ? ["--failed"] : []), "-R", pr.repo],
      failedOnly ? `Re-running the failed jobs of ${w.name}` : `Re-running ${w.name}`, cx);
  }

  cancel(pr, w, cx) {
    this.confirm = null;
    this.act(`cancel-${w.runId}`, ["run", "cancel", String(w.runId), "-R", pr.repo], `Cancelling ${w.name}`, cx);
  }

  toggleLog(pr, job, cx) {
    const key = String(job.id);
    if (this.logs.has(key)) {
      this.logs.delete(key);
      cx.notify();
      return;
    }
    this.logs.set(key, { loading: true });
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("gh", ["run", "view", "-R", pr.repo, "--job", key, "--log-failed"], { timeout: 60000 })
        .catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
      if (!this.logs.has(key)) return;
      this.logs.set(key, r.code === 0 && r.stdout.trim()
        ? { log: cleanLog(r.stdout) }
        : { error: (r.stderr ?? "").trim() || "GitHub has no log for this job yet." });
      cx.notify();
    });
  }

  copy(text, title) {
    exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", text])
      .then((r) => notify(r.code === 0 ? { title, level: "success", timeout: 3000 } : { title: "Couldn't copy", body: r.stderr.trim(), level: "error" }));
  }

  link(id, text, url, t) {
    return div().id(id).flex_none().text_size(11).text_color(t.dim).cursor_pointer()
      .hover((s) => s.text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); exec("open", [url]); })
      .child(text);
  }

  button(id, text, t, onClick, options = {}) {
    const { danger = false, enabled = true, tip = null } = options;
    return div().id(id).flex_none().h(22).px(8).flex().items_center().rounded(5).text_size(11).font_weight(600)
      .bg(t.raised).border_1().border_color(t.border).text_color(!enabled ? t.dim : danger ? RED : t.foreground)
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); if (enabled) onClick(cx); })
      .child(text);
  }

  icon(state, size) {
    const style = STYLE[state] ?? STYLE.none;
    return svg(style.icon).size(size).text_color(style.color);
  }

  timing(w, now) {
    if (!w.started) return w.state === "queued" ? "waiting" : "";
    return w.ended ? span(new Date(w.ended) - new Date(w.started)) : `${span(now - new Date(w.started))} so far`;
  }

  logBox(pr, job, t) {
    const entry = this.logs.get(String(job.id));
    const mono = settings().font_family ?? "JetBrains Mono";
    const box = v_flex().id(`log-${job.id}`).flex_none().ml(22).mt(2).p(8).gap(2).rounded(6).bg(t.background).border_1().border_color(t.border)
      .max_h(300).overflow_y_scrollbar().font_family(mono).text_size(11);
    if (entry.loading) return box.child(div().text_color(t.dim).child("Loading the failed steps' log..."));
    if (entry.error) return box.child(div().text_color(t.dim).child(entry.error));
    const { errors, more, before } = entry.log;
    const text = [...before, ...errors.map((e) => `error: ${e}`)].join("\n");
    return box
      .child(h_flex().flex_none().gap(8).items_center().font_family(settings().ui_font ?? "Geist")
        .child(div().text_size(10.5).font_weight(800).text_color(t.dim).child(errors.length ? "BEFORE THE FIRST ERROR" : "END OF THE FAILED STEP"))
        .child(div().flex_1())
        .child(this.button(`copy-log-${job.id}`, "Copy", t, () => this.copy(text, "Log copied")))
        .child(this.button(`open-job-${job.id}`, "Open job", t, () => exec("open", [job.url]))))
      .children(before.map((line, i) => div().id(`log-${job.id}-b${i}`).flex_none().text_color(t.muted).truncate().child(line || " ")))
      .when(errors.length > 0, (el) => el
        .child(div().flex_none().mt(4).text_size(10.5).font_weight(800).text_color(RED).font_family(settings().ui_font ?? "Geist").child(plural(errors.length + more, "ERROR")))
        .children(errors.map((line, i) => div().id(`log-${job.id}-e${i}`).flex_none().text_color(RED).child(line)))
        .when(more > 0, (el) => el.child(div().flex_none().text_color(t.dim).child(`and ${more} more`))));
  }

  jobRow(pr, job, now, t) {
    const failed = job.state === "failed";
    const showing = this.logs.has(String(job.id));
    const time = job.startedAt ? (job.completedAt ? span(new Date(job.completedAt) - new Date(job.startedAt)) : `${span(now - new Date(job.startedAt))} so far`) : "";
    return v_flex().flex_none().gap(2)
      .child(h_flex().id(`job-${job.id}`).flex_none().ml(22).h(22).gap(7).items_center().text_size(11.5)
        .child(this.icon(job.state, 10))
        .child(div().min_w(0).truncate().text_color(failed ? t.foreground : t.muted).child(job.name))
        .child(div().flex_none().text_color(t.dim).child(time))
        .child(div().flex_1())
        .when(failed, (el) => el.child(this.button(`show-log-${job.id}`, showing ? "Hide log" : "Show log", t, (cx) => this.toggleLog(pr, job, cx))))
        .child(this.link(`open-${job.id}`, "Open", job.url, t)))
      .when(showing, (el) => el.child(this.logBox(pr, job, t)));
  }

  workflowRow(pr, w, now, t, prefix) {
    const key = `${prefix}${pr.id}:${w.name}`;
    const open = this.open.has(key) || (w.state === "failed" && !this.open.has(`closed:${key}`));
    const toggle = (cx) => {
      if (w.state === "failed") open ? this.open.add(`closed:${key}`) : this.open.delete(`closed:${key}`);
      else open ? this.open.delete(key) : this.open.add(key);
      cx.notify();
    };
    const jobs = w.jobs.filter((j) => j.state !== "skipped");
    const canRerun = w.runId && (w.state === "failed" || w.state === "cancelled");
    const canCancel = w.runId && (w.state === "running" || w.state === "queued");
    const busy = this.busy.has(`rerun-${w.runId}`) || this.busy.has(`cancel-${w.runId}`);
    return v_flex().flex_none().gap(2)
      .child(h_flex().id(`wf-${key}`).flex_none().h(26).px(6).gap(7).items_center().rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => toggle(cx))
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(9).text_color(t.dim))
        .child(this.icon(w.state, 12))
        .child(div().min_w(0).truncate().text_size(12).font_weight(w.state === "passed" ? 500 : 700).text_color(t.foreground).child(w.name))
        .when(Boolean(w.app), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child("app")))
        .child(div().flex_none().text_size(11).text_color(STYLE[w.state].color).child(STYLE[w.state].word))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(this.timing(w, now)))
        .child(div().flex_1())
        .when(canRerun, (el) => el.child(this.button(`rerun-${key}`, busy ? "Starting..." : w.state === "failed" ? "Re-run failed jobs" : "Re-run", t,
          (cx) => this.rerun(pr, w, cx), { enabled: !busy })))
        .when(canCancel, (el) => el.child(this.button(`cancel-${key}`, busy ? "Cancelling..." : "Cancel", t,
          (cx) => { this.confirm = { pr, w }; cx.notify(); }, { danger: true, enabled: !busy })))
        .when(Boolean(w.url), (el) => el.child(this.link(`open-${key}`, "Open", w.url, t))))
      .when(open, (el) => el.children(jobs.map((job) => this.jobRow(pr, job, now, t))));
  }

  workflowList(pr, workflows, now, t, prefix) {
    const shown = workflows.filter((w) => w.state !== "passed" && w.state !== "skipped");
    const passed = workflows.filter((w) => w.state === "passed");
    const skipped = workflows.filter((w) => w.state === "skipped").length;
    const passedKey = `${prefix}passed:${pr.id}`;
    const passedOpen = this.open.has(passedKey);
    return v_flex().flex_none().gap(1)
      .children(shown.map((w) => this.workflowRow(pr, w, now, t, prefix)))
      .when(passed.length > 0, (el) => el
        .child(h_flex().id(`passed-${prefix}${pr.id}`).flex_none().h(26).px(6).gap(7).items_center().rounded(5).cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { passedOpen ? this.open.delete(passedKey) : this.open.add(passedKey); cx.notify(); })
          .child(svg(`mods/workspace-chrome/chevron-${passedOpen ? "down" : "right"}.svg`).size(9).text_color(t.dim))
          .child(this.icon("passed", 12))
          .child(div().text_size(12).text_color(t.muted).child(plural(passed.length, "workflow") + " passed"))
          .when(skipped > 0, (row) => row.child(div().text_size(11).text_color(t.dim).child(`${skipped} skipped`))))
        .when(passedOpen, (el) => el.children(passed.map((w) => this.workflowRow(pr, w, now, t, prefix)))))
      .when(!passed.length && skipped > 0, (el) => el.child(div().px(6).text_size(11).text_color(t.dim).child(`${skipped} skipped`)));
  }

  card(pr, now, t) {
    const style = STYLE[pr.state];
    const counts = ["failed", "running", "queued", "cancelled"]
      .map((state) => [state, pr.workflows.filter((w) => w.state === state).length]).filter(([, n]) => n > 0);
    const ran = pr.workflows.filter((w) => w.state !== "skipped");
    const passedCount = ran.filter((w) => w.state === "passed").length;
    return v_flex().id(`ci-${pr.id}`).flex_none().mt(12).p(12).gap(8).rounded(10).bg(t.chrome).border_1()
      .border_color(pr.state === "failed" ? `${RED}88` : t.border)
      .child(h_flex().gap(8).items_center()
        .child(this.icon(pr.state, 14))
        .child(div().id(`pr-${pr.id}`).flex_none().text_size(13.5).font_weight(800).text_color(t.foreground).cursor_pointer()
          .hover((s) => s.text_color(t.accent))
          .tooltip("Open the pull request on GitHub")
          .on_click(() => exec("open", [pr.url]))
          .child(`#${pr.number}`))
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_weight(600).text_color(t.foreground).child(pr.title))
        .when(pr.draft, (el) => el.child(div().flex_none().px(6).rounded(4).text_size(10.5).text_color(t.dim).border_1().border_color(t.border).child("Draft")))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(pr.repo.split("/")[1])))
      .child(h_flex().gap(10).items_center().text_size(11.5).text_color(t.muted)
        .child(div().flex_none().min_w(0).max_w(360).truncate().child(pr.branch))
        .child(div().flex_none().font_weight(700).text_color(style.color).child(pr.state === "none" ? (pr.workflows.length ? "All checks skipped" : "No checks yet") : `Checks ${style.word}`))
        .children(counts.map(([state, n]) => div().flex_none().text_color(STYLE[state].color).child(`${n} ${STYLE[state].word}`)))
        .when(ran.length > 0, (el) => el.child(div().flex_none().text_color(t.dim).child(`${passedCount} of ${plural(ran.length, "workflow")} passed`))))
      .when(this.githubDisagrees(pr), (el) => el.child(div().text_size(11.5).text_color(t.dim)
        .child(`GitHub shows this PR as failing because it still counts ${this.replacedText(pr)} that a later run replaced and that passed.`)))
      .when(Boolean(pr.queue), (el) => el.child(this.queueBox(pr, now, t)))
      .when(pr.workflows.length > 0, (el) => el.child(this.workflowList(pr, pr.workflows, now, t, "")));
  }

  githubDisagrees(pr) {
    return (pr.githubState === "FAILURE" || pr.githubState === "ERROR") && pr.state !== "failed" && pr.replaced.length > 0;
  }

  replacedText(pr) {
    const names = [...new Map(pr.replaced.map((r) => [r.name, r])).values()];
    const one = (r) => `a ${STYLE[r.state].word} run of ${r.name}`;
    return names.length === 1 ? one(names[0]) : `${names.slice(0, -1).map(one).join(", ")} and ${one(names[names.length - 1])}`;
  }

  queueBox(pr, now, t) {
    const q = pr.queue;
    const eta = q.eta ? ` about ${span(q.eta * 1000)} to merge` : "";
    return v_flex().flex_none().p(8).gap(4).rounded(8).bg(`${AMBER}12`).border_1().border_color(`${AMBER}55`)
      .child(h_flex().gap(8).items_center()
        .child(svg(LAYERS_ICON).size(12).text_color(AMBER))
        .child(div().text_size(12).font_weight(700).text_color(t.foreground).child(`In the merge queue, position ${q.position}`))
        .child(div().text_size(11).text_color(t.dim).child(`${q.state.toLowerCase().replace(/_/g, " ")}${eta}`))
        .child(div().flex_1())
        .child(div().text_size(11).font_weight(700).text_color(STYLE[q.overall].color).child(q.overall === "none" ? "no checks yet" : `queue checks ${STYLE[q.overall].word}`)))
      .when(q.workflows.length > 0, (el) => el.child(this.workflowList(pr, q.workflows, now, t, "queue:")));
  }

  visible(pr, filter = this.filter) {
    if (filter === "failed") return pr.state === "failed" || pr.queue?.overall === "failed";
    if (filter === "running") return pr.state === "running" || Boolean(pr.queue);
    if (filter === "passed") return pr.state === "passed";
    return true;
  }

  filters(prs, t) {
    return h_flex().p(3).gap(3).items_center().rounded(9).bg(t.chrome).border_1().border_color(t.border)
      .children(FILTERS.map((f) => {
        const on = this.filter === f.key;
        const n = prs.filter((pr) => this.visible(pr, f.key)).length;
        return h_flex().id(`ci-filter-${f.key}`).h(28).px(12).gap(6).items_center().rounded(7).cursor_pointer()
          .text_size(12).font_weight(on ? 700 : 500)
          .bg(on ? t.accent : "#00000000").text_color(on ? t.accent_foreground : t.muted)
          .when(!on, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
          .on_click((_e, cx) => { this.filter = f.key; localStorage.setItem("ci.filter", f.key); cx.notify(); })
          .child(f.label)
          .child(div().font_weight(800).child(String(n)));
      }));
  }

  confirmDialog(t) {
    const { pr, w } = this.confirm;
    const button = (id, text, danger, onClick) => div().id(id).px(12).py(5).rounded(6).cursor_pointer().text_size(12).font_weight(600)
      .bg(danger ? RED : t.hover).text_color(danger ? "#ffffff" : t.foreground)
      .hover((s) => s.bg(danger ? "#da3633" : t.border))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(text);
    return h_flex().id("ci-confirm").absolute().top(0).left(0).right(0).bottom(0).items_center().justify_center().bg("#00000080")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.confirm = null; cx.notify(); })
      .child(v_flex().id("ci-confirm-card").w(380).max_w_full().p(16).gap(10).rounded(10).bg(t.raised).border_1().border_color(t.border).shadow_lg()
        .on_click((_e, cx) => cx.stop_propagation())
        .child(div().text_size(14).font_weight(700).text_color(t.foreground).child(`Cancel ${w.name}?`))
        .child(div().text_size(12).text_color(t.muted).child(`Stops this run on #${pr.number}. You can re-run it afterwards.`))
        .child(h_flex().gap(8).justify_end()
          .child(button("ci-keep", "Keep running", false, (cx) => { this.confirm = null; cx.notify(); }))
          .child(button("ci-cancel", "Cancel run", true, (cx) => this.cancel(pr, w, cx)))));
  }

  body(data, now, t) {
    if (!data) return div().py(14).text_size(12.5).text_color(t.dim).child("Loading your pull requests' checks...");
    if (data.error && !data.prs.length) {
      return v_flex().gap(4).py(14).text_size(12.5)
        .child(div().text_color(t.blocked).child("Couldn't load your checks."))
        .child(div().text_color(t.muted).child(data.error));
    }
    if (!data.prs.length) return div().py(14).text_size(12.5).text_color(t.dim).child("You have no open pull requests.");
    const shown = data.prs.filter((pr) => this.visible(pr));
    if (!shown.length) return div().py(14).text_size(12.5).text_color(t.dim).child("No pull requests match.");
    return v_flex().pb(20).children(shown.map((pr) => this.card(pr, now, t)));
  }

  render() {
    if (watching()) return div();
    const t = theme();
    const data = shared(DATA_KEY) ?? null;
    const now = Date.now();
    const status = data?.scanning ? "Refreshing..." : data?.updated ? `${data.error ? "Refresh failed, last" : "Updated"} ${clock(new Date(data.updated))}` : "";
    return v_flex().id("ci").relative().size_full().min_h(0).bg(t.background).text_size(13)
      .child(h_flex().h(48).flex_none().px(20).gap(10).items_center().text_size(12).text_color(t.dim)
        .child(svg(CIRCLE_ICON).size(14).text_color(t.accent))
        .child(div().text_size(15).font_weight(700).text_color(t.foreground).child("CI"))
        .child(div().text_size(12).text_color(t.dim).child("Checks on your open pull requests"))
        .child(div().flex_1())
        .child(div().child(status))
        .child(div().id("ci-refresh").px(8).py(3).rounded(5).cursor_pointer().bg(t.raised).text_color(t.foreground)
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.refresh(cx))
          .child("Refresh")))
      .when(Boolean(data?.prs?.length), (el) => el.child(h_flex().flex_none().w_full().px(20).mt(6).justify_center().child(this.filters(data.prs, t))))
      .child(v_flex().id("ci-list").flex_1().min_h(0).mt(4).overflow_y_scrollbar()
        .child(h_flex().w_full().px(20).justify_center().child(v_flex().w_full().max_w(920).child(this.body(data, now, t)))))
      .when(Boolean(this.confirm), (el) => el.child(this.confirmDialog(t)));
  }
}
