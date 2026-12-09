import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, CalendarState, TextareaState, Textarea } from "gpui-base";
import { theme, appHome, readTextFile, writeTextFile, checking, props, layout, run, panes, spaces, focused, exec, notify, setBadge, setShared, shared, nextCommand } from "herdr";

const NOTES_FILE = "post-its.json";
const REMIND_HOURS = [9, 15];
const REMIND_CHECK_MS = 60000;
const LINKS_KEY = "postits.byIssue";
const VIEW = { stack: "tennis-views", child: "tennis-post-its" };
const FOCUS_KEY = "postits.focus";
const GITHUB_KEY = "github.counts";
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
const EDIT_W = 300;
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
  const key = await exec("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"]);
  if (key.code !== 0 || !key.stdout.trim()) throw new Error("No Linear key in the Keychain (the one Order of play uses)");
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
    this.details.on("blur", (_e, cx) => this.saveDetails(cx));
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
    this.composerOpen = JSON.parse(localStorage.getItem("post-its.composerOpen") ?? "false");
    this.draftCalendar = CalendarState.new();
    this.draftCalendarOpen = false;
    this.picker = null;
    this.myIssues = null;
    this.myIssuesError = null;
    this.loadingIssues = false;
    this.reload(cx);
    cx.timer.every(RELOAD_MS, (cx) => this.reload(cx));
    if (!checking() && props()?.role !== "switch") {
      this.seenFocus = shared(FOCUS_KEY);
      cx.timer.every(300, (cx) => {
        const asked = shared(FOCUS_KEY);
        if (asked !== this.seenFocus) {
          this.seenFocus = asked;
          this.add.focus();
          cx.notify();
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
      cx.spawn(async (cx) => {
        for (;;) {
          const command = await nextCommand();
          if (command !== "toggle") continue;
          const { stack, terminals, notes } = props();
          const toNotes = this.activeView() !== notes;
          run("layout.select", { stack, child: toNotes ? notes : terminals });
          if (toNotes) setShared(FOCUS_KEY, Date.now());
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
      (issues[note.issue.identifier] ??= []).push({ text: note.text, due: note.due ?? null, urgent: Boolean(note.tags?.includes("urgent")) });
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
      body: [...overdue, ...dueToday].slice(0, 3).map((n) => n.text).join("; "),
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
    const note = {
      id: newId(), text, due: due ?? draft.due, tags: [...new Set([...draft.tags, ...tags])],
      issue: draft.issue, color: draft.color, repeat: draft.repeat ?? null, done: false, created: today(), createdAt: Date.now(),
    };
    this.add.set_value("");
    this.draft = emptyDraft();
    this.draftCalendarOpen = false;
    if (this.picker?.target === "draft") this.picker = null;
    this.change(cx, (notes) => [...notes, note]);
    if (!note.issue) this.linkMentioned(note, cx);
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
        .child(div().id("issue-search").flex_1().min_w(0).h(28).px(8).flex().items_center().rounded(5).bg("#ffffff")
          .border_1().border_color(INK_WASH_HOVER).cursor_text()
          .child(Input.new(this.issueInput).h_full().w_full().text_size(12).text_color(INK)))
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
      .on_click((_e, cx) => { cx.stop_propagation(); exec("open", [issue.url]); })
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
      title: note.text,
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
      .child(div().whitespace_normal().text_size(11.5).child(`New issue "${note.text}", assigned to you${note.due ? `, due ${note.due}` : ""}. Pick its team:`))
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
        .child(div().id("tag-name").flex_1().min_w(0).h(28).px(8).flex().items_center().rounded(5).bg("#ffffff")
          .border_1().border_color(INK_WASH_HOVER).cursor_text()
          .child(Input.new(this.tagInput).h_full().w_full().text_size(12).text_color(INK)))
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
    if (this.editing === note.id) this.editing = null;
    const finishing = !note.done;
    const next = finishing && note.repeat ? { ...note, id: newId(), due: nextDue(note), done: false, doneAt: null, created: today(), createdAt: Date.now() } : null;
    this.change(cx, (notes) => [
      ...notes.map((n) => (n.id === note.id ? { ...n, done: finishing, doneAt: finishing ? today() : null } : n)),
      ...(next ? [next] : []),
    ]);
    if (next) this.offerUndo(`Next one is due ${dueLabel(next.due).toLowerCase()}`, null, cx);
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
    this.offerUndo(`Deleted "${note.text}"`, (doc) => ({ ...doc, notes: doc.notes.some((n) => n.id === id) ? doc.notes : [...doc.notes, note] }), cx);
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

  card(note, t) {
    if (this.editing === note.id) return this.editor(note, t);
    const color = this.noteColor(note);
    const section = note.due ? sectionOf(note) : null;
    const ink = this.paper(note);
    const dueColor = note.done ? t.muted : section === "overdue" ? ink.late : ink.soft;
    return h_flex().id(`note-${note.id}`).flex_none().relative().w(CARD_W).min_h(96).pl(10).pr(note.done ? 12 : 28).py(10).gap(8).items_start().rounded(6)
      .bg(note.done ? tint(color, "1f") : color).border_1().border_color(note.done ? tint(color, "40") : "#00000026")
      .when(!note.done, (el) => el.shadow_md())
      .cursor_pointer().hover((s) => s.border_color(note.done ? tint(color, "66") : ink.soft))
      .on_click((_e, cx) => this.startEditing(note, cx))
      .when(!note.done, (el) => el.child(this.pinButton(note, ink)))
      .child(this.checkbox(note, t))
      .child(v_flex().flex_1().min_w(0).gap(3)
        .child(div().whitespace_normal().text_size(13.5).font_weight(500).text_color(note.done ? t.muted : ink.ink)
          .when(note.done, (el) => el.line_through())
          .child(note.text))
        .when(Boolean(note.details), (el) => el.child(div().whitespace_normal().text_size(11.5).text_color(note.done ? t.muted : ink.soft)
          .child(note.details.length > 220 ? `${note.details.slice(0, 220).trimEnd()}...` : note.details)))
        .when(Boolean(note.due) || Boolean(note.tags?.length) || Boolean(note.issue) || Boolean(note.repeat), (el) => el.child(h_flex().gap(5).flex_wrap().items_center().text_size(10.5)
          .when(Boolean(note.due) && !note.done, (el) => el.child(div().flex_none().font_weight(section === "overdue" ? 800 : 700).text_color(dueColor).child(dueLabel(note.due))))
          .when(Boolean(note.repeat) && !note.done, (el) => el.child(div().flex_none().px(5).rounded(4).bg(INK_WASH).text_size(10).font_weight(700)
            .text_color(ink.ink).child(repeatLabel(note.repeat))))
          .children((note.tags ?? []).map((name) => this.tagBadge(name, t, note.id)))
          .when(Boolean(note.issue), (el) => el.child(this.issueChip(note, t)))))
        .when(Boolean(note.created), (el) => el.child(div().mt(1).text_size(10).text_color(note.done ? t.dim : `${ink.soft}b3`)
          .child(`Created ${createdLabel(note)}`))));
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
    return v_flex().id(`edit-${note.id}`).flex_none().w(EDIT_W).p(10).gap(7).rounded(6)
      .on_mouse_down_out((_e, cx) => { if (this.editing === note.id) this.stopEditing(cx); })
      .bg(color).border_1().border_color(ink.soft).text_color(ink.ink).shadow_lg()
      .child(div().id(`edit-text-${note.id}`).h(30).px(8).flex().items_center().rounded(6).bg(FIELD)
        .border_1().border_color(INK_WASH_HOVER).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Input.new(this.edit).h_full().w_full().text_size(12.5).text_color(INK)))
      .child(label(tagColored(note.tags) ? "COLOUR (SET BY TAG)" : "COLOUR"))
      .child(this.swatches(`color-${note.id}`, note.color, tagColored(note.tags), ink.ink, (key, cx) => this.update(note.id, { color: key }, cx)))
      .child(label("TAGS"))
      .child(h_flex().gap(4).flex_wrap()
        .children(TAGS.map((tag) => this.chip(`tag-${tag.name}-${note.id}`, tag.label, BADGE[tag.name], Boolean(note.tags?.includes(tag.name)), t,
          (cx) => this.toggleTag(note, tag.name, cx))))
        .children(custom.map((name) => this.chip(`tag-${name}-${note.id}`, `#${name}`, INK_SOFT, Boolean(note.tags?.includes(name)), t,
          (cx) => this.toggleTag(note, name, cx)))))
      .child(label("DETAILS"))
      .child(div().id(`edit-details-${note.id}`).px(8).py(6).rounded(6).bg(FIELD).border_1().border_color(INK_WASH_HOVER).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Textarea.new(this.details).w_full().text_size(12).text_color(INK)))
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
        .child(action(`edit-delete-${note.id}`, "Delete", true, (cx) => this.remove(note.id, cx)))
        .child(div().flex_1())
        .child(action(`edit-close-${note.id}`, "Close", false, (cx) => this.stopEditing(cx))));
  }

  section(key, title, notes, t) {
    const color = key === "pinned" ? t.accent : key === "overdue" ? t.blocked : key === "today" ? NOTE_YELLOW : t.dim;
    return v_flex().flex_none()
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
          .on_click((_e, cx) => { cx.stop_propagation(); this.clearDone(cx); })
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
    const haystack = [note.text, note.details, ...(note.tags ?? []), note.issue?.identifier, note.issue?.title].filter(Boolean).join(" ").toLowerCase();
    return query.split(/\s+/).every((word) => haystack.includes(word));
  }

  filterBar(t, shown, total) {
    const { tag, color, linked } = this.filter;
    const set = (fields) => (cx) => { this.filter = { ...this.filter, ...fields }; cx.notify(); };
    const tags = [...TAGS.map((x) => [x.name, x.label, x.color]), ...this.customTags().map((name) => [name, `#${name}`, t.accent])];
    return h_flex().flex_none().w_full().px(20).mt(12).pb(4).gap(10).flex_wrap().items_center().justify_center()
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
    const open = visible.filter((n) => !n.done).sort(byUrgency);
    const done = visible.filter((n) => n.done).sort((a, b) => (b.doneAt ?? "").localeCompare(a.doneAt ?? ""));
    if (!all.length) {
      return v_flex().px(20).py(14).gap(4).text_size(12.5).text_color(t.dim)
        .child(div().child("No post-its yet. Type one above and press Enter."));
    }
    if (!visible.length) {
      return div().px(20).py(14).text_size(12.5).text_color(t.dim).child("No notes match these filters.");
    }
    const pinned = open.filter((n) => n.pinned);
    return v_flex().pb(20).child(v_flex().px(20)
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
    const { stack, terminals, notes, github, changes } = props();
    const active = this.activeView();
    const open = this.notes.filter((n) => !n.done);
    const githubCounts = shared(GITHUB_KEY);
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
      ] },
      { view: changes, items: [
        { key: "changes-icon", tip: "What your agents changed, turn by turn", icon: (size) => svg("mods/workspace-chrome/square-pen.svg").size(size), color: t.foreground, iconOnly: true },
      ] },
    ];
    const number = (item, fg) => div().text_size(12).font_weight(800).text_color(fg).child(String(item.n));
    const renderCounts = (items, on) => h_flex().gap(9).items_center().children(items.map((item) => {
      const fg = on ? t.accent_foreground : item.n || item.iconOnly ? item.color : t.dim;
      return item.iconOnly
        ? div().id(`count-${item.key}`).tooltip(item.tip).text_color(fg).child(item.icon(14))
        : h_flex().id(`count-${item.key}`).gap(4).items_center().tooltip(`${item.n} ${item.tip.toLowerCase()}`)
          .text_color(fg).child(item.icon(13)).child(number(item, fg));
    }));
    const cell = (child, label) => {
      const on = active === child;
      return h_flex().id(`view-${child}`).h(30).px(14).gap(10).items_center().cursor_pointer().rounded(8)
        .bg(on ? t.accent : t.raised).border_1().border_color(on ? t.accent : t.border)
        .when(on, (el) => el.shadow_sm())
        .when(!on, (el) => el.hover((s) => s.bg(t.hover).border_color(t.accent)))
        .on_click(() => run("layout.select", { stack, child }))
        .child(div().text_size(12).font_weight(800).text_color(on ? t.accent_foreground : t.foreground).child(label))
        .child(renderCounts(counts.find((c) => c.view === child).items, on));
    };
    return h_flex().size_full().px(12).gap(6).items_center().bg(t.chrome)
      .child(div().mr(6).text_size(11).font_weight(800).text_color(t.accent).child("VIEW"))
      .child(cell(terminals, "TERMINALS"))
      .child(cell(notes, "POST-ITS"))
      .when(Boolean(github), (el) => el.child(cell(github, "GITHUB")))
      .when(Boolean(changes), (el) => el.child(cell(changes, "CODE CHANGES")));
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

  draftChoices() {
    const d = this.draft;
    return d.tags.length + (d.due ? 1 : 0) + (d.repeat ? 1 : 0) + (d.color && d.color !== "yellow" ? 1 : 0) + (d.issue ? 1 : 0);
  }

  optionsToggle(t) {
    const open = this.composerOpen;
    const picked = this.draftChoices();
    return h_flex().id("post-its-options").flex_none().h(34).px(12).gap(6).items_center().rounded(6).cursor_pointer()
      .bg(open ? tint(t.accent, "33", t.selected) : t.raised).border_1().border_color(open ? t.accent : t.border).shadow_sm()
      .text_size(12).font_weight(700).text_color(t.foreground)
      .hover((s) => s.bg(open ? tint(t.accent, "4d", t.hover) : t.hover))
      .tooltip(open ? "Hide the options" : "Tags, due date, repeat, colour and Linear issue")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        this.composerOpen = !open;
        localStorage.setItem("post-its.composerOpen", JSON.stringify(this.composerOpen));
        if (!this.composerOpen) {
          this.managingTags = false;
          this.draftCalendarOpen = false;
          if (this.picker?.target === "draft") this.picker = null;
        }
        cx.notify();
      })
      .child(svg("mods/workspace-chrome/layers.svg").size(12))
      .child("Options")
      .when(picked > 0 && !open, (el) => el.child(div().px(5).rounded(7).bg(t.accent).text_color(t.accent_foreground)
        .text_size(10.5).font_weight(800).child(String(picked))))
      .child(svg(open ? "mods/post-its/chevron-up.svg" : chevron("down")).size(11));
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
    return v_flex().id("post-its-composer").flex_none().w_full().mt(2).max_w(640).p(12).gap(9).rounded(10)
      .bg(t.chrome).border_1().border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .child(div().id("post-its-add").flex_1().min_w(0).h(34).px(10).flex().items_center().rounded(6).bg(t.background)
          .border_1().border_color(t.input).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(this.add).h_full().w_full().text_size(13).text_color(t.foreground)))
        .child(this.optionsToggle(t))
        .child(h_flex().id("post-its-add-button").flex_none().h(34).px(14).gap(5).items_center().rounded(6).cursor_pointer()
          .bg(t.accent).text_color(t.accent_foreground).text_size(12.5).font_weight(700)
          .hover((s) => s.opacity(0.88))
          .on_click((_e, cx) => this.addNote(cx))
          .child(svg("mods/workspace-chrome/plus.svg").size(13))
          .child("Add")))
      .when(this.composerOpen, (el) => el
      .child(div().h(1).bg(t.border))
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
    if (props()?.role === "switch") return this.switcher(t);
    if (this.width !== null && this.width < RAIL_BELOW_PX) return this.rail(t);
    const open = this.notes.filter((n) => !n.done);
    const overdue = open.filter((n) => sectionOf(n) === "overdue").length;
    const footer = this.error || "Click a post-it to edit it, the box to finish it";
    const footerColor = this.error ? t.blocked : t.dim;
    return v_flex().id("post-its").size_full().min_h(0).bg(t.background).text_size(13).track_focus(this.handle)
      .on_size_change((size, cx) => { this.width = size.width; cx.notify(); })
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        if (this.picker) { this.picker = null; cx.notify(); }
        else if (this.creating) { this.creating = null; cx.notify(); }
        else if (this.managingTags) { this.managingTags = false; this.renamingTag = null; cx.notify(); }
        else if (this.draftCalendarOpen) { this.draftCalendarOpen = false; cx.notify(); }
        else if (this.editing) this.stopEditing(cx);
        else this.add.blur();
      })
      .child(h_flex().h(48).flex_none().px(20).gap(10).items_center().text_size(12).text_color(t.dim)
        .child(div().size(14).flex_none().rounded(2).bg(NOTE_YELLOW))
        .child(div().text_size(15).font_weight(700).text_color(t.foreground).child("Post-its"))
        .child(div().child(String(open.length)))
        .when(overdue > 0, (el) => el.child(div().px(6).rounded(8).text_size(10.5).font_weight(700)
          .bg(tint(t.blocked, "26", t.raised)).text_color(t.blocked).child(`${overdue} overdue`))))
      .child(h_flex().flex_none().w_full().px(20).justify_center().child(this.composer(t)))
      .when(this.loaded && this.notes.length > 0, (el) => el.child(this.filterBar(t, this.notes.filter((n) => this.matches(n)).length, this.notes.length)))
      .child(v_flex().id("post-its-list").flex_1().min_h(0).mt(4).overflow_y_scrollbar().child(this.body(t)))
      .when(Boolean(this.undo), (el) => el.child(this.undoBar(t)))
      .child(h_flex().h(26).flex_none().px(20).text_size(11).text_color(footerColor)
        .child(div().flex_1().truncate().child(footer)));
  }
}
