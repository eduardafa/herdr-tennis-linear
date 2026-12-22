import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, TextView } from "gpui-base";
import { theme, exec, run, props, checking, setShared, shared, notify, panes, openOverlay } from "herdr";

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
const REFRESH_MS = 60000;
const POLL_MS = 500;
const STARTUP_MS = 3000;
const WATCHER_STALE_MS = 150000;
const DRAG_START = 6;
const DONE_DAYS = 14;
const DATA_KEY = "linearboard.data";
const COUNTS_KEY = "linearboard.counts";
const REFRESH_KEY = "linearboard.refresh";
const WATCHER_KEY = "linearboard.watcher";
const CHANGED_KEY = "linear.changed";
const WORKTREES_KEY = "worktrees.data";
const CI_KEY = "ci.data";
const LINEAR_ICON = "mods/linear-court/linear.svg";
const BRANCH_ICON = "mods/workspace-chrome/git-branch.svg";
const PR_ICON = "mods/workspace-chrome/git-compare.svg";
const SEARCH_ICON = "mods/workspace-chrome/search.svg";
const AGENT_ICON = "icons/agent.svg";
const GREEN = "#3fb950";
const RED = "#f85149";
const AMBER = "#d29922";
const PURPLE = "#a371f7";
const MENU_W = 340, MENU_H = 700;
const COLUMN_W = 268;
const FOLDED_W = 44;
const PANEL_W = 460;
const TYPE_ORDER = { triage: 0, backlog: 1, unstarted: 2, started: 3, completed: 4 };
const HIDDEN_TYPES = ["canceled", "duplicate"];
const PRIORITY = { 1: { label: "Urgent", color: RED }, 2: { label: "High", color: "#f0883e" }, 3: { label: "Medium", color: AMBER }, 4: { label: "Low", color: "#8b949e" } };
const PR_STATUS = {
  merged: { word: "merged", color: PURPLE },
  closed: { word: "closed", color: RED },
  draft: { word: "draft", color: "#8b949e" },
  inReview: { word: "open", color: GREEN },
  open: { word: "open", color: GREEN },
  approved: { word: "approved", color: GREEN },
};
const CI_STYLE = { failed: { color: RED, word: "checks failed" }, running: { color: AMBER, word: "checks running" }, passed: { color: GREEN, word: "checks passed" }, cancelled: { color: "#8b949e", word: "checks cancelled" } };
const FIELDS = `id identifier title url priority branchName updatedAt completedAt
  team { id key name } state { id name type color position } assignee { id name isMe }
  project { name color } parent { identifier title }
  labels { nodes { name color } }
  attachments(first: 10) { nodes { url sourceType metadata } }`;
const OPEN_OR_RECENT = `or: [
  { state: { type: { nin: ["completed", "canceled", "duplicate"] } } },
  { completedAt: { gte: "-P${DONE_DAYS}D" } }
]`;
const BOARD_QUERY = `query {
  viewer {
    id
    teamMemberships(first: 50) { nodes { team { id } } }
    assignedIssues(first: 250, filter: { ${OPEN_OR_RECENT} }) { nodes { ${FIELDS} } }
  }
  teams(first: 50) { nodes { id key name activeCycle { number name startsAt endsAt progress } states(first: 50) { nodes { id name type color position } } } }
}`;
const TRIAGE_QUERY = `query($teams: [ID!]) { issues(first: 250, filter: { team: { id: { in: $teams } }, state: { type: { eq: "triage" } } }) { nodes { ${FIELDS} } } }`;
const TEAM_QUERY = `query($team: ID!, $after: String) {
  issues(first: 250, after: $after, filter: { team: { id: { eq: $team } }, ${OPEN_OR_RECENT} }) { nodes { ${FIELDS} } pageInfo { hasNextPage endCursor } }
}`;
const TEAM_PAGES = 4;
const DETAIL_QUERY = `query($id: String!) { issue(id: $id) {
  description
  parent { identifier title url state { name color } }
  children(first: 50) { nodes { identifier title url state { name color } assignee { name } } }
  comments(first: 50) { nodes { id body createdAt user { name } } }
} }`;
const SET_STATE = `mutation($id: String!, $stateId: String!) { issueUpdate(id: $id, input: { stateId: $stateId }) { success } }`;
const ASSIGN = `mutation($id: String!, $assigneeId: String!) { issueUpdate(id: $id, input: { assigneeId: $assigneeId }) { success } }`;
const UNASSIGN = `mutation($id: String!) { issueUpdate(id: $id, input: { assigneeId: null }) { success } }`;
const PROJECT_REFRESH_MS = 300000;
const HEALTH = { onTrack: { label: "On track", color: GREEN }, atRisk: { label: "At risk", color: AMBER }, offTrack: { label: "Off track", color: RED } };
const PROJECT_TYPE_ORDER = { started: 0, planned: 1, backlog: 2, completed: 3, canceled: 4 };
const INITIATIVE_ORDER = { Active: 0, Planned: 1, Proposed: 2, Completed: 3 };
const NO_INITIATIVE = "none";
const PROJECT_FIELDS = `id name color url status { name type color position } progress health targetDate startDate
  lead { name isMe } members(first: 8) { nodes { isMe } } teams(first: 6) { nodes { id key } } initiatives(first: 4) { nodes { id name } }`;
const PROJECTS_QUERY = `query { projects(first: 150, filter: { state: { nin: ["completed", "canceled"] } }) { nodes { ${PROJECT_FIELDS} } pageInfo { hasNextPage } } }`;
const INITIATIVES_QUERY = `query { initiatives(first: 100) { nodes { id name color url status targetDate health sortOrder owner { name isMe } } } }`;
const PROJECT_DETAIL_QUERY = `query($id: String!) { project(id: $id) {
  ${PROJECT_FIELDS} description content
  lastUpdate { body health createdAt user { name } }
  projectMilestones(first: 25) { nodes { id name targetDate progress sortOrder } }
  issues(first: 250, filter: { state: { type: { nin: ["canceled", "duplicate"] } } }) { nodes { id identifier title url priority state { name type color } assignee { name isMe } } pageInfo { hasNextPage } }
} }`;
const INITIATIVE_DETAIL_QUERY = `query($id: String!) { initiative(id: $id) {
  id name color url status targetDate health owner { name isMe } description content
  lastUpdate { body health createdAt user { name } }
  projects(first: 50) { nodes { id name color progress health targetDate status { name type color position } lead { name isMe } } }
} }`;
const ADD_COMMENT = `mutation($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success } }`;

