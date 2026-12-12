import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, panes, spaces, focused, theme, settings, exec, hc, home, readTextFile, writeTextFile, appHome, shared, setShared, props, checking } from "herdr";
import { mkdir, readFile, writeFile, unlink } from "fs/promises";

const TURNS_FILE = "agent-changes.json";
const UPDATED_KEY = "agentchanges.updated";
const WATCH_MS = 1000;
const MAX_TURNS_PER_AGENT = 60;
const MAX_LINES = 3000;
const ACTIVE = ["working", "blocked"];
const GREEN = "#3fb950";
const RED = "#f85149";
const MODES = [
  { key: "uncommitted", label: "Uncommitted" },
  { key: "turns", label: "Turns" },
  { key: "committed", label: "Committed" },
];
const SNAPSHOT = `set -e
cd "$(git rev-parse --show-toplevel)"
idx=$(git rev-parse --git-path index)
tmp=$(mktemp "\${TMPDIR:-/tmp}/herdr-changes.XXXXXX")
trap 'rm -f "$tmp"' EXIT
if [ -f "$idx" ]; then cp "$idx" "$tmp"; else rm -f "$tmp"; fi
GIT_INDEX_FILE="$tmp" git add -A -- . >/dev/null 2>&1
printf '%s %s %s\\n' "$(GIT_INDEX_FILE="$tmp" git write-tree)" "$(git rev-parse -q --verify HEAD || echo none)" "$(git rev-parse --show-toplevel)"`;
const DETAILS_DIR = "agent-changes";
const AMBER = "#d29922";
const MAX_OUTSIDE_LINES = 4000;
const detailPath = (id) => `${appHome()}/${DETAILS_DIR}/${id.replace(/[^A-Za-z0-9_-]/g, "_")}.json`;
const tilde = (path) => (path.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path);
const inside = (path, root) => Boolean(root) && (path === root || path.startsWith(`${root}/`));
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const CHECKOUTS_MS = 30000;
const scratch = (path) => /^\/(private\/)?(tmp|var\/folders)\//.test(path) || path.startsWith(`${home()}/.claude/`);
const parent = (path) => path.slice(0, path.lastIndexOf("/")) || "/";
const realTurn = (turn) => ({ ...turn, outside: (turn.outside ?? []).filter((f) => !scratch(f.path)) });

const watching = () => props()?.role === "watch";
const turnsPath = () => `${appHome()}/${TURNS_FILE}`;
const pad = (n) => String(n).padStart(2, "0");
const clock = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const day = (ms) => new Date(ms).toDateString() === new Date().toDateString() ? "" : `${new Date(ms).toLocaleDateString()} `;

function duration(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function readTurns(text) {
  try {
    const turns = JSON.parse(text ?? "{}").turns;
    return Array.isArray(turns) ? turns.map(realTurn).filter((t) => t.files > 0 || t.outside.length) : [];
  } catch (_e) {
    return [];
  }
}

const git = (root, on, args) => exec("git", ["--no-optional-locks", "-c", "core.quotepath=off", ...args], { cwd: root, on, timeout: 60000 });

async function snapshot(cwd, on) {
  const r = await exec("sh", ["-c", SNAPSHOT], { cwd, on, timeout: 60000 });
  if (r.code !== 0) return null;
  const [tree, head, root] = r.stdout.trim().split(" ");
  return tree ? { tree, head: head === "none" ? null : head, root } : null;
}

async function numstat(root, on, from, to) {
  const r = await git(root, on, ["diff", "--no-color", "--no-ext-diff", "-M", "--numstat", "-z", from, to]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "git diff failed");
  const parts = r.stdout.split("\0");
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    const head = parts[i];
    if (!head) continue;
    const [add, del, path] = head.split("\t");
    if (path === "") {
      files.push({ add: Number(add) || 0, del: Number(del) || 0, binary: add === "-", from: parts[i + 1], path: parts[i + 2] });
      i += 2;
    } else {
      files.push({ add: Number(add) || 0, del: Number(del) || 0, binary: add === "-", path });
    }
  }
  return files;
}

function parsePatch(text) {
  const lines = [];
  let oldNo = 0, newNo = 0;
  for (const raw of text.split("\n")) {
    if (raw.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(raw);
      if (m) { oldNo = Number(m[1]); newNo = Number(m[2]); }
      lines.push({ kind: "hunk", text: m?.[3] ? `@@ ${m[3]}` : raw });
    } else if (raw.startsWith("+") && !raw.startsWith("+++")) {
      lines.push({ kind: "add", newNo: newNo++, text: raw.slice(1) });
    } else if (raw.startsWith("-") && !raw.startsWith("---")) {
      lines.push({ kind: "del", oldNo: oldNo++, text: raw.slice(1) });
    } else if (raw.startsWith(" ")) {
      lines.push({ kind: "same", oldNo: oldNo++, newNo: newNo++, text: raw.slice(1) });
    } else if (raw.startsWith("\\")) {
      lines.push({ kind: "note", text: raw });
    }
  }
  return lines;
}

