import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, CalendarState, TextareaState, Textarea } from "gpui-base";
import { theme, settings, appHome, readTextFile, writeTextFile, checking, props, layout, run, panes, spaces, focused, exec, notify, setBadge, setShared, shared, nextCommand, openOverlay, closeOverlay } from "herdr";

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

const TAB_BAR_PAD = 12;
const DRAG_START = 5;
const CARD_MIN_W = 180;
const CARD_MAX_W = 560;
const CARD_MIN_H = 96;
const CARD_MAX_H = 640;
const DETAIL_LINES = 8;
const BULLET = /^\s*(?:[-\u2022](?=\s|[A-Za-z])|\*(?=\s))\s*/;
const INLINE = /\*\*(?=\S)(.+?)(?<=\S)\*\*(?!\*)|~~(?=\S)(.+?)(?<=\S)~~|(?<![\w*])([*_])(?=[^\s*_])(.+?)(?<=[^\s*_])\3(?![\w*])|`([^`]+)`/g;
const inlineRuns = (text, style = {}) => {
  const runs = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) runs.push({ ...style, text: text.slice(at, m.index) });
    if (m[1] != null) runs.push(...inlineRuns(m[1], { ...style, bold: true }));
    else if (m[2] != null) runs.push(...inlineRuns(m[2], { ...style, strike: true }));
    else if (m[4] != null) runs.push(...inlineRuns(m[4], { ...style, italic: true }));
    else runs.push({ ...style, code: true, text: m[5] });
    at = m.index + m[0].length;
  }
  if (at < text.length) runs.push({ ...style, text: text.slice(at) });
  return runs;
};
const STYLED_FONT = ".AppleSystemUIFont";
const FORMATS = [
  { key: "bold", mark: "**", keys: "cmd-shift-b", tip: "Bold (Cmd+Shift+B)" },
  { key: "italic", mark: "_", keys: "cmd-i", tip: "Italic (Cmd+I)" },
  { key: "strike", mark: "~~", keys: "cmd-shift-x", tip: "Strikethrough (Cmd+Shift+X)" },
  { key: "code", mark: "`", keys: "cmd-e", tip: "Code (Cmd+E)" },
];
const plain = (text) => inlineRuns(text ?? "").map((run) => run.text).join("");
const LONG_WORD = /\S{18,}/;
const formatted = (text) => inlineRuns(text).some((run) => run.bold || run.italic || run.strike || run.code);
const wrapPieces = (text) => [...text.matchAll(/\S+/g)].flatMap(([word]) => word.split(/(?<=[_/.])(?=.)/).map((piece, i, all) => ({ piece, last: i === all.length - 1 })));
const TAB_GAP = 4;
const TAB_DRAG_START = 5;
const NOTES_FILE = "post-its.json";
const REMIND_HOURS = [9, 15];
const REMIND_CHECK_MS = 60000;
const LINKS_KEY = "postits.byIssue";
const VIEW = { stack: "tennis-views", child: "tennis-post-its" };
const GITHUB_KEY = "github.counts";
const WORKTREES_KEY = "worktrees.counts";
const CI_KEY = "ci.counts";
const ISSUES_KEY = "linearboard.counts";
const RELEASES_KEY = "releases.counts";
const VIEW_PREFS_KEY = "postits.viewPrefs";
const viewPrefs = () => shared(VIEW_PREFS_KEY) ?? { hidden: [], counts: true, views: [] };
const FRESH_PRS_KEY = "github.fresh";
const PROBLEMS_KEY = "github.problems";
const FIX_RED = "#f85149";
const NEW_GREEN = "#3fb950";
const UNDO_MS = 10000;
const REPEATS = [
  { key: null, label: "Never" },
  { key: "daily", label: "Every day" },
  { key: "weekdays", label: "Weekdays" },
  { key: "weekly", label: "Every week" },
  { key: "monthly", label: "Every month" },
];
const repeatLabel = (key) => REPEATS.find((r) => r.key === key)?.label;
const TEAMS_QUERY = "query { viewer { id } teams(first: 50) { nodes { id key name } } }";
const CREATE_ISSUE = "mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier title url state { name color type } } } }";
const KEYCHAIN_SERVICE = "herdr-linear";
const LINEAR_API = "https://api.linear.app/graphql";
const LINEAR_ICON = "mods/linear-court/linear.svg";
const LINEAR_PURPLE = "#5e6ad2";
const ISSUE_ID = /\b[A-Z][A-Z0-9]{1,9}-\d+\b/g;
const ISSUE_REFRESH_MS = 300000;
const ISSUE_FIELDS = "id identifier title url state { name color type }";
const FIND_ISSUE = `query($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} } }`;
const MY_ISSUES = `query { viewer { assignedIssues(first: 100, orderBy: updatedAt, filter: { state: { type: { nin: ["completed", "canceled", "duplicate"] } } }) { nodes { ${ISSUE_FIELDS} } } } }`;
const REFRESH_ISSUES = `query($ids: [ID!]) { issues(first: 100, filter: { id: { in: $ids } }) { nodes { ${ISSUE_FIELDS} } } }`;
const RELOAD_MS = 3000;
const RAIL_BELOW_PX = 90;
const CARD_W = 240;
const EDIT_W = 460;
const NOTE_YELLOW = "#f5c518";
const PAPER = {
  urgent: { bg: "#ff8a80", ink: "#1a0a08", soft: "#3d1410", late: "#5c0b0b" },
  priority: { bg: "#ffb74d", ink: "#1f1405", soft: "#4a2c06", late: "#6b0f0f" },
  plain: { bg: "#fff176", ink: "#1f1a08", soft: "#4a4010", late: "#8a1010" },
};
const INK = "#2b2418";
const INK_SOFT = "#5c4f3a";
const INK_WASH = "#0000001a";
const INK_WASH_HOVER = "#00000033";
const LATE_INK = "#a11b1b";
const FIELD = "#fffdf2";
const COLORS = [
  { key: "yellow", label: "Yellow", ...PAPER.plain },
  { key: "green", label: "Green", bg: "#b5eaa0", ink: "#0f2a0a", soft: "#2c4a1f", late: "#7a1010" },
  { key: "blue", label: "Blue", bg: "#a5d8ff", ink: "#0a1f33", soft: "#1f3e5c", late: "#7a1010" },
  { key: "lilac", label: "Lilac", bg: "#d4c4fb", ink: "#1d1033", soft: "#3e2a63", late: "#7a1010" },
  { key: "grey", label: "Grey", bg: "#e3e3df", ink: "#1c1c1a", soft: "#45453f", late: "#8a1010" },
];
const tagColored = (tags) => Boolean(tags?.includes("urgent") || tags?.includes("priority"));
const BADGE = { urgent: "#b71c1c", priority: "#a63a00" };
const TAGS = [
  { name: "urgent", label: "Urgent", color: "#ef4444" },
  { name: "priority", label: "Priority", color: "#f97316" },
];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SECTIONS = [
  { key: "overdue", title: "OVERDUE" },
  { key: "today", title: "TODAY" },
  { key: "week", title: "THIS WEEK" },
  { key: "later", title: "LATER" },
  { key: "undated", title: "NO DATE" },
];

const linearOn = () => props()?.linear !== false;
const editorRole = () => props()?.role === "editor";
const composerRole = () => props()?.role === "composer";
const EDITED_KEY = "postits.edited";
const DELETE_KEY = "postits.delete";
const notesPath = () => `${appHome()}/${NOTES_FILE}`;
const pad = (n) => String(n).padStart(2, "0");
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localDate = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const today = () => isoDate(new Date());
const addDays = (iso, days) => {
  const d = localDate(iso);
  d.setDate(d.getDate() + days);
  return isoDate(d);
};
const daysFrom = (from, to) => {
  const [a, b] = [from, to].map((iso) => {
    const [y, m, d] = iso.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  });
  return Math.round((b - a) / 86400000);
};
const nextWeekday = (index) => {
  const now = today();
  return addDays(now, (index - localDate(now).getDay() + 7) % 7);
};
const tint = (color, alpha, fallback) => (/^#[0-9a-f]{6}$/i.test(color ?? "") ? color + alpha : fallback ?? color);
const chevron = (way) => `mods/workspace-chrome/chevron-${way}.svg`;
const tagInfo = (name) => TAGS.find((tag) => tag.name === name);

function dueFromWord(word) {
  const w = word.toLowerCase();
  if (w === "today") return today();
  if (w === "tomorrow" || w === "tmr") return addDays(today(), 1);
  if (w === "week") return nextWeekday(5);
  const day = WEEKDAYS.findIndex((name) => w.startsWith(name) && name.length >= 3);
  if (day >= 0) return nextWeekday(day);
  if (/^\d{4}-\d{2}-\d{2}$/.test(w)) return w;
  return undefined;
}

function parseQuick(raw) {
  const tags = [];
  let due;
  const words = raw.split(/\s+/).filter((word) => {
    const tag = word.match(/^#([^\s#!]+)$/);
    if (tag) {
      tags.push(tag[1].toLowerCase());
      return false;
    }
    const when = word.match(/^!(.+)$/);
    if (when && dueFromWord(when[1]) !== undefined) {
      due = dueFromWord(when[1]);
      return false;
    }
    return true;
  });
  return { text: words.join(" ").trim(), tags, due };
}

function readDoc(text) {
  if (!text) return { notes: [], tags: [] };
  try {
    const doc = JSON.parse(text);
    const notes = Array.isArray(doc.notes) ? doc.notes.filter((n) => n && typeof n.id === "string") : [];
    const tags = Array.isArray(doc.tags) ? doc.tags.filter((name) => typeof name === "string") : [];
    return { notes, tags };
  } catch (_e) {
    return { notes: [], tags: [] };
  }
}

const tagName = (raw) => raw.trim().replace(/^#+/, "").toLowerCase().replace(/\s+/g, "-");
const isBuiltIn = (name) => TAGS.some((tag) => tag.name === name);

async function linear(query, variables) {
  const key = await readKeychain(KEYCHAIN_SERVICE);
  if (key.code !== 0 || !key.stdout.trim()) throw new Error(`No Linear key in the ${keyStore()} (the one Order of play uses)`);
  const response = await fetch(LINEAR_API, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: key.stdout.trim() },
    body: JSON.stringify({ query, variables }),
  });
  const body = await response.json();
  if (body.errors?.some((e) => e.extensions?.code === "INPUT_ERROR")) return null;
  if (!response.ok || body.errors) throw new Error(body.errors?.[0]?.message ?? `Linear answered ${response.status}`);
  return body.data;
}

const issueLink = (issue) => ({ id: issue.id, identifier: issue.identifier, title: issue.title, url: issue.url, state: issue.state });

async function findIssue(identifier) {
  const data = await linear(FIND_ISSUE, { id: identifier });
  return data?.issue ? issueLink(data.issue) : null;
}

const serialize = (doc) => JSON.stringify({ notes: doc.notes, tags: doc.tags }, null, 2) + "\n";
function advance(iso, repeat) {
  if (repeat === "daily") return addDays(iso, 1);
  if (repeat === "weekly") return addDays(iso, 7);
  if (repeat === "weekdays") {
    let next = addDays(iso, 1);
    while ([0, 6].includes(localDate(next).getDay())) next = addDays(next, 1);
    return next;
  }
  const d = localDate(iso);
  const target = new Date(d.getFullYear(), d.getMonth() + 1, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(d.getDate(), last));
  return isoDate(target);
}

function nextDue(note) {
  let next = advance(note.due ?? today(), note.repeat);
  while (next <= today()) next = advance(next, note.repeat);
  return next;
}

const emptyDraft = () => ({ tags: [], due: null, issue: null, color: "yellow", repeat: null });
const newId = () => `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function sectionOf(note) {
  if (!note.due) return "undated";
  const days = daysFrom(today(), note.due);
  if (days < 0) return "overdue";
  if (days === 0) return "today";
  if (days <= 6) return "week";
  return "later";
}

function dueLabel(due) {
  const days = daysFrom(today(), due);
  if (days < -1) return `${-days} days overdue`;
  if (days === -1) return "Yesterday";
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  const d = localDate(due);
  const weekday = WEEKDAYS[d.getDay()];
  if (days <= 6) return weekday[0].toUpperCase() + weekday.slice(1);
  const year = d.getFullYear() === new Date().getFullYear() ? "" : ` ${d.getFullYear()}`;
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${year}`;
}