const watching = () => props()?.role === "watch";
const pad = (n) => String(n).padStart(2, "0");
const clock = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const inside = (path, dir) => path === dir || path.startsWith(`${dir}/`);
const tint = (color, alpha, fallback) => (/^#[0-9a-f]{6}$/i.test(color ?? "") ? color + alpha : fallback);

function ago(iso) {
  const minutes = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function shortDate(iso) {
  if (!iso) return "";
  const [year, month, day] = iso.slice(0, 10).split("-").map(Number);
  return `${day} ${MONTHS[month - 1]}${year !== new Date().getFullYear() ? ` ${year}` : ""}`;
}

function projectOrder(a, b) {
  return (PROJECT_TYPE_ORDER[a.status?.type] ?? 9) - (PROJECT_TYPE_ORDER[b.status?.type] ?? 9)
    || (a.status?.position ?? 0) - (b.status?.position ?? 0)
    || (a.targetDate ?? "9999").localeCompare(b.targetDate ?? "9999")
    || a.name.localeCompare(b.name);
}

function prsOf(issue) {
  return (issue.attachments?.nodes ?? [])
    .filter((a) => a.sourceType === "github" && a.metadata?.number)
    .map((a) => {
      const m = a.metadata;
      const status = m.mergedAt ? "merged" : m.closedAt ? "closed" : m.draft ? "draft" : m.status ?? "open";
      return { number: m.number, url: a.url, repo: m.repoName ?? "", branch: m.branch ?? null, status };
    });
}

export default class LinearBoard extends View {
  init(_props, cx) {
    this.scanning = false;
    this.seenRefresh = shared(REFRESH_KEY) ?? 0;
    this.seenChange = shared(CHANGED_KEY);
    if (watching()) {
      if (checking()) return;
      this.scan(cx);
      cx.timer.every(REFRESH_MS, (cx) => this.scan(cx));
      cx.timer.every(POLL_MS, (cx) => this.listen(cx));
      return;
    }
    this.selected = null;
    this.details = new Map();
    this.pending = new Map();
    this.drag = null;
    this.over = null;
    this.dragged = false;
    this.folded = new Set(JSON.parse(localStorage.getItem("linearboard.folded") ?? '["Backlog"]'));
    this.scope = localStorage.getItem("linearboard.scope") ?? "mine";
    this.unassignedOnly = localStorage.getItem("linearboard.unassigned") === "true";
    this.teamData = new Map();
    this.labels = new Set(JSON.parse(localStorage.getItem("linearboard.labels") ?? "[]"));
    this.labelsOpen = false;
    this.taken = new Set();
    this.released = new Set();
    this.teamSeen = shared(CHANGED_KEY);
    this.search = InputState.new({ placeholder: "Search issues" });
    this.search.on("change", (_e, cx) => cx.notify());
    this.mode = localStorage.getItem("linearboard.mode") === "projects" ? "projects" : "issues";
    this.projectScope = localStorage.getItem("linearboard.projectScope") ?? "mine";
    this.projectGroup = localStorage.getItem("linearboard.projectGroup") === "initiative" ? "initiative" : "status";
    this.projects = null;
    this.projectDetails = new Map();
    this.initiativeDetails = new Map();
    this.pick = null;
    this.groupOpen = new Map(JSON.parse(localStorage.getItem("linearboard.groups") ?? "[]"));
    this.backlogOpen = new Set();
    this.projectSearch = InputState.new({ placeholder: "Search projects and initiatives" });
    this.projectSearch.on("change", (_e, cx) => cx.notify());
    this.comment = TextareaState.new({ placeholder: "Write a comment", rows: 2 });
    this.comment.set_auto_grow(2, 8);
    if (checking()) return;
    cx.timer.after(STARTUP_MS, (cx) => { if (this.scanner()) this.scan(cx); });
    cx.timer.every(REFRESH_MS, (cx) => { if (this.scanner()) this.scan(cx); });
    cx.timer.after(STARTUP_MS, (cx) => { if (this.mode === "projects") this.loadProjects(cx); });
    cx.timer.every(PROJECT_REFRESH_MS, (cx) => { if (this.mode === "projects") this.loadProjects(cx); });
    cx.timer.after(STARTUP_MS, (cx) => { if (this.scope !== "mine") this.loadTeam(cx); });
    cx.timer.every(REFRESH_MS, (cx) => { if (this.scope !== "mine") this.loadTeam(cx); });
    cx.timer.every(POLL_MS, (cx) => {
      if (this.scanner()) this.listen(cx);
      const changed = shared(CHANGED_KEY);
      if (changed !== this.teamSeen) {
        this.teamSeen = changed;
        if (this.scope !== "mine") this.loadTeam(cx);
      }
    });
  }

  listen(cx) {
    const asked = shared(REFRESH_KEY) ?? 0;
    const changed = shared(CHANGED_KEY);
    if (asked > this.seenRefresh || changed !== this.seenChange) {
      this.seenRefresh = asked;
      this.seenChange = changed;
      this.scan(cx);
    }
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
        const data = await linear(BOARD_QUERY);
        const mine = data.viewer.assignedIssues.nodes;
        const member = new Set(data.viewer.teamMemberships.nodes.map((m) => m.team.id));
        const working = [...new Set(mine.filter((i) => i.state.type !== "completed").map((i) => i.team.id))].filter((id) => member.has(id));
        const triage = working.length ? (await linear(TRIAGE_QUERY, { teams: working })).issues.nodes : [];
        const seen = new Set(mine.map((i) => i.id));
        const issues = [...mine, ...triage.filter((i) => !seen.has(i.id))];
        const used = new Set([...issues.map((i) => i.team.id), ...member]);
        const teams = Object.fromEntries(data.teams.nodes.filter((team) => used.has(team.id)).map((team) => [team.id, {
          key: team.key, name: team.name, cycle: team.activeCycle, member: member.has(team.id),
          mine: mine.filter((i) => i.team.id === team.id && i.state.type !== "completed").length,
          states: team.states.nodes.filter((s) => !HIDDEN_TYPES.includes(s.type)),
        }]));
        const viewer = { id: data.viewer.id };
        setShared(DATA_KEY, { issues, teams, viewer, triageTeams: working, updated: Date.now(), scanning: false, error: null });
        if (watching()) setShared(WATCHER_KEY, Date.now());
        const counts = {
          started: mine.filter((i) => i.state.type === "started").length,
          unstarted: mine.filter((i) => i.state.type === "unstarted").length,
          triage: triage.filter((i) => !i.assignee).length,
        };
        if (JSON.stringify(counts) !== JSON.stringify(shared(COUNTS_KEY))) setShared(COUNTS_KEY, counts);
      } catch (e) {
        setShared(DATA_KEY, { ...(shared(DATA_KEY) ?? { issues: [], teams: {} }), scanning: false, error: String(e?.message ?? e) });
      }
      this.scanning = false;
      cx.notify();
    });
  }

  setScope(scope, cx) {
    this.scope = scope;
    localStorage.setItem("linearboard.scope", scope);
    if (scope !== "mine") this.loadTeam(cx);
    cx.notify();
  }

  loadTeam(cx) {
    const team = this.scope;
    if (team === "mine" || this.teamData.get(team)?.loading) return;
    this.teamData.set(team, { ...(this.teamData.get(team) ?? {}), loading: true });
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const issues = [];
        let after = null;
        for (let page = 0; page < TEAM_PAGES; page++) {
          const data = await linear(TEAM_QUERY, { team, after });
          issues.push(...data.issues.nodes);
          if (!data.issues.pageInfo.hasNextPage) break;
          after = data.issues.pageInfo.endCursor;
        }
        this.teamData.set(team, { issues, updated: Date.now(), loading: false, error: null });
      } catch (e) {
        this.teamData.set(team, { ...(this.teamData.get(team) ?? {}), loading: false, error: String(e?.message ?? e) });
      }
      cx.notify();
    });
  }

  setMode(mode, cx) {
    this.mode = mode;
    localStorage.setItem("linearboard.mode", mode);
    if (mode === "projects" && (!this.projects || Date.now() - (this.projects.updated ?? 0) > PROJECT_REFRESH_MS)) this.loadProjects(cx);
    cx.notify();
  }

  setProjectScope(scope, cx) {
    this.projectScope = scope;
    localStorage.setItem("linearboard.projectScope", scope);
    cx.notify();
  }

  loadProjects(cx) {
    if (this.projects?.loading) return;
    this.projects = { ...(this.projects ?? {}), loading: true };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const [p, i] = await Promise.all([linear(PROJECTS_QUERY), linear(INITIATIVES_QUERY)]);
        this.projects = { list: p.projects.nodes, more: p.projects.pageInfo.hasNextPage, initiatives: i.initiatives.nodes, updated: Date.now(), loading: false, error: null };
        const keep = this.pick;
        this.projectDetails = new Map(keep?.kind === "project" && this.projectDetails.has(keep.id) ? [[keep.id, this.projectDetails.get(keep.id)]] : []);
        this.initiativeDetails = new Map(keep?.kind === "initiative" && this.initiativeDetails.has(keep.id) ? [[keep.id, this.initiativeDetails.get(keep.id)]] : []);
        if (keep) this.loadPicked(cx, true);
      } catch (e) {
        this.projects = { ...this.projects, loading: false, error: String(e?.message ?? e) };
      }
      cx.notify();
    });
  }

  choose(kind, id, cx) {
    this.pick = this.pick?.kind === kind && this.pick.id === id ? null : { kind, id };
    if (this.pick) this.loadPicked(cx, false);
    cx.notify();
  }

  loadPicked(cx, again) {
    const { kind, id } = this.pick;
    const store = kind === "project" ? this.projectDetails : this.initiativeDetails;
    if (!again && store.get(id)?.loaded) return;
    if (!store.has(id)) store.set(id, { loading: true });
    cx.spawn(async (cx) => {
      try {
        const data = await linear(kind === "project" ? PROJECT_DETAIL_QUERY : INITIATIVE_DETAIL_QUERY, { id });
        store.set(id, { ...(data[kind] ?? {}), loaded: true, loading: false, error: null });
      } catch (e) {
        store.set(id, { ...(store.get(id) ?? {}), loading: false, error: String(e?.message ?? e) });
      }
      cx.notify();
    });
  }

  inProjectScope(project, base) {
    const scope = this.projectScope;
    if (scope === "all") return true;
    const teams = project.teams?.nodes ?? [];
    if (scope !== "mine") return teams.some((team) => team.id === scope);
    return Boolean(project.lead?.isMe) || (project.members?.nodes ?? []).some((m) => m.isMe)
      || teams.some((team) => base.teams[team.id]?.member);
  }

  projectGroups(base, words) {
    const list = this.projects?.list ?? [];
    const initiatives = new Map((this.projects?.initiatives ?? []).map((i) => [i.id, { ...i, projects: [] }]));
    const none = { id: NO_INITIATIVE, name: "No initiative", projects: [] };
    for (const project of list) {
      if (!this.inProjectScope(project, base)) continue;
      if (!words.every((w) => this.projectText(project).includes(w))) continue;
      const ids = (project.initiatives?.nodes ?? []).map((i) => i.id).filter((id) => initiatives.has(id));
      if (!ids.length) none.projects.push(project);
      for (const id of ids) initiatives.get(id).projects.push(project);
    }
    const named = (g) => words.length > 0 && words.every((w) => g.name.toLowerCase().includes(w));
    for (const g of initiatives.values()) if (named(g)) {
      const seen = new Set(g.projects.map((p) => p.id));
      g.projects.push(...list.filter((p) => !seen.has(p.id) && this.inProjectScope(p, base) && (p.initiatives?.nodes ?? []).some((i) => i.id === g.id)));
    }
    const showEmpty = this.projectScope === "all";
    const groups = [...initiatives.values()]
      .filter((g) => g.projects.length || (showEmpty && g.status !== "Completed" && (!words.length || named(g))))
      .sort((a, b) => (INITIATIVE_ORDER[a.status] ?? 9) - (INITIATIVE_ORDER[b.status] ?? 9) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    if (none.projects.length) groups.push(none);
    for (const g of groups) g.projects.sort(projectOrder);
    return groups;
  }

  setProjectGroup(group, cx) {
    this.projectGroup = group;
    localStorage.setItem("linearboard.projectGroup", group);
    cx.notify();
  }

  projectText(project) {
    return [project.name, project.lead?.name, project.status?.name,
      ...(project.teams?.nodes ?? []).map((team) => team.key), ...(project.initiatives?.nodes ?? []).map((i) => i.name)]
      .filter(Boolean).join(" ").toLowerCase();
  }

  statusGroups(base, words) {
    const groups = new Map();
    for (const project of (this.projects?.list ?? []).slice().sort(projectOrder)) {
      if (!this.inProjectScope(project, base)) continue;
      if (!words.every((w) => this.projectText(project).includes(w))) continue;
      const name = project.status?.name ?? "No status";
      if (!groups.has(name)) groups.set(name, { id: `status:${name}`, name, color: project.status?.color, type: project.status?.type, projects: [] });
      groups.get(name).projects.push(project);
    }
    return [...groups.values()];
  }

  statusGroup(group, searching, t) {
    const open = searching || (this.groupOpen.has(group.id) ? this.groupOpen.get(group.id) : group.type !== "backlog");
    return v_flex().flex_none().gap(4)
      .child(h_flex().id(`lg-${group.id}`).flex_none().h(36).px(8).gap(9).items_center().rounded(7).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          this.groupOpen.set(group.id, !open);
          localStorage.setItem("linearboard.groups", JSON.stringify([...this.groupOpen]));
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).text_color(t.dim))
        .child(div().flex_none().size(10).rounded_full().bg(group.color ?? t.dim))
        .child(div().flex_none().text_size(13.5).font_weight(700).text_color(t.foreground).child(group.name))
        .child(div().flex_none().text_size(11.5).text_color(t.dim).child(plural(group.projects.length, "project"))))
      .when(open, (el) => el.child(v_flex().flex_none().pl(28).gap(4)
        .children(group.projects.map((p) => this.projectRow(p, group, t, true)))));
  }

  groupIsOpen(group, searching) {
    if (searching) return true;
    if (this.groupOpen.has(group.id)) return this.groupOpen.get(group.id);
    return group.id === NO_INITIATIVE || group.status === "Active";
  }

  toggleGroup(group, cx) {
    this.groupOpen.set(group.id, !this.groupIsOpen(group, false));
    localStorage.setItem("linearboard.groups", JSON.stringify([...this.groupOpen]));
    cx.notify();
  }

  progressBar(fraction, width, color, t) {
    const f = Math.max(0, Math.min(1, fraction ?? 0));
    return div().flex_none().w(width).h(5).rounded(3).bg(t.raised).child(div().h_full().rounded(3).bg(color).w(Math.round(width * f)));
  }

  healthTag(health) {
    const h = HEALTH[health];
    return h ? div().flex_none().px(6).h(18).flex().items_center().rounded(4).text_size(10.5).font_weight(700).bg(`${h.color}26`).text_color(h.color).child(h.label) : null;
  }

  projectRow(project, group, t, tags = false) {
    const on = this.pick?.kind === "project" && this.pick.id === project.id;
    const done = Math.round((project.progress ?? 0) * 100);
    const health = this.healthTag(project.health);
    const lead = project.lead ? (project.lead.isMe ? "You" : project.lead.name.split(" ")[0]) : "No lead";
    return h_flex().id(`lp-${group.id}-${project.id}`).flex_none().h(34).px(10).gap(10).items_center().rounded(7).cursor_pointer()
      .bg(on ? t.selected : t.chrome).border_1().border_color(on ? t.accent : t.border).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.choose("project", project.id, cx))
      .child(div().flex_none().size(9).rounded(3).bg(project.color ?? t.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_weight(600).text_color(t.foreground).child(project.name))
      .when(tags, (el) => el.children((project.initiatives?.nodes ?? []).map((i) => div().id(`lp-tag-${group.id}-${project.id}-${i.id}`)
        .flex_none().max_w(170).truncate().px(6).h(18).flex().items_center().rounded(4).text_size(10.5)
        .bg(t.raised).text_color(t.muted).border_1().border_color(t.border).hover((s) => s.text_color(t.foreground))
        .tooltip(`Initiative: ${i.name}`)
        .on_click((_e, cx) => { cx.stop_propagation(); this.choose("initiative", i.id, cx); })
        .child(i.name))))
      .when(Boolean(health), (el) => el.child(health))
      .child(div().flex_none().w(84).truncate().text_size(11.5).text_color(project.status?.color ?? t.muted).child(project.status?.name ?? ""))
      .child(h_flex().flex_none().w(130).gap(6).items_center()
        .child(this.progressBar(project.progress, 84, project.status?.type === "started" && project.status?.name !== "Paused" ? GREEN : t.dim, t))
        .child(div().text_size(11).text_color(t.muted).child(`${done}%`)))
      .child(div().flex_none().w(76).truncate().text_size(11.5).text_color(project.lead?.isMe ? t.accent : project.lead ? t.muted : t.dim).child(lead))
      .child(div().flex_none().w(104).truncate().text_size(11.5).text_color(t.dim).child(project.targetDate ? `Due ${shortDate(project.targetDate)}` : ""))
      .child(div().flex_none().w(96).truncate().text_size(10.5).text_color(t.dim).child((project.teams?.nodes ?? []).map((team) => team.key).join(" ")));
  }

  initiativeGroup(group, searching, t) {
    const open = this.groupIsOpen(group, searching);
    const isNone = group.id === NO_INITIATIVE;
    const started = group.projects.filter((p) => p.status?.type === "started" && p.status?.name !== "Paused").length;
    const backlog = group.projects.filter((p) => p.status?.type === "backlog");
    const front = group.projects.filter((p) => p.status?.type !== "backlog");
    const showBacklog = searching || this.backlogOpen.has(group.id) || !front.length;
    const on = this.pick?.kind === "initiative" && this.pick.id === group.id;
    const health = this.healthTag(group.health);
    const owner = group.owner ? (group.owner.isMe ? "You" : group.owner.name) : null;
    const count = group.projects.length ? `${plural(group.projects.length, "project")}${started ? `, ${started} in progress` : ""}` : "No open projects";
    return v_flex().flex_none().gap(4)
      .child(h_flex().id(`lg-${group.id}`).flex_none().h(36).px(8).gap(9).items_center().rounded(7).cursor_pointer()
        .bg(on ? t.selected : "#00000000").hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.toggleGroup(group, cx))
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).text_color(t.dim))
        .child(div().flex_none().size(10).rounded_full().bg(isNone ? t.dim : group.color ?? t.accent))
        .child(div().flex_none().max_w(520).truncate().text_size(13.5).font_weight(700).text_color(isNone ? t.muted : t.foreground).child(group.name))
        .when(!isNone, (el) => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(4).text_size(10.5).font_weight(700)
          .bg(group.status === "Active" ? `${GREEN}26` : t.raised).text_color(group.status === "Active" ? GREEN : t.muted).child(group.status ?? "")))
        .when(Boolean(health), (el) => el.child(health))
        .child(div().flex_none().text_size(11.5).text_color(t.dim).child(count))
        .when(Boolean(owner), (el) => el.child(div().flex_none().text_size(11.5).text_color(group.owner?.isMe ? t.accent : t.muted).child(owner)))
        .when(Boolean(group.targetDate), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(`Target ${shortDate(group.targetDate)}`)))
        .child(div().flex_1())
        .when(!isNone, (el) => el.child(div().id(`lg-details-${group.id}`).flex_none().h(24).px(9).flex().items_center().rounded(5).text_size(11.5).font_weight(600)
          .bg(t.raised).text_color(t.foreground).border_1().border_color(t.border).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { cx.stop_propagation(); this.choose("initiative", group.id, cx); })
          .child("Details"))))
      .when(open, (el) => el.child(v_flex().flex_none().pl(28).gap(4)
        .children(front.map((p) => this.projectRow(p, group, t)))
        .when(showBacklog, (list) => list.children(backlog.map((p) => this.projectRow(p, group, t))))
        .when(!showBacklog && backlog.length > 0, (list) => list.child(div().id(`lg-backlog-${group.id}`).flex_none().h(26).px(10).flex().items_center()
          .rounded(6).cursor_pointer().text_size(11.5).text_color(t.accent).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.backlogOpen.add(group.id); cx.notify(); })
          .child(`Show ${plural(backlog.length, "backlog project")}`)))));
  }

  projectScopeBar(base, t) {
    const teams = Object.entries(base.teams).filter(([, team]) => team.member)
      .sort(([, a], [, b]) => b.mine - a.mine || a.key.localeCompare(b.key));
    const pill = (key, label, tip) => {
      const on = this.projectScope === key;
      return h_flex().id(`lp-scope-${key}`).h(26).px(11).items_center().rounded(6).cursor_pointer().text_size(12).font_weight(on ? 700 : 500)
        .bg(on ? t.accent : "#00000000").text_color(on ? t.accent_foreground : t.muted)
        .when(!on, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .tooltip(tip)
        .on_click((_e, cx) => this.setProjectScope(key, cx))
        .child(label);
    };
    const keys = teams.map(([, team]) => team.key);
    const by = (key, label, tip) => {
      const on = this.projectGroup === key;
      return h_flex().id(`lp-group-${key}`).h(24).px(10).items_center().rounded(5).cursor_pointer().text_size(12).font_weight(on ? 700 : 500)
        .bg(on ? t.raised : "#00000000").text_color(on ? t.foreground : t.muted)
        .when(!on, (el) => el.hover((s) => s.text_color(t.foreground)))
        .tooltip(tip)
        .on_click((_e, cx) => this.setProjectGroup(key, cx))
        .child(label);
    };
    return h_flex().flex_none().px(20).pb(10).gap(10).items_center()
      .child(h_flex().p(3).gap(3).items_center().rounded(8).bg(t.chrome).border_1().border_color(t.border)
        .child(pill("mine", "My teams", `Projects of ${keys.join(", ") || "your teams"}, and any you lead or belong to`))
        .children(teams.map(([id, team]) => pill(id, team.key, `Every ${team.name} project`)))
        .child(pill("all", "All", "Every open project and initiative")))
      .child(div().flex_1())
      .child(h_flex().flex_none().gap(6).items_center()
        .child(div().text_size(11.5).text_color(t.dim).child("Group by"))
        .child(h_flex().p(2).gap(2).items_center().rounded(7).bg(t.chrome).border_1().border_color(t.border)
          .child(by("status", "Status", "Projects by their status, with their initiatives as tags"))
          .child(by("initiative", "Initiative", "Projects under each initiative"))))
      .child(h_flex().id("lp-search").flex_none().w(280).h(30).px(9).gap(6).items_center().rounded(7)
        .bg(t.background).border_1().border_color(t.input).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(svg(SEARCH_ICON).size(11).text_color(t.dim))
        .child(div().flex_1().min_w(0).h_full().flex().items_center().child(Input.new(this.projectSearch).h_full().w_full().text_size(12).text_color(t.foreground))));
  }

  updateBlock(update, key, t) {
    if (!update) return div().flex_none().text_size(12).text_color(t.dim).child("No update posted yet.");
    const health = this.healthTag(update.health);
    return v_flex().flex_none().p(8).gap(5).rounded(6).bg(t.background)
      .child(h_flex().gap(7).items_center().text_size(11)
        .when(Boolean(health), (el) => el.child(health))
        .child(div().font_weight(700).text_color(t.foreground).child(update.user?.name ?? "Someone"))
        .child(div().text_color(t.dim).child(ago(update.createdAt))))
      .child(div().w_full().text_size(12).text_color(t.foreground).child(TextView.markdown(`lp-update-${key}`, update.body ?? "").selectable(true)));
  }

  pickPanel(t) {
    const { kind, id } = this.pick;
    const isProject = kind === "project";
    const detail = (isProject ? this.projectDetails : this.initiativeDetails).get(id) ?? { loading: true };
    const listed = isProject ? this.projects?.list?.find((p) => p.id === id) : this.projects?.initiatives?.find((i) => i.id === id);
    const item = { ...(listed ?? {}), ...(detail.loaded ? detail : {}) };
    const health = this.healthTag(item.health);
    const button = (bid, text, onClick) => div().id(bid).flex_none().h(26).px(10).flex().items_center().rounded(6).text_size(11.5).font_weight(600)
      .cursor_pointer().bg(t.raised).text_color(t.foreground).border_1().border_color(t.border).hover((s) => s.opacity(0.85))
      .on_click((_e, cx) => onClick(cx)).child(text);
    const person = (p, none) => (p ? (p.isMe ? "You" : p.name) : none);
    const statusName = isProject ? item.status?.name : item.status;
    const statusColor = isProject ? item.status?.color : item.status === "Active" ? GREEN : t.dim;
    const milestones = (detail.projectMilestones?.nodes ?? []).slice().sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    const issues = detail.issues?.nodes ?? [];
    const open = issues.filter((i) => i.state.type !== "completed")
      .sort((a, b) => (TYPE_ORDER[b.state.type] ?? 0) - (TYPE_ORDER[a.state.type] ?? 0) || ((a.priority || 9) - (b.priority || 9)));
    const doneCount = issues.length - open.length;
    const mine = open.filter((i) => i.assignee?.isMe).length;
    const projects = (detail.projects?.nodes ?? []).slice().sort(projectOrder);
    const description = detail.content || detail.description || "";
    const meta = isProject
      ? [person(item.lead, "No lead"), (item.teams?.nodes ?? []).map((team) => team.key).join(" "),
        item.startDate || item.targetDate ? `${item.startDate ? shortDate(item.startDate) : "?"} to ${item.targetDate ? shortDate(item.targetDate) : "?"}` : "",
        `${Math.round((item.progress ?? 0) * 100)}% done`]
      : [person(item.owner, "No owner"), item.targetDate ? `Target ${shortDate(item.targetDate)}` : ""];
    let body = v_flex().id("lp-panel-body").flex_1().min_h(0).px(14).pt(10).pb(14).overflow_y_scrollbar()
      .child(div().flex_none().text_size(15).font_weight(700).text_color(t.foreground).child(item.name ?? ""))
      .child(h_flex().flex_none().mt(6).gap(10).flex_wrap().items_center().text_size(11.5).text_color(t.muted)
        .children(meta.filter(Boolean).map((m) => div().child(m))))
      .when(isProject && (item.initiatives?.nodes ?? []).length > 0, (el) => el.child(h_flex().flex_none().mt(6).gap(5).flex_wrap()
        .children(item.initiatives.nodes.map((i) => div().id(`lp-ini-${i.id}`).px(7).h(22).flex().items_center().rounded(5).cursor_pointer()
          .text_size(11).bg(t.raised).text_color(t.foreground).border_1().border_color(t.border).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.choose("initiative", i.id, cx))
          .child(i.name)))))
      .child(h_flex().flex_none().mt(10).gap(6)
        .when(Boolean(item.url), (el) => el.child(button("lp-open", "Open in Linear", () => openUrl(item.url)))))
      .child(this.section("LATEST UPDATE", t));
    if (detail.loading && !detail.loaded) body = body.child(div().flex_none().text_size(12).text_color(t.dim).child("Loading..."));
    else if (detail.error && !detail.loaded) body = body.child(div().flex_none().text_size(12).text_color(t.blocked).child(detail.error));
    else {
      body = body.child(this.updateBlock(detail.lastUpdate, id, t));
      if (isProject && milestones.length) body = body.child(this.section(`MILESTONES (${milestones.length})`, t))
        .children(milestones.map((m) => h_flex().flex_none().h(24).gap(8).items_center().text_size(12)
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(m.name))
          .child(this.progressBar((m.progress ?? 0) / 100, 70, GREEN, t))
          .child(div().flex_none().w(34).text_size(11).text_color(t.muted).child(`${Math.round(m.progress ?? 0)}%`))
          .child(div().flex_none().w(84).text_size(11).text_color(t.dim).child(m.targetDate ? shortDate(m.targetDate) : ""))));
      if (!isProject) body = body.child(this.section(projects.length ? `PROJECTS (${projects.length})` : "PROJECTS", t))
        .when(!projects.length, (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child("No projects yet.")))
        .children(projects.map((p) => h_flex().id(`lp-ip-${p.id}`).flex_none().h(28).px(6).gap(8).items_center().rounded(5).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.choose("project", p.id, cx))
          .child(div().flex_none().size(8).rounded(2).bg(p.color ?? t.dim))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(p.name))
          .child(div().flex_none().text_size(11).text_color(p.status?.color ?? t.muted).child(p.status?.name ?? ""))
          .child(this.progressBar(p.progress, 50, p.status?.type === "started" ? GREEN : t.dim, t))
          .child(div().flex_none().w(32).text_size(11).text_color(t.muted).child(`${Math.round((p.progress ?? 0) * 100)}%`))));
      body = body.child(this.section("DESCRIPTION", t))
        .child(description
          ? div().flex_none().w_full().text_size(12.5).text_color(t.foreground).child(TextView.markdown(`lp-desc-${id}`, description).selectable(true))
          : div().flex_none().text_size(12).text_color(t.dim).child("No description."));
      if (isProject) body = body.child(this.section(`ISSUES (${open.length} open${doneCount ? `, ${doneCount} done` : ""}${mine ? `, ${mine} yours` : ""})`, t))
        .when(!open.length, (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child("No open issues.")))
        .children(open.map((i) => h_flex().id(`lp-issue-${i.id}`).flex_none().h(24).px(6).gap(7).items_center().rounded(5).cursor_pointer()
          .hover((s) => s.bg(t.hover)).tooltip("Open in Linear").on_click(() => openUrl(i.url))
          .child(div().flex_none().size(8).rounded_full().bg(i.state.color ?? t.dim))
          .child(div().flex_none().text_size(10.5).text_color(t.dim).child(i.identifier))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(i.title))
          .child(div().flex_none().text_size(10.5).text_color(i.assignee?.isMe ? t.accent : t.dim).child(i.assignee ? (i.assignee.isMe ? "You" : i.assignee.name.split(" ")[0]) : "Unassigned"))))
        .when(Boolean(detail.issues?.pageInfo?.hasNextPage), (el) => el.child(div().flex_none().mt(4).text_size(11).text_color(t.dim).child("Showing the first 250 issues. Open in Linear for the rest.")));
    }
    return v_flex().id("lp-panel").flex_none().w(PANEL_W).h_full().min_h(0).rounded(10).bg(t.chrome).border_1().border_color(t.border)
      .child(h_flex().flex_none().h(40).px(12).gap(8).items_center().border_b_1().border_color(t.border)
        .child(div().text_size(12).font_weight(800).text_color(t.dim).child(isProject ? "PROJECT" : "INITIATIVE"))
        .when(Boolean(statusName), (el) => el.child(h_flex().gap(5).items_center().text_size(11.5).text_color(t.foreground)
          .child(div().size(8).rounded_full().bg(statusColor ?? t.dim)).child(statusName ?? "")))
        .when(Boolean(health), (el) => el.child(health))
        .child(div().flex_1())
        .child(div().id("lp-close").p(4).rounded(4).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Close").on_click((_e, cx) => { this.pick = null; cx.notify(); })
          .child(svg("mods/workspace-chrome/x.svg").size(12))))
      .child(body);
  }

  projectsView(root, base, t) {
    root = root.child(this.projectScopeBar(base, t));
    const state = this.projects;
    if (!state?.list) {
      if (state?.error) return root.child(v_flex().px(20).py(14).gap(4).text_size(12.5)
        .child(div().text_color(t.blocked).child("Couldn't load your Linear projects."))
        .child(div().text_color(t.muted).child(state.error)));
      return root.child(div().px(20).py(14).text_size(12.5).text_color(t.dim).child("Loading projects and initiatives..."));
    }
    const words = (this.projectSearch.value() ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    const byStatus = this.projectGroup === "status";
    const groups = byStatus ? this.statusGroups(base, words) : this.projectGroups(base, words);
    return root.child(h_flex().flex_1().min_h(0).px(20).pb(16).gap(12).items_start()
      .child(v_flex().id("lp-list").flex_1().min_w(0).h_full().gap(6).overflow_y_scrollbar()
        .when(Boolean(state.more), (el) => el.child(div().flex_none().text_size(11.5).text_color(AMBER).child("Showing the first 150 open projects.")))
        .when(!groups.length, (el) => el.child(div().py(10).text_size(12.5).text_color(t.dim)
          .child(words.length ? "No project or initiative matches your search." : "No open projects here.")))
        .children(groups.map((g) => (byStatus ? this.statusGroup(g, words.length > 0, t) : this.initiativeGroup(g, words.length > 0, t)))))
      .when(Boolean(this.pick), (el) => el.child(this.pickPanel(t))));
  }

  modeSwitch(t) {
    const pill = (key, label) => {
      const on = this.mode === key;
      return h_flex().id(`lb-mode-${key}`).h(24).px(10).items_center().rounded(5).cursor_pointer().text_size(12).font_weight(on ? 700 : 500)
        .bg(on ? t.raised : "#00000000").text_color(on ? t.foreground : t.muted)
        .when(!on, (el) => el.hover((s) => s.text_color(t.foreground)))
        .on_click((_e, cx) => this.setMode(key, cx))
        .child(label);
    };
    return h_flex().flex_none().p(2).gap(2).items_center().rounded(7).bg(t.chrome).border_1().border_color(t.border)
      .child(pill("issues", "Issues"))
      .child(pill("projects", "Projects and initiatives"));
  }

  viewData(base) {
    if (!base || this.scope === "mine") return base;
    const team = this.teamData.get(this.scope);
    return { ...base, issues: team?.issues ?? [], updated: team?.updated ?? null, scanning: Boolean(team?.loading), error: team?.error ?? null, teamLoading: !team?.issues };
  }

  isMine(issue) {
    if (this.released.has(issue.id)) return false;
    return this.taken.has(issue.id) || Boolean(issue.assignee?.isMe);
  }

  isUnassigned(issue) {
    if (this.released.has(issue.id)) return true;
    return !issue.assignee && !this.taken.has(issue.id);
  }

  unassign(issue, cx) {
    this.released.add(issue.id);
    this.taken.delete(issue.id);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await linear(UNASSIGN, { id: issue.id });
        notify({ title: `${issue.identifier} is unassigned`, body: issue.title, level: "success", timeout: 3000 });
        setShared(CHANGED_KEY, Date.now());
      } catch (e) {
        this.released.delete(issue.id);
        notify({ title: `Couldn't unassign ${issue.identifier}`, body: String(e?.message ?? e), level: "error" });
      }
      cx.notify();
    });
  }

  take(issue, data, cx) {
    if (!data.viewer?.id) return;
    this.taken.add(issue.id);
    this.released.delete(issue.id);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await linear(ASSIGN, { id: issue.id, assigneeId: data.viewer.id });
        notify({ title: `${issue.identifier} is yours`, body: issue.title, level: "success", timeout: 3000 });
        setShared(CHANGED_KEY, Date.now());
      } catch (e) {
        this.taken.delete(issue.id);
        notify({ title: `Couldn't assign ${issue.identifier}`, body: String(e?.message ?? e), level: "error" });
      }
      cx.notify();
    });
  }

  assigneeLabel(issue, t) {
    if (this.isMine(issue)) return this.scope === "mine" ? null : { text: "You", color: t.accent };
    if (this.isUnassigned(issue)) return { text: "Unassigned", color: AMBER };
    return { text: issue.assignee.name.split(" ")[0], color: t.dim };
  }

  columns(data) {
    const byName = new Map();
    const inView = new Set([...data.issues.map((i) => i.team.id), ...(this.scope !== "mine" ? [this.scope] : [])]);
    for (const [id, team] of Object.entries(data.teams)) {
      if (!inView.has(id)) continue;
      for (const state of team.states) {
        const col = byName.get(state.name) ?? { name: state.name, type: state.type, color: state.color, positions: [] };
        col.positions.push(state.position);
        byName.set(state.name, col);
      }
    }
    const withIssues = new Set(data.issues.map((i) => this.stateName(i)));
    return [...byName.values()]
      .filter((col) => col.type !== "triage" || withIssues.has(col.name))
      .map((col) => ({ ...col, position: col.positions.reduce((a, b) => a + b, 0) / col.positions.length }))
      .sort((a, b) => (TYPE_ORDER[a.type] ?? 9) - (TYPE_ORDER[b.type] ?? 9) || a.position - b.position);
  }

  stateName(issue) {
    return this.pending?.get(issue.id) ?? issue.state.name;
  }

  work(data) {
    const wt = shared(WORKTREES_KEY);
    const ci = shared(CI_KEY);
    const checkouts = (wt?.repos ?? []).flatMap((repo) => repo.checkouts.filter((c) => !c.main && !c.missing).map((c) => ({ ...c, repo: repo.name })));
    const byIssue = new Map();
    const add = (id, c) => byIssue.set(id, [...(byIssue.get(id) ?? []).filter((x) => x.path !== c.path), c]);
    const byBranch = new Map(checkouts.filter((c) => c.branch).map((c) => [c.branch, c]));
    for (const c of checkouts) {
      const link = wt?.links?.[c.path];
      if (link?.id) add(link.id, c);
    }
    for (const issue of data.issues) if (issue.branchName && byBranch.has(issue.branchName)) add(issue.identifier, byBranch.get(issue.branchName));
    const agentsAt = new Map();
    for (const pane of panes()) {
      if (!pane.terminal || !pane.status || !pane.cwd) continue;
      const owner = checkouts.filter((c) => inside(pane.cwd, c.path)).sort((a, b) => b.path.length - a.path.length)[0];
      if (owner) agentsAt.set(owner.path, [...(agentsAt.get(owner.path) ?? []), pane]);
    }
    const ciByUrl = new Map((ci?.prs ?? []).map((pr) => [pr.url, pr.state]));
    return (issue) => {
      const trees = byIssue.get(issue.identifier) ?? [];
      return {
        trees,
        agents: trees.flatMap((c) => agentsAt.get(c.path) ?? []),
        prs: prsOf(issue).map((pr) => ({ ...pr, ci: ciByUrl.get(pr.url) ?? null })),
      };
    };
  }

  move(issue, column, data, cx) {
    const team = data.teams[issue.team.id];
    const state = team?.states.find((s) => s.name === column);
    if (!state) {
      notify({ title: `${team?.key ?? "This team"} has no ${column} status`, level: "info", timeout: 3000 });
      return;
    }
    this.pending.set(issue.id, column);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await linear(SET_STATE, { id: issue.id, stateId: state.id });
        setShared(CHANGED_KEY, Date.now());
      } catch (e) {
        this.pending.delete(issue.id);
        notify({ title: `Couldn't move ${issue.identifier}`, body: String(e?.message ?? e), level: "error" });
      }
      cx.notify();
    });
  }

  select(issue, cx) {
    if (this.selected === issue.id) {
      this.selected = null;
      cx.notify();
      return;
    }
    this.selected = issue.id;
    this.loadDetail(issue, cx);
  }

  loadDetail(issue, cx) {
    if (!this.details.has(issue.id)) this.details.set(issue.id, { loading: true });
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const data = await linear(DETAIL_QUERY, { id: issue.id });
        this.details.set(issue.id, data.issue);
      } catch (e) {
        this.details.set(issue.id, { error: String(e?.message ?? e) });
      }
      cx.notify();
    });
  }

  postComment(issue, cx) {
    const body = this.comment.value().trim();
    if (!body || this.posting) return;
    this.posting = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await linear(ADD_COMMENT, { issueId: issue.id, body });
        this.comment.set_value("");
        this.loadDetail(issue, cx);
      } catch (e) {
        notify({ title: "Couldn't post the comment", body: String(e?.message ?? e), level: "error" });
      }
      this.posting = false;
      cx.notify();
    });
  }

  serve(issue, data) {
    const states = data.teams[issue.team.id]?.states ?? [];
    openOverlay({
      mod: "linear-court",
      kind: "popup",
      width: MENU_W,
      height: MENU_H,
      props: {
        role: "menu",
        sport: "tennis",
        issue: { id: issue.id, identifier: issue.identifier, title: issue.title, url: issue.url, priority: issue.priority, stateId: issue.state.id, branchName: issue.branchName },
        states,
      },
    });
  }

  goToAgent(pane) {
    run("agent.focus", { terminal: pane.terminal });
    const { stack, terminals } = props() ?? {};
    if (stack && terminals) run("layout.select", { stack, child: terminals });
  }

  copy(text, title) {
    copyText(text)
      .then((r) => notify(r.code === 0 ? { title, body: text, level: "success", timeout: 3000 } : { title: "Couldn't copy", body: r.stderr.trim(), level: "error" }));
  }

  matches(issue, words) {
    if (!words.length) return true;
    const text = [issue.identifier, issue.title, issue.project?.name, issue.state.name, issue.team.key, ...(issue.labels?.nodes ?? []).map((l) => l.name)]
      .filter(Boolean).join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  }

  chip(id, icon, text, color, t, onClick, tip) {
    return h_flex().id(id).flex_none().max_w(150).gap(4).items_center().px(5).py(0.5).rounded(4).text_size(10.5).font_weight(600)
      .bg(tint(color, "1f", t.raised)).text_color(t.foreground).border_1().border_color(tint(color, "55", t.border))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .when(Boolean(onClick), (el) => el.cursor_pointer().hover((s) => s.bg(tint(color, "33", t.hover)))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }))
      .child(svg(icon).size(10).text_color(color))
      .child(div().min_w(0).truncate().child(text));
  }

  prChip(pr, t, key) {
    const style = PR_STATUS[pr.status] ?? PR_STATUS.open;
    const ci = pr.ci && pr.status !== "merged" && pr.status !== "closed" ? CI_STYLE[pr.ci] : null;
    return this.chip(`pr-${key}-${pr.url}`, PR_ICON, `#${pr.number}`, ci?.color ?? style.color, t, () => openUrl(pr.url),
      `PR #${pr.number} in ${pr.repo}, ${style.word}${ci ? `, ${ci.word}` : ""}. Click to open it on GitHub.`);
  }

  agentChip(pane, t, key) {
    const color = pane.status === "working" ? t.accent : pane.status === "blocked" || pane.status === "done" ? AMBER : t.dim;
    const word = { working: "working", blocked: "needs you", done: "finished", idle: "ready" }[pane.status] ?? pane.status;
    return this.chip(`agent-${key}-${pane.terminal}`, AGENT_ICON, word, color, t, () => this.goToAgent(pane), `An agent here is ${word}. Click to go to it.`);
  }

  treeChip(tree, t, key) {
    const folder = tree.path.split("/").pop();
    const { stack, worktrees } = props() ?? {};
    return this.chip(`tree-${key}-${tree.path}`, BRANCH_ICON, folder, t.muted, t,
      stack && worktrees ? () => run("layout.select", { stack, child: worktrees }) : null,
      `Worktree ${tree.path} (${tree.repo})${tree.dirty ? `, ${plural(tree.dirty, "uncommitted file")}` : ""}${stack && worktrees ? ". Click to open Worktrees." : ""}`);
  }

  card(issue, workOf, column, data, t) {
    const work = workOf(issue);
    const priority = PRIORITY[issue.priority];
    const dragging = this.drag?.moved && this.drag.id === issue.id;
    const selected = this.selected === issue.id;
    const done = column.type === "completed";
    const idle = !work.trees.length && !work.agents.length && !work.prs.length;
    const who = this.assigneeLabel(issue, t);
    const takeable = this.isUnassigned(issue) && !done;
    const hovered = this.hoverCard === issue.id;
    const releasable = hovered && this.isMine(issue) && !done && !this.drag?.moved;
    return v_flex().id(`card-${issue.id}`).flex_none().w_full().p(9).gap(5).rounded(8).cursor_pointer()
      .bg(t.background).border_1().border_color(selected ? t.accent : t.border)
      .when(dragging, (el) => el.opacity(0.4))
      .when(done, (el) => el.opacity(0.75))
      .hover((s) => s.border_color(selected ? t.accent : t.muted))
      .on_hover((over, cx) => {
        if (over && this.hoverCard !== issue.id) { this.hoverCard = issue.id; cx.notify(); }
        else if (!over && this.hoverCard === issue.id) { this.hoverCard = null; cx.notify(); }
      })
      .on_mouse_down("left", (e, cx) => {
        this.dragged = false;
        this.drag = { id: issue.id, from: column.name, x: e.position.x, y: e.position.y, moved: false };
      })
      .on_click((_e, cx) => { if (!this.dragged) this.select(issue, cx); this.dragged = false; })
      .child(h_flex().gap(6).items_center()
        .when(Boolean(priority), (el) => el.child(div().flex_none().size(7).rounded_full().bg(priority.color).tooltip(priority.label).id(`prio-${issue.id}`)))
        .child(div().flex_none().text_size(10.5).font_weight(700).text_color(t.dim).child(issue.identifier))
        .when(Boolean(who), (el) => el.child(div().flex_none().text_size(10.5).font_weight(600).text_color(who?.color ?? t.dim).child(who?.text ?? "")))
        .child(div().flex_1())
        .when(releasable, (el) => el.child(div().id(`release-${issue.id}`).flex_none().text_size(10.5).font_weight(700).text_color(t.muted).cursor_pointer()
          .tooltip("Remove yourself as the assignee")
          .hover((s) => s.text_color(RED))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.unassign(issue, cx); })
          .child("Unassign")))
        .when(!releasable && Boolean(issue.project), (el) => el.child(h_flex().flex_none().max_w(120).gap(4).items_center().text_size(10.5).text_color(t.dim)
          .child(div().flex_none().size(6).rounded(2).bg(issue.project.color ?? t.dim))
          .child(div().min_w(0).truncate().child(issue.project.name)))))
      .child(div().text_size(12.5).font_weight(600).text_color(t.foreground).when(done, (el) => el.line_through()).child(issue.title))
      .when((issue.labels?.nodes ?? []).length > 0, (el) => el.child(h_flex().gap(4).flex_wrap()
        .children(issue.labels.nodes.slice(0, 3).map((l) => h_flex().flex_none().max_w(120).gap(4).items_center().px(5).rounded(4)
          .text_size(10).text_color(this.labels.has(l.name) ? t.foreground : t.muted).bg(tint(l.color, this.labels.has(l.name) ? "40" : "1a", t.raised))
          .child(div().flex_none().size(6).rounded_full().bg(l.color ?? t.dim))
          .child(div().min_w(0).truncate().child(l.name))))
        .when(issue.labels.nodes.length > 3, (row) => row.child(div().text_size(10).text_color(t.dim).child(`+${issue.labels.nodes.length - 3}`)))))
      .when(!idle, (el) => el.child(h_flex().gap(4).flex_wrap().items_center()
        .children(work.trees.map((tree) => this.treeChip(tree, t, issue.id)))
        .children(work.agents.map((pane) => this.agentChip(pane, t, issue.id)))
        .children(work.prs.map((pr) => this.prChip(pr, t, issue.id)))))
      .when(takeable, (el) => el.child(h_flex().gap(6).items_center()
        .child(div().id(`take-${issue.id}`).text_size(10.5).font_weight(700).text_color(t.accent).cursor_pointer()
          .tooltip("Assign this issue to you")
          .hover((s) => s.opacity(0.8))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.take(issue, data, cx); })
          .child("Take it"))))
      .when(!takeable && idle && this.isMine(issue) && (column.type === "unstarted" || column.type === "started"), (el) => el.child(h_flex().gap(6).items_center()
        .child(div().text_size(10.5).text_color(t.dim).child("No work yet"))
        .child(div().id(`serve-${issue.id}`).text_size(10.5).font_weight(700).text_color(t.accent).cursor_pointer()
          .hover((s) => s.opacity(0.8))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.serve(issue, data); })
          .child("Serve"))));
  }

  column(col, issues, workOf, data, t) {
    const folded = this.folded.has(col.name);
    const target = this.drag?.moved && this.over === col.name && this.drag.from !== col.name;
    const toggle = (cx) => {
      folded ? this.folded.delete(col.name) : this.folded.add(col.name);
      localStorage.setItem("linearboard.folded", JSON.stringify([...this.folded]));
      cx.notify();
    };
    const head = (el) => el.id(`col-head-${col.name}`).cursor_pointer().on_click((_e, cx) => toggle(cx));
    const base = v_flex().id(`col-${col.name}`).flex_none().h_full().min_h(0).rounded(10)
      .bg(target ? tint(t.accent, "1f", t.selected) : t.chrome).border_1().border_color(target ? t.accent : t.border)
      .on_hover((hovered, cx) => {
        if (hovered) this.over = col.name;
        else if (this.over === col.name) this.over = null;
        if (this.drag?.moved) cx.notify();
      });
    if (folded) {
      return base.w(FOLDED_W).items_center().pt(10).gap(8)
        .child(head(v_flex().items_center().gap(8))
          .tooltip(`Show ${col.name}`)
          .child(div().size(9).rounded_full().bg(col.color))
          .child(div().text_size(11.5).font_weight(800).text_color(t.foreground).child(String(issues.length)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(10).text_color(t.dim)))
        .child(v_flex().items_center().text_size(10.5).font_weight(700).text_color(t.muted)
          .children(col.name.toUpperCase().split("").map((ch, i) => div().id(`col-letter-${col.name}-${i}`).h(ch === " " ? 6 : 13).child(ch === " " ? "" : ch))));
    }
    return base.w(COLUMN_W)
      .child(head(h_flex().flex_none().h(36).px(10).gap(7).items_center())
        .child(div().size(9).rounded_full().bg(col.color))
        .child(div().text_size(12).font_weight(800).text_color(t.foreground).child(col.name))
        .child(div().text_size(11.5).font_weight(700).text_color(t.dim).child(String(issues.length)))
        .when(col.type === "completed", (el) => el.child(div().text_size(10.5).text_color(t.dim).child(`last ${DONE_DAYS} days`)))
        .child(div().flex_1())
        .child(svg("mods/workspace-chrome/chevron-left.svg").size(10).text_color(t.dim)))
      .child(v_flex().id(`col-list-${col.name}`).flex_1().min_h(0).px(8).pb(8).gap(6).overflow_y_scrollbar()
        .children(issues.map((issue) => this.card(issue, workOf, col, data, t)))
        .when(!issues.length, (el) => el.child(div().py(10).text_size(11.5).text_color(t.dim).child(this.drag?.moved ? "Drop here" : "Nothing here"))));
  }

  summary(data, t) {
    const cycles = Object.entries(data.teams).filter(([id, team]) => team.cycle && (this.scope === "mine" ? data.issues.some((i) => i.team.id === id) : id === this.scope)).map(([, team]) => team);
    const unassigned = data.issues.filter((i) => this.isUnassigned(i) && i.state.type !== "completed").length;
    const doneCount = data.issues.filter((i) => i.state.type === "completed").length;
    const started = data.issues.filter((i) => i.state.type === "started").length;
    const days = (iso) => Math.max(0, Math.ceil((new Date(iso) - Date.now()) / 86400000));
    const bar = (progress) => div().w(120).h(6).rounded(3).bg(t.raised).child(div().h_full().rounded(3).bg(GREEN).w(Math.round(120 * progress)));
    return h_flex().flex_none().gap(14).items_center().text_size(12).text_color(t.muted)
      .children(cycles.map((team) => h_flex().gap(7).items_center()
        .child(div().font_weight(700).text_color(t.foreground).child(`${team.key} cycle ${team.cycle.number}`))
        .child(bar(team.cycle.progress ?? 0))
        .child(div().child(`${Math.round((team.cycle.progress ?? 0) * 100)}% done, ${plural(days(team.cycle.endsAt), "day")} left`))))
      .when(!cycles.length, (el) => el.child(div().text_color(t.dim).tooltip("Your teams don't use cycles, or none is running").id("no-cycle").child("No active cycle")))
      .child(div().child(`${started} in progress`))
      .when(unassigned > 0, (el) => el.child(div().text_color(AMBER).child(`${unassigned} unassigned`)))
      .child(div().child(`${doneCount} done in the last ${DONE_DAYS} days`));
  }

  section(title, t) {
    return div().flex_none().mt(12).mb(4).text_size(10.5).font_weight(800).text_color(t.dim).child(title);
  }

  panel(issue, workOf, data, t) {
    const detail = this.details.get(issue.id) ?? { loading: true };
    const work = workOf(issue);
    const priority = PRIORITY[issue.priority];
    const children = detail.children?.nodes ?? [];
    const comments = detail.comments?.nodes ?? [];
    const button = (id, text, onClick, primary = false) => div().id(id).flex_none().h(26).px(10).flex().items_center().rounded(6).text_size(11.5).font_weight(600)
      .cursor_pointer().bg(primary ? t.accent : t.raised).text_color(primary ? t.accent_foreground : t.foreground)
      .border_1().border_color(primary ? t.accent : t.border).hover((s) => s.opacity(0.85))
      .on_click((_e, cx) => onClick(cx)).child(text);
    const related = (r, key) => h_flex().id(`rel-${key}-${r.identifier}`).h(24).px(6).gap(7).items_center().rounded(5).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(() => openUrl(r.url))
      .child(div().flex_none().size(8).rounded_full().bg(r.state?.color ?? t.dim))
      .child(div().flex_none().text_size(10.5).text_color(t.dim).child(r.identifier))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(r.title))
      .when(Boolean(r.assignee), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(r.assignee?.name?.split(" ")[0] ?? "")));
    return v_flex().id("lb-panel").flex_none().w(PANEL_W).h_full().min_h(0).rounded(10).bg(t.chrome).border_1().border_color(t.border)
      .child(h_flex().flex_none().h(40).px(12).gap(8).items_center().border_b_1().border_color(t.border)
        .child(div().text_size(12).font_weight(800).text_color(t.dim).child(issue.identifier))
        .child(h_flex().gap(5).items_center().text_size(11.5).text_color(t.foreground)
          .child(div().size(8).rounded_full().bg(issue.state.color)).child(this.stateName(issue)))
        .when(Boolean(priority), (el) => el.child(div().text_size(11.5).text_color(priority.color).child(priority.label)))
        .child(div().flex_1())
        .child(div().id("lb-close").p(4).rounded(4).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Close").on_click((_e, cx) => { this.selected = null; cx.notify(); })
          .child(svg("mods/workspace-chrome/x.svg").size(12))))
      .child(v_flex().id("lb-panel-body").flex_1().min_h(0).px(14).pt(10).pb(14).overflow_y_scrollbar()
        .child(div().flex_none().text_size(15).font_weight(700).text_color(t.foreground).child(issue.title))
        .child(h_flex().flex_none().mt(6).gap(10).flex_wrap().items_center().text_size(11.5).text_color(t.muted)
          .child(div().child(issue.team.name))
          .child(div().text_color(this.isMine(issue) ? t.accent : this.isUnassigned(issue) ? AMBER : t.muted)
            .child(this.isMine(issue) ? "Assigned to you" : this.isUnassigned(issue) ? "Unassigned" : `Assigned to ${issue.assignee?.name ?? "someone"}`))
          .when(Boolean(issue.project), (el) => el.child(h_flex().gap(4).items_center()
            .child(div().size(7).rounded(2).bg(issue.project?.color ?? t.dim)).child(issue.project?.name ?? "")))
          .when(Boolean(issue.parent), (el) => el.child(div().child(`Sub-issue of ${issue.parent?.identifier}`)))
          .children((issue.labels?.nodes ?? []).map((l) => div().px(5).rounded(4).text_size(10.5).bg(tint(l.color, "26", t.raised)).text_color(t.foreground).child(l.name))))
        .child(h_flex().flex_none().mt(10).gap(6).flex_wrap()
          .child(button("lb-open", "Open in Linear", () => openUrl(issue.url)))
          .when(Boolean(issue.branchName), (el) => el.child(button("lb-branch", "Copy branch", () => this.copy(issue.branchName, "Branch copied"))))
          .when(!this.isMine(issue), (el) => el.child(button("lb-take", "Assign to me", (cx) => this.take(issue, data, cx))))
          .when(this.isMine(issue), (el) => el.child(button("lb-release", "Unassign me", (cx) => this.unassign(issue, cx))))
          .child(button("lb-serve", "Serve...", () => this.serve(issue, data), true)))
        .child(this.section("WORK", t))
        .when(!work.trees.length && !work.agents.length && !work.prs.length, (el) => el.child(div().flex_none().text_size(12).text_color(t.dim)
          .child("No worktree, agent or pull request for this issue yet. Serve starts one.")))
        .children(work.trees.map((tree) => h_flex().flex_none().h(26).gap(7).items_center().text_size(12)
          .child(svg(BRANCH_ICON).size(12).text_color(t.muted))
          .child(div().flex_none().font_weight(700).text_color(t.foreground).child(tree.path.split("/").pop()))
          .child(div().min_w(0).truncate().text_color(t.dim).child(tree.branch ?? ""))
          .child(div().flex_1())
          .when(tree.dirty > 0, (row) => row.child(div().flex_none().text_color(AMBER).child(`${tree.dirty} uncommitted`)))
          .child(div().flex_none().text_color(t.dim).child(`${tree.ahead} ahead`))))
        .when(work.agents.length > 0, (el) => el.child(h_flex().flex_none().mt(4).gap(5).flex_wrap().children(work.agents.map((pane) => this.agentChip(pane, t, "panel")))))
        .children(work.prs.map((pr) => {
          const style = PR_STATUS[pr.status] ?? PR_STATUS.open;
          const ci = pr.ci && pr.status !== "merged" && pr.status !== "closed" ? CI_STYLE[pr.ci] : null;
          return h_flex().id(`lb-pr-${pr.url}`).flex_none().h(26).mt(2).px(4).gap(7).items_center().rounded(5).cursor_pointer().text_size(12)
            .hover((s) => s.bg(t.hover)).on_click(() => openUrl(pr.url))
            .child(svg(PR_ICON).size(12).text_color(style.color))
            .child(div().flex_none().font_weight(700).text_color(t.foreground).child(`#${pr.number}`))
            .child(div().flex_none().text_color(style.color).child(style.word))
            .when(Boolean(ci), (row) => row.child(div().flex_none().text_color(ci.color).child(ci.word)))
            .child(div().flex_1())
            .child(div().flex_none().text_color(t.dim).child(pr.repo));
        }))
        .child(this.section("DESCRIPTION", t))
        .when(Boolean(detail.loading), (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child("Loading...")))
        .when(Boolean(detail.error), (el) => el.child(div().flex_none().text_size(12).text_color(t.blocked).child(detail.error ?? "")))
        .when(!detail.loading && !detail.error && !detail.description, (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child("No description.")))
        .when(Boolean(detail.description), (el) => el.child(div().flex_none().w_full().text_size(12.5).text_color(t.foreground)
          .child(TextView.markdown(`lb-desc-${issue.id}`, detail.description ?? "").selectable(true))))
        .when(Boolean(detail.parent), (el) => el.child(this.section("PARENT", t)).child(related(detail.parent, "parent")))
        .when(children.length > 0, (el) => el.child(this.section(`SUB-ISSUES (${children.length})`, t)).children(children.map((c) => related(c, "child"))))
        .child(this.section(comments.length ? `COMMENTS (${comments.length})` : "COMMENTS", t))
        .children(comments.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((c) => v_flex().flex_none().mb(8).p(8).gap(3).rounded(6).bg(t.background)
          .child(h_flex().gap(6).text_size(11)
            .child(div().font_weight(700).text_color(t.foreground).child(c.user?.name ?? "Someone"))
            .child(div().text_color(t.dim).child(ago(c.createdAt))))
          .child(div().w_full().text_size(12).text_color(t.foreground).child(TextView.markdown(`lb-comment-${c.id}`, c.body).selectable(true)))))
        .child(v_flex().flex_none().gap(6)
          .child(div().id("lb-comment-box").w_full().p(6).rounded(6).bg(t.background).border_1().border_color(t.input).cursor_text()
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .child(Textarea.new(this.comment).w_full().text_size(12).text_color(t.foreground)))
          .child(h_flex().justify_end().child(button("lb-post", this.posting ? "Posting..." : "Comment", (cx) => this.postComment(issue, cx), true)))));
  }

  release(data, cx) {
    const drag = this.drag;
    this.drag = null;
    if (!drag) return;
    if (drag.moved) {
      this.dragged = true;
      const issue = data?.issues.find((i) => i.id === drag.id);
      if (issue && this.over && this.over !== drag.from) this.move(issue, this.over, data, cx);
    }
    cx.notify();
  }

  scopeBar(base, t) {
    const teams = Object.entries(base.teams).filter(([, team]) => team.member)
      .sort(([, a], [, b]) => b.mine - a.mine || a.key.localeCompare(b.key));
    const pill = (key, label, tip) => {
      const on = this.scope === key;
      return h_flex().id(`lb-scope-${key}`).h(26).px(11).items_center().rounded(6).cursor_pointer().text_size(12).font_weight(on ? 700 : 500)
        .bg(on ? t.accent : "#00000000").text_color(on ? t.accent_foreground : t.muted)
        .when(!on, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .tooltip(tip)
        .on_click((_e, cx) => this.setScope(key, cx))
        .child(label);
    };
    const triageKeys = (base.triageTeams ?? []).map((id) => base.teams[id]?.key).filter(Boolean);
    const unassigned = this.unassignedOnly;
    return h_flex().flex_none().px(20).pb(10).gap(10).items_center()
      .child(h_flex().p(3).gap(3).items_center().rounded(8).bg(t.chrome).border_1().border_color(t.border)
        .child(pill("mine", "Mine", triageKeys.length ? `Your issues, plus everyone's in ${triageKeys.join(" and ")} Triage` : "Your issues"))
        .children(teams.map(([id, team]) => pill(id, team.key, `Every ${team.name} issue`))))
      .child(h_flex().id("lb-unassigned").h(30).px(10).gap(6).items_center().rounded(7).cursor_pointer().text_size(12).font_weight(600)
        .bg(unassigned ? tint(AMBER, "26", t.selected) : t.raised).border_1().border_color(unassigned ? AMBER : t.border)
        .text_color(unassigned ? t.foreground : t.muted)
        .tooltip("Show only issues nobody is assigned to")
        .on_click((_e, cx) => { this.unassignedOnly = !unassigned; localStorage.setItem("linearboard.unassigned", String(!unassigned)); cx.notify(); })
        .child(div().size(8).rounded_full().bg(AMBER))
        .child("Unassigned"))
      .child(div().flex_1())
      .child(h_flex().id("lb-labels").h(30).px(10).gap(6).items_center().rounded(7).cursor_pointer().text_size(12).font_weight(600)
        .bg(this.labels.size ? tint(t.accent, "26", t.selected) : t.raised).border_1().border_color(this.labels.size ? t.accent : t.border)
        .text_color(this.labels.size ? t.foreground : t.muted)
        .tooltip("Show only issues with the labels you pick")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { this.labelsOpen = !this.labelsOpen && Date.now() - (this.labelsClosedAt ?? 0) > 300; cx.notify(); })
        .child(this.labels.size ? `Labels: ${this.labels.size}` : "Labels")
        .child(svg(`mods/workspace-chrome/chevron-${this.labelsOpen ? "left" : "down"}.svg`).size(10).text_color(t.dim)))
      .child(h_flex().id("lb-search").flex_none().w(240).h(30).px(9).gap(6).items_center().rounded(7)
        .bg(t.background).border_1().border_color(t.input).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(svg(SEARCH_ICON).size(11).text_color(t.dim))
        .child(div().flex_1().min_w(0).h_full().flex().items_center().child(Input.new(this.search).h_full().w_full().text_size(12).text_color(t.foreground))));
  }

  labelMenu(data, t) {
    const counts = new Map();
    for (const issue of data.issues) for (const l of issue.labels?.nodes ?? []) {
      const entry = counts.get(l.name) ?? { name: l.name, color: l.color, n: 0 };
      entry.n += 1;
      counts.set(l.name, entry);
    }
    for (const name of this.labels) if (!counts.has(name)) counts.set(name, { name, color: null, n: 0 });
    const list = [...counts.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
    const save = (cx) => { localStorage.setItem("linearboard.labels", JSON.stringify([...this.labels])); cx.notify(); };
    return v_flex().id("lb-label-menu").absolute().top(90).right(270).w(280).max_h(380).p(6).gap(1).rounded(8)
      .bg(t.raised).border_1().border_color(t.border).shadow_lg()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down_out((_e, cx) => { this.labelsOpen = false; this.labelsClosedAt = Date.now(); cx.notify(); })
      .child(h_flex().flex_none().h(26).px(6).gap(6).items_center()
        .child(div().text_size(10.5).font_weight(800).text_color(t.dim).child("LABELS ON THIS BOARD"))
        .child(div().flex_1())
        .when(this.labels.size > 0, (el) => el.child(div().id("lb-labels-clear").text_size(11).text_color(t.accent).cursor_pointer()
          .hover((s) => s.opacity(0.8))
          .on_click((_e, cx) => { this.labels.clear(); save(cx); })
          .child("Clear"))))
      .when(!list.length, (el) => el.child(div().px(6).py(6).text_size(12).text_color(t.dim).child("No issue here has a label.")))
      .child(v_flex().id("lb-label-list").flex_1().min_h(0).gap(1).overflow_y_scrollbar()
        .children(list.map((l) => {
          const on = this.labels.has(l.name);
          return h_flex().id(`lb-label-${l.name}`).flex_none().h(28).px(6).gap(8).items_center().rounded(5).cursor_pointer()
            .bg(on ? tint(t.accent, "1f", t.selected) : "#00000000").hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { on ? this.labels.delete(l.name) : this.labels.add(l.name); save(cx); })
            .child(div().flex_none().size(14).rounded(3).border_1().border_color(on ? t.accent : t.border).bg(on ? t.accent : "#00000000")
              .flex().items_center().justify_center()
              .when(on, (box) => box.child(svg("mods/workspace-chrome/check.svg").size(10).text_color(t.accent_foreground))))
            .child(div().flex_none().size(8).rounded_full().bg(l.color ?? t.dim))
            .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(l.name))
            .child(div().flex_none().text_size(11).text_color(t.dim).child(String(l.n)));
        })));
  }

  render() {
    if (watching()) return div();
    const t = theme();
    const base = shared(DATA_KEY) ?? null;
    if (base && this.scope !== "mine" && !base.teams[this.scope]) this.scope = "mine";
    if (base && !["mine", "all"].includes(this.projectScope) && !base.teams[this.projectScope]) this.projectScope = "mine";
    const data = this.viewData(base);
    if (data) for (const [id, name] of this.pending) {
      const issue = data.issues.find((i) => i.id === id);
      if (!issue || issue.state.name === name) this.pending.delete(id);
    }
    const projectsMode = this.mode === "projects";
    const source = projectsMode ? (this.projects ?? {}) : data;
    const status = source?.scanning || source?.loading ? "Refreshing..." : source?.updated ? `${source.error ? "Refresh failed, last" : "Updated"} ${clock(new Date(source.updated))}` : "";
    const words = (this.search.value() ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    const selected = data?.issues.find((i) => i.id === this.selected) ?? null;
    const workOf = data ? this.work(data) : null;
    let root = v_flex().id("linear-board").relative().size_full().min_h(0).bg(t.background).text_size(13)
      .on_mouse_move((e, cx) => {
        if (!this.drag) return;
        if (e.pressed_button !== "left") { this.release(data, cx); return; }
        if (!this.drag.moved && Math.hypot(e.position.x - this.drag.x, e.position.y - this.drag.y) >= DRAG_START) {
          this.drag.moved = true;
          cx.notify();
        }
      })
      .on_window_mouse_up("left", (_e, cx) => this.release(data, cx))
      .child(h_flex().h(48).flex_none().px(20).gap(10).items_center().text_size(12).text_color(t.dim)
        .child(svg(LINEAR_ICON).size(14).text_color(t.accent))
        .child(div().text_size(15).font_weight(700).text_color(t.foreground).child("Linear"))
        .child(this.modeSwitch(t))
        .when(!projectsMode && Boolean(data?.issues?.length), (el) => el.child(this.summary(data, t)))
        .child(div().flex_1())
        .child(div().child(status))
        .child(div().id("lb-refresh").px(8).py(3).rounded(5).cursor_pointer().bg(t.raised).text_color(t.foreground)
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => (projectsMode ? this.loadProjects(cx) : this.refresh(cx))).child("Refresh")));
    if (projectsMode && base) return this.projectsView(root, base, t);
    if (!data) return root.child(div().px(20).py(14).text_size(12.5).text_color(t.dim).child("Loading your Linear issues..."));
    root = root.child(this.scopeBar(base, t));
    if (data.teamLoading && !data.error) return root.child(div().px(20).py(14).text_size(12.5).text_color(t.dim).child(`Loading every ${base.teams[this.scope]?.name ?? ""} issue...`));
    if (data.error && !data.issues.length) {
      return root.child(v_flex().px(20).py(14).gap(4).text_size(12.5)
        .child(div().text_color(t.blocked).child("Couldn't load your Linear issues."))
        .child(div().text_color(t.muted).child(data.error)));
    }
    const columns = this.columns(data);
    const shown = data.issues.filter((i) => this.matches(i, words)
      && (!this.unassignedOnly || this.isUnassigned(i))
      && (!this.labels.size || (i.labels?.nodes ?? []).some((l) => this.labels.has(l.name))));
    const byColumn = (col) => shown.filter((i) => this.stateName(i) === col.name)
      .sort(col.type === "completed"
        ? (a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? "")
        : (a, b) => ((a.priority || 9) - (b.priority || 9)) || b.updatedAt.localeCompare(a.updatedAt));
    return root.child(h_flex().flex_1().min_h(0).px(20).pb(16).gap(12).items_start()
      .child(h_flex().id("lb-board").flex_1().min_w(0).h_full().gap(10).items_start().overflow_x_scrollbar()
        .children(columns.map((col) => this.column(col, byColumn(col), workOf, data, t))))
      .when(Boolean(selected), (el) => el.child(this.panel(selected, workOf, data, t))))
      .when(this.labelsOpen, (el) => el.child(this.labelMenu(data, t)));
  }
}