async function transcriptOf(address) {
  const got = await hc(["get", address, "--json"]).catch(() => null);
  const term = got?.code === 0 ? JSON.parse(got.stdout) : null;
  const pid = term?.foreground?.pid;
  if (!pid) return null;
  const session = JSON.parse((await readTextFile(`${home()}/.claude/sessions/${pid}.json`).catch(() => null)) ?? "null");
  if (!session?.sessionId) return null;
  const found = await exec("find", [`${home()}/.claude/projects`, "-maxdepth", "2", "-name", `${session.sessionId}.jsonl`]);
  return found.stdout.trim().split("\n")[0] || null;
}

async function sessionFiles(address) {
  const transcript = await transcriptOf(address);
  if (!transcript) return [];
  const r = await exec("sh", ["-c", 'grep -F \'"structuredPatch"\' "$1" | grep -noE \'"(timestamp|filePath)":"[^"]*"\'', "sh", transcript], { timeout: 30000 });
  const lines = new Map();
  for (const match of r.stdout.split("\n")) {
    const m = /^(\d+):"(timestamp|filePath)":"(.*)"$/.exec(match);
    if (!m) continue;
    const entry = lines.get(m[1]) ?? { at: 0, paths: new Set() };
    if (m[2] === "timestamp") entry.at = Date.parse(m[3]) || 0;
    else entry.paths.add(m[3]);
    lines.set(m[1], entry);
  }
  return [...lines.values()].flatMap(({ at, paths }) => [...paths].map((path) => ({ path, at })));
}

async function sessionEdits(address, since) {
  const transcript = await transcriptOf(address);
  if (!transcript) return null;
  const lines = await exec("sh", ["-c", 'tail -c 6000000 "$1" | grep -F \'"structuredPatch"\'', "sh", transcript], { timeout: 30000 });
  const edits = [];
  for (const line of lines.stdout.split("\n")) {
    if (!line) continue;
    let entry;
    try { entry = JSON.parse(line); } catch (_e) { continue; }
    const at = Date.parse(entry.timestamp ?? "");
    const result = entry.toolUseResult;
    if (!(at >= since) || !result?.filePath || !Array.isArray(result.structuredPatch)) continue;
    const created = result.type === "create";
    const hunks = !result.structuredPatch.length && created && typeof result.content === "string"
      ? [{ oldStart: 0, newStart: 1, lines: result.content.replace(/\n$/, "").split("\n").map((line) => `+${line}`) }]
      : result.structuredPatch;
    edits.push({ path: result.filePath, at, created, hunks });
  }
  return edits;
}

function summarize(edits) {
  const byPath = new Map();
  for (const edit of edits) {
    const file = byPath.get(edit.path) ?? { path: edit.path, add: 0, del: 0, edits: 0, created: false, hunks: [] };
    file.edits++;
    file.created ||= edit.created;
    for (const hunk of edit.hunks) {
      for (const line of hunk.lines ?? []) {
        if (line.startsWith("+")) file.add++;
        else if (line.startsWith("-")) file.del++;
      }
      file.hunks.push({ at: edit.at, oldStart: hunk.oldStart, newStart: hunk.newStart, lines: hunk.lines ?? [] });
    }
    byPath.set(edit.path, file);
  }
  return [...byPath.values()];
}

export default class AgentChanges extends View {
  init(_props, cx) {
    this.turns = [];
    if (checking()) return;
    if (watching()) {
      this.status = new Map();
      this.open = new Map();
      this.writes = Promise.resolve();
      this.loadTurns(cx);
      cx.timer.every(WATCH_MS, (cx) => this.watch(cx));
      return;
    }
    this.mode = localStorage.getItem("agentchanges.mode") ?? "uncommitted";
    this.agent = null;
    this.roots = new Map();
    this.dirRoots = new Map();
    this.checkouts = new Map();
    this.checkoutPick = new Map();
    this.view = null;
    this.file = null;
    this.patch = null;
    this.turnId = null;
    this.commit = null;
    this.loading = false;
    this.error = null;
    this.seenUpdate = shared(UPDATED_KEY);
    this.loadTurns(cx);
    cx.spawn(async (cx) => { this.shownAgent = this.current()?.agent.address ?? null; this.load(cx); });
    this.scanCheckouts(cx);
    cx.timer.every(CHECKOUTS_MS, (cx) => this.scanCheckouts(cx));
    cx.timer.every(1000, (cx) => {
      const shown = this.current()?.agent.address ?? null;
      if (shown !== this.shownAgent) {
        this.shownAgent = shown;
        this.view = null;
        this.file = null;
        this.patch = null;
        this.turnId = null;
        this.commit = null;
        this.load(cx);
      }
      const updated = shared(UPDATED_KEY);
      if (updated === this.seenUpdate) return;
      this.seenUpdate = updated;
      this.loadTurns(cx, () => { if (this.mode !== "committed") this.load(cx); });
    });
  }