function createdLabel(note) {
  const days = daysFrom(note.created, today());
  const d = localDate(note.created);
  const time = note.createdAt ? ` ${pad(new Date(note.createdAt).getHours())}:${pad(new Date(note.createdAt).getMinutes())}` : "";
  if (days === 0) return `today${time}`;
  if (days === 1) return `yesterday${time}`;
  const year = d.getFullYear() === new Date().getFullYear() ? "" : ` ${d.getFullYear()}`;
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${year}`;
}

const tagRank = (note) => (note.tags?.includes("urgent") ? 0 : note.tags?.includes("priority") ? 1 : 2);
const byUrgency = (a, b) =>
  (a.due ?? "9999").localeCompare(b.due ?? "9999") || tagRank(a) - tagRank(b) || (a.created ?? "").localeCompare(b.created ?? "");
const byPlace = (a, b) =>
  (a.rank != null) - (b.rank != null) || (a.rank != null ? a.rank - b.rank : byUrgency(a, b));
const placeOf = (note) => (note.pinned ? "pinned" : sectionOf(note));
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

export default class PostIts extends View {
  init(_props, cx) {
    this.notes = [];
    this.tagLibrary = [];
    this.managingTags = false;
    this.renamingTag = null;
    this.tagError = null;
    this.tagInput = InputState.new({ placeholder: "New tag name" });
    this.tagInput.on("submit", (_e, cx) => this.saveTag(cx));
    this.lastText = null;
    this.loaded = false;
    this.error = null;
    this.width = null;
    this.editing = null;
    this.confirming = null;
    this.showDone = JSON.parse(localStorage.getItem("post-its.showDone") ?? "false");
    this.writes = Promise.resolve();
    this.handle = cx.focus_handle();
    this.calendar = CalendarState.new();
    this.add = InputState.new({ placeholder: "Add a post-it, then press Enter" });
    this.add.on("submit", (_e, cx) => this.addNote(cx));
    this.edit = InputState.new({ placeholder: "What needs doing?" });
    this.edit.on("submit", (_e, cx) => this.stopEditing(cx));
    this.details = TextareaState.new({ placeholder: "Details, links, steps (optional)", rows: 3 });
    this.details.set_auto_grow(3, 10);
    this.details.on("blur", (_e, cx) => {
      if (this.focusedField === this.details) this.focusedField = null;
      this.saveDetails(cx);
    });
    this.draftDetails = TextareaState.new({ placeholder: "Details, links, steps (optional)", rows: 2 });
    this.draftDetails.set_auto_grow(2, 8);
    this.activeField = null;
    this.focusedField = null;
    for (const field of [this.add, this.edit, this.draftDetails]) {
      field.on("focus", (_e, cx) => { this.activeField = field; this.focusedField = field; cx.notify(); });
      field.on("blur", () => { if (this.focusedField === field) this.focusedField = null; });
    }
    this.details.on("focus", (_e, cx) => { this.activeField = this.details; this.focusedField = this.details; cx.notify(); });
    this.search = InputState.new({ placeholder: "Search notes" });
    this.search.on("change", (_e, cx) => cx.notify());
    this.filter = { tag: null, color: null, linked: false };
    this.undo = null;
    this.creating = null;
    this.teams = null;
    this.viewerId = null;
    this.issueInput = InputState.new({ placeholder: "Search your issues or type an ID" });
    this.issueInput.on("submit", (_e, cx) => this.linkTyped(cx));
    this.issueInput.on("change", (_e, cx) => cx.notify());
    this.linking = false;
    this.issueError = null;
    this.draft = emptyDraft();
    this.composerOpen = composerRole();
    this.draftCalendar = CalendarState.new();
    this.draftCalendarOpen = false;
    this.picker = null;
    this.myIssues = null;
    this.myIssuesError = null;
    this.loadingIssues = false;
    this.reload(cx);
    cx.timer.every(RELOAD_MS, (cx) => this.reload(cx));
    if (composerRole()) cx.timer.after(120, () => this.add.focus());
    if (!checking() && !props()?.role) {
      this.seenEdit = shared(EDITED_KEY);
      this.seenDelete = shared(DELETE_KEY)?.at;
      cx.timer.every(300, (cx) => {
        if (shared(EDITED_KEY) !== this.seenEdit) {
          this.seenEdit = shared(EDITED_KEY);
          this.reload(cx);
        }
        const asking = shared(DELETE_KEY);
        if (asking?.at && asking.at !== this.seenDelete) {
          this.seenDelete = asking.at;
          this.askDelete({ id: asking.id }, cx);
        }
        if (this.undo && Date.now() > this.undo.until) {
          this.undo = null;
          cx.notify();
        }
      });
    }
    if (!checking() && props()?.role === "switch") {
      const focusKey = () => { const f = focused(); return f ? `${f.agent ?? ""}|${f.terminal ?? ""}|${f.pane ?? ""}` : ""; };
      this.lastFocus = focusKey();
      cx.timer.every(250, () => {
        const now = focusKey();
        if (now === this.lastFocus) return;
        this.lastFocus = now;
        const { stack, terminals } = props();
        if (now && this.activeView() !== terminals) run("layout.select", { stack, child: terminals });
      });
      cx.timer.every(ISSUE_REFRESH_MS, (cx) => this.refreshIssues(cx));
      cx.timer.every(REMIND_CHECK_MS, () => this.remind());
      cx.timer.every(1000, (cx) => this.trackPrs(cx));
      this.savedPrefs = localStorage.getItem("post-its.viewPrefs") ?? '{"hidden":[],"counts":true}';
      setShared(VIEW_PREFS_KEY, { ...viewPrefs(), ...JSON.parse(this.savedPrefs) });
      cx.timer.every(500, () => {
        const prefs = viewPrefs();
        const json = JSON.stringify({ hidden: prefs.hidden ?? [], counts: prefs.counts !== false });
        if (json !== this.savedPrefs) {
          this.savedPrefs = json;
          localStorage.setItem("post-its.viewPrefs", json);
        }
        const { stack, terminals } = props();
        if ((prefs.hidden ?? []).includes(this.activeView())) run("layout.select", { stack, child: terminals });
        const views = this.viewLabels ? Object.entries(this.viewLabels).map(([child, label]) => ({ child, label, fixed: child === terminals })) : [];
        if (JSON.stringify(views) !== JSON.stringify(prefs.views ?? [])) setShared(VIEW_PREFS_KEY, { ...prefs, views });
      });
      cx.spawn(async (cx) => {
        for (;;) {
          const command = await nextCommand();
          if (command !== "toggle") continue;
          const { stack, terminals, notes } = props();
          const toNotes = this.activeView() !== notes;
          run("layout.select", { stack, child: toNotes ? notes : terminals });
          cx.notify();
        }
      });
    }
  }

  reload(cx) {
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(notesPath());
        const firstLoad = !this.loaded;
        const dayChanged = this.day !== today();
        this.loaded = true;
        this.day = today();
        if (text === this.lastText && !firstLoad && !dayChanged) return;
        this.lastText = text;
        const doc = readDoc(text);
        this.notes = doc.notes;
        this.tagLibrary = doc.tags;
        this.publish();
        if (firstLoad) this.remind();
        if (firstLoad && editorRole()) {
          const note = this.notes.find((n) => n.id === props().note);
          if (note) this.startEditing(note, cx);
          else closeOverlay(props().overlay);
        }
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  change(cx, mutate) {
    this.changeDoc(cx, (doc) => ({ ...doc, notes: mutate(doc.notes) }));
  }

  changeDoc(cx, mutate) {
    const doc = mutate({ notes: this.notes, tags: this.tagLibrary });
    this.notes = doc.notes;
    this.tagLibrary = doc.tags;
    this.publish();
    cx.notify();
    if (checking()) return;
    this.writes = this.writes.then(() => this.persist(mutate)).then(
      () => { this.error = null; },
      (e) => { this.error = `Couldn't save: ${e?.message ?? e}`; },
    );
    cx.spawn(async (cx) => {
      await this.writes;
      if (editorRole() || composerRole()) setShared(EDITED_KEY, Date.now());
      cx.notify();
    });
  }

  async persist(mutate) {
    let failure;
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await readTextFile(notesPath());
      const doc = mutate(readDoc(current));
      const text = serialize(doc);
      try {
        await writeTextFile(notesPath(), text, current);
        this.lastText = text;
        this.notes = doc.notes;
        this.tagLibrary = doc.tags;
        return;
      } catch (e) {
        failure = e;
      }
    }
    throw failure;
  }

  publish() {
    if (checking() || props()?.role !== "switch") return;
    const issues = {};
    for (const note of this.notes) {
      if (note.done || !note.issue?.identifier) continue;
      (issues[note.issue.identifier] ??= []).push({ text: plain(note.text), due: note.due ?? null, urgent: Boolean(note.tags?.includes("urgent")) });
    }
    const value = { view: VIEW, issues };
    const json = JSON.stringify(value);
    if (json !== this.published) {
      this.published = json;
      setShared(LINKS_KEY, value);
    }
    const open = this.notes.filter((n) => !n.done);
    const pressing = open.filter((n) => ["overdue", "today"].includes(sectionOf(n))).length;
    const badge = pressing ? String(pressing) : null;
    if (badge !== this.badge) {
      this.badge = badge;
      setBadge(badge);
    }
  }

  remind() {
    if (checking() || props()?.role !== "switch" || !this.loaded) return;
    const hour = new Date().getHours();
    const slot = REMIND_HOURS.filter((h) => h <= hour).pop();
    if (slot === undefined) return;
    const key = `${today()}@${slot}`;
    if (localStorage.getItem("post-its.reminded") === key) return;
    localStorage.setItem("post-its.reminded", key);
    const open = this.notes.filter((n) => !n.done);
    const overdue = open.filter((n) => sectionOf(n) === "overdue");
    const dueToday = open.filter((n) => sectionOf(n) === "today");
    if (!overdue.length && !dueToday.length) return;
    const parts = [];
    if (dueToday.length) parts.push(`${dueToday.length} due today`);
    if (overdue.length) parts.push(`${overdue.length} overdue`);
    notify({
      title: `Post-its: ${parts.join(", ")}`,
      body: [...overdue, ...dueToday].slice(0, 3).map((n) => plain(n.text)).join("; "),
      level: overdue.length ? "warning" : "info",
      action: { name: "layout.select", args: VIEW },
    });
  }

  update(id, fields, cx) {
    this.change(cx, (notes) => notes.map((n) => (n.id === id ? { ...n, ...fields } : n)));
  }

  addNote(cx) {
    const { text, tags, due } = parseQuick(this.add.value());
    if (!text) return;
    const draft = this.draft;
    const details = this.draftDetails.value().replace(/\s+$/, "");
    const note = {
      id: newId(), text, ...(details ? { details } : {}), due: due ?? draft.due, tags: [...new Set([...draft.tags, ...tags])],
      issue: draft.issue, color: draft.color, repeat: draft.repeat ?? null, done: false, created: today(), createdAt: Date.now(),
    };
    this.add.set_value("");
    this.draftDetails.set_value("");
    this.draft = emptyDraft();
    this.draftCalendarOpen = false;
    this.managingTags = false;
    if (this.picker?.target === "draft") this.picker = null;
    this.change(cx, (notes) => [...notes, note]);
    if (!note.issue) this.linkMentioned(note, cx);
    if (composerRole()) {
      cx.spawn(async () => {
        await this.writes;
        setShared(EDITED_KEY, Date.now());
        closeOverlay(props().overlay);
      });
    }
  }

  openComposer() {
    openOverlay({ mod: "post-its", kind: "dialog", modal: true, frame: "none", width: 1, height: 1, props: { role: "composer", linear: props()?.linear } });
  }

  composerRoot(t) {
    const close = () => closeOverlay(props().overlay);
    const stop = (_e, cx) => cx.stop_propagation();
    const room = Math.max(240, (this.height ?? 700) - 48);
    const fits = this.composerHeight ? Math.min(this.composerHeight + 2, room) : room;
    const zoom = () => Number(settings().zoom) || 1;
    return h_flex().id("post-its-new").size_full().p(24).bg("#00000080").items_center().justify_center().text_size(13).track_focus(this.handle)
      .on_size_change((size, cx) => { this.height = size.height / zoom(); cx.notify(); })
      .on_key_down((e, cx) => {
        const format = this.focusedField && FORMATS.find((f) => f.keys === e.keystroke);
        if (format) { cx.stop_propagation(); this.toggleMark(this.focusedField, format.mark, cx); return; }
        if (e.key !== "escape") return;
        cx.stop_propagation();
        if (this.picker) { this.picker = null; cx.notify(); }
        else if (this.managingTags) { this.managingTags = false; this.renamingTag = null; cx.notify(); }
        else if (this.draftCalendarOpen) { this.draftCalendarOpen = false; cx.notify(); }
        else close();
      })
      .on_mouse_down("left", stop)
      .on_click(() => close())
      .child(v_flex().id("post-its-new-card").flex_none().w(640).max_w_full().h(fits).overflow_y_scrollbar().rounded(10)
        .bg(t.chrome).border_1().border_color(t.border).shadow_lg()
        .on_mouse_down("left", stop)
        .on_click(stop)
        .child(v_flex().id("post-its-new-body").flex_none().w_full().p(14).gap(10)
        .on_size_change((size, cx) => {
          const height = size.height / zoom();
          if (Math.abs(height - (this.composerHeight ?? 0)) > 1) { this.composerHeight = height; cx.notify(); }
        })
        .child(h_flex().flex_none().gap(8).items_center()
          .child(div().size(12).flex_none().rounded(2).bg(NOTE_YELLOW))
          .child(div().text_size(14).font_weight(700).text_color(t.foreground).child("New post-it"))
          .child(div().flex_1())
          .child(div().id("post-its-new-close").p(4).rounded(4).cursor_pointer().text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip("Close without adding (Esc)")
            .on_click(() => close())
            .child(svg("mods/workspace-chrome/x.svg").size(12))))
        .child(this.composer(t))));
  }

  linkMentioned(note, cx) {
    const ids = [...new Set(note.text.match(ISSUE_ID) ?? [])];
    if (!ids.length || checking() || !linearOn()) return;
    cx.spawn(async (cx) => {
      try {
        for (const id of ids) {
          const issue = await findIssue(id);
          if (issue) {
            this.update(note.id, { issue }, cx);
            return;
          }
        }
      } catch (e) {
        this.error = `Couldn't reach Linear: ${e?.message ?? e}`;
        cx.notify();
      }
    });
  }

  openPicker(target, cx) {
    this.picker = { target };
    this.issueInput.set_value("");
    this.issueError = null;
    this.issueInput.focus();
    this.loadMyIssues(cx);
    cx.notify();
  }

  loadMyIssues(cx) {
    if (this.loadingIssues || checking()) return;
    this.loadingIssues = true;
    cx.spawn(async (cx) => {
      try {
        const data = await linear(MY_ISSUES);
        this.myIssues = (data?.viewer?.assignedIssues?.nodes ?? []).map(issueLink);
        this.myIssuesError = null;
      } catch (e) {
        this.myIssuesError = String(e?.message ?? e);
      }
      this.loadingIssues = false;
      cx.notify();
    });
  }

  pickIssue(issue, cx) {
    const target = this.picker?.target;
    this.picker = null;
    this.issueError = null;
    if (target === "draft") {
      this.draft = { ...this.draft, issue };
      this.add.focus();
      cx.notify();
    } else if (target) {
      this.update(target, { issue }, cx);
    }
  }

  filteredIssues() {
    const query = this.issueInput.value().trim().toLowerCase();
    const all = this.myIssues ?? [];
    if (!query) return all.slice(0, 40);
    return all.filter((i) => i.identifier.toLowerCase().includes(query) || i.title.toLowerCase().includes(query)).slice(0, 40);
  }

  linkTyped(cx) {
    if (!this.picker || this.linking) return;
    const matches = this.filteredIssues();
    const typed = this.issueInput.value().trim().toUpperCase();
    if (matches.length === 1 || (matches.length && !/^[A-Z][A-Z0-9]{1,9}-\d+$/.test(typed))) {
      this.pickIssue(matches[0], cx);
      return;
    }
    if (!/^[A-Z][A-Z0-9]{1,9}-\d+$/.test(typed)) return;
    this.linking = true;
    this.issueError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const issue = await findIssue(typed);
        if (issue) this.pickIssue(issue, cx);
        else this.issueError = `No issue ${typed} in Linear`;
      } catch (e) {
        this.issueError = String(e?.message ?? e);
      }
      this.linking = false;
      cx.notify();
    });
  }

  issuePicker(t) {
    const typed = this.issueInput.value().trim().toUpperCase();
    const matches = this.filteredIssues();
    const lookUp = /^[A-Z][A-Z0-9]{1,9}-\d+$/.test(typed) && !matches.some((i) => i.identifier === typed);
    const row = (issue) => h_flex().id(`pick-${issue.id}`).flex_none().h(26).px(6).gap(7).items_center().rounded(4).cursor_pointer()
      .hover((s) => s.bg(INK_WASH))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.pickIssue(issue, cx); })
      .child(div().size(7).flex_none().rounded(4).bg(issue.state?.color ?? INK_SOFT))
      .child(div().flex_none().text_size(10.5).font_weight(700).text_color(INK_SOFT).child(issue.identifier))
      .child(div().flex_1().min_w(0).truncate().text_size(12).child(issue.title));
    const status = this.myIssuesError ? `Couldn't load your issues: ${this.myIssuesError}`
      : this.loadingIssues && !this.myIssues ? "Loading your Linear issues..."
      : this.myIssues && !matches.length && !lookUp ? "No matching issue assigned to you. Type its ID to link another one." : null;
    return v_flex().id("issue-picker").w_full().max_w(460).p(6).gap(4).rounded(6).bg(FIELD).border_1().border_color(INK_WASH_HOVER)
      .text_color(INK).shadow_md()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(h_flex().gap(6).items_center()
        .child(svg(LINEAR_ICON).size(12).text_color(LINEAR_PURPLE))
        .child(div().id("issue-search").flex_1().min_w(0).h(28).px(8).flex().items_center().rounded(5).bg(t.background)
          .border_1().border_color(t.input).cursor_text()
          .child(Input.new(this.issueInput).h_full().w_full().text_size(12).text_color(t.foreground)))
        .child(div().id("issue-cancel").px(8).py(3).rounded(5).cursor_pointer().text_size(11.5).bg(INK_WASH)
          .hover((s) => s.bg(INK_WASH_HOVER))
          .on_click((_e, cx) => { cx.stop_propagation(); this.picker = null; cx.notify(); })
          .child("Cancel")))
      .when(Boolean(status), (el) => el.child(div().px(6).text_size(11.5).text_color(INK_SOFT).child(status)))
      .when(Boolean(this.issueError), (el) => el.child(div().px(6).text_size(11.5).text_color(LATE_INK).child(this.issueError)))
      .when(lookUp, (el) => el.child(h_flex().id("issue-lookup").h(26).px(6).gap(6).items_center().rounded(4).cursor_pointer()
        .hover((s) => s.bg(INK_WASH))
        .on_click((_e, cx) => { cx.stop_propagation(); this.linkTyped(cx); })
        .child(div().text_size(12).font_weight(700).child(this.linking ? `Looking up ${typed}...` : `Link ${typed}`))))
      .when(matches.length > 0, (el) => el.child(v_flex().id("issue-picker-list").max_h(220).overflow_y_scrollbar()
        .children(matches.map(row))));
  }

  refreshIssues(cx) {
    if (!linearOn()) return;
    const linked = this.notes.filter((n) => n.issue?.id && !n.done);
    if (!linked.length) return;
    cx.spawn(async (cx) => {
      try {
        const data = await linear(REFRESH_ISSUES, { ids: [...new Set(linked.map((n) => n.issue.id))] });
        const fresh = new Map((data?.issues?.nodes ?? []).map((issue) => [issue.id, issueLink(issue)]));
        const stale = linked.filter((n) => fresh.has(n.issue.id) && JSON.stringify(fresh.get(n.issue.id)) !== JSON.stringify(n.issue));
        if (!stale.length) return;
        this.change(cx, (notes) => notes.map((n) => (n.issue?.id && fresh.has(n.issue.id) ? { ...n, issue: fresh.get(n.issue.id) } : n)));
      } catch (_e) {
        return;
      }
    });
  }

  issueChip(note, t) {
    const issue = note.issue;
    const closed = ["completed", "canceled", "duplicate"].includes(issue.state?.type);
    return h_flex().id(`issue-${note.id}`).flex_none().gap(4).items_center().px(5).rounded(4).cursor_pointer()
      .bg(INK_WASH).hover((s) => s.bg(INK_WASH_HOVER))
      .tooltip(`${issue.title} (${issue.state?.name ?? "unknown"}), click to open in Linear`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); openUrl(issue.url); })
      .child(svg(LINEAR_ICON).size(10).text_color(LINEAR_PURPLE))
      .child(div().text_size(10).font_weight(700).text_color(note.done ? t.muted : this.paper(note).ink).when(closed, (el) => el.line_through()).child(issue.identifier))
      .child(div().size(6).rounded(3).bg(issue.state?.color ?? t.muted));
  }

  issueEditor(note, t, label, action) {
    const picking = this.picker?.target === note.id;
    const creating = this.creating === note.id;
    return v_flex().gap(4)
      .child(label("LINEAR ISSUE"))
      .when(Boolean(note.issue), (el) => el.child(h_flex().gap(6).items_center()
        .child(this.issueChip(note, t))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(this.paper(note).soft).child(note.issue.title))
        .child(action(`issue-unlink-${note.id}`, "Unlink", false, (cx) => this.update(note.id, { issue: null }, cx)))))
      .when(!note.issue && !picking && !creating, (el) => el.child(h_flex().gap(6)
        .child(action(`issue-link-${note.id}`, "Link an issue", false, (cx) => this.openPicker(note.id, cx)))
        .child(action(`issue-create-${note.id}`, "Create an issue", false, (cx) => this.openCreate(note, cx)))))
      .when(!note.issue && picking, (el) => el.child(this.issuePicker(t)))
      .when(!note.issue && creating, (el) => el.child(this.createPanel(note, t)));
  }

  openCreate(note, cx) {
    this.picker = null;
    this.creating = note.id;
    this.createError = null;
    this.createTeam = this.createTeam ?? localStorage.getItem("post-its.team");
    cx.notify();
    if (this.teams || checking()) return;
    if (!this.myIssues) this.loadMyIssues(cx);
    cx.spawn(async (cx) => {
      try {
        const data = await linear(TEAMS_QUERY);
        this.viewerId = data.viewer.id;
        const mine = {};
        for (const issue of this.myIssues ?? []) {
          const key = issue.identifier.split("-")[0];
          mine[key] = (mine[key] ?? 0) + 1;
        }
        this.teams = [...data.teams.nodes].sort((a, b) => (mine[b.key] ?? 0) - (mine[a.key] ?? 0) || a.key.localeCompare(b.key));
        if (!this.teams.some((team) => team.id === this.createTeam)) this.createTeam = this.teams[0]?.id ?? null;
      } catch (e) {
        this.createError = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  createIssue(note, cx) {
    const team = this.teams?.find((x) => x.id === this.createTeam);
    if (!team || this.creatingBusy) return;
    this.creatingBusy = true;
    this.createError = null;
    localStorage.setItem("post-its.team", team.id);
    cx.notify();
    const input = {
      teamId: team.id,
      title: plain(note.text),
      assigneeId: this.viewerId,
      priority: note.tags?.includes("urgent") ? 1 : note.tags?.includes("priority") ? 2 : 0,
      ...(note.details ? { description: note.details } : {}),
      ...(note.due ? { dueDate: note.due } : {}),
    };
    cx.spawn(async (cx) => {
      try {
        const data = await linear(CREATE_ISSUE, { input });
        const issue = data?.issueCreate?.issue;
        if (!data?.issueCreate?.success || !issue) throw new Error("Linear didn't create the issue");
        this.creating = null;
        this.update(note.id, { issue: issueLink(issue) }, cx);
        notify({ title: `Created ${issue.identifier}`, body: issue.title, level: "success", timeout: 4000 });
      } catch (e) {
        this.createError = String(e?.message ?? e);
      }
      this.creatingBusy = false;
      cx.notify();
    });
  }

  createPanel(note, t) {
    const teams = this.teams ?? [];
    const team = teams.find((x) => x.id === this.createTeam);
    const pill = (x) => div().id(`team-${x.id}`).flex_none().px(7).py(1).rounded(9).cursor_pointer().text_size(10.5)
      .font_weight(x.id === this.createTeam ? 700 : 500)
      .bg(x.id === this.createTeam ? INK : INK_WASH).text_color(x.id === this.createTeam ? "#ffffff" : INK)
      .tooltip(x.name)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.createTeam = x.id; cx.notify(); })
      .child(x.key);
    const button = (id, text, primary, onClick) => div().id(id).flex_none().px(8).py(3).rounded(5).cursor_pointer().text_size(11.5)
      .bg(primary ? INK : INK_WASH).text_color(primary ? "#ffffff" : INK).hover((s) => s.opacity(0.85))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(text);
    return v_flex().id(`create-${note.id}`).p(8).gap(6).rounded(6).bg(FIELD).border_1().border_color(INK_WASH_HOVER).text_color(INK)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(div().whitespace_normal().text_size(11.5).child(`New issue "${plain(note.text)}", assigned to you${note.due ? `, due ${note.due}` : ""}. Pick its team:`))
      .when(!this.teams && !this.createError, (el) => el.child(div().text_size(11.5).text_color(INK_SOFT).child("Loading teams...")))
      .when(teams.length > 0, (el) => el.child(h_flex().gap(4).flex_wrap().children(teams.map(pill))))
      .when(Boolean(this.createError), (el) => el.child(div().text_size(11.5).text_color(LATE_INK).child(this.createError)))
      .child(h_flex().gap(6)
        .when(Boolean(team), (el) => el.child(button(`create-go-${note.id}`, this.creatingBusy ? "Creating..." : `Create in ${team?.key}`, true, (cx) => this.createIssue(note, cx))))
        .child(button(`create-cancel-${note.id}`, "Cancel", false, (cx) => { this.creating = null; cx.notify(); })));
  }

  startEditing(note, cx) {
    if (this.editing && this.editing !== note.id) this.saveText(cx);
    this.editing = note.id;
    this.confirming = null;
    this.edit.set_value(note.text);
    this.details.set_value(note.details ?? "");
    this.details.set_auto_grow(3, note.size ? Math.max(10, Math.round(note.size.h / 30)) : 10);
    this.creating = null;
    if (this.picker && this.picker.target !== "draft") this.picker = null;
    const due = note.due ?? today();
    this.calendar.release();
    this.calendar = CalendarState.new();
    this.calendar.set_value(due);
    const shift = (localDate(due).getFullYear() - this.calendar.year()) * 12 + localDate(due).getMonth() + 1 - this.calendar.month();
    for (let i = 0; i < shift; i++) this.calendar.next_month();
    for (let i = 0; i > shift; i--) this.calendar.prev_month();
    this.edit.focus();
    cx.notify();
  }

  saveText(cx) {
    const note = this.notes.find((n) => n.id === this.editing);
    if (!note) return;
    this.saveDetails(cx);
    const { text, tags, due } = parseQuick(this.edit.value());
    if (!text) return;
    const fields = { text, tags: [...new Set([...(note.tags ?? []), ...tags])] };
    if (due !== undefined) fields.due = due;
    if (text === note.text && !tags.length && due === undefined) return;
    this.update(note.id, fields, cx);
    if (!note.issue) this.linkMentioned({ ...note, text }, cx);
  }

  saveDetails(cx) {
    const note = this.notes.find((n) => n.id === this.editing);
    if (!note) return;
    const details = this.details.value().replace(/\s+$/, "");
    if (details === (note.details ?? "")) return;
    this.update(note.id, { details: details || null }, cx);
  }

  stopEditing(cx) {
    this.saveText(cx);
    if (this.picker?.target === this.editing) this.picker = null;
    this.editing = null;
    this.confirming = null;
    this.edit.blur();
    this.handle.focus();
    cx.notify();
    if (editorRole()) {
      cx.spawn(async () => {
        await this.writes;
        setShared(EDITED_KEY, Date.now());
        closeOverlay(props().overlay);
      });
    }
  }

  openEditor(note) {
    openOverlay({ mod: "post-its", kind: "dialog", modal: true, frame: "none", width: 1, height: 1,
      props: { role: "editor", note: note.id, linear: props()?.linear } });
  }

  customTags() {
    const names = new Set(this.tagLibrary);
    for (const note of this.notes) for (const name of note.tags ?? []) names.add(name);
    return [...names].filter((name) => !isBuiltIn(name)).sort((a, b) => a.localeCompare(b));
  }

  saveTag(cx) {
    const name = tagName(this.tagInput.value());
    if (!name) return;
    const old = this.renamingTag;
    if (isBuiltIn(name) || (name !== old && this.customTags().includes(name))) {
      this.tagError = `#${name} already exists`;
      cx.notify();
      return;
    }
    this.tagError = null;
    this.tagInput.set_value("");
    this.renamingTag = null;
    if (!old) {
      this.changeDoc(cx, (doc) => ({ ...doc, tags: [...new Set([...doc.tags, name])] }));
      return;
    }
    const swap = (tags) => [...new Set((tags ?? []).map((x) => (x === old ? name : x)))];
    this.draft = { ...this.draft, tags: swap(this.draft.tags) };
    this.changeDoc(cx, (doc) => ({
      tags: [...new Set([...doc.tags.filter((x) => x !== old), name])],
      notes: doc.notes.map((n) => (n.tags?.includes(old) ? { ...n, tags: swap(n.tags) } : n)),
    }));
  }

  startRename(name, cx) {
    this.renamingTag = name;
    this.tagError = null;
    this.tagInput.set_value(name);
    this.tagInput.focus();
    cx.notify();
  }

  deleteTag(name, cx) {
    if (this.renamingTag === name) { this.renamingTag = null; this.tagInput.set_value(""); }
    const tagged = new Set(this.notes.filter((n) => n.tags?.includes(name)).map((n) => n.id));
    const inLibrary = this.tagLibrary.includes(name);
    this.draft = { ...this.draft, tags: this.draft.tags.filter((x) => x !== name) };
    if (this.filter.tag === name) this.filter = { ...this.filter, tag: null };
    this.changeDoc(cx, (doc) => ({
      tags: doc.tags.filter((x) => x !== name),
      notes: doc.notes.map((n) => (n.tags?.includes(name) ? { ...n, tags: n.tags.filter((x) => x !== name) } : n)),
    }));
    this.offerUndo(`Deleted #${name}`, (doc) => ({
      tags: inLibrary && !doc.tags.includes(name) ? [...doc.tags, name] : doc.tags,
      notes: doc.notes.map((n) => (tagged.has(n.id) && !n.tags?.includes(name) ? { ...n, tags: [...(n.tags ?? []), name] } : n)),
    }), cx);
  }

  tagManager(t) {
    const used = (name) => this.notes.filter((n) => n.tags?.includes(name)).length;
    const button = (id, text, danger, onClick) => div().id(id).flex_none().px(8).py(2).rounded(5).cursor_pointer().text_size(11.5)
      .bg(danger ? BADGE.urgent : INK_WASH).text_color(danger ? "#ffffff" : INK)
      .hover((s) => s.bg(danger ? LATE_INK : INK_WASH_HOVER))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(text);
    const row = (badge, info, actions) => h_flex().h(28).px(6).gap(8).items_center().rounded(4)
      .child(badge).child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(INK_SOFT).child(info)).children(actions);
    const custom = this.customTags();
    return v_flex().id("tag-manager").w_full().max_w(460).p(8).gap(4).rounded(6).bg(FIELD).border_1().border_color(INK_WASH_HOVER)
      .text_color(INK).shadow_md()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(h_flex().gap(6).items_center()
        .child(div().flex_1().text_size(12).font_weight(800).child(this.renamingTag ? `Rename #${this.renamingTag}` : "Your tags"))
        .child(button("tags-close", "Close", false, (cx) => { this.managingTags = false; this.renamingTag = null; cx.notify(); })))
      .child(h_flex().gap(6).items_center()
        .child(div().id("tag-name").flex_1().min_w(0).h(28).px(8).flex().items_center().rounded(5).bg(t.background)
          .border_1().border_color(t.input).cursor_text()
          .child(Input.new(this.tagInput).h_full().w_full().text_size(12).text_color(t.foreground)))
        .child(button("tag-save", this.renamingTag ? "Save" : "Add tag", false, (cx) => this.saveTag(cx)))
        .when(Boolean(this.renamingTag), (el) => el.child(button("tag-rename-cancel", "Cancel", false, (cx) => {
          this.renamingTag = null;
          this.tagInput.set_value("");
          cx.notify();
        }))))
      .when(Boolean(this.tagError), (el) => el.child(div().px(6).text_size(11.5).text_color(LATE_INK).child(this.tagError)))
      .children(TAGS.map((tag) => row(this.tagBadge(tag.name, t), "Built in, sets the note colour", [])))
      .children(custom.map((name) => row(this.tagBadge(name, t), `${used(name)} note${used(name) === 1 ? "" : "s"}`, [
        button(`tag-rename-${name}`, "Rename", false, (cx) => this.startRename(name, cx)),
        button(`tag-delete-${name}`, "Delete", true, (cx) => this.deleteTag(name, cx)),
      ])))
      .when(!custom.length, (el) => el.child(div().px(6).py(2).text_size(11.5).text_color(INK_SOFT)
        .child("No tags of your own yet. Add one above, like work or home.")));
  }

  toggleTag(note, name, cx) {
    const tags = note.tags ?? [];
    this.update(note.id, { tags: tags.includes(name) ? tags.filter((t) => t !== name) : [...tags, name] }, cx);
  }

  toggleDone(note, cx) {
    const inEditor = this.editing === note.id;
    if (inEditor && !editorRole()) this.editing = null;
    const finishing = !note.done;
    const next = finishing && note.repeat ? { ...note, id: newId(), due: nextDue(note), done: false, doneAt: null, created: today(), createdAt: Date.now() } : null;
    this.change(cx, (notes) => [
      ...notes.map((n) => (n.id === note.id ? { ...n, done: finishing, doneAt: finishing ? today() : null } : n)),
      ...(next ? [next] : []),
    ]);
    if (next) this.offerUndo(`Next one is due ${dueLabel(next.due).toLowerCase()}`, null, cx);
    if (inEditor && editorRole()) this.stopEditing(cx);
  }

  offerUndo(message, restore, cx) {
    this.undo = { message, restore, until: Date.now() + UNDO_MS };
    cx.notify();
  }

  runUndo(cx) {
    const undo = this.undo;
    this.undo = null;
    if (undo?.restore) this.changeDoc(cx, undo.restore);
    else cx.notify();
  }

  remove(id, cx) {
    const note = this.notes.find((n) => n.id === id);
    if (!note) return;
    if (this.editing === id) this.editing = null;
    this.change(cx, (notes) => notes.filter((n) => n.id !== id));
    this.offerUndo(`Deleted "${plain(note.text)}"`, (doc) => ({ ...doc, notes: doc.notes.some((n) => n.id === id) ? doc.notes : [...doc.notes, note] }), cx);
  }

  askDelete(target, cx) {
    if (editorRole()) {
      setShared(DELETE_KEY, { ...target, at: Date.now() });
      this.stopEditing(cx);
      return;
    }
    this.deleting = target;
    cx.notify();
  }

  confirmDelete(cx) {
    const target = this.deleting;
    this.deleting = null;
    if (target?.id) this.remove(target.id, cx);
    else if (target?.done) this.clearDone(cx);
    else cx.notify();
  }

  editorRoot(t) {
    const note = this.notes.find((n) => n.id === this.editing);
    return h_flex().id("post-its-editor").size_full().p(24).bg("#00000080").items_center().justify_center().text_size(13).track_focus(this.handle)
      .on_size_change((size, cx) => { this.height = size.height / (Number(settings().zoom) || 1); cx.notify(); })
      .on_key_down((e, cx) => {
        const format = this.focusedField && FORMATS.find((f) => f.keys === e.keystroke);
        if (format) { cx.stop_propagation(); this.toggleMark(this.focusedField, format.mark, cx); return; }
        if (e.key !== "escape") return;
        cx.stop_propagation();
        if (this.picker) { this.picker = null; cx.notify(); }
        else if (this.creating) { this.creating = null; cx.notify(); }
        else this.stopEditing(cx);
      })
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => this.stopEditing(cx))
      .when(Boolean(note), (el) => el.child(this.editor(note, t)));
  }

  deleteDialog(t) {
    const target = this.deleting;
    const note = target.id && this.notes.find((n) => n.id === target.id);
    const count = this.notes.filter((n) => n.done).length;
    const title = note ? "Delete this post-it?" : `Delete ${count} done post-it${count === 1 ? "" : "s"}?`;
    const button = (id, text, danger, onClick) => div().id(id).px(12).py(5).rounded(6).cursor_pointer().text_size(12).font_weight(600)
      .bg(danger ? BADGE.urgent : t.hover).text_color(danger ? "#ffffff" : t.foreground)
      .hover((s) => s.bg(danger ? LATE_INK : t.border))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(text);
    return h_flex().id("delete-confirm").absolute().top(0).left(0).right(0).bottom(0).items_center().justify_center().bg("#00000080")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.deleting = null; cx.notify(); })
      .child(v_flex().id("delete-confirm-card").w(340).max_w_full().p(16).gap(10).rounded(10).bg(t.raised).border_1().border_color(t.border).shadow_lg()
        .on_click((_e, cx) => cx.stop_propagation())
        .child(div().text_size(14).font_weight(700).text_color(t.foreground).child(title))
        .when(Boolean(note), (el) => el.child(div().px(10).py(6).rounded(6).bg(this.noteColor(note)).text_size(12.5).text_color(this.paper(note).ink)
          .truncate().child(plain(note.text))))
        .child(div().text_size(12).text_color(t.dim).child("You can undo it for 10 seconds afterwards."))
        .child(h_flex().gap(8).justify_end()
          .child(button("delete-cancel", "Cancel", false, (cx) => { this.deleting = null; cx.notify(); }))
          .child(button("delete-ok", "Delete", true, (cx) => this.confirmDelete(cx)))));
  }

  clearDone(cx) {
    const cleared = this.notes.filter((n) => n.done);
    if (!cleared.length) return;
    this.change(cx, (notes) => notes.filter((n) => !n.done));
    this.offerUndo(`Cleared ${cleared.length} done note${cleared.length === 1 ? "" : "s"}`, (doc) => {
      const ids = new Set(doc.notes.map((n) => n.id));
      return { ...doc, notes: [...doc.notes, ...cleared.filter((n) => !ids.has(n.id))] };
    }, cx);
  }

  chip(id, text, color, on, t, onClick, paper = true) {
    const solid = color === NOTE_YELLOW ? INK : color;
    return div().id(id).flex_none().px(7).py(1).rounded(9).text_size(10.5).font_weight(on ? 700 : 500).cursor_pointer()
      .when(paper, (el) => el.bg(on ? solid : INK_WASH).text_color(on ? "#ffffff" : INK)
        .hover((s) => s.bg(on ? solid : INK_WASH_HOVER)))
      .when(!paper, (el) => el.bg(on ? tint(color, "33", t.selected) : t.raised).border_1()
        .border_color(on ? tint(color, "99", t.input) : t.border).text_color(on ? t.foreground : t.muted)
        .hover((s) => s.text_color(t.foreground)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(text);
  }

  tagBadge(name, t, filterId = null) {
    const info = tagInfo(name);
    return div().id(`badge-${name}-${filterId ?? "plain"}`).flex_none().px(5).rounded(4).text_size(10).font_weight(700)
      .when(Boolean(filterId), (el) => el.cursor_pointer().tooltip(`Show only ${info ? info.label : `#${name}`} notes`)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.filter = { ...this.filter, tag: name }; cx.notify(); }))
      .bg(info ? BADGE[name] : INK_WASH).text_color(info ? "#ffffff" : INK)
      .child(info ? info.label.toUpperCase() : `#${name}`);
  }

  paper(note) {
    if (note.tags?.includes("urgent")) return PAPER.urgent;
    if (note.tags?.includes("priority")) return PAPER.priority;
    return COLORS.find((c) => c.key === note.color) ?? COLORS[0];
  }

  noteColor(note) {
    return this.paper(note).bg;
  }

  checkbox(note, t) {
    const color = this.noteColor(note);
    return div().id(`check-${note.id}`).mt(2).size(14).flex_none().rounded(4).border(1.5).cursor_pointer()
      .border_color(note.done ? t.muted : this.paper(note).soft)
      .flex().items_center().justify_center()
      .when(note.done, (el) => el.child(div().size(6).rounded(1).bg(t.muted)))
      .hover((s) => s.bg(note.done ? tint(color, "33") : INK_WASH))
      .tooltip(note.done ? "Not done" : "Done")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.toggleDone(note, cx); });
  }

  pinButton(note, ink) {
    return div().id(`pin-${note.id}`).absolute().top(7).right(7).p(3).rounded(4).cursor_pointer()
      .text_color(note.pinned ? ink.ink : `${ink.soft}80`)
      .when(note.pinned, (el) => el.bg(INK_WASH))
      .hover((s) => s.bg(INK_WASH_HOVER).text_color(ink.ink))
      .tooltip(note.pinned ? "Unpin" : "Pin to the top")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.update(note.id, { pinned: !note.pinned }, cx); })
      .child(svg("mods/workspace-chrome/pin.svg").size(12));
  }

  detailLines(note, t, ink) {
    const lines = note.details.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim());
    const shown = note.size ? lines : lines.slice(0, DETAIL_LINES);
    return v_flex().gap(1).text_size(11.5).text_color(note.done ? t.muted : ink.soft)
      .children(shown.map((line) => {
        const text = line.replace(BULLET, "");
        const body = formatted(text)
          ? this.richText(text, t, 3)
          : LONG_WORD.test(text)
          ? h_flex().flex_1().min_w(0).flex_wrap().children(wrapPieces(text).map(({ piece, last }) => div().max_w_full().whitespace_normal().when(last, (el) => el.mr(3)).child(piece)))
          : div().flex_1().min_w(0).whitespace_normal().child(text);
        const struck = body.when(note.done, (el) => el.line_through());
        return BULLET.test(line) ? h_flex().gap(5).items_start().child(div().flex_none().child("•")).child(struck) : struck;
      }))
      .when(lines.length > shown.length, (el) => el.child(div().text_size(10.5).font_weight(700).child(`+${lines.length - shown.length} more`)));
  }

  toggleMark(field, mark, cx) {
    const value = field.value();
    const range = field.selected_range();
    let start = Math.min(range.start, range.end);
    let end = Math.max(range.start, range.end);
    const n = mark.length;
    const selected = value.slice(start, end);
    if (start >= n && value.slice(start - n, start) === mark && value.slice(end, end + n) === mark) {
      field.set_selected_range({ start: start - n, end: end + n });
      field.replace(selected);
      field.set_selected_range({ start: start - n, end: end - n });
    } else if (selected.length > 2 * n && selected.startsWith(mark) && selected.endsWith(mark)) {
      field.replace(selected.slice(n, -n));
      field.set_selected_range({ start, end: end - 2 * n });
    } else {
      while (start < end && /\s/.test(value[start])) start += 1;
      while (end > start && /\s/.test(value[end - 1])) end -= 1;
      field.set_selected_range({ start, end });
      field.replace(`${mark}${value.slice(start, end)}${mark}`);
      field.set_selected_range({ start: start + n, end: end + n });
    }
    field.focus();
    cx.notify();
  }

  toggleBullets(field, cx) {
    const value = field.value();
    const range = field.selected_range();
    const start = value.lastIndexOf("\n", Math.min(range.start, range.end) - 1) + 1;
    const stop = value.indexOf("\n", Math.max(range.start, range.end));
    const end = stop === -1 ? value.length : stop;
    const lines = value.slice(start, end).split("\n");
    const bulleted = lines.every((line) => !line.trim() || BULLET.test(line));
    const block = lines.map((line) => (!line.trim() ? line : bulleted ? line.replace(BULLET, "") : `- ${line}`)).join("\n");
    field.set_selected_range({ start, end });
    field.replace(block);
    field.set_selected_range({ start, end: start + block.length });
    field.focus();
    cx.notify();
  }

  formatBar(id, fields, colors) {
    const field = fields.includes(this.activeField) ? this.activeField : fields.at(-1);
    const multiline = field === this.details || field === this.draftDetails;
    const tool = (key, tip, glyph, onClick) => div().id(`${id}-${key}`).h(22).min_w(24).px(5).flex().items_center().justify_center()
      .rounded(4).cursor_pointer().border_1().border_color(colors.line).text_size(12).text_color(colors.fg)
      .hover((s) => s.bg(colors.hover))
      .tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(glyph);
    const glyphs = {
      bold: div().font_family(STYLED_FONT).font_weight(800).child("B"),
      italic: div().font_family(STYLED_FONT).italic().child("I"),
      strike: div().line_through().font_weight(600).child("S"),
      code: div().font_family(settings().font_family ?? "JetBrains Mono").text_size(11).child("</>"),
    };
    return h_flex().gap(3).items_center().flex_wrap()
      .children(FORMATS.map((f) => tool(f.key, f.tip, glyphs[f.key], (cx) => this.toggleMark(field, f.mark, cx))))
      .when(multiline, (el) => el.child(tool("bullets", "Bulleted list", div().font_weight(800).child("\u2022 \u2014"), (cx) => this.toggleBullets(field, cx))))
      .child(div().ml(4).text_size(10.5).text_color(colors.dim).child(multiline ? "Formats the details" : "Formats the text"));
  }

  richText(text, t, space) {
    const words = [[]];
    for (const run of inlineRuns(text)) {
      run.text.split(/(\s+)/).forEach((part, i) => {
        if (i % 2) words.push([]);
        else if (part) words.at(-1).push({ ...run, text: part });
      });
    }
    const piece = (run, text) => div().max_w_full().whitespace_normal()
      .when(Boolean(run.bold || run.italic) && !run.code, (el) => el.font_family(STYLED_FONT))
      .when(Boolean(run.bold), (el) => el.font_weight(700))
      .when(Boolean(run.italic), (el) => el.italic())
      .when(Boolean(run.strike), (el) => el.line_through())
      .when(Boolean(run.code), (el) => el.px(3).rounded(3).bg("#0000001a").font_family(settings().font_family ?? "JetBrains Mono"))
      .child(text);
    return h_flex().flex_1().min_w(0).flex_wrap().items_baseline()
      .children(words.filter((word) => word.length).map((word, i, all) => h_flex().max_w_full().flex_wrap().items_baseline()
        .when(i < all.length - 1, (el) => el.mr(space))
        .children(word.flatMap((run) => (LONG_WORD.test(run.text) ? wrapPieces(run.text).map(({ piece: p }) => p) : [run.text]).map((p) => piece(run, p))))));
  }

  sizeOf(note) {
    const live = this.resizing?.id === note.id && this.resizing.w ? this.resizing : null;
    return live ? { w: live.w, h: live.h } : note.size ?? null;
  }

  pressCard(note, e, cx) {
    this.cardDragged = false;
    if (note.done) return;
    this.noteDrag = { id: note.id, x: e.position.x, y: e.position.y, moved: false };
    cx.notify();
  }

  pressGrip(note, e, cx) {
    cx.stop_propagation();
    this.cardDragged = false;
    if (e.click_count >= 2) {
      this.resizing = null;
      this.update(note.id, { size: null }, cx);
      return;
    }
    const box = this.cardBoxes?.[note.id] ?? { width: CARD_W, height: CARD_MIN_H };
    this.resizing = { id: note.id, x: e.position.x, y: e.position.y, startW: box.width, startH: box.height, w: null, h: null };
    cx.notify();
  }

  moveOnBoard(e, cx) {
    if (!this.resizing && !this.noteDrag) return;
    if (e.pressed_button !== "left") { this.releaseOnBoard(cx); return; }
    if (this.resizing) {
      const r = this.resizing;
      r.w = Math.round(clamp(r.startW + e.position.x - r.x, CARD_MIN_W, CARD_MAX_W));
      r.h = Math.round(clamp(r.startH + e.position.y - r.y, CARD_MIN_H, CARD_MAX_H));
      cx.notify();
      return;
    }
    const drag = this.noteDrag;
    if (!drag.moved && Math.hypot(e.position.x - drag.x, e.position.y - drag.y) < DRAG_START) return;
    drag.moved = true;
    cx.notify();
  }

  releaseOnBoard(cx) {
    const resizing = this.resizing;
    const drag = this.noteDrag;
    this.resizing = null;
    this.noteDrag = null;
    if (resizing?.w) {
      this.cardDragged = true;
      this.update(resizing.id, { size: { w: resizing.w, h: resizing.h } }, cx);
      return;
    }
    if (drag?.moved) {
      this.cardDragged = true;
      this.dropNote(drag.id, cx);
    }
    cx.notify();
  }

  dropNote(id, cx) {
    const note = this.notes.find((n) => n.id === id);
    const over = this.overCard && this.overCard.id !== id ? this.overCard : null;
    const to = over?.section ?? this.overSection;
    if (!note || !to) return;
    const from = placeOf(note);
    if (to !== from && to !== "pinned" && sectionOf(note) !== to) {
      notify({ title: "Change its due date to move it there", body: "Date sections follow each post-it's due date.", level: "info", timeout: 3000 });
      return;
    }
    const pinned = to === "pinned";
    const members = this.notes.filter((n) => !n.done && n.id !== id && placeOf(n) === to).sort(byPlace);
    const at = over ? members.findIndex((n) => n.id === over.id) : -1;
    members.splice(at < 0 ? members.length : at + (over.after ? 1 : 0), 0, note);
    const ranks = new Map(members.map((n, i) => [n.id, i]));
    this.change(cx, (notes) => notes.map((n) => (ranks.has(n.id) ? { ...n, rank: ranks.get(n.id), ...(n.id === id ? { pinned } : {}) } : n)));
  }

  grip(note, ink) {
    return div().id(`grip-${note.id}`).absolute().bottom(0).right(0).size(16).cursor_nwse_resize()
      .tooltip("Drag to resize, double-click to reset")
      .on_mouse_down("left", (e, cx) => this.pressGrip(note, e, cx))
      .on_click((_e, cx) => cx.stop_propagation())
      .child(div().absolute().bottom(4).right(4).size(7).border_r(2).border_b(2).border_color(`${ink.soft}99`).rounded_br(2));
  }

  card(note, t) {
    const color = this.noteColor(note);
    const section = note.due ? sectionOf(note) : null;
    const ink = this.paper(note);
    const dueColor = note.done ? t.muted : section === "overdue" ? ink.late : ink.soft;
    const size = this.sizeOf(note);
    const drag = this.noteDrag?.moved ? this.noteDrag : null;
    const over = drag && this.overCard?.id === note.id && drag.id !== note.id ? this.overCard : null;
    this.cardBoxes = this.cardBoxes ?? {};
    return h_flex().id(`note-${note.id}`).flex_none().relative().w(size?.w ?? CARD_W).min_h(CARD_MIN_H).pl(10).pr(note.done ? 12 : 28).py(10).gap(8).items_start().rounded(6)
      .when(Boolean(size), (el) => el.h(size.h))
      .bg(note.done ? tint(color, "1f") : color).border_1().border_color(note.done ? tint(color, "40") : "#00000026")
      .when(!note.done, (el) => el.shadow_md())
      .when(drag?.id === note.id, (el) => el.opacity(0.45))
      .cursor_pointer().hover((s) => s.border_color(note.done ? tint(color, "66") : ink.soft))
      .on_size_change((box) => { this.cardBoxes[note.id] = box; })
      .on_hover((hovered, cx) => {
        if (hovered) this.overCard = { id: note.id, section: placeOf(note), after: this.overCard?.id === note.id ? this.overCard.after : false };
        else if (this.overCard?.id === note.id) this.overCard = null;
        this.hoverCard = hovered ? note.id : this.hoverCard === note.id ? null : this.hoverCard;
        cx.notify();
      })
      .on_mouse_move((e, cx) => {
        const after = e.local_position.x > (this.cardBoxes[note.id]?.width ?? CARD_W) / 2;
        if (this.overCard?.id === note.id && this.overCard.after !== after) { this.overCard.after = after; if (this.noteDrag?.moved) cx.notify(); }
      })
      .on_mouse_down("left", (e, cx) => this.pressCard(note, e, cx))
      .on_click((_e, cx) => {
        if (this.cardDragged) { this.cardDragged = false; return; }
        this.openEditor(note);
      })
      .when(Boolean(over), (el) => el.child(div().absolute().top(0).bottom(0).w(3).rounded(2).bg(t.accent).when(over.after, (b) => b.right(-7)).when(!over.after, (b) => b.left(-7))))
      .when(!note.done, (el) => el.child(this.pinButton(note, ink)))
      .child(this.checkbox(note, t))
      .child(this.clipped(note, size, v_flex().flex_none().w_full().gap(3)
        .child(div().whitespace_normal().text_size(13.5).font_weight(500).text_color(note.done ? t.muted : ink.ink)
          .when(note.done, (el) => el.line_through())
          .child(formatted(note.text) ? this.richText(note.text, t, 4) : note.text))
        .when(Boolean(note.details), (el) => el.child(this.detailLines(note, t, ink)))
        .when(Boolean(note.due) || Boolean(note.tags?.length) || Boolean(note.issue) || Boolean(note.repeat), (el) => el.child(h_flex().gap(5).flex_wrap().items_center().text_size(10.5)
          .when(Boolean(note.due) && !note.done, (el) => el.child(div().flex_none().font_weight(section === "overdue" ? 800 : 700).text_color(dueColor).child(dueLabel(note.due))))
          .when(Boolean(note.repeat) && !note.done, (el) => el.child(div().flex_none().px(5).rounded(4).bg(INK_WASH).text_size(10).font_weight(700)
            .text_color(ink.ink).child(repeatLabel(note.repeat))))
          .children((note.tags ?? []).map((name) => this.tagBadge(name, t, note.id)))
          .when(Boolean(note.issue), (el) => el.child(this.issueChip(note, t)))))
        .when(Boolean(note.created), (el) => el.child(div().mt(1).text_size(10).text_color(note.done ? t.dim : `${ink.soft}b3`)
          .child(`Created ${createdLabel(note)}`)))))
      .when(Boolean(size) && this.overflowing?.has(note.id), (el) => el.child(h_flex().absolute().left(0).right(0).bottom(0).h(30).pl(36).items_center().rounded_b(6)
        .bg(note.done ? tint(color, "1f") : color).text_size(11).font_weight(700).text_color(note.done ? t.muted : ink.soft)
        .tooltip("Click to see all, or drag the corner to make it bigger").child("... more")))
      .when(!note.done && (this.hoverCard === note.id || this.resizing?.id === note.id), (el) => el.child(this.grip(note, ink)));
  }

  clipped(note, size, content) {
    if (!size) return content.flex_1().min_w(0);
    this.overflowing = this.overflowing ?? new Set();
    this.clipHeights = this.clipHeights ?? {};
    this.contentHeights = this.contentHeights ?? {};
    const check = (cx) => {
      const over = (this.contentHeights[note.id] ?? 0) > (this.clipHeights[note.id] ?? Infinity) + 1;
      if (over === this.overflowing.has(note.id)) return;
      if (over) this.overflowing.add(note.id); else this.overflowing.delete(note.id);
      cx.notify();
    };
    return v_flex().id(`clip-${note.id}`).flex_1().min_w(0).h_full().overflow_hidden()
      .on_size_change((box, cx) => { this.clipHeights[note.id] = box.height; check(cx); })
      .child(content.id(`content-${note.id}`).on_size_change((box, cx) => { this.contentHeights[note.id] = box.height; check(cx); }));
  }

  swatches(idPrefix, selected, locked, ring, onPick, fallback = "yellow") {
    return h_flex().gap(5).items_center()
      .when(locked, (el) => el.opacity(0.4))
      .children(COLORS.map((c) => {
        const on = (selected ?? fallback) === c.key;
        return div().id(`${idPrefix}-${c.key}`).size(16).flex_none().rounded(8).bg(c.bg).border(2)
          .border_color(on && !locked ? ring : "#00000026")
          .tooltip(locked ? "Urgent and priority notes take their tag's colour" : c.label)
          .when(!locked, (el) => el.cursor_pointer().hover((s) => s.border_color(ring)))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); if (!locked) onPick(c.key, cx); });
      }));
  }

  dueOptions() {
    return [
      ["today", "Today", today()],
      ["tomorrow", "Tomorrow", addDays(today(), 1)],
      ["fri", "Friday", nextWeekday(5)],
      ["mon", "Next Mon", addDays(nextWeekday(1), nextWeekday(1) === today() ? 7 : 0)],
      ["none", "No date", null],
    ];
  }

  dueChips(note, t) {
    return h_flex().gap(4).flex_wrap().children(this.dueOptions().map(([key, text, due]) =>
      this.chip(`due-${key}-${note.id}`, text, NOTE_YELLOW, (note.due ?? null) === due, t, (cx) => {
        if (due) this.calendar.set_value(due);
        this.update(note.id, { due }, cx);
      })));
  }

  calendarGrid(key, calendar, due, onPick) {
    const month = calendar.month();
    const weeks = calendar.month_days()[0] ?? [];
    const now = today();
    const arrow = (id, way, onClick) => div().id(id).p(3).rounded(4).cursor_pointer().text_color(INK_SOFT)
      .hover((s) => s.bg(INK_WASH).text_color(INK))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(); cx.notify(); })
      .child(svg(chevron(way)).size(10));
    return v_flex().gap(2).p(6).rounded(6).bg(FIELD).border_1().border_color(INK_WASH_HOVER).text_color(INK)
      .child(h_flex().items_center().text_size(11)
        .child(arrow(`cal-prev-${key}`, "left", () => calendar.prev_month()))
        .child(div().flex_1().text_center().font_weight(700).child(`${MONTHS[month - 1]} ${calendar.year()}`))
        .child(arrow(`cal-next-${key}`, "right", () => calendar.next_month())))
      .child(h_flex().children(["S", "M", "T", "W", "T", "F", "S"].map((d) =>
        div().flex_1().text_center().text_size(9.5).text_color(INK_SOFT).child(d))))
      .children(weeks.map((week) => h_flex().children(week.map((day) => {
        const picked = day === due;
        const inMonth = Number(day.slice(5, 7)) === month;
        return div().id(`cal-${key}-${day}`).flex_1().h(20).flex().items_center().justify_center().rounded(4)
          .text_size(10.5).cursor_pointer()
          .text_color(picked ? "#ffffff" : !inMonth ? "#00000040" : day < now ? "#00000073" : INK)
          .when(picked, (el) => el.bg(INK).font_weight(800))
          .when(!picked && day === now, (el) => el.border_1().border_color(INK))
          .when(!picked, (el) => el.hover((s) => s.bg(INK_WASH)))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            cx.stop_propagation();
            calendar.set_value(day);
            onPick(day, cx);
          })
          .child(String(Number(day.slice(8))));
      }))));
  }

  editor(note, t) {
    const color = this.noteColor(note);
    const custom = this.customTags();
    const ink = this.paper(note);
    const label = (text) => div().text_size(9.5).font_weight(800).text_color(ink.soft).child(text);
    const action = (id, text, danger, onClick) => div().id(id).px(8).py(3).rounded(5).cursor_pointer().text_size(11.5)
      .bg(danger ? BADGE.urgent : INK_WASH).text_color(danger ? "#ffffff" : INK)
      .hover((s) => s.bg(danger ? LATE_INK : INK_WASH_HOVER))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(text);
    const room = Math.max(240, (this.height ?? 700) - 48);
    const fits = this.editorHeight ? Math.min(this.editorHeight + 2, room) : room;
    const body = v_flex().id(`edit-body-${note.id}`).flex_none().w_full().p(12).gap(7)
      .on_size_change((size, cx) => {
        const height = size.height / (Number(settings().zoom) || 1);
        if (Math.abs(height - (this.editorHeight ?? 0)) > 1) { this.editorHeight = height; cx.notify(); }
      })
      .child(div().id(`edit-text-${note.id}`).h(30).px(8).flex().items_center().rounded(6).bg(t.background)
        .border_1().border_color(t.input).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Input.new(this.edit).h_full().w_full().text_size(12.5).text_color(t.foreground)))
      .child(label(tagColored(note.tags) ? "COLOUR (SET BY TAG)" : "COLOUR"))
      .child(this.swatches(`color-${note.id}`, note.color, tagColored(note.tags), ink.ink, (key, cx) => this.update(note.id, { color: key }, cx)))
      .child(label("TAGS"))
      .child(h_flex().gap(4).flex_wrap()
        .children(TAGS.map((tag) => this.chip(`tag-${tag.name}-${note.id}`, tag.label, BADGE[tag.name], Boolean(note.tags?.includes(tag.name)), t,
          (cx) => this.toggleTag(note, tag.name, cx))))
        .children(custom.map((name) => this.chip(`tag-${name}-${note.id}`, `#${name}`, INK_SOFT, Boolean(note.tags?.includes(name)), t,
          (cx) => this.toggleTag(note, name, cx)))))
      .child(label("DETAILS"))
      .child(this.formatBar(`format-${note.id}`, [this.edit, this.details], { fg: ink.ink, dim: ink.soft, line: INK_WASH_HOVER, hover: INK_WASH }))
      .child(div().id(`edit-details-${note.id}`).px(8).py(6).rounded(6).bg(t.background).border_1().border_color(t.input).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Textarea.new(this.details).w_full().text_size(12).text_color(t.foreground)))
      .when(linearOn(), (el) => el.child(this.issueEditor(note, t, label, action)))
      .child(label("REPEAT"))
      .child(h_flex().gap(4).flex_wrap().children(REPEATS.map((r) => this.chip(`repeat-${r.key ?? "never"}-${note.id}`, r.label, NOTE_YELLOW,
        (note.repeat ?? null) === r.key, t, (cx) => this.update(note.id, { repeat: r.key }, cx)))))
      .child(label(note.due ? `DUE ${dueLabel(note.due).toUpperCase()}, ${note.due}` : "DUE"))
      .child(this.dueChips(note, t))
      .child(this.calendarGrid(note.id, this.calendar, note.due, (day, cx) => this.update(note.id, { due: day }, cx)))
      .child(h_flex().gap(6).items_center()
        .child(action(`edit-done-${note.id}`, note.done ? "Not done" : "Done", false, (cx) => this.toggleDone(note, cx)))
        .when(!note.done, (el) => el.child(action(`edit-pin-${note.id}`, note.pinned ? "Unpin" : "Pin", false, (cx) => this.update(note.id, { pinned: !note.pinned }, cx))))
        .child(action(`edit-delete-${note.id}`, "Delete", true, (cx) => this.askDelete({ id: note.id }, cx)))
        .child(div().flex_1())
        .child(action(`edit-close-${note.id}`, "Close", false, (cx) => this.stopEditing(cx))));
    return v_flex().id(`edit-${note.id}`).flex_none().w(Math.max(EDIT_W, note.size?.w ?? 0)).max_w_full().h(fits).overflow_y_scrollbar().rounded(8)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => cx.stop_propagation())
      .bg(color).border_1().border_color(ink.soft).text_color(ink.ink).shadow_lg()
      .child(body);
  }

  section(key, title, notes, t) {
    const color = key === "pinned" ? t.accent : key === "overdue" ? t.blocked : key === "today" ? NOTE_YELLOW : t.dim;
    const target = this.noteDrag?.moved && !this.overCard && this.overSection === key;
    return v_flex().id(`section-${key}`).flex_none().rounded(8)
      .on_hover((hovered) => { if (hovered) this.overSection = key; else if (this.overSection === key) this.overSection = null; })
      .when(target, (el) => el.bg(t.hover))
      .child(h_flex().mt(18).mb(8).gap(6).items_center()
        .child(div().text_size(10.5).font_weight(800).text_color(color).child(title))
        .child(div().text_size(10.5).text_color(t.dim).child(String(notes.length))))
      .child(this.wall(notes, t));
  }

  wall(notes, t) {
    return h_flex().flex_wrap().gap(10).items_start().children(notes.map((note) => this.card(note, t)));
  }

  doneSection(done, t) {
    return v_flex().flex_none()
      .child(h_flex().id("done-header").mt(22).mb(8).gap(6).items_center().cursor_pointer()
        .on_click((_e, cx) => {
          this.showDone = !this.showDone;
          localStorage.setItem("post-its.showDone", JSON.stringify(this.showDone));
          cx.notify();
        })
        .child(div().text_size(10.5).font_weight(800).text_color(t.dim).child("DONE"))
        .child(div().text_size(10.5).text_color(t.dim).child(String(done.length)))
        .child(svg(chevron(this.showDone ? "down" : "right")).size(10).text_color(t.dim))
        .when(this.showDone, (el) => el.child(div().id("clear-done").px(6).rounded(4).text_size(10.5).cursor_pointer()
          .text_color(t.dim)
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.askDelete({ done: true }, cx); })
          .child("Clear"))))
      .when(this.showDone, (el) => el.child(this.wall(done, t)));
  }

  filtering() {
    return Boolean(this.search.value().trim() || this.filter.tag || this.filter.color || this.filter.linked);
  }

  matches(note) {
    const { tag, color, linked } = this.filter;
    if (tag && !note.tags?.includes(tag)) return false;
    if (color && (tagColored(note.tags) || (note.color ?? "yellow") !== color)) return false;
    if (linked && !note.issue) return false;
    const query = this.search.value().trim().toLowerCase();
    if (!query) return true;
    const haystack = [plain(note.text), plain(note.details), note.text, note.details, ...(note.tags ?? []), note.issue?.identifier, note.issue?.title].filter(Boolean).join(" ").toLowerCase();
    return query.split(/\s+/).every((word) => haystack.includes(word));
  }

  filterBar(t, shown, total) {
    const { tag, color, linked } = this.filter;
    const set = (fields) => (cx) => { this.filter = { ...this.filter, ...fields }; cx.notify(); };
    const tags = [...TAGS.map((x) => [x.name, x.label, x.color]), ...this.customTags().map((name) => [name, `#${name}`, t.accent])];
    return h_flex().flex_1().min_w(0).gap(10).flex_wrap().items_center()
      .child(div().text_size(10.5).font_weight(800).text_color(this.filtering() ? t.accent : t.dim).child("FILTERS"))
      .child(div().id("post-its-search").w(220).h(28).px(8).flex().items_center().rounded(6).bg(t.background)
        .border_1().border_color(t.input).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Input.new(this.search).h_full().w_full().text_size(12).text_color(t.foreground)))
      .child(h_flex().gap(4).flex_wrap().items_center()
        .children(tags.map(([name, text, c]) => this.chip(`filter-tag-${name}`, text, c, tag === name, t, set({ tag: tag === name ? null : name }), false))))
      .child(this.swatches("filter-color", color, false, t.foreground, (key, cx) => set({ color: color === key ? null : key })(cx), null))
      .when(linearOn(), (el) => el.child(this.chip("filter-linked", "Linked to Linear", LINEAR_PURPLE, linked, t, set({ linked: !linked }), false)))
      .when(this.filtering(), (el) => el
        .child(div().text_size(11).text_color(t.dim).child(`Showing ${shown} of ${total}`))
        .child(div().id("filter-clear").px(6).rounded(4).cursor_pointer().text_size(11).text_color(t.muted)
          .hover((s) => s.text_color(t.foreground).bg(t.hover))
          .on_click((_e, cx) => { this.search.set_value(""); this.filter = { tag: null, color: null, linked: false }; cx.notify(); })
          .child("Clear filters")));
  }

  undoBar(t) {
    const undo = this.undo;
    return h_flex().id("post-its-undo").flex_none().mx(20).mb(6).h(34).px(12).gap(10).items_center().rounded(8)
      .bg(t.popover ?? t.raised).border_1().border_color(t.border).shadow_md()
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(undo.message))
      .when(Boolean(undo.restore), (el) => el.child(div().id("undo-button").px(10).py(3).rounded(5).cursor_pointer()
        .bg(t.accent).text_color(t.accent_foreground).text_size(12).font_weight(700).hover((s) => s.opacity(0.88))
        .on_click((_e, cx) => this.runUndo(cx)).child("Undo")))
      .child(div().id("undo-dismiss").p(4).rounded(4).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.undo = null; cx.notify(); })
        .child(svg("mods/workspace-chrome/x.svg").size(11)));
  }

  body(t) {
    if (!this.loaded) return div().px(20).py(14).text_size(12.5).text_color(t.dim).child("Loading...");
    const all = this.notes;
    const visible = all.filter((n) => this.matches(n));
    const open = visible.filter((n) => !n.done).sort(byPlace);
    const done = visible.filter((n) => n.done).sort((a, b) => (b.doneAt ?? "").localeCompare(a.doneAt ?? ""));
    if (!all.length) {
      return v_flex().px(20).py(14).gap(4).text_size(12.5).text_color(t.dim)
        .child(div().child("No post-its yet. Click New post-it to add one."));
    }
    if (!visible.length) {
      return div().px(20).py(14).text_size(12.5).text_color(t.dim).child("No notes match these filters.");
    }
    const pinned = open.filter((n) => n.pinned);
    return v_flex().id("post-its-board").pb(20)
      .on_window_mouse_move((e, cx) => this.moveOnBoard(e, cx))
      .on_window_mouse_up("left", (_e, cx) => this.releaseOnBoard(cx))
      .child(v_flex().px(20)
      .when(pinned.length > 0, (el) => el.child(this.section("pinned", "PINNED", pinned, t)))
      .children(SECTIONS.map((s) => [s, open.filter((n) => !n.pinned && sectionOf(n) === s.key)])
        .filter(([, notes]) => notes.length)
        .map(([s, notes]) => this.section(s.key, s.title, notes, t)))
      .when(done.length > 0, (el) => el.child(this.doneSection(done, t))));
  }

  rail(t) {
    const open = this.notes.filter((n) => !n.done);
    const overdue = open.filter((n) => sectionOf(n) === "overdue").length;
    const dueToday = open.filter((n) => sectionOf(n) === "today").length;
    const count = (n, color, tip) => v_flex().id(`rail-${tip}`).items_center().gap(2).tooltip(tip)
      .child(div().size(8).rounded(4).bg(color))
      .child(div().text_size(10).text_color(t.muted).child(String(n)));
    return v_flex().id("post-its").size_full().bg(t.chrome).pt(10).gap(10).items_center()
      .on_size_change((size, cx) => { this.width = size.width; cx.notify(); })
      .tooltip("Post-its: widen this pane to see them")
      .child(div().size(12).rounded(2).bg(NOTE_YELLOW))
      .child(div().text_size(11.5).font_weight(700).text_color(t.foreground).child(String(open.length)))
      .when(overdue > 0, (el) => el.child(count(overdue, t.blocked, "Overdue")))
      .when(dueToday > 0, (el) => el.child(count(dueToday, NOTE_YELLOW, "Due today")));
  }

  trackProblems(github, cx) {
    const problems = shared(PROBLEMS_KEY) ?? [];
    const keys = problems.flatMap((p) => [p.conflicts ? `${p.id}:conflicts` : null, p.failing.length ? `${p.id}:failing` : null]).filter(Boolean);
    if (!this.problemSeen) this.problemSeen = new Set(JSON.parse(localStorage.getItem("post-its.problemSeen") ?? "[]"));
    if (this.activeView() === github && keys.some((k) => !this.problemSeen.has(k))) {
      this.problemSeen = new Set(keys);
      localStorage.setItem("post-its.problemSeen", JSON.stringify(keys));
    }
    const unseen = keys.filter((k) => !this.problemSeen.has(k)).length;
    const tip = problems.map((p) => `${p.repo.split("/")[1]} #${p.number}: ${[p.conflicts ? "merge conflicts" : null, p.failing.length ? `${p.failing.length === 1 ? p.failing[0] : `${p.failing.length} checks`} failing` : null].filter(Boolean).join(", ")}${p.queued ? " (queued to merge)" : ""}`).join("\n");
    if (problems.length !== (this.fixCount ?? 0) || unseen !== (this.fixUnseen ?? 0) || tip !== this.fixTip) {
      this.fixCount = problems.length;
      this.fixUnseen = unseen;
      this.fixTip = tip;
      cx.notify();
    }
  }

  trackPrs(cx) {
    const { github } = props();
    if (github) this.trackProblems(github, cx);
    const ids = shared(GITHUB_KEY)?.ids;
    if (!github || !ids) return;
    if (!this.prSeen) {
      const saved = localStorage.getItem("post-its.prSeen");
      this.prSeen = new Set(saved ? JSON.parse(saved) : ids);
      if (!saved) localStorage.setItem("post-its.prSeen", JSON.stringify(ids));
    }
    const fresh = ids.filter((id) => !this.prSeen.has(id));
    const viewing = this.activeView() === github;
    const shown = shared(FRESH_PRS_KEY) ?? [];
    if (viewing && fresh.length) {
      setShared(FRESH_PRS_KEY, [...new Set([...shown, ...fresh])]);
      this.prSeen = new Set(ids);
      localStorage.setItem("post-its.prSeen", JSON.stringify(ids));
    } else if (!viewing && shown.length) setShared(FRESH_PRS_KEY, []);
    const count = viewing ? 0 : fresh.length;
    if (count !== (this.newPrs ?? 0)) {
      this.newPrs = count;
      cx.notify();
    }
  }

  activeView() {
    const find = (node) => {
      if (!node || typeof node !== "object") return null;
      if (node.id === props().stack) return node;
      for (const child of node.children ?? []) {
        const hit = find(child);
        if (hit) return hit;
      }
      return null;
    };
    return find(layout())?.active ?? props().terminals;
  }

  switcher(t) {
    const { stack, terminals, notes, github, changes, worktrees, issues, releases } = props();
    const active = this.activeView();
    const open = this.notes.filter((n) => !n.done);
    const githubCounts = shared(GITHUB_KEY);
    const worktreeCounts = shared(WORKTREES_KEY);
    const ciCounts = shared(CI_KEY);
    const issueCounts = shared(ISSUES_KEY);
    const releaseCounts = shared(RELEASES_KEY);
    const overdue = open.filter((n) => sectionOf(n) === "overdue").length;
    const urgentCount = open.filter((n) => n.tags?.includes("urgent")).length;
    const shownSpace = spaces().find((sp) => sp.id === focused()?.space);
    const spaceTabs = new Set((shownSpace?.tabs ?? []).map((tab) => tab.id));
    const terminalPanes = panes().filter((p) => p.terminal && spaceTabs.has(p.tab));
    const agentPanes = terminalPanes.filter((p) => p.status);
    const shellCount = terminalPanes.length - agentPanes.length;
    const agentIcon = (size) => svg("icons/agent.svg").size(size);
    const shellIcon = (size) => svg("icons/shell.svg").size(size);
    const noteIcon = (size, color) => div().size(size).rounded(2).bg(color);
    const lateIcon = (size) => svg("mods/workspace-chrome/clock.svg").size(size);
    const counts = [
      { view: terminals, items: [
        { key: "agents", tip: "Agent sessions in this space", n: agentPanes.length, icon: agentIcon, color: t.foreground },
        { key: "shells", tip: "Terminals with no agent in this space", n: shellCount, icon: shellIcon, color: t.foreground },
      ] },
      { view: notes, items: [
        { key: "urgent", tip: "Urgent post-its", n: urgentCount, icon: (size) => noteIcon(size - 2, PAPER.urgent.bg), color: t.foreground },
        { key: "other", tip: "Other open post-its", n: open.length - urgentCount, icon: (size) => noteIcon(size - 2, NOTE_YELLOW), color: t.foreground },
        ...(overdue > 0 ? [{ key: "late", tip: "Overdue post-its", n: overdue, icon: lateIcon, color: t.blocked }] : []),
      ] },
      { view: github, items: [
        { key: "github-mine", tip: "Your open PRs and PRs assigned to you", n: githubCounts?.mine ?? 0, icon: (size) => svg("mods/workspace-chrome/git-branch.svg").size(size), color: t.foreground },
        { key: "github-reviews", tip: "PRs from people waiting on your review", n: githubCounts?.reviews ?? 0, icon: (size) => svg("mods/workspace-chrome/git-compare.svg").size(size), color: t.foreground },
        { key: "github-bots", tip: "Bot PRs waiting on your review", n: githubCounts?.bots ?? 0, icon: agentIcon, color: t.foreground },
        ...((ciCounts?.failed ?? 0) > 0 ? [{ key: "github-failing", tip: "Your PRs with failing checks", n: ciCounts.failed, icon: (size) => svg("mods/workspace-chrome/x.svg").size(size), color: t.blocked }] : []),
      ] },
      { view: changes, items: [
        { key: "changes-icon", tip: "What your agents changed, turn by turn", icon: (size) => svg("mods/workspace-chrome/square-pen.svg").size(size), color: t.foreground, iconOnly: true },
      ] },
      { view: worktrees, items: [
        { key: "worktrees-all", tip: "Checkouts of your repos", n: worktreeCounts?.total ?? 0, icon: (size) => svg("mods/workspace-chrome/git-branch.svg").size(size), color: t.foreground },
        ...((worktreeCounts?.ready ?? 0) > 0 ? [{ key: "worktrees-ready", tip: "Worktrees ready to remove", n: worktreeCounts.ready, icon: (size) => svg("mods/workspace-chrome/archive.svg").size(size), color: "#3fb950" }] : []),
      ] },
      { view: issues, items: [
        { key: "issues-started", tip: "Your Linear issues in progress", n: issueCounts?.started ?? 0, icon: (size) => svg("mods/linear-court/linear.svg").size(size), color: t.foreground },
        { key: "issues-todo", tip: "Your Linear issues to do", n: issueCounts?.unstarted ?? 0, icon: (size) => svg("mods/workspace-chrome/circle-check.svg").size(size), color: t.foreground },
        ...((issueCounts?.triage ?? 0) > 0 ? [{ key: "issues-triage", tip: "Unassigned issues in Triage", n: issueCounts.triage, icon: (size) => div().size(size - 4).rounded_full().bg("#d29922"), color: "#d29922" }] : []),
      ] },
      { view: releases, items: [
        { key: "releases-staged", tip: "Changes in staging that ship in the next release", n: releaseCounts?.staged ?? 0, icon: (size) => svg("mods/workspace-chrome/layers.svg").size(size), color: t.foreground },
        ...((releaseCounts?.waiting ?? 0) > 0 ? [{ key: "releases-waiting", tip: "Changes merged to main but not in staging yet", n: releaseCounts.waiting, icon: (size) => svg("mods/workspace-chrome/clock.svg").size(size), color: "#d29922" }] : []),
      ] },
    ];
    const number = (item, fg) => div().text_size(12).font_weight(800).text_color(fg).child(String(item.n));
    const renderCounts = (items) => h_flex().gap(9).items_center().children(items.map((item) => {
      const fg = item.n || item.iconOnly ? item.color : t.dim;
      return item.iconOnly
        ? div().id(`count-${item.key}`).tooltip(item.tip).text_color(fg).child(item.icon(14))
        : h_flex().id(`count-${item.key}`).gap(4).items_center().tooltip(`${item.n} ${item.tip.toLowerCase()}`)
          .text_color(fg).child(item.icon(13)).child(number(item, fg));
    }));
    const labels = { [terminals]: "TERMINALS", [notes]: "POST-ITS", ...(github ? { [github]: "PRS" } : {}), ...(changes ? { [changes]: "DIFFS" } : {}), ...(worktrees ? { [worktrees]: "WORKTREES" } : {}), ...(issues ? { [issues]: "LINEAR" } : {}), ...(releases ? { [releases]: "RELEASES" } : {}) };
    this.viewOrder = this.viewOrder ?? JSON.parse(localStorage.getItem("post-its.viewOrder") ?? "[]");
    const order = [...this.viewOrder.filter((child) => labels[child]), ...Object.keys(labels).filter((child) => !this.viewOrder.includes(child))];
    this.viewLabels = Object.fromEntries(order.map((child) => [child, labels[child]]));
    const prefs = viewPrefs();
    const shown = order.filter((child) => child === terminals || !(prefs.hidden ?? []).includes(child));
    const items = (child) => counts.find((c) => c.view === child).items;
    const drag = this.tabDrag;
    this.tabWidths = this.tabWidths ?? {};
    const endDrag = (_e, cx) => {
      if (!this.tabDrag) return;
      if (this.tabDrag.moved) {
        this.tabDragged = true;
        localStorage.setItem("post-its.viewOrder", JSON.stringify(this.viewOrder));
      }
      this.tabDrag = null;
      cx.notify();
    };
    const moveDrag = (e, cx) => {
      if (!this.tabDrag) return;
      if (e.pressed_button !== "left") { endDrag(e, cx); return; }
      const x = e.local_position.x;
      if (!this.tabDrag.moved && Math.abs(x - this.tabDrag.startX) < TAB_DRAG_START) return;
      this.tabDrag.moved = true;
      const rest = shown.filter((child) => child !== this.tabDrag.child);
      let edge = TAB_BAR_PAD, slot = rest.length;
      for (let i = 0; i < rest.length; i++) {
        const width = this.tabWidths[rest[i]] ?? 0;
        if (x < edge + width / 2) { slot = i; break; }
        edge += width + TAB_GAP;
      }
      rest.splice(slot, 0, this.tabDrag.child);
      if (rest.join() !== shown.join()) this.viewOrder = [...rest, ...order.filter((child) => !shown.includes(child))];
      cx.notify();
    };
    return h_flex().id("view-tabs").size_full().px(TAB_BAR_PAD).gap(TAB_GAP).items_end().bg(t.chrome).border_b(1).border_color(t.border)
      .on_window_mouse_move(moveDrag)
      .on_window_mouse_up("left", endDrag)
      .on_mouse_down("left", (e, cx) => {
        const hit = shown.find((child) => this.tabHover === child);
        if (!hit) return;
        this.tabDragged = false;
        this.tabDrag = { child: hit, startX: e.local_position?.x ?? 0, moved: false };
        cx.notify();
      })
      .children(shown.map((child) => {
        const on = active === child;
        const dragging = drag?.moved && drag.child === child;
        return h_flex().id(`view-${child}`).h(33).px(16).gap(10).items_center().cursor_pointer().rounded_t(9)
          .on_size_change((size) => { this.tabWidths[child] = size.width; })
          .on_hover((hovered) => { if (hovered) this.tabHover = child; else if (this.tabHover === child) this.tabHover = null; })
          .when(on, (el) => el.bg(t.background).border_t(2).border_l(1).border_r(1).border_color(t.accent).mb(-1))
          .when(!on && !dragging, (el) => el.hover((s) => s.bg(t.hover)))
          .when(dragging, (el) => el.bg(on ? t.background : t.hover).opacity(0.75))
          .on_click(() => {
            if (this.tabDragged) { this.tabDragged = false; return; }
            run("layout.select", { stack, child });
          })
          .child(div().text_size(12.5).font_weight(800).text_color(child === github && this.fixUnseen ? FIX_RED : child === github && this.newPrs ? NEW_GREEN : on ? t.foreground : t.muted).child(labels[child]))
          .when(child === github && this.fixCount > 0, (el) => el.child(h_flex().id("fix-prs").flex_none().h(18).px(7).gap(5).items_center().rounded(9)
            .bg(FIX_RED).text_color("#0d1117").text_size(10.5).font_weight(800)
            .tooltip(`Your PRs that need fixing:\n${this.fixTip}`)
            .child(div().size(6).rounded(3).bg("#0d1117").when(this.fixUnseen > 0, (dot) => dot.loop("opacity", { from: 0.3, to: 1, period: 900 })))
            .child(`${this.fixCount} TO FIX`)))
          .when(child === github && this.newPrs > 0, (el) => el.child(h_flex().id("new-prs").flex_none().h(18).px(7).gap(5).items_center().rounded(9)
            .bg(NEW_GREEN).text_color("#0d1117").text_size(10.5).font_weight(800)
            .tooltip(`${this.newPrs} new pull request${this.newPrs === 1 ? "" : "s"} for you since you last looked`)
            .child(div().size(6).rounded(3).bg("#0d1117").loop("opacity", { from: 0.3, to: 1, period: 900 }))
            .child(`${this.newPrs} NEW`)))
          .when(prefs.counts !== false, (el) => el.child(renderCounts(items(child))));
      }))
      .child(div().flex_1())
      .child(div().id("view-settings").flex_none().mb(5).size(26).flex().items_center().justify_center().rounded(6).cursor_pointer()
        .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Choose which views show as tabs")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => openOverlay({ mod: "post-its", kind: "popup", width: 250, height: 96 + 30 * order.length, props: { role: "views" } }))
        .child(svg("mods/workspace-chrome/settings.svg").size(14)));
  }

  viewsMenu(t) {
    const prefs = viewPrefs();
    const hidden = new Set(prefs.hidden ?? []);
    const save = (change) => setShared(VIEW_PREFS_KEY, { ...viewPrefs(), ...change });
    const box = (on, enabled) => div().flex_none().size(14).rounded(3).border_1().border_color(on ? t.accent : t.border)
      .bg(on ? t.accent : "#00000000").when(!enabled, (el) => el.opacity(0.5))
      .flex().items_center().justify_center()
      .when(on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(10).text_color(t.accent_foreground)));
    return v_flex().id("views-menu").size_full().p(8).gap(1).bg(t.raised).border_1().border_color(t.border).rounded(8).text_size(12.5)
      .child(div().px(6).pt(2).pb(6).text_size(10.5).font_weight(800).text_color(t.dim).child("SHOW THESE VIEWS"))
      .children((prefs.views ?? []).map((view) => {
        const on = view.fixed || !hidden.has(view.child);
        return h_flex().id(`views-${view.child}`).h(28).px(6).gap(9).items_center().rounded(5)
          .when(!view.fixed, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click(() => save({ hidden: on ? [...hidden, view.child] : [...hidden].filter((c) => c !== view.child) })))
          .when(Boolean(view.fixed), (el) => el.tooltip("Terminals always shows"))
          .child(box(on, !view.fixed))
          .child(div().flex_1().text_color(on ? t.foreground : t.muted).font_weight(600).child(view.label));
      }))
      .child(div().my(6).h(1).bg(t.border))
      .child(h_flex().id("views-counts").h(28).px(6).gap(9).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => save({ counts: prefs.counts === false }))
        .child(box(prefs.counts !== false, true))
        .child(div().flex_1().text_color(t.foreground).child("Show counts on tabs")));
  }

  panelButton(id, icon, text, on, t, onClick, afterChips = true) {
    return h_flex().id(id).flex_none().when(afterChips, (el) => el.ml(6)).h(22).px(8).gap(5).items_center().rounded(5).cursor_pointer()
      .border_1().border_color(on ? t.accent : t.input)
      .bg(on ? tint(t.accent, "26", t.selected) : t.background)
      .text_size(11).font_weight(600).text_color(on ? t.foreground : t.muted)
      .hover((s) => s.text_color(t.foreground).border_color(t.accent))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(icon)
      .child(text);
  }

  composer(t) {
    const draft = this.draft;
    const quick = this.dueOptions();
    const custom = draft.due && !quick.some(([, , due]) => due === draft.due);
    const setDue = (due) => (cx) => {
      this.draft = { ...draft, due };
      this.draftCalendarOpen = false;
      cx.notify();
    };
    const toggleTag = (name) => (cx) => {
      this.draft = { ...draft, tags: draft.tags.includes(name) ? draft.tags.filter((x) => x !== name) : [...draft.tags, name] };
      cx.notify();
    };
    const tags = [
      ...TAGS.map((tag) => this.chip(`draft-tag-${tag.name}`, tag.label, tag.color, draft.tags.includes(tag.name), t, toggleTag(tag.name), false)),
      ...this.customTags().map((name) => this.chip(`draft-tag-${name}`, `#${name}`, t.accent, draft.tags.includes(name), t, toggleTag(name), false)),
      this.panelButton("draft-tags-manage", svg("mods/workspace-chrome/settings.svg").size(11),
        this.managingTags ? "Done" : "Manage tags", this.managingTags, t, (cx) => {
          this.managingTags = !this.managingTags;
          this.renamingTag = null;
          this.tagError = null;
          if (this.managingTags) this.tagInput.focus();
          cx.notify();
        }),
    ];
    const dues = [
      ...quick.map(([key, text, due]) => this.chip(`draft-due-${key}`, text, NOTE_YELLOW, (draft.due ?? null) === due, t, setDue(due), false)),
      this.panelButton("draft-due-pick", svg("mods/post-its/calendar.svg").size(11),
        custom ? dueLabel(draft.due) : "Pick a date", Boolean(custom) || this.draftCalendarOpen, t, (cx) => {
          this.draftCalendarOpen = !this.draftCalendarOpen;
          if (this.draftCalendarOpen) {
            this.draftCalendar.release();
            this.draftCalendar = CalendarState.new();
            if (draft.due) this.draftCalendar.set_value(draft.due);
          }
          cx.notify();
        }),
    ];
    const linear = draft.issue
      ? [this.chip("draft-issue", draft.issue.identifier, LINEAR_PURPLE, true, t, (cx) => { this.openPicker("draft", cx); }, false),
        div().id("draft-issue-remove").px(4).rounded(4).cursor_pointer().text_size(11).text_color(t.dim)
          .hover((s) => s.text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.draft = { ...this.draft, issue: null }; cx.notify(); })
          .child("Remove")]
      : [this.panelButton("draft-issue-pick", svg(LINEAR_ICON).size(11).text_color(LINEAR_PURPLE),
        "Link an issue", this.picker?.target === "draft", t, (cx) => {
          if (this.picker?.target === "draft") { this.picker = null; cx.notify(); } else this.openPicker("draft", cx);
        }, false)];
    const option = (label, controls, below) => h_flex().gap(10).items_start()
      .child(div().w(52).flex_none().pt(2).text_size(11).font_weight(600).text_color(t.dim).child(label))
      .child(v_flex().flex_1().min_w(0).gap(6)
        .child(h_flex().gap(4).flex_wrap().items_center().children(controls))
        .when(Boolean(below), (el) => el.child(below)));
    const colour = this.swatches("draft-color", draft.color, tagColored(draft.tags), t.foreground, (key, cx) => {
      this.draft = { ...this.draft, color: key };
      cx.notify();
    });
    return v_flex().id("post-its-composer").flex_none().w_full().gap(9)
      .child(h_flex().gap(8).items_center()
        .child(div().id("post-its-add").flex_1().min_w(0).h(34).px(10).flex().items_center().rounded(6).bg(t.background)
          .border_1().border_color(t.input).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(this.add).h_full().w_full().text_size(13).text_color(t.foreground)))
        .child(h_flex().id("post-its-add-button").flex_none().h(34).px(14).gap(5).items_center().rounded(6).cursor_pointer()
          .bg(t.accent).text_color(t.accent_foreground).text_size(12.5).font_weight(700)
          .hover((s) => s.opacity(0.88))
          .on_click((_e, cx) => this.addNote(cx))
          .child(svg("mods/workspace-chrome/plus.svg").size(13))
          .child("Add")))
      .when(this.composerOpen, (el) => el
      .child(div().h(1).bg(t.border))
      .child(h_flex().gap(10).items_start()
        .child(div().w(52).flex_none().pt(7).text_size(11).font_weight(600).text_color(t.dim).child("Details"))
        .child(div().id("draft-details").flex_1().min_w(0).px(8).py(6).rounded(6).bg(t.background).border_1().border_color(t.input).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Textarea.new(this.draftDetails).w_full().text_size(12).text_color(t.foreground))))
      .child(h_flex().gap(10).items_start()
        .child(div().w(52).flex_none().pt(4).text_size(11).font_weight(600).text_color(t.dim).child("Format"))
        .child(this.formatBar("draft-format", [this.add, this.draftDetails], { fg: t.foreground, dim: t.dim, line: t.border, hover: t.hover })))
      .child(option("Tags", tags, this.managingTags ? this.tagManager(t) : null))
      .child(option("Due", dues, this.draftCalendarOpen
        ? div().w(260).child(this.calendarGrid("draft", this.draftCalendar, draft.due, (day, cx) => setDue(day)(cx)))
        : null))
      .child(option("Repeat", REPEATS.map((r) => this.chip(`draft-repeat-${r.key ?? "never"}`, r.label, NOTE_YELLOW,
        (draft.repeat ?? null) === r.key, t, (cx) => { this.draft = { ...this.draft, repeat: r.key }; cx.notify(); }, false))))
      .child(option("Colour", [colour]))
      .when(linearOn(), (el) => el.child(option("Linear", linear, this.picker?.target === "draft" ? this.issuePicker(t) : null))));
  }

  render() {
    const t = theme();
    if (props()?.role === "views") return this.viewsMenu(t);
    if (props()?.role === "switch") return this.switcher(t);
    if (editorRole()) return this.editorRoot(t);
    if (composerRole()) return this.composerRoot(t);
    if (this.width !== null && this.width < RAIL_BELOW_PX) return this.rail(t);
    const open = this.notes.filter((n) => !n.done);
    const overdue = open.filter((n) => sectionOf(n) === "overdue").length;
    const footer = this.error || "Click a post-it to edit it, the box to finish it";
    const footerColor = this.error ? t.blocked : t.dim;
    return v_flex().id("post-its").relative().size_full().min_h(0).bg(t.background).text_size(13).track_focus(this.handle)
      .on_size_change((size, cx) => { this.width = size.width; this.height = size.height; cx.notify(); })
      .on_key_down((e, cx) => {
        const format = this.focusedField && FORMATS.find((f) => f.keys === e.keystroke);
        if (format) { cx.stop_propagation(); this.toggleMark(this.focusedField, format.mark, cx); return; }
        if (this.deleting && e.key === "enter" && !this.focusedField) { cx.stop_propagation(); this.confirmDelete(cx); return; }
        if (e.key !== "escape") return;
        cx.stop_propagation();
        if (this.deleting) { this.deleting = null; cx.notify(); }
        else if (this.picker) { this.picker = null; cx.notify(); }
        else if (this.creating) { this.creating = null; cx.notify(); }
        else if (this.managingTags) { this.managingTags = false; this.renamingTag = null; cx.notify(); }
        else if (this.draftCalendarOpen) { this.draftCalendarOpen = false; cx.notify(); }
        else if (this.editing) this.stopEditing(cx);
        else this.add.blur();
      })
      .child(h_flex().min_h(48).flex_none().px(20).py(8).gap(10).items_center().text_size(12).text_color(t.dim)
        .child(div().size(14).flex_none().rounded(2).bg(NOTE_YELLOW))
        .child(div().flex_none().text_size(15).font_weight(700).text_color(t.foreground).child("Post-its"))
        .child(div().flex_none().child(String(open.length)))
        .when(overdue > 0, (el) => el.child(div().flex_none().px(6).rounded(8).text_size(10.5).font_weight(700)
          .bg(tint(t.blocked, "26", t.raised)).text_color(t.blocked).child(`${overdue} overdue`)))
        .child(div().flex_none().w(14))
        .when(this.loaded && this.notes.length > 0, (el) => el.child(this.filterBar(t, this.notes.filter((n) => this.matches(n)).length, this.notes.length)))
        .when(!(this.loaded && this.notes.length > 0), (el) => el.child(div().flex_1()))
        .child(h_flex().id("post-its-new-button").flex_none().h(32).px(14).gap(6).items_center().rounded(7).cursor_pointer()
          .bg(t.accent).text_color(t.accent_foreground).text_size(12.5).font_weight(700)
          .hover((s) => s.opacity(0.88))
          .on_click(() => this.openComposer())
          .child(svg("mods/workspace-chrome/plus.svg").size(13))
          .child("New post-it")))
      .child(v_flex().id("post-its-list").flex_1().min_h(0).mt(4).overflow_y_scrollbar().child(this.body(t)))
      .when(Boolean(this.undo), (el) => el.child(this.undoBar(t)))
      .child(h_flex().h(26).flex_none().px(20).text_size(11).text_color(footerColor)
        .child(div().flex_1().truncate().child(footer)))
      .when(Boolean(this.deleting), (el) => el.child(this.deleteDialog(t)));
  }
}
