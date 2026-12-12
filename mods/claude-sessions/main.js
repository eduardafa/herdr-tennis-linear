import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { agents, terminals, spaces, panes, theme, exec, hc, home, appHome, run, notify, props, closeOverlay, readTextFile, writeTextFile, checking } from "herdr";

const RECORD_FILE = "claude-sessions.json";
const WATCH_MS = 20000;
const LIST_LIMIT = 200;
const MOD = "claude-sessions";
const FIELD = "\x1f";
const LIST_SCRIPT = `
for f in $(ls -t "$HOME"/.claude/projects/*/*.jsonl 2>/dev/null | head -n ${LIST_LIMIT}); do
  id=$(basename "$f" .jsonl)
  at=$(stat -f %m "$f" 2>/dev/null || stat -c %Y "$f")
  head=$(head -c 60000 "$f")
  tail=$(tail -c 400000 "$f")
  cwd=$(printf '%s' "$head" | grep -m1 -o '"cwd":"[^"]*"')
  [ -n "$cwd" ] || cwd=$(printf '%s' "$tail" | grep -m1 -o '"cwd":"[^"]*"')
  branch=$(printf '%s' "$tail" | grep -o '"gitBranch":"[^"]*"' | tail -n 1)
  title=$(printf '%s' "$tail" | grep -o '"customTitle":"[^"]*"' | tail -n 1)
  [ -n "$title" ] || title=$(printf '%s' "$tail" | grep -o '"aiTitle":"[^"]*"' | tail -n 1)
  prompt=$(printf '%s' "$tail" | grep -E -o '"lastPrompt":"([^"\\\\]|\\\\.)*"' | tail -n 1)
  printf '%s\\037%s\\037%s\\037%s\\037%s\\037%s\\n' "$id" "$at" "$cwd" "$branch" "$title" "$prompt"
done`;
const LIVE_SCRIPT = `
for p in "$HOME"/.claude/sessions/*.json; do
  [ -f "$p" ] || continue
  pid=$(basename "$p" .json)
  kill -0 "$pid" 2>/dev/null || continue
  printf '%s %s\\n' "$pid" "$(grep -o '"sessionId":"[^"]*"' "$p" | head -n 1 | cut -d '"' -f 4)"
done`;

const recordPath = () => `${appHome()}/${RECORD_FILE}`;
const watching = () => props()?.role === "watch";
const tilde = (path) => (path && path.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path ?? "");
const value = (pair) => {
  if (!pair) return "";
  try { return Object.values(JSON.parse(`{${pair}}`))[0] ?? ""; } catch (_e) { return ""; }
};
const oneLine = (text) => (text ?? "").replace(/\s+/g, " ").trim();