  scanCheckouts(cx) {
    if (this.scanningCheckouts) return;
    this.scanningCheckouts = true;
    cx.spawn(async (cx) => {
      for (const item of this.listed()) await this.findCheckouts(item).catch(() => null);
      this.scanningCheckouts = false;
      cx.notify();
    });
  }

  loadTurns(cx, then) {
    cx.spawn(async (cx) => {
      const text = await readTextFile(turnsPath()).catch(() => null);
      this.turns = readTurns(text);
      then?.();
      cx.notify();
    });
  }

  where(agent) {
    const pane = panes().find((p) => p.pane === agent.pane);
    const space = spaces().find((s) => s.id === agent.space);
    return { cwd: pane?.cwd ?? space?.folder ?? null, on: space?.machine ?? null, branch: pane?.branch ?? space?.branch ?? null };
  }

  watch(cx) {
    const live = agents();
    const seen = new Set();
    for (const agent of live) {
      seen.add(agent.address);
      const before = this.status.get(agent.address);
      const now = agent.status;
      this.status.set(agent.address, now);
      const active = ACTIVE.includes(now);
      const wasActive = before !== undefined && ACTIVE.includes(before);
      if (active && !this.open.has(agent.address) && (before === undefined || !wasActive)) this.startTurn(agent, before === undefined, cx);
      if (!active && wasActive && this.open.has(agent.address)) this.endTurn(agent, cx);
    }
    for (const address of [...this.status.keys()]) {
      if (seen.has(address)) continue;
      this.status.delete(address);
      this.open.delete(address);
    }
  }

  startTurn(agent, joinedLate, _cx) {
    const { cwd, on } = this.where(agent);
    if (!cwd) return;
    const turn = { started: Date.now(), joinedLate, snap: null };
    turn.pending = snapshot(cwd, on).then((snap) => { turn.snap = snap; }).catch(() => {});
    this.open.set(agent.address, turn);
  }

  endTurn(agent, cx) {
    const turn = this.open.get(agent.address);
    this.open.delete(agent.address);
    const { cwd, on, branch } = this.where(agent);
    if (!cwd) return;
    cx.spawn(async () => {
      await turn.pending;
      const end = await snapshot(cwd, on).catch(() => null);
      const sameRepo = Boolean(end && turn.snap && turn.snap.root === end.root);
      const changed = sameRepo && turn.snap.tree !== end.tree;
      const files = changed ? await numstat(end.root, on, turn.snap.tree, end.tree).catch(() => []) : [];
      const edits = on ? null : await sessionEdits(agent.address, turn.started).catch(() => null);
      const root = end?.root ?? null;
      const outside = summarize((edits ?? []).filter((edit) => !inside(edit.path, root) && !scratch(edit.path)));
      if (!changed && !outside.length) return;
      const id = `${agent.address}-${turn.started}`;
      if (outside.length) {
        let budget = MAX_OUTSIDE_LINES;
        const detail = outside.map((file) => ({ path: file.path, hunks: file.hunks.filter((h) => (budget -= h.lines.length) >= 0) }));
        await mkdir(`${appHome()}/${DETAILS_DIR}`, { recursive: true }).catch(() => {});
        await writeFile(detailPath(id), JSON.stringify({ outside: detail })).catch(() => {});
      }
      const record = {
        id,
        agent: agent.address,
        name: agent.tab_name && !/^\d+$/.test(agent.tab_name) ? agent.tab_name : agent.space_name,
        title: agent.title ?? "",
        root,
        on,
        branch,
        started: turn.started,
        ended: Date.now(),
        partial: turn.joinedLate,
        from: changed ? turn.snap : null,
        to: changed ? end : null,
        files: files.length,
        add: files.reduce((n, f) => n + f.add, 0),
        del: files.reduce((n, f) => n + f.del, 0),
        outside: outside.map(({ path, add, del, edits: count, created }) => ({ path, add, del, edits: count, created })),
      };
      this.writes = this.writes.then(() => this.saveTurn(record)).catch(() => {});
      await this.writes;
      setShared(UPDATED_KEY, Date.now());
    });
  }

  async saveTurn(record) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await readTextFile(turnsPath()).catch(() => null);
      const turns = readTurns(current);
      turns.push(record);
      const mine = turns.filter((t) => t.agent === record.agent);
      const drop = new Set(mine.slice(0, Math.max(0, mine.length - MAX_TURNS_PER_AGENT)).map((t) => t.id));
      const kept = turns.filter((t) => !drop.has(t.id));
      try {
        await writeTextFile(turnsPath(), JSON.stringify({ turns: kept }, null, 1) + "\n", current);
        for (const id of drop) await unlink(detailPath(id)).catch(() => {});
        return;
      } catch (_e) {
        continue;
      }
    }
  }

  listed() {
    const live = agents();
    return live.map((agent) => ({ agent, ...this.where(agent) }));
  }

  current() {
    const list = this.listed();
    const wanted = this.agent ?? focused()?.agent ?? null;
    return list.find((x) => x.agent.address === wanted) ?? list[0] ?? null;
  }

  pick(address, cx) {
    this.agent = address;
    this.shownAgent = address;
    this.view = null;
    this.file = null;
    this.patch = null;
    this.turnId = null;
    this.commit = null;
    this.load(cx);
  }

  setMode(mode, cx) {
    this.mode = mode;
    localStorage.setItem("agentchanges.mode", mode);
    this.view = null;
    this.file = null;
    this.patch = null;
    this.load(cx);
  }

  async rootOf(item) {
    const key = `${item.on ?? ""}:${item.cwd}`;
    if (!this.roots.has(key)) {
      const r = await git(item.cwd, item.on, ["rev-parse", "--show-toplevel"]).catch(() => null);
      this.roots.set(key, r?.code === 0 ? r.stdout.trim() : null);
    }
    return this.roots.get(key);
  }

  async dirRoot(dir) {
    if (!this.dirRoots.has(dir)) {
      const r = await git(dir, null, ["rev-parse", "--show-toplevel"]).catch(() => null);
      this.dirRoots.set(dir, r?.code === 0 ? r.stdout.trim() : null);
    }
    return this.dirRoots.get(dir);
  }

  async findCheckouts(item) {
    const address = item.agent.address;
    const cached = this.checkouts.get(address);
    if (cached && Date.now() - cached.at < CHECKOUTS_MS) return cached.list;
    const own = await this.rootOf(item);
    const last = new Map();
    if (own) last.set(own, 0);
    const edits = item.on ? [] : await sessionFiles(address).catch(() => []);
    for (const edit of edits) {
      if (scratch(edit.path)) continue;
      const root = await this.dirRoot(parent(edit.path));
      if (root) last.set(root, Math.max(last.get(root) ?? 0, edit.at));
    }
    const list = [];
    for (const [root, at] of last) {
      const on = root === own ? item.on : null;
      const b = await git(root, on, ["branch", "--show-current"]).catch(() => null);
      list.push({ root, on, at, own: root === own, branch: b?.code === 0 ? b.stdout.trim() : "" });
    }
    list.sort((a, b) => b.at - a.at || Number(b.own) - Number(a.own));
    this.checkouts.set(address, { at: Date.now(), list });
    return list;
  }

  checkoutOf(item) {
    const list = this.checkouts.get(item.agent.address)?.list ?? [];
    const wanted = this.checkoutPick.get(item.agent.address);
    return list.find((c) => c.root === wanted) ?? list[0] ?? null;
  }

  pickCheckout(item, root, cx) {
    this.checkoutPick.set(item.agent.address, root);
    this.file = null;
    this.patch = null;
    this.commit = null;
    this.load(cx);
  }

  load(cx) {
    const item = this.current();
    if (!item?.cwd) { this.view = null; cx.notify(); return; }
    const mode = this.mode;
    const token = Symbol("load");
    this.token = token;
    this.loading = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.findCheckouts(item);
        const checkout = this.checkoutOf(item);
        if (!checkout) throw new Error("This agent isn't working in a git repository.");
        const { root, on } = checkout;
        let view;
        if (mode === "uncommitted") {
          const snap = await snapshot(root, on);
          if (!snap) throw new Error("Couldn't read the working tree.");
          const from = snap.head ?? EMPTY_TREE;
          view = { root, on, from, to: snap.tree, files: await numstat(root, on, from, snap.tree) };
        } else if (mode === "turns") {
          const turns = this.turnsFor(item.agent.address);
          const turn = turns.find((t) => t.id === this.turnId) ?? turns[0] ?? null;
          this.turnId = turn?.id ?? null;
          const gitFiles = turn?.from ? await numstat(turn.root, turn.on, turn.from.tree, turn.to.tree) : [];
          const outsideFiles = (turn?.outside ?? []).map((f) => ({ ...f, outside: true }));
          view = turn
            ? { root: turn.root, on: turn.on, from: turn.from?.tree, to: turn.to?.tree, files: [...gitFiles, ...outsideFiles], turn }
            : { root, on, files: [], turns: [] };
        } else {
          view = await this.committed(root, on);
        }
        if (this.token !== token) return;
        this.view = view;
        if (!view.files.some((f) => f.path === this.file)) this.file = view.files[0]?.path ?? null;
        this.patch = null;
        if (this.file) await this.loadPatch(cx, token);
      } catch (e) {
        if (this.token === token) this.error = String(e?.message ?? e);
      }
      if (this.token === token) this.loading = false;
      cx.notify();
    });
  }

  async committed(root, on) {
    const upstream = await git(root, on, ["rev-parse", "--abbrev-ref", "origin/HEAD"]);
    const base = upstream.code === 0 ? upstream.stdout.trim() : "origin/main";
    const fork = await git(root, on, ["merge-base", "HEAD", base]);
    if (fork.code !== 0) throw new Error(`Couldn't find where this branch left ${base}.`);
    const since = fork.stdout.trim();
    const log = await git(root, on, ["log", "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ct", `${since}..HEAD`]);
    const commits = log.stdout.split("\n").filter(Boolean).map((line) => {
      const [sha, short, subject, author, ct] = line.split("\x1f");
      return { sha, short, subject, author, at: Number(ct) * 1000 };
    });
    const chosen = commits.find((c) => c.sha === this.commit) ?? null;
    this.commit = chosen?.sha ?? null;
    const from = chosen ? `${chosen.sha}^` : since;
    const to = chosen ? chosen.sha : "HEAD";
    return { root, on, from, to, base, commits, files: commits.length ? await numstat(root, on, from, to) : [] };
  }

  outsideCount(item) {
    return new Set(this.turnsFor(item.agent.address).flatMap((turn) => (turn.outside ?? []).map((f) => f.path))).size;
  }

  turnsFor(address) {
    return this.turns.filter((t) => t.agent === address).sort((a, b) => b.ended - a.ended);
  }

  async loadPatch(cx, token) {
    const view = this.view;
    const file = view?.files.find((f) => f.path === this.file);
    if (!file) return;
    if (file.binary) { this.patch = { binary: true }; return; }
    if (file.outside) {
      const detail = JSON.parse(await readFile(detailPath(view.turn.id), "utf8").catch(() => "{}"));
      const hunks = detail.outside?.find((f) => f.path === file.path)?.hunks ?? [];
      const lines = [];
      for (const hunk of hunks) {
        lines.push({ kind: "hunk", text: `@@ -${hunk.oldStart} +${hunk.newStart} @@  edited at ${clock(hunk.at)}` });
        let oldNo = hunk.oldStart, newNo = hunk.newStart;
        for (const raw of hunk.lines) {
          if (raw.startsWith("+")) lines.push({ kind: "add", newNo: newNo++, text: raw.slice(1) });
          else if (raw.startsWith("-")) lines.push({ kind: "del", oldNo: oldNo++, text: raw.slice(1) });
          else lines.push({ kind: "same", oldNo: oldNo++, newNo: newNo++, text: raw.slice(1) });
        }
      }
      if (token && this.token !== token) return;
      this.patch = { lines, outside: true };
      return;
    }
    const paths = file.from ? [file.from, file.path] : [file.path];
    const r = await git(view.root, view.on, ["diff", "--no-color", "--no-ext-diff", "-M", "-U3", view.from, view.to, "--", ...paths]);
    if (token && this.token !== token) return;
    this.patch = { lines: parsePatch(r.stdout) };
  }

  selectFile(path, cx) {
    this.file = path;
    this.patch = null;
    const token = Symbol("patch");
    this.token = token;
    cx.notify();
    cx.spawn(async (cx) => {
      await this.loadPatch(cx, token).catch((e) => { this.error = String(e?.message ?? e); });
      cx.notify();
    });
  }

  agentRow(item, selected, t) {
    const { agent } = item;
    const turns = this.turnsFor(agent.address).length;
    const outside = new Set(this.turnsFor(agent.address).flatMap((turn) => (turn.outside ?? []).map((f) => f.path))).size;
    const name = agent.tab_name && !/^\d+$/.test(agent.tab_name) ? agent.tab_name : agent.space_name;
    const checkouts = this.checkouts.get(agent.address)?.list ?? [];
    const picked = this.checkoutOf(item);
    const branch = picked?.branch || item.branch;
    const elsewhere = Boolean(picked) && !picked.own;
    return v_flex().id(`agent-${agent.address}`).px(10).py(7).gap(2).rounded(7).cursor_pointer()
      .when(selected, (el) => el.bg(t.selected))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => this.pick(agent.address, cx))
      .child(h_flex().gap(7).items_center()
        .child(div().size(7).flex_none().rounded(4).bg(t[agent.status] ?? t.idle))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_weight(600).text_color(t.foreground).child(name)))
      .child(h_flex().gap(6).items_center().text_size(10.5).text_color(t.dim)
        .when(Boolean(branch), (el) => el.child(div().id(`branch-${agent.address}`).flex_1().min_w(0).truncate()
          .when(elsewhere, (b) => b.text_color(t.muted))
          .tooltip(picked ? `${elsewhere ? "Editing in" : "In"} ${tilde(picked.root)}${checkouts.length > 1 ? `, one of ${checkouts.length} checkouts it edited` : ""}` : branch)
          .child(branch)))
        .when(checkouts.length > 1, (el) => el.child(div().flex_none().child(`+${checkouts.length - 1}`)))
        .when(turns > 0, (el) => el.child(div().flex_none().child(`${turns} turn${turns === 1 ? "" : "s"}`)))
        .when(outside > 0, (el) => el.child(div().id(`outside-${agent.address}`).flex_none().px(4).rounded(4).bg(`${AMBER}26`).text_color(AMBER).font_weight(700)
          .tooltip(`Changed ${outside} file${outside === 1 ? "" : "s"} outside its space`).child(`${outside} outside`))));
  }

  modeTabs(t) {
    return h_flex().p(3).gap(3).items_center().rounded(9).bg(t.chrome).border_1().border_color(t.border)
      .children(MODES.map((m) => {
        const on = this.mode === m.key;
        return div().id(`mode-${m.key}`).h(26).px(12).flex().items_center().rounded(7).cursor_pointer().text_size(12)
          .font_weight(on ? 700 : 500).bg(on ? t.accent : "#00000000").text_color(on ? t.accent_foreground : t.muted)
          .when(!on, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
          .on_click((_e, cx) => this.setMode(m.key, cx))
          .child(m.label);
      }));
  }

  turnList(item, t) {
    const turns = this.turnsFor(item.agent.address);
    if (!turns.length) {
      return div().text_size(12).text_color(t.dim)
        .child("No turns yet. Each time this agent works and then goes idle, its changes show up here.");
    }
    return v_flex().flex_none().gap(4).h(Math.min(220, turns.length * 36)).id("turn-list").overflow_y_scrollbar()
      .children(turns.map((turn, i) => {
        const on = turn.id === this.turnId;
        return h_flex().id(`turn-${turn.id}`).flex_none().px(10).py(6).gap(10).items_center().rounded(7).cursor_pointer()
          .bg(on ? t.selected : t.chrome).border_1().border_color(on ? t.accent : t.border)
          .hover((s) => s.border_color(t.accent))
          .on_click((_e, cx) => { this.turnId = turn.id; this.load(cx); })
          .child(div().flex_none().w(52).text_size(11).font_weight(800).text_color(on ? t.accent : t.muted).child(`Turn ${turns.length - i}`))
          .child(div().flex_none().text_size(11.5).text_color(t.foreground)
            .child(`${day(turn.started)}${clock(turn.started)} to ${clock(turn.ended)}`))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(duration(turn.ended - turn.started)))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(turn.title))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(`${turn.files} file${turn.files === 1 ? "" : "s"}`))
          .when(Boolean(turn.outside?.length), (el) => el.child(div().flex_none().px(5).rounded(4).bg(`${AMBER}26`).text_size(10.5).font_weight(700)
            .text_color(AMBER).child(`+${turn.outside.length} outside`)))
          .child(div().flex_none().text_size(11).text_color(GREEN).child(`+${turn.add + (turn.outside ?? []).reduce((n, f) => n + f.add, 0)}`))
          .child(div().flex_none().text_size(11).text_color(RED).child(`-${turn.del + (turn.outside ?? []).reduce((n, f) => n + f.del, 0)}`))
          .when(turn.partial, (el) => el.child(div().flex_none().text_size(10).text_color(t.dim).tooltip("Herdr started while this turn was running, so it starts from then").child("partial")));
      }));
  }

  commitList(t) {
    const view = this.view;
    if (!view?.commits) return null;
    if (!view.commits.length) return div().text_size(12).text_color(t.dim).child(`No commits on this branch since ${view.base}.`);
    const row = (id, on, children, onClick) => h_flex().id(id).flex_none().px(10).py(5).gap(10).items_center().rounded(7).cursor_pointer()
      .bg(on ? t.selected : t.chrome).border_1().border_color(on ? t.accent : t.border)
      .hover((s) => s.border_color(t.accent))
      .on_click((_e, cx) => onClick(cx))
      .children(children);
    return v_flex().flex_none().gap(4).h(Math.min(220, (view.commits.length + 1) * 34)).id("commit-list").overflow_y_scrollbar()
      .child(row("commit-all", !this.commit, [
        div().text_size(11.5).font_weight(700).text_color(t.foreground).child(`Whole branch since ${view.base}`),
        div().text_size(11).text_color(t.dim).child(`${view.commits.length} commit${view.commits.length === 1 ? "" : "s"}`),
      ], (cx) => { this.commit = null; this.load(cx); }))
      .children(view.commits.map((c) => row(`commit-${c.sha}`, this.commit === c.sha, [
        div().flex_none().text_size(11).font_weight(700).text_color(t.accent).child(c.short),
        div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(c.subject),
        div().flex_none().text_size(11).text_color(t.dim).child(`${c.author}, ${day(c.at)}${clock(c.at)}`),
      ], (cx) => { this.commit = c.sha; this.load(cx); })));
  }

  fileList(t) {
    const files = this.view?.files ?? [];
    if (!files.length) return null;
    const row = (f) => {
      const on = f.path === this.file;
      const name = f.path.split("/").pop();
      const dir = f.outside ? tilde(f.path.slice(0, f.path.length - name.length)) : f.path.slice(0, f.path.length - name.length);
      return v_flex().id(`file-${f.path}`).flex_none().px(8).py(5).rounded(6).cursor_pointer()
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => this.selectFile(f.path, cx))
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(12).font_weight(on ? 700 : 500).text_color(t.foreground).child(name))
          .child(div().flex_none().text_size(10.5).text_color(GREEN).child(f.binary ? "bin" : `+${f.add}`))
          .when(!f.binary, (el) => el.child(div().flex_none().text_size(10.5).text_color(RED).child(`-${f.del}`))))
        .when(Boolean(dir) || Boolean(f.from), (el) => el.child(div().truncate().text_size(10.5).text_color(f.outside ? AMBER : t.dim)
          .child(f.from ? `renamed from ${f.from}` : dir)));
    };
    const mine = files.filter((f) => !f.outside);
    const outside = files.filter((f) => f.outside);
    return v_flex().w(280).flex_none().min_h(0).id("change-files").overflow_y_scrollbar().gap(2).pr(6)
      .children(mine.map(row))
      .when(outside.length > 0, (el) => el
        .child(h_flex().flex_none().mt(mine.length ? 10 : 0).mb(2).px(8).gap(6).items_center()
          .child(div().size(7).rounded(4).bg(AMBER))
          .child(div().text_size(10.5).font_weight(800).text_color(AMBER).child("OUTSIDE THIS SPACE"))
          .child(div().text_size(10.5).text_color(t.dim).child(String(outside.length))))
        .children(outside.map(row)));
  }

  patchView(t) {
    if (!this.file) return null;
    const font = settings().font_family ?? "JetBrains Mono";
    const size = Math.max(11, Math.min(14, Number(settings().font_size) || 12.5) - 0.5);
    const selected = this.view?.files.find((f) => f.path === this.file);
    const head = h_flex().flex_none().px(10).py(6).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(12).font_weight(700).text_color(t.foreground).child(selected?.outside ? tilde(this.file) : this.file))
      .when(Boolean(selected?.outside), (el) => el.child(div().flex_none().px(6).rounded(4).bg(`${AMBER}26`).text_size(10.5).font_weight(700).text_color(AMBER)
        .tooltip("This agent changed a file outside its space's worktree. These are its exact edits from its Claude Code session.")
        .child(`Outside this space, ${selected.edits} edit${selected.edits === 1 ? "" : "s"}${selected.created ? ", created" : ""}`)));
    if (!this.patch) return v_flex().flex_1().min_w(0).child(head).child(div().p(10).text_size(12).text_color(t.dim).child("Loading diff..."));
    if (this.patch.binary) return v_flex().flex_1().min_w(0).child(head).child(div().p(10).text_size(12).text_color(t.dim).child("Binary file changed."));
    const lines = this.patch.lines;
    const shown = lines.slice(0, MAX_LINES);
    const num = (n) => div().w(42).flex_none().text_right().pr(8).text_color(t.dim).child(n === undefined ? "" : String(n));
    return v_flex().flex_1().min_w(0).h_full().min_h(0).rounded(8).border_1().border_color(t.border).bg(t.background)
      .child(head)
      .child(v_flex().id("change-patch").flex_1().min_h(0).overflow_y_scrollbar().py(4).font_family(font).text_size(size)
        .children(shown.map((line) => {
          if (line.kind === "hunk") {
            return div().flex_none().px(10).py(2).mt(4).bg(`${t.accent}14`).text_color(t.muted).truncate().child(line.text);
          }
          if (line.kind === "note") return div().flex_none().px(10).text_color(t.dim).child(line.text);
          const bg = line.kind === "add" ? `${GREEN}24` : line.kind === "del" ? `${RED}24` : null;
          const fg = line.kind === "add" ? GREEN : line.kind === "del" ? RED : t.dim;
          return h_flex().flex_none().items_start().when(Boolean(bg), (el) => el.bg(bg))
            .child(num(line.oldNo))
            .child(num(line.newNo))
            .child(div().w(14).flex_none().text_color(fg).child(line.kind === "add" ? "+" : line.kind === "del" ? "-" : ""))
            .child(div().flex_1().min_w(0).pr(10).whitespace_normal().text_color(t.foreground).child(line.text.replace(/\t/g, "  ") || " "));
        }))
        .when(lines.length > MAX_LINES, (el) => el.child(div().px(10).py(6).text_size(12).text_color(t.dim)
          .child(`${lines.length - MAX_LINES} more lines not shown.`))));
  }

  checkoutBar(item, t) {
    const list = this.checkouts.get(item.agent.address)?.list ?? [];
    if (list.length < 2) return null;
    const chosen = this.checkoutOf(item);
    return h_flex().flex_none().gap(6).items_center().flex_wrap()
      .child(div().text_size(10.5).font_weight(800).text_color(t.dim).child("CHECKOUT"))
      .children(list.map((c) => {
        const on = c.root === chosen?.root;
        return h_flex().id(`checkout-${c.root}`).h(24).px(9).gap(6).items_center().rounded(6).cursor_pointer()
          .bg(on ? t.selected : t.chrome).border_1().border_color(on ? t.accent : t.border)
          .hover((s) => s.border_color(t.accent))
          .tooltip(`${tilde(c.root)}${c.own ? ", where this agent runs" : ""}${c.at ? `, last edited ${day(c.at)}${clock(c.at)}` : ""}`)
          .on_click((_e, cx) => this.pickCheckout(item, c.root, cx))
          .child(div().text_size(11.5).font_weight(on ? 700 : 500).text_color(t.foreground).child(c.root.split("/").pop()))
          .when(Boolean(c.branch), (el) => el.child(div().max_w(220).truncate().text_size(10.5).text_color(t.dim).child(c.branch)));
      }));
  }

  main(item, t) {
    if (!item) return div().p(20).text_size(12.5).text_color(t.dim).child("No agents running. Start one and its changes show up here.");
    const name = item.agent.tab_name && !/^\d+$/.test(item.agent.tab_name) ? item.agent.tab_name : item.agent.space_name;
    const files = this.view?.files ?? [];
    const add = files.reduce((n, f) => n + f.add, 0);
    const del = files.reduce((n, f) => n + f.del, 0);
    const empty = this.mode === "uncommitted" ? "Nothing uncommitted in this checkout. Committed shows its branch's commits."
      : this.mode === "turns" ? null : this.view?.commits?.length ? "No file changes." : null;
    return v_flex().flex_1().min_w(0).h_full().min_h(0).p(16).gap(12)
      .child(h_flex().flex_none().gap(12).items_center()
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(15).font_weight(700).text_color(t.foreground).child(name))
          .child(div().truncate().text_size(11).text_color(t.dim).child(this.mode === "turns" || !this.checkoutOf(item)
            ? [item.branch, item.cwd].filter(Boolean).join("  ")
            : [this.checkoutOf(item).branch, tilde(this.checkoutOf(item).root)].filter(Boolean).join("  "))))
        .child(this.modeTabs(t))
        .child(div().id("changes-refresh").px(8).py(3).rounded(5).cursor_pointer().bg(t.raised).text_size(12).text_color(t.foreground)
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.load(cx)).child(this.loading ? "Loading" : "Refresh")))
      .when(this.mode !== "turns" && (this.checkouts.get(item.agent.address)?.list.length ?? 0) > 1, (el) => el.child(this.checkoutBar(item, t)))
      .when(this.mode !== "turns" && this.outsideCount(item) > 0, (el) => el.child(h_flex().id("outside-note").flex_none().px(10).py(6).gap(8).items_center().rounded(7)
        .bg(`${AMBER}1f`).border_1().border_color(`${AMBER}66`).cursor_pointer()
        .on_click((_e, cx) => this.setMode("turns", cx))
        .child(div().size(7).flex_none().rounded(4).bg(AMBER))
        .child(div().flex_1().text_size(12).text_color(t.foreground)
          .child(`This agent also changed ${this.outsideCount(item)} file${this.outsideCount(item) === 1 ? "" : "s"} outside this space. Open Turns to see them.`))))
      .when(this.mode === "turns", (el) => el.child(this.turnList(item, t)))
      .when(this.mode === "committed" && Boolean(this.view?.commits), (el) => el.child(this.commitList(t)))
      .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.error)))
      .when(files.length > 0, (el) => el.child(h_flex().flex_none().gap(8).items_center().text_size(11.5).text_color(t.muted)
        .child(div().child(`${files.length} file${files.length === 1 ? "" : "s"} changed`))
        .child(div().text_color(GREEN).child(`+${add}`))
        .child(div().text_color(RED).child(`-${del}`))))
      .when(!this.error && !this.loading && !files.length && Boolean(empty) && Boolean(this.view), (el) => el.child(div().text_size(12.5).text_color(t.dim).child(empty)))
      .when(files.length > 0, (el) => el.child(h_flex().flex_1().min_h(0).gap(10).items_stretch()
        .child(this.fileList(t))
        .when(Boolean(this.file), (el) => el.child(this.patchView(t)))));
  }

  render() {
    if (watching()) return div();
    const t = theme();
    const list = this.listed();
    const item = this.current();
    return h_flex().id("agent-changes").size_full().min_h(0).bg(t.background).text_size(13)
      .child(v_flex().w(240).flex_none().h_full().min_h(0).bg(t.chrome).border_r(1).border_color(t.border)
        .child(h_flex().h(44).flex_none().px(14).gap(8).items_center()
          .child(div().text_size(14).font_weight(700).text_color(t.foreground).child("Diffs"))
          .child(div().text_size(11.5).text_color(t.dim).child(`${list.length} agent${list.length === 1 ? "" : "s"}`)))
        .child(v_flex().id("agent-list").flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(10).gap(2)
          .children(list.map((x) => this.agentRow(x, x.agent.address === item?.agent.address, t)))))
      .child(this.main(item, t));
  }
}