function ago(ms) {
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function readRecord(text) {
  try {
    const terminals = JSON.parse(text ?? "{}").terminals;
    return terminals && typeof terminals === "object" ? terminals : {};
  } catch (_e) {
    return {};
  }
}

async function liveSessions() {
  const r = await exec("sh", ["-c", LIVE_SCRIPT], { timeout: 15000 });
  const live = new Map();
  for (const line of r.stdout.split("\n")) {
    const [pid, id] = line.trim().split(" ");
    if (pid && id) live.set(id, Number(pid));
  }
  return live;
}

async function foreground(address) {
  const r = await hc(["get", address, "--json"]).catch(() => null);
  if (r?.code !== 0) return null;
  try { return JSON.parse(r.stdout).foreground ?? null; } catch (_e) { return null; }
}

async function sessionOfPid(pid) {
  const text = await readTextFile(`${home()}/.claude/sessions/${pid}.json`).catch(() => null);
  try { return JSON.parse(text ?? "null"); } catch (_e) { return null; }
}

function resumeCommand(id) {
  return ["claude", "--resume", id];
}

export default class ClaudeSessions extends View {
  init(_props, cx) {
    if (watching()) {
      if (checking()) return;
      this.pids = new Map();
      this.startup = true;
      this.watch(cx);
      cx.timer.every(WATCH_MS, (cx) => this.watch(cx));
      return;
    }
    this.sessions = null;
    this.live = new Map();
    this.restorable = [];
    this.error = null;
    this.selected = 0;
    this.search = InputState.new({ placeholder: "Search by title, folder, branch or prompt" });
    this.search.on("change", (_e, cx) => { this.selected = 0; cx.notify(); });
    this.search.on("submit", (e, cx) => { const s = this.filtered()[this.selected]; if (s) this.open(s, cx, Boolean(e?.shift)); });
    this.handle = cx.focus_handle();
    if (checking()) { this.sessions = []; return; }
    this.search.focus();
    this.load(cx);
  }

  async readRecordFile() {
    const text = await readTextFile(recordPath()).catch(() => null);
    return { text, terminals: readRecord(text) };
  }

  async saveRecord(mutate) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { text, terminals } = await this.readRecordFile();
      const next = mutate({ ...terminals });
      if (JSON.stringify(next) === JSON.stringify(terminals)) return;
      try {
        await writeTextFile(recordPath(), JSON.stringify({ terminals: next }, null, 1) + "\n", text);
        return;
      } catch (_e) {
        continue;
      }
    }
  }

  watch(cx) {
    cx.spawn(async () => {
      const claude = agents().filter((a) => a.program?.key === "claude" || a.app === "claude-code" || /claude/i.test(a.program?.name ?? ""));
      const seen = {};
      for (const agent of claude) {
        const fg = await foreground(agent.address);
        if (!fg?.pid) continue;
        const session = await sessionOfPid(fg.pid);
        if (!session?.sessionId) continue;
        seen[agent.address] = {
          sessionId: session.sessionId,
          cwd: session.cwd ?? fg.cwd ?? null,
          where: `${agent.space_name}${agent.tab_name ? ` / ${agent.tab_name}` : ""}`,
          space: agent.space,
          tab: agent.tab,
          at: Date.now(),
        };
      }
      const present = new Set(terminals().map((t) => t.address));
      const shells = new Set(panes().filter((p) => p.terminal && !p.status).map((p) => p.terminal));
      const startup = this.startup;
      this.startup = false;
      let restorable = [];
      await this.saveRecord((record) => {
        for (const [address, entry] of Object.entries(seen)) record[address] = entry;
        for (const address of Object.keys(record)) {
          if (seen[address]) continue;
          if (!present.has(address)) { delete record[address]; continue; }
          if (!startup && shells.has(address) && !record[address].lost) delete record[address];
          else if (startup && shells.has(address)) record[address] = { ...record[address], lost: true };
        }
        restorable = Object.entries(record).filter(([, entry]) => entry.lost);
        return record;
      });
      if (startup && restorable.length) {
        notify({
          title: `${restorable.length} Claude session${restorable.length === 1 ? " was" : "s were"} running before Herdr restarted`,
          body: "Click to see them and resume them where they were.",
          level: "info",
          action: { name: "mod.open", args: { name: MOD } },
        });
      }
    });
  }

  load(cx) {
    cx.spawn(async (cx) => {
      try {
        const [live, record] = await Promise.all([liveSessions(), this.readRecordFile()]);
        this.live = live;
        const present = new Set(terminals().map((t) => t.address));
        this.restorable = Object.entries(record.terminals)
          .filter(([address, entry]) => entry.lost && present.has(address) && !live.has(entry.sessionId))
          .map(([address, entry]) => ({ address, ...entry }));
        cx.notify();
        const list = await exec("sh", ["-c", LIST_SCRIPT], { timeout: 60000 });
        this.sessions = list.stdout.split("\n").filter(Boolean).map((line) => {
          const [id, at, cwd, branch, title, prompt] = line.split(FIELD);
          return {
            id,
            at: Number(at) * 1000,
            cwd: value(cwd),
            branch: value(branch),
            title: oneLine(value(title)),
            prompt: oneLine(value(prompt)),
          };
        }).filter((s) => s.cwd);
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.sessions = this.sessions ?? [];
      }
      cx.notify();
    });
  }

  filtered() {
    const query = this.search?.value().trim().toLowerCase() ?? "";
    const all = this.sessions ?? [];
    if (!query) return all;
    return all.filter((s) => query.split(/\s+/).every((word) =>
      [s.title, s.prompt, s.cwd, s.branch, s.id].join(" ").toLowerCase().includes(word)));
  }

  spaceFor(cwd) {
    const all = spaces();
    const byPane = panes().find((p) => p.cwd === cwd && p.tab);
    if (byPane) {
      const space = all.find((s) => s.tabs?.some((t) => t.id === byPane.tab));
      if (space) return space;
    }
    return all.find((s) => s.folder === cwd && !s.machine) ?? null;
  }

  open(session, cx, asTab = false) {
    if (this.live.has(session.id)) { this.goTo(session, cx); return; }
    const name = (session.title || session.prompt || "Claude").slice(0, 40);
    const space = asTab ? this.spaceFor(session.cwd) : null;
    if (space) run("tab.new", { space: space.id, name, folder: session.cwd, argv: resumeCommand(session.id) });
    else run("space.new", { name, folder: session.cwd, tab: name, argv: resumeCommand(session.id) });
    closeOverlay(props().overlay);
  }

  goTo(session, cx) {
    cx.spawn(async () => {
      const pid = this.live.get(session.id);
      for (const agent of agents()) {
        const fg = await foreground(agent.address);
        if (fg?.pid === pid) {
          run("agent.focus", { terminal: agent.address });
          closeOverlay(props().overlay);
          return;
        }
      }
      notify({ title: "That session is running outside Herdr", body: tilde(session.cwd), level: "info", timeout: 4000 });
    });
  }

  resumeHere(entry) {
    return hc(["send", entry.address, resumeCommand(entry.sessionId).join(" ")]).catch(() => null);
  }

  resumeAll(cx) {
    const list = this.restorable;
    cx.spawn(async () => {
      for (const entry of list) await this.resumeHere(entry);
      await this.saveRecord((record) => {
        for (const entry of list) if (record[entry.address]) record[entry.address] = { ...record[entry.address], lost: false };
        return record;
      });
      notify({ title: `Resuming ${list.length} Claude session${list.length === 1 ? "" : "s"}`, level: "success", timeout: 4000 });
      closeOverlay(props().overlay);
    });
  }

  resumeOne(entry, cx) {
    cx.spawn(async (cx) => {
      await this.resumeHere(entry);
      await this.saveRecord((record) => {
        if (record[entry.address]) record[entry.address] = { ...record[entry.address], lost: false };
        return record;
      });
      this.restorable = this.restorable.filter((x) => x.address !== entry.address);
      run("pane.focus", { terminal: entry.address });
      cx.notify();
    });
  }

  button(id, text, primary, t, onClick) {
    return div().id(id).flex_none().px(10).py(4).rounded(6).cursor_pointer().text_size(12).font_weight(700)
      .bg(primary ? t.accent : t.raised).text_color(primary ? t.accent_foreground : t.foreground)
      .hover((s) => s.opacity(0.88))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(text);
  }

  restoreBox(t) {
    const titleOf = (entry) => this.sessions?.find((s) => s.id === entry.sessionId);
    return v_flex().flex_none().mx(16).mt(12).p(12).gap(6).rounded(10).bg(`${t.accent}14`).border_1().border_color(`${t.accent}66`)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().text_size(12.5).font_weight(700).text_color(t.foreground)
          .child(`Before the restart, ${this.restorable.length} tab${this.restorable.length === 1 ? " was" : "s were"} running Claude`))
        .child(this.button("resume-all", "Resume all", true, t, (cx) => this.resumeAll(cx))))
      .children(this.restorable.map((entry) => {
        const session = titleOf(entry);
        return h_flex().id(`lost-${entry.address}`).gap(10).items_center().px(8).py(5).rounded(6).hover((s) => s.bg(t.hover))
          .child(div().w(180).flex_none().truncate().text_size(12).font_weight(600).text_color(t.foreground).child(entry.where))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(session?.title || session?.prompt || entry.sessionId))
          .child(this.button(`resume-here-${entry.address}`, "Resume here", false, t, (cx) => this.resumeOne(entry, cx)));
      }));
  }

  row(session, index, t) {
    const on = index === this.selected;
    const live = this.live.has(session.id);
    const tabSpace = on || this.hovered === session.id ? this.spaceFor(session.cwd) : null;
    return h_flex().id(`session-${session.id}`)
      .on_hover((hovered, cx) => {
        if (hovered) this.hovered = session.id;
        else if (this.hovered === session.id) this.hovered = null;
        cx.notify();
      }).flex_none().mx(10).px(10).py(8).gap(12).items_center().rounded(8).cursor_pointer()
      .bg(on ? t.selected : "#00000000")
      .hover((s) => s.bg(on ? t.selected : t.hover))
      .on_click((_e, cx) => { this.selected = index; this.open(session, cx); })
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().truncate().text_size(13).font_weight(600).text_color(t.foreground).child(session.title || session.prompt || "Untitled session"))
        .when(Boolean(session.title && session.prompt), (el) => el.child(div().truncate().text_size(11.5).text_color(t.muted).child(`Last prompt: ${session.prompt}`)))
        .child(h_flex().gap(8).items_center().text_size(11).text_color(t.dim)
          .child(div().flex_none().child(tilde(session.cwd)))
          .when(Boolean(session.branch), (el) => el.child(h_flex().flex_none().gap(3).items_center()
            .child(svg("mods/workspace-chrome/git-branch.svg").size(10)).child(session.branch)))))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(ago(session.at)))
      .when(!live && Boolean(tabSpace), (el) => el.child(div().id(`as-tab-${session.id}`).flex_none().px(8).py(3).rounded(6)
        .text_size(11.5).font_weight(600).text_color(t.muted).border_1().border_color(t.border)
        .hover((s) => s.text_color(t.foreground).bg(t.hover))
        .tooltip(`Open it as a tab in ${tabSpace?.name ?? "that space"} (Shift+Enter)`)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.selected = index; this.open(session, cx, true); })
        .child("As a tab")))
      .child(live
        ? div().flex_none().w(78).text_center().px(8).py(3).rounded(6).text_size(11.5).font_weight(700).bg(`${t.working}26`).text_color(t.working).child("Running")
        : div().flex_none().w(78).text_center().px(8).py(3).rounded(6).text_size(11.5).font_weight(700).bg(on ? t.accent : t.raised)
          .text_color(on ? t.accent_foreground : t.foreground).child("Resume"));
  }

  render() {
    if (watching()) return div();
    const t = theme();
    const list = this.filtered();
    const shown = list.slice(0, LIST_LIMIT);
    return v_flex().id("claude-sessions").size_full().min_h(0).bg(t.popover ?? t.background).text_size(13).track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "down") { this.selected = Math.min(shown.length - 1, this.selected + 1); cx.notify(); cx.stop_propagation(); }
        if (e.key === "up") { this.selected = Math.max(0, this.selected - 1); cx.notify(); cx.stop_propagation(); }
        if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); }
      })
      .child(h_flex().flex_none().px(16).pt(14).gap(10).items_center()
        .child(div().text_size(15).font_weight(700).text_color(t.foreground).child("Resume a Claude session"))
        .child(div().text_size(11.5).text_color(t.dim).child(this.sessions ? `${this.sessions.length} sessions` : "Loading..."))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child("Enter resumes in its own space, Shift+Enter as a tab, Esc closes")))
      .when(this.restorable.length > 0, (el) => el.child(this.restoreBox(t)))
      .child(div().id("sessions-search").flex_none().mx(16).mt(12).h(34).px(10).flex().items_center().rounded(7)
        .bg(t.background).border_1().border_color(t.input).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Input.new(this.search).h_full().w_full().text_size(13).text_color(t.foreground)))
      .when(Boolean(this.error), (el) => el.child(div().mx(16).mt(8).text_size(12).text_color(t.blocked).child(this.error)))
      .child(v_flex().id("sessions-list").flex_1().min_h(0).mt(8).pb(10).overflow_y_scrollbar().gap(1)
        .when(this.sessions === null, (el) => el.child(div().px(20).py(10).text_size(12.5).text_color(t.dim).child("Reading your Claude sessions...")))
        .when(this.sessions !== null && !shown.length, (el) => el.child(div().px(20).py(10).text_size(12.5).text_color(t.dim).child("No sessions match.")))
        .children(shown.map((s, i) => this.row(s, i, t))));
  }
}
