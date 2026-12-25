// The editor: a list of LaTeX projects, and for an open project a workspace with
// files on the left, the source in the middle, the compiled PDF on the right, and a prompt at the
// bottom for asking the assistant to change the document (with the selected text as context).
import { EditorView, Decoration, WidgetType, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, dropCursor, highlightSpecialChars, rectangularSelection } from "/vendor/m/@codemirror/view";
import { EditorState, EditorSelection, Compartment, StateField, StateEffect, RangeSetBuilder } from "/vendor/m/@codemirror/state";
import { defaultKeymap, history, historyKeymap, indentWithTab, undo, indentMore, indentLess } from "/vendor/m/@codemirror/commands";
import { StreamLanguage, syntaxHighlighting, HighlightStyle, bracketMatching, foldGutter, indentOnInput, foldKeymap, indentUnit } from "/vendor/m/@codemirror/language";
import { searchKeymap, highlightSelectionMatches } from "/vendor/m/@codemirror/search";
import { autocompletion, startCompletion, pickedCompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "/vendor/m/@codemirror/autocomplete";
import { lintGutter, setDiagnostics } from "/vendor/m/@codemirror/lint";
import { stex } from "/vendor/m/@codemirror/legacy-modes/mode/stex";
import { tags as t } from "/vendor/m/@lezer/highlight";
import * as pdfjs from "/vendor/m/pdfjs";

pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/m/pdfjs-worker";

let C; // helpers from app.js: h, icon, api, state, modeToggle, modelSelect, effortSelect, usageRing, loadUsage, renderMarkdown, toast, tOpts
let root, view; // root element; the open project's workspace
const I = {
  copy: "M10 9h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1",
  file: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5",
  tex: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M8.5 13h4 M10.5 13v5",
  bib: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20 M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z",
  image: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z M21 15l-5-5L5 21",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  open: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1 M3 7v10a2 2 0 0 0 2 2h12.5a2 2 0 0 0 1.9-1.4L22 11H7.5a2 2 0 0 0-1.9 1.4L3 19",
  chevR: "M9 6l6 6-6 6", chevL: "M15 6l-6 6 6 6", chevD: "M6 9l6 6 6-6", chevU: "M6 15l6-6 6 6",
  plus: "M12 5v14 M5 12h14", newFile: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M12 11v6 M9 14h6",
  newFolder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M12 10v6 M9 13h6",
  play: "M7 4l13 8-13 8z", stop: "M6 6h12v12H6z", refresh: "M21 12a9 9 0 1 1-2.64-6.36 M21 3v6h-6",
  zoomIn: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M21 21l-4.35-4.35 M11 8v6 M8 11h6",
  zoomOut: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M21 21l-4.35-4.35 M8 11h6",
  download: "M12 3v12 M7 10l5 5 5-5 M5 21h14", log: "M4 6h16 M4 12h16 M4 18h10",
  sync: "M5 12h14 M13 6l6 6-6 6", syncBack: "M19 12H5 M11 6l-6 6 6 6",
  sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z",
  send: "M12 19V5 M5 12l7-7 7 7", x: "M18 6L6 18 M6 6l12 12", more: "M12 6h.01 M12 12h.01 M12 18h.01",
  err: "M12 9v4 M12 17h.01 M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  warn: "M12 8v4 M12 16h.01 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", info: "M12 16v-4 M12 8h.01 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
  check: "M5 12l5 5L20 7", back: "M15 18l-6-6 6-6", trash: "M3 6h18 M8 6V4h8v2 M6 6l1 14h10l1-14",
  edit: "M12 20h9 M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
  attach: "M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5",
  think: "M9 18h6 M10 21h4 M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z",
  task: "M4 17l6-6-6-6 M12 19h8", compact: "M4 12h16 M12 3v5 M9 6l3 3 3-3 M12 21v-5 M9 18l3-3 3 3", star: "M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z",
  chat: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z", collapse: "M6 9l6 6 6-6", expand: "M18 15l-6-6-6 6",
  moon: "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z", sun: "M12 4V2 M12 22v-2 M4.9 4.9L3.5 3.5 M20.5 20.5l-1.4-1.4 M4 12H2 M22 12h-2 M4.9 19.1l-1.4 1.4 M20.5 3.5l-1.4 1.4 M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z",
  sidebar: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M9 3v18",
  keys: "M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M7 10h.01 M11 10h.01 M15 10h.01 M7 14h10",
  history: "M3 12a9 9 0 1 0 3-6.7 M3 4v5h5 M12 7v5l3 2", upload: "M12 15V3 M7 8l5-5 5 5 M5 21h14", bookmark: "M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z", undo: "M9 14L4 9l5-5 M4 9h11a5 5 0 0 1 0 10h-3",
  ext: "M14 3h7v7 M10 14L21 3 M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5",
};
function ic(name, size = 16) {
  const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: "ic" })) svg.setAttribute(k, v);
  for (const d of (I[name] || "").split(" M").map((d, i) => (i ? "M" + d : d))) { const p = document.createElementNS(NS, "path"); p.setAttribute("d", d); svg.append(p); }
  if (name === "play" || name === "stop") svg.querySelector("path").setAttribute("fill", "currentColor");
  return svg;
}
const h = (...a) => C.h(...a);
const lapi = (pid, p, opts) => C.api(`/api/latex/${pid}${p ? "/" + p : ""}`, opts);
const fileIcon = (p) => /\.tex$/i.test(p) ? "tex" : /\.bib$/i.test(p) ? "bib" : /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg|pdf|eps)$/i.test(p) ? "image" : "file";
const fmtSize = (n) => n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`;
const baseName = (p) => p.split("/").pop();

// Chat message times: "2 minutes ago" beside a copy button on hover, the full date on the time.
const fullWhen = (t) => new Date(t).toLocaleString([], C.tOpts({ dateStyle: "medium", timeStyle: "short" }));
function agoLong(t) {
  const s = (Date.now() - t) / 1000, rtf = new Intl.RelativeTimeFormat([], { numeric: "auto" });
  if (s < 60) return "Just now";
  // rounded to the nearest unit, so a reply 2 h 59 min old reads "3 hours ago" like its question
  const m = Math.round(s / 60), hr = Math.round(s / 3600), d = Math.round(s / 86400);
  if (m < 60) return rtf.format(-m, "minute");
  if (hr < 24) return rtf.format(-hr, "hour");
  if (d < 30) return rtf.format(-d, "day");
  return new Date(t).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
}
function msgActs(t, text, cls, extra = []) {
  const copy = h("button", { type: "button", class: "lx-ma-btn", title: "Copy", "aria-label": "Copy", onclick: async (ev) => {
    ev.stopPropagation();
    try { await navigator.clipboard.writeText(text()); C.toast("Copied"); } catch { C.toast("Couldn't copy"); }
  } }, ic("copy", 14));
  const time = typeof t === "number" ? h("span", { class: "lx-ma-time", title: fullWhen(t), "data-ago": t, text: agoLong(t) }) : null;
  // the desktop app's order: on your messages the time comes first, on replies the buttons do
  return h("div", { class: `lx-ma ${cls}` }, ...(cls === "you" ? [time, ...extra, copy] : [copy, ...extra, time]));
}
// Insert a command with the cursor in its first {}; \ref{} and \cite{} then offer their keys.
const applyCmd = (text) => (view, completion, from, to) => {
  const i = text.indexOf("{}"), at = from + (i < 0 ? text.length : i + 1);
  if (view.state.sliceDoc(to, to + 1) === "{") text = text.replace(/(\{\})+$/, ""); // already has its arguments
  view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: Math.min(at, from + text.length) }, annotations: pickedCompletion.of(completion), userEvent: "input.complete", scrollIntoView: true });
  if (i >= 0 && text.includes("{}") && /ref|cite|begin|end/i.test(text)) startCompletion(view);
};
// Steps folded into one line, like the desktop app: "Read 3 files, edited 1 file, ran 2 commands".
function stepKind(name) {
  if (/^(Read)$/.test(name)) return "read";
  if (/^(Grep|Glob)$/.test(name)) return "search";
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) return "edit";
  if (name === "Bash") return "run";
  if (/^Web(Search|Fetch)$/.test(name)) return "web";
  if (/^(Agent|Task)$/.test(name)) return "agent";
  return "tool";
}
function stepSummary(n, thoughts) {
  const pl = (k, one, many) => (n[k] ? `${one.replace("#", n[k])}${n[k] > 1 ? many : ""}` : null);
  const parts = [pl("read", "read # file", "s"), pl("edit", "edited # file", "s"), pl("search", "searched # time", "s"), pl("run", "ran # command", "s"),
    pl("web", "looked at # web page", "s"), pl("agent", "ran # subagent", "s"), pl("tool", "used # tool", "s")].filter(Boolean);
  const s = parts.join(", ") || (thoughts ? "Thought" : "Working");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
// "5 minutes ago" goes stale while the page is open: refreshed when you point at it
document.addEventListener("pointerover", (ev) => {
  const m = ev.target.closest?.(".lx-msg, .lx-ma");
  if (!m) return;
  const row = m.classList.contains("lx-ma") ? m : m.classList.contains("you") ? m.querySelector(".lx-ma") : m.nextElementSibling;
  for (const c of row?.querySelectorAll?.("[data-ago]") || []) c.textContent = agoLong(+c.dataset.ago);
});
const ago = (ms) => { if (!ms) return ""; const s = (Date.now() - ms) / 1000; return s < 60 ? "Just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : new Date(ms).toLocaleDateString(); };
// Editor font choices. Each falls back to the default monospace if it isn't installed.
const ED_FONTS = [["", "Default monospace"], ["'JetBrains Mono', var(--mono)", "JetBrains Mono"], ["'Fira Code', 'FiraCode Nerd Font', var(--mono)", "Fira Code"],
  ["'Source Code Pro', var(--mono)", "Source Code Pro"], ["'DejaVu Sans Mono', var(--mono)", "DejaVu Sans Mono"], ["var(--font)", "Sans-serif"], ["Charter, Georgia, 'Times New Roman', serif", "Serif"]];
const ED_SIZE = 13, ED_MIN = 10, ED_MAX = 22;
const edFont = () => { const v = localStorage.getItem("ilx-ed-font") || ""; return ED_FONTS.some(([f]) => f === v) ? v : ""; };
const edSize = () => { const n = Number(localStorage.getItem("ilx-ed-size")); return n >= ED_MIN && n <= ED_MAX ? n : ED_SIZE; };
function applyEdFont() {
  const st = document.documentElement.style, f = edFont();
  st.setProperty("--lx-ed-size", edSize() + "px");
  f ? st.setProperty("--lx-ed-font", f) : st.removeProperty("--lx-ed-font");
}
const tbtn = (name, label, props = {}) => h("button", { type: "button", class: "lx-ib", title: label, "aria-label": label, ...props }, ic(name, props.size || 16));

// What Claude just changed: the changed words get a soft highlight, their lines a thin bar.
const markLines = StateEffect.define();
const changedField = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) if (e.is(markLines)) {
      if (!e.value) { deco = Decoration.none; continue; }
      const doc = tr.state.doc, all = [];
      for (const n of e.value.lines) if (n >= 1 && n <= doc.lines) { const l = doc.line(n); all.push(Decoration.line({ class: "lx-changed" }).range(l.from)); }
      for (const [from, to] of e.value.ranges) if (to > from && to <= doc.length) all.push(Decoration.mark({ class: "lx-chw" }).range(from, to));
      deco = Decoration.set(all, true);
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});
// Where `b` differs from `a`: character ranges of new or changed words in `b`, and the lines they
// (or removed text) touch. Common head and tail are skipped first, so a big file stays cheap.
function changedSpots(a, b) {
  let s = 0; const max = Math.min(a.length, b.length);
  while (s < max && a.charCodeAt(s) === b.charCodeAt(s)) s++;
  let e = 0; while (e < max - s && a.charCodeAt(a.length - 1 - e) === b.charCodeAt(b.length - 1 - e)) e++;
  if (s === a.length && s === b.length) return { lines: [], ranges: [] };
  // widen to whole lines so words are compared whole
  s = b.lastIndexOf("\n", s - 1) + 1; s = Math.min(s, a.lastIndexOf("\n", s - 1) + 1);
  const endB = b.length - e;
  let eb = b.indexOf("\n", endB); eb = eb < 0 ? b.length : eb;
  const tail = b.length - eb, ea = a.length - tail;
  const mid = C.wordDiff(a.slice(s, Math.max(s, ea)), b.slice(s, eb));
  const ranges = [], spots = [];
  for (const x of mid.b) if (x.ch && x.s.trim()) { ranges.push([s + x.from, s + x.from + x.s.length]); spots.push(s + x.from, s + x.from + x.s.length - 1); }
  // text that was only removed: mark the line where it was (found by counting unchanged text up to it)
  const bAfterSame = (n) => { let seen = 0; for (const y of mid.b) { if (!y.ch) { if (seen + y.s.length >= n) return y.from + (n - seen); seen += y.s.length; } } return mid.b.length ? mid.b.at(-1).from + mid.b.at(-1).s.length : 0; };
  let same = 0;
  for (const x of mid.a) { if (!x.ch) same += x.s.length; else if (x.s.trim()) spots.push(s + bAfterSame(same)); }
  const lineOf = (pos) => { let n = 1; for (let k = b.indexOf("\n"); k >= 0 && k < pos; k = b.indexOf("\n", k + 1)) n++; return n; };
  const lines = [...new Set(spots.map((p) => lineOf(Math.max(0, Math.min(p, b.length)))))].sort((x, y) => x - y);
  return { lines, ranges };
}
// ---------- review: Claude's edits as proposals ----------
// Paragraph-sized hunks between the base (the text before Claude) and the file now. Each hunk:
// {aFrom, aTo} lines of the base, {bFrom, bTo} lines of the file (0-based, end exclusive).
function reviewHunks(base, now) {
  const A = base.split("\n"), B = now.split("\n");
  let i = 0; while (i < A.length && i < B.length && A[i] === B[i]) i++;
  let j = 0; while (j < A.length - i && j < B.length - i && A[A.length - 1 - j] === B[B.length - 1 - j]) j++;
  const n = A.length - i - j, m = B.length - i - j, regions = [];
  if (!n && !m) return [];
  if (n && m && n * m <= 4e6) {
    const w = m + 1, dp = new Uint32Array((n + 1) * w);
    for (let x = n - 1; x >= 0; x--) for (let y = m - 1; y >= 0; y--) dp[x * w + y] = A[i + x] === B[i + y] ? dp[(x + 1) * w + y + 1] + 1 : Math.max(dp[(x + 1) * w + y], dp[x * w + y + 1]);
    let x = 0, y = 0, cur = null;
    const flush = () => { if (cur) { regions.push(cur); cur = null; } };
    while (x < n || y < m) {
      if (x < n && y < m && A[i + x] === B[i + y]) { flush(); x++; y++; continue; }
      if (!cur) cur = { aFrom: i + x, aTo: i + x, bFrom: i + y, bTo: i + y };
      if (y >= m || (x < n && dp[(x + 1) * w + y] >= dp[x * w + y + 1])) { x++; cur.aTo = i + x; } else { y++; cur.bTo = i + y; }
    }
    flush();
  } else regions.push({ aFrom: i, aTo: A.length - j, bFrom: i, bTo: B.length - j });
  // changes in the same paragraph (no blank line between them) are one hunk
  const out = [];
  for (const r of regions) {
    const last = out[out.length - 1];
    if (last && B.slice(last.bTo, r.bFrom).every((l) => l.trim() !== "")) { last.aTo = r.aTo; last.bTo = r.bTo; }
    else out.push({ ...r });
  }
  for (const hk of out) { hk.a = A.slice(hk.aFrom, hk.aTo).join("\n"); hk.b = B.slice(hk.bFrom, hk.bTo).join("\n"); }
  return out;
}
// Put lines [from, to) of `lines` in place of hunk lines and join.
const spliceLines = (lines, from, to, insert) => [...lines.slice(0, from), ...insert, ...lines.slice(to)].join("\n");
// The smallest single change that turns `a` into `b` (keeps the cursor and undo history sensible).
function minimalChange(a, b) {
  let s = 0; const max = Math.min(a.length, b.length);
  while (s < max && a.charCodeAt(s) === b.charCodeAt(s)) s++;
  let e = 0; while (e < max - s && a.charCodeAt(a.length - 1 - e) === b.charCodeAt(b.length - 1 - e)) e++;
  return { from: s, to: a.length - e, insert: b.slice(s, b.length - e) };
}
class DelWidget extends WidgetType {
  constructor(text, block) { super(); this.text = text; this.block = block; }
  eq(o) { return o.text === this.text && o.block === this.block; }
  toDOM() { return h(this.block ? "div" : "span", { class: this.block ? "lx-rv-delblock" : "lx-rv-del", text: this.text || " ", title: "Removed by the assistant" }); }
  ignoreEvent() { return false; }
}
class HunkBar extends WidgetType {
  constructor(ws, k, n) { super(); this.ws = ws; this.k = k; this.n = n; }
  eq(o) { return o.k === this.k && o.n === this.n; }
  toDOM() {
    const btn = (cls, icon, label, fn) => h("button", { type: "button", class: `lx-rv-b ${cls}`, title: label, onmousedown: (e) => e.preventDefault(), onclick: (e) => { e.stopPropagation(); fn(); } }, ic(icon, 13), h("span", { text: label }));
    return h("div", { class: "lx-rv-bar" },
      h("span", { class: "lx-rv-n", text: `Change ${this.k + 1} of ${this.n}` }),
      btn("rej", "x", "Reject", () => this.ws.reviewHunk(this.k, false)),
      btn("acc", "check", "Accept", () => this.ws.reviewHunk(this.k, true)));
  }
  ignoreEvent() { return true; }
}
const setReviewDeco = StateEffect.define();
const reviewField = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) { deco = deco.map(tr.changes); for (const e of tr.effects) if (e.is(setReviewDeco)) deco = e.value; return deco; },
  provide: (f) => EditorView.decorations.from(f),
});

// A line diff (LCS) for the history view: [{t:" "|"+"|"-", s}]
function lineDiff(a, b) {
  const A = a.split("\n"), B = b.split("\n");
  if (A.length * B.length > 4e6) return [{ t: "-", s: `(${A.length} lines)` }, { t: "+", s: `(${B.length} lines, too large to compare here)` }];
  const n = A.length, m = B.length, dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < n && j < m) { if (A[i] === B[j]) { out.push({ t: " ", s: A[i] }); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ t: "-", s: A[i++] }); else out.push({ t: "+", s: B[j++] }); }
  while (i < n) out.push({ t: "-", s: A[i++] }); while (j < m) out.push({ t: "+", s: B[j++] });
  return out;
}
// Where a page draws images (in viewport pixels), so dark mode can leave them alone.
async function imageRects(page, vp) {
  const ops = await page.getOperatorList(), O = pdfjs.OPS, rects = [];
  let m = [1, 0, 0, 1, 0, 0]; const stack = [];
  const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
  for (let k = 0; k < ops.fnArray.length; k++) {
    const fn = ops.fnArray[k], args = ops.argsArray[k];
    if (fn === O.save) stack.push(m);
    else if (fn === O.restore) m = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === O.transform) m = mul(m, args);
    else if (fn === O.paintFormXObjectBegin) { stack.push(m); if (args?.[0]) m = mul(m, args[0]); }
    else if (fn === O.paintFormXObjectEnd) m = stack.pop() || m;
    else if (fn === O.paintImageXObject || fn === O.paintInlineImageXObject || fn === O.paintImageXObjectRepeat) {
      const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
      const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
      const t = vp.transform, vx = pts.map(([x, y]) => t[0] * x + t[2] * y + t[4]), vy = pts.map(([x, y]) => t[1] * x + t[3] * y + t[5]);
      rects.push([Math.min(...vx), Math.min(...vy), Math.max(...vx), Math.max(...vy)]);
    }
  }
  return rects;
}
// Soft dark pages: grey ink on white becomes light ink on a dark warm grey (by brightness, so
// anti-aliasing stays smooth); coloured marks keep their hue with their lightness turned around;
// pictures keep their colours and are only dimmed a little.
const DARK_BG = [33, 32, 30], DARK_FG = [222, 219, 210];
function darken(ctx, w, hgt, rects, dpr) {
  const img = ctx.getImageData(0, 0, w, hgt), d = img.data;
  const R = rects.map((r) => r.map((v) => Math.round(v * dpr)));
  const inImg = (x, y) => { for (const r of R) if (x >= r[0] && x < r[2] && y >= r[1] && y < r[3]) return true; return false; };
  const rowHasImg = new Uint8Array(hgt); for (const r of R) for (let y = Math.max(0, r[1]); y < Math.min(hgt, r[3]); y++) rowHasImg[y] = 1;
  for (let y = 0; y < hgt; y++) {
    const checkImg = rowHasImg[y];
    for (let x = 0, o = y * w * 4; x < w; x++, o += 4) {
      const r = d[o], g = d[o + 1], b = d[o + 2];
      if (checkImg && inImg(x, y)) { d[o] = r * 0.86; d[o + 1] = g * 0.86; d[o + 2] = b * 0.86; continue; }
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (mx - mn < 40) { // grey: map white→paper, black→ink
        const t = 1 - (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        d[o] = DARK_BG[0] + (DARK_FG[0] - DARK_BG[0]) * t; d[o + 1] = DARK_BG[1] + (DARK_FG[1] - DARK_BG[1]) * t; d[o + 2] = DARK_BG[2] + (DARK_FG[2] - DARK_BG[2]) * t;
      } else { // colour: keep the hue, flip lightness into the dark range
        const l = (mx + mn) / 510, nl = 0.18 + (1 - l) * 0.62, k = l > 0 ? nl / l : 1;
        const mid = (mx + mn) / 2, s = Math.min(1, 1.1);
        d[o] = Math.min(255, (mid + (r - mid) * s) * k); d[o + 1] = Math.min(255, (mid + (g - mid) * s) * k); d[o + 2] = Math.min(255, (mid + (b - mid) * s) * k);
      }
    }
  }
  ctx.putImageData(img, 0, 0);
}

// Wrap each selection in a command (Ctrl+B → \textbf{…}); a second press on wrapped text unwraps it.
// With nothing selected, insert the pair and put the cursor inside.
function wrapWith(view, open, close) {
  const st = view.state;
  const tr = st.changeByRange((r) => {
    const before = st.sliceDoc(r.from - open.length, r.from), after = st.sliceDoc(r.to, r.to + close.length);
    if (!r.empty && before === open && after === close) // unwrap
      return { changes: [{ from: r.from - open.length, to: r.from }, { from: r.to, to: r.to + close.length }], range: EditorSelection.range(r.from - open.length, r.to - open.length) };
    const text = st.sliceDoc(r.from, r.to);
    if (text.startsWith(open) && text.endsWith(close) && text.length >= open.length + close.length)
      return { changes: { from: r.from, to: r.to, insert: text.slice(open.length, text.length - close.length) }, range: EditorSelection.range(r.from, r.to - open.length - close.length) };
    return { changes: [{ from: r.from, insert: open }, { from: r.to, insert: close }], range: EditorSelection.range(r.from + open.length, r.to + open.length) };
  });
  view.dispatch(st.update(tr, { scrollIntoView: true, userEvent: "input" }));
  return true;
}
function shortcutsDialog() {
  const mac = navigator.platform.includes("Mac"), M = mac ? "⌘" : "Ctrl", S = mac ? "⇧" : "Shift";
  const rows = [["Save (compiles when Auto is on)", `${M} S`], ["Compile now", `${M} Enter`], ["Ask the assistant about the selection", `${M} K`], ["Bold", `${M} B`], ["Italic", `${M} I`], ["Underline", `${M} U`], ["Emphasis", `${M} ${S} E`], ["Typewriter", `${M} ${S} T`],
    ["Inline math $…$", `${M} M`], ["Display math \\[…\\]", `${M} ${S} M`], ["Bulleted list", `${M} ${S} L`], ["Figure", `${M} ${S} F`], ["Comment / uncomment", `${M} /`], ["Indent / dedent paragraph", `${M} ] / ${M} [`], ["Find / replace", `${M} F`], ["Complete a command or \\ref", `${M} Space`],
    ["Show this line in the PDF", `${M} Alt →`], ["Jump from the PDF to the source", "Double-click"], ["Undo / redo", `${M} Z`]];
  const dlg = h("dialog", { class: "lx-dialog lx-keys" },
    h("h2", { text: "Keyboard shortcuts" }),
    h("div", { class: "lx-keylist" }, rows.map(([a, k]) => h("div", { class: "lx-keyrow" }, h("span", { text: a }), h("span", { class: "lx-kbds" }, k.split(" ").map((x) => h("kbd", { text: x })))))),
    h("div", { class: "lx-dlg-btns" }, h("button", { class: "btn", type: "button", text: "Close", onclick: () => dlg.close() })));
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg); dlg.showModal();
}
// Ctrl+] / Ctrl+[ : indent or dedent by 2 spaces. With no selection, the whole paragraph around
// the cursor (the lines between blank lines); otherwise the selected lines.
function indentParagraph(view, cmd) {
  const st = view.state, sel = st.selection;
  if (sel.ranges.length > 1 || !sel.main.empty) return cmd(view);
  const doc = st.doc, cur = doc.lineAt(sel.main.head);
  if (!cur.text.trim()) return cmd(view);
  let a = cur.number, b = cur.number;
  while (a > 1 && doc.line(a - 1).text.trim()) a--;
  while (b < doc.lines && doc.line(b + 1).text.trim()) b++;
  const head = sel.main.head, col = head - cur.from;
  view.dispatch({ selection: EditorSelection.range(doc.line(a).from, doc.line(b).to) });
  cmd(view);
  const nl = view.state.doc.line(cur.number), shift = nl.length - cur.length;
  view.dispatch({ selection: EditorSelection.cursor(Math.max(nl.from, Math.min(nl.to, nl.from + col + shift))) });
  return true;
}
// Ctrl+/ comments or uncomments the selected lines with %.
function toggleComment(view) {
  const st = view.state, lines = new Set();
  for (const r of st.selection.ranges) for (let n = st.doc.lineAt(r.from).number; n <= st.doc.lineAt(r.to).number; n++) lines.add(n);
  const ls = [...lines].map((n) => st.doc.line(n));
  const all = ls.every((l) => /^\s*%/.test(l.text) || !l.text.trim());
  const changes = ls.filter((l) => l.text.trim()).map((l) => { const m = l.text.match(/^(\s*)(% ?)?/); return all ? { from: l.from + m[1].length, to: l.from + m[1].length + (m[2] || "").length } : { from: l.from + m[1].length, insert: "% " }; });
  view.dispatch({ changes, userEvent: "input" });
  return true;
}

// ---------------------------------------------------------------------------------------------
export function mountLatex(ctx, $app, pid) {
  C = ctx;
  unmountLatex();
  root = h("div", { class: "lx" });
  $app.replaceChildren(root);
  document.documentElement.classList.add("lx-on");
  if (pid) openProject(pid); else renderDashboard();
}
export function unmountLatex() {
  if (view) { view.dispose(); view = null; }
  document.documentElement.classList.remove("lx-on");
  root = null;
}

// ---------- the project list ----------
async function renderDashboard() {
  let info;
  try { info = await C.api("/api/latex"); } catch (e) { root.replaceChildren(h("div", { class: "lx-empty", text: e.message })); return; }
  const list = h("div", { class: "lxd-list" });
  const search = h("input", { type: "search", class: "lxd-search", placeholder: "Search projects…", autocomplete: "off" });
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const ps = info.projects.filter((p) => !q || p.title.toLowerCase().includes(q) || p.dir.toLowerCase().includes(q))
      .sort((a, b) => (b.touched || b.created || 0) - (a.touched || a.created || 0));
    list.replaceChildren(
      h("div", { class: "lxd-row lxd-head" }, h("span", { text: "Name" }), h("span", { text: "Folder" }), h("span", { text: "Last opened" }), h("span")),
      ...(ps.length ? ps.map((p) => h("div", { class: `lxd-row${p.missing ? " missing" : ""}`, role: "link", tabindex: 0, title: p.missing ? "This folder no longer exists" : `Open ${p.title}`,
        onclick: (e) => { if (!e.target.closest(".lxd-acts") && !p.missing) location.hash = `#/latex/${p.id}`; },
        onkeydown: (e) => { if (e.key === "Enter" && !p.missing) location.hash = `#/latex/${p.id}`; } },
        h("span", { class: "lxd-name" }, ic("tex", 18), h("b", { text: p.title }), h("span", { class: "lxd-eng", text: p.engine })),
        h("span", { class: "lxd-dir", text: p.dir.replace(/^\/home\/[^/]+/, "~") }),
        h("span", { class: "lxd-when", text: p.missing ? "Folder missing" : ago(p.touched || p.created) }),
        h("span", { class: "lxd-acts" }, tbtn("trash", "Remove from this list (keeps the files)", { onclick: async () => {
          if (!confirm(`Remove "${p.title}" from your LaTeX projects?\n\nIts files stay where they are, in ${p.dir}.`)) return;
          await lapi(p.id, "", { method: "DELETE" }).catch((e) => C.toast(e.message));
          info.projects = info.projects.filter((x) => x.id !== p.id); draw();
        } }))))
        : [h("div", { class: "lxd-none" }, h("div", { class: "lxd-none-t", text: info.projects.length ? "Nothing matches." : "No LaTeX projects yet" }),
          info.projects.length ? null : h("div", { text: "Create a new project, or open a folder that already has a .tex document." }))]));
  };
  search.addEventListener("input", draw);
  root.replaceChildren(
    h("header", { class: "lx-top lxd-top" }, C.appMenu(), h("div", { class: "lx-brand" }, h("span", { text: "iLaTeX" })), h("span", { class: "lx-grow" })),
    h("main", { class: "lxd" },
      h("div", { class: "lxd-inner" },
        h("div", { class: "lxd-hero" },
          h("div", {}, h("h1", { text: "Projects" }), h("p", { class: "lxd-sub", text: "Write LaTeX with the source and the PDF side by side, compiled on this computer, with an AI assistant editing alongside you." })),
          h("div", { class: "lxd-btns" },
            h("button", { class: "btn", type: "button", onclick: () => projectDialog("open", info) }, ic("open"), "Open folder"),
            h("button", { class: "btn primary", type: "button", onclick: () => projectDialog("new", info) }, ic("plus"), "New project"))),
        info.available ? null : h("div", { class: "lxd-warn" }, ic("warn"), h("span", { text: "latexmk isn't installed on this computer, so projects can be edited but not compiled. Install TeX Live (texlive-full or texlive-latex-extra + latexmk) to compile." })),
        h("div", { class: "lxd-bar" }, search, h("span", { class: "lxd-count", text: `${info.projects.length} project${info.projects.length === 1 ? "" : "s"}` })),
        list)));
  draw();
  search.focus();
}

function projectDialog(kind, info) {
  const isNew = kind === "new";
  const recent = [...new Set([...(C.state.projects || []), ...info.projects.map((p) => p.dir.replace(/\/[^/]+$/, ""))])].slice(0, 12);
  const dl = h("datalist", { id: "lx-dirs" }, recent.map((p) => h("option", { value: p })));
  const dir = h("input", { type: "text", list: "lx-dirs", value: isNew ? (localStorage.getItem("ilx-parent") || "~/Documents") : "", placeholder: isNew ? "~/Documents" : "/path/to/your/paper", autocapitalize: "off", spellcheck: false });
  const name = h("input", { type: "text", placeholder: "My paper", autocapitalize: "off", spellcheck: false });
  const err = h("div", { class: "error" });
  const ok = h("button", { class: "btn primary", type: "submit", text: isNew ? "Create" : "Open" });
  const dlg = h("dialog", { class: "lx-dialog" },
    h("form", { method: "dialog", onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ""; ok.disabled = true;
      try {
        if (isNew) localStorage.setItem("ilx-parent", dir.value.trim());
        const { project } = await C.api("/api/latex", { method: "POST", body: isNew ? { dir: dir.value.trim(), create: true, name: name.value.trim() } : { dir: dir.value.trim() } });
        dlg.close(); dlg.remove(); location.hash = `#/latex/${project.id}`;
      } catch (ex) { err.textContent = ex.message; ok.disabled = false; }
    } },
      h("h2", { text: isNew ? "New project" : "Open a folder" }),
      h("p", { class: "hint", text: isNew ? "Makes a folder with a starter main.tex." : "A folder on this computer with a .tex file that has \\documentclass. Its files stay where they are." }),
      isNew ? h("label", {}, h("span", { text: "Project name" }), name) : null,
      h("label", {}, h("span", { text: isNew ? "Create it in" : "Folder" }), dir), dl, err,
      h("div", { class: "lx-dlg-btns" }, h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => { dlg.close(); dlg.remove(); } }), ok)));
  document.body.append(dlg);
  dlg.showModal();
  (isNew ? name : dir).focus();
}

// ---------- an open project ----------
async function openProject(pid) {
  root.replaceChildren(h("div", { class: "lx-loading", text: "Opening project…" }));
  let info;
  try { info = await C.api("/api/latex"); } catch (e) { root.replaceChildren(h("div", { class: "lx-empty", text: e.message })); return; }
  const proj = info.projects.find((p) => p.id === pid);
  if (!proj) { location.hash = "#/latex"; return; }
  lapi(pid, "settings", { method: "POST", body: { touched: true } }).catch(() => {});
  view = new Workspace(proj, info);
}

class Workspace {
  constructor(proj, info) {
    Object.assign(this, { proj, info, pid: proj.id, docs: new Map(), current: null, tree: [], open: new Set(JSON.parse(localStorage.getItem(`ilx-open-${proj.id}`) || "[]")),
      autoCompile: localStorage.getItem("ilx-auto") !== "0", issues: [], compiling: false, lastCompile: null, disposed: false, ownSaves: new Map() });
    this.build();
    this.loadTree().then(() => this.openFile(localStorage.getItem(`ilx-file-${proj.id}`) || proj.main, { silent: true }).catch(() => this.openFile(proj.main)));
    this.reviewPaths = new Set();
    this.loadReviews();
    this.watch();
    this.connectChat();
    this.openPdf(); // the last PDF, as it was; compiling waits for a save or the Compile button
    this._key = (e) => this.onKey(e);
    document.addEventListener("keydown", this._key);
    this._ro = new ResizeObserver(() => this.pdfResize());
    this._ro.observe(this.pdfScroll);
  }
  dispose() {
    this.disposed = true;
    this.saveAllNow();
    this.es?.close(); this.chatEs?.close(); this._ro?.disconnect();
    document.removeEventListener("keydown", this._key);
    this.narrowMq?.removeEventListener("change", this._mq);
    clearTimeout(this.saveTimer); clearTimeout(this.compileTimer); clearInterval(this.tick);
    this.pdfTask?.destroy?.();
  }

  // ---------- layout ----------
  build() {
    const p = this.proj;
    this.statusEl = h("span", { class: "lx-status" });
    this.compileBtn = h("button", { type: "button", class: "lx-compile", title: "Compile now (Ctrl+Enter)", onclick: () => (this.compiling ? this.cancelCompile() : this.compile({ trigger: "save" })) }, ic("play", 13), h("span", { class: "lx-compile-t", text: "Compile" }));
    this.autoBox = h("input", { type: "checkbox", checked: this.autoCompile, onchange: () => { this.autoCompile = this.autoBox.checked; localStorage.setItem("ilx-auto", this.autoCompile ? "1" : "0"); } });
    this.engineSel = h("select", { class: "lx-sel lx-engine", title: "TeX engine", onchange: async () => { try { this.proj = (await lapi(this.pid, "settings", { method: "POST", body: { engine: this.engineSel.value } })).project; this.flashStatus("Engine changed: it applies from the next compile"); } catch (e) { C.toast(e.message); } } },
      this.info.engines.map((e) => h("option", { value: e, text: { pdflatex: "pdfLaTeX", xelatex: "XeLaTeX", lualatex: "LuaLaTeX" }[e] || e })));
    this.engineSel.value = p.engine;
    this.issueBtn = h("button", { type: "button", class: "lx-issues-btn", title: "Errors and warnings", onclick: () => this.toggleLog() });
    this.mainLabel = h("span", { class: "lx-crumb-main" });
    const top = h("header", { class: "lx-top" },
      C.appMenu(),
      h("a", { class: "lx-home", href: "#/latex", title: "All projects" }, ic("back", 15), h("span", { text: "Projects" })),
      this.filesBtn = tbtn("sidebar", "Show or hide the files", { onclick: () => this.toggleFiles() }),
      h("div", { class: "lx-title" }, h("b", { text: p.title }), h("span", { class: "lx-dir", text: p.dir.replace(/^\/home\/[^/]+/, "~"), title: p.dir })),
      h("span", { class: "lx-grow" }),
      this.statusEl,
      this.viewSeg = h("div", { class: "lx-views", role: "group", "aria-label": "View" },
        [["editor", "Editor", "Only the source"], ["split", "Split", "Source and PDF side by side"], ["pdf", "PDF", "Only the PDF"]].map(([v, label, title]) =>
          h("button", { type: "button", class: "lx-view", "data-v": v, title, text: label, onclick: () => this.setView(v) }))),
      h("button", { type: "button", class: "lx-tbtn", title: "File history: earlier versions of this project", onclick: () => this.toggleHistory() }, ic("history", 15), h("span", { text: "History" })));

    // files
    this.treeEl = h("div", { class: "lx-tree", role: "tree" });
    this.outlineEl = h("div", { class: "lx-outline" });
    const files = h("aside", { class: "lx-files" },
      h("div", { class: "lx-pane-h" }, h("span", { text: "Files" }), h("span", { class: "lx-grow" }),
        tbtn("newFile", "New file", { onclick: () => this.newEntry(false) }), tbtn("newFolder", "New folder", { onclick: () => this.newEntry(true) }),
        tbtn("upload", "Upload files (or drop them here)", { onclick: () => this.pickUpload() }), tbtn("refresh", "Refresh", { onclick: () => this.loadTree() })),
      this.treeEl,
      h("div", { class: "lx-pane-h lx-outline-h" }, h("span", { text: "Outline" })),
      this.outlineEl);
    files.addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.types || [])].includes("Files")) { e.preventDefault(); files.classList.add("lx-drop"); const row = e.target.closest?.(".lx-node.dir"); this.treeEl.querySelectorAll(".lx-droptarget").forEach((r) => r !== row && r.classList.remove("lx-droptarget")); row?.classList.add("lx-droptarget"); } });
    files.addEventListener("dragleave", (e) => { if (!files.contains(e.relatedTarget)) { files.classList.remove("lx-drop"); this.treeEl.querySelectorAll(".lx-droptarget").forEach((r) => r.classList.remove("lx-droptarget")); } });
    files.addEventListener("drop", (e) => { e.preventDefault(); files.classList.remove("lx-drop"); const dir = e.target.closest?.(".lx-node.dir")?.dataset.path || ""; this.treeEl.querySelectorAll(".lx-droptarget").forEach((r) => r.classList.remove("lx-droptarget")); this.upload([...e.dataTransfer.files], dir); });

    // editor
    this.crumb = h("div", { class: "lx-crumb" });
    this.saveState = h("span", { class: "lx-save" });
    this.wordsEl = h("span", { class: "lx-words", title: "Words in this file (text only, without commands and comments)" });
    this.banner = h("div", { class: "lx-banner", hidden: true });
    this.reviewBar = h("div", { class: "lx-review", hidden: true });
    this.cmHost = h("div", { class: "lx-cm" });
    this.preview = h("div", { class: "lx-preview", hidden: true });
    this.askFloat = h("button", { type: "button", class: "lx-askfloat", hidden: true, onmousedown: (e) => e.preventDefault(), onclick: () => this.focusAsk() }, ic("sparkle", 14), h("span", { text: "Ask AI" }), h("kbd", { text: navigator.platform.includes("Mac") ? "⌘K" : "Ctrl K" }));
    const editor = h("section", { class: "lx-editor" },
      h("div", { class: "lx-pane-h lx-ed-h" }, this.crumb, h("span", { class: "lx-grow" }), this.wordsEl, this.saveState,
        (this.fontBtn = h("button", { type: "button", class: "lx-ib lx-aa", title: "Editor font and size", "aria-label": "Editor font and size", "aria-haspopup": "menu", onclick: (e) => { e.stopPropagation(); this.fontMenu(); } }, "Aa")),
        tbtn("keys", "Keyboard shortcuts", { onclick: () => shortcutsDialog() }),
        tbtn("sync", "Show this line in the PDF (Ctrl+Alt+→)", { onclick: () => this.syncToPdf() }),
        h("div", { class: "lx-compile-grp" }, this.compileBtn,
          h("label", { class: "lx-auto", title: "Compile when you save (Ctrl+S) and after the assistant edits. Typing is saved as you go without compiling." }, this.autoBox, h("span", { text: "Auto" })), this.engineSel)),
      this.banner, this.reviewBar, h("div", { class: "lx-cm-wrap" }, this.cmHost, this.preview, this.askFloat,
        (this.revUp = h("button", { type: "button", class: "lx-rvpill up", hidden: true, onclick: () => this.jumpOut(-1) })),
        (this.revDown = h("button", { type: "button", class: "lx-rvpill down", hidden: true, onclick: () => this.jumpOut(1) }))));

    // pdf
    this.pageLabel = h("span", { class: "lx-page" });
    this.zoomSel = h("select", { class: "lx-sel", title: "Zoom", onchange: () => { this.zoom = this.zoomSel.value; localStorage.setItem("ilx-zoom", this.zoom); this.renderPdf(true); } },
      [["fit", "Fit width"], ["page", "Fit page"], ["0.75", "75%"], ["1", "100%"], ["1.25", "125%"], ["1.5", "150%"], ["2", "200%"]].map(([v, l]) => h("option", { value: v, text: l })));
    this.zoom = localStorage.getItem("ilx-zoom") || "fit"; this.zoomSel.value = this.zoom;
    this.pdfScroll = h("div", { class: "lx-pdf-scroll", ondblclick: (e) => this.syncFromPdf(e) });
    this.pdfScroll.addEventListener("scroll", () => this.updatePage(), { passive: true });
    this.pdfEmpty = h("div", { class: "lx-pdf-empty" });
    this.logEl = h("div", { class: "lx-log", hidden: true });
    const pdf = h("section", { class: "lx-pdf" },
      h("div", { class: "lx-pane-h lx-pdf-h" },
        this.issueBtn,
        tbtn("syncBack", "Double-click the PDF to jump to the source", { class: "lx-ib lx-hint-only", disabled: true }),
        this.pageLabel, h("span", { class: "lx-grow" }),
        tbtn("zoomOut", "Zoom out", { onclick: () => this.zoomStep(-1) }), this.zoomSel, tbtn("zoomIn", "Zoom in", { onclick: () => this.zoomStep(1) }),
        this.darkBtn = tbtn("moon", "Dark pages", { onclick: () => this.toggleDark() }),
        tbtn("download", "Download PDF", { onclick: () => this.download() })),
      h("div", { class: "lx-pdf-body" }, this.pdfScroll, this.pdfEmpty, this.logEl));

    // the prompt
    this.buildAsk();

    const rz1 = h("div", { class: "lx-rz", "data-k": "files" }), rz2 = h("div", { class: "lx-rz", "data-k": "pdf" });
    this.main = h("div", { class: "lx-main" }, files, rz1, editor, rz2, pdf);
    Object.assign(this, { filesEl: files, editorEl: editor, pdfEl: pdf, rz1, rz2 });
    this.scrim = h("div", { class: "lx-scrim", hidden: true, onclick: () => this.toggleFiles(false) });
    for (const [k, def] of [["files", 240], ["pdf", null]]) { const w = Number(localStorage.getItem(`ilx-w-${k}`)); if (w) this.main.style.setProperty(`--lx-${k}`, w + "px"); }
    this.dragEdge(rz1, "files", (x) => x - this.main.getBoundingClientRect().left, 160, 420);
    this.dragEdge(rz2, "pdf", (x) => this.main.getBoundingClientRect().right - x, 280, () => this.main.clientWidth - 420);
    this.histEl = h("aside", { class: "lx-hist", hidden: true });
    root.replaceChildren(top, h("div", { class: "lx-body" }, this.main, this.scrim, this.histEl));
    // Phones and portrait tablets show one pane at a time (the source or the PDF); wider screens can split.
    this.narrowMq = matchMedia("(max-width: 899px), (max-width: 1180px) and (orientation: portrait)");
    this._mq = () => this.applyView();
    this.narrowMq.addEventListener("change", this._mq);
    this.view = localStorage.getItem("ilx-view") || "split";
    this.filesOn = localStorage.getItem("ilx-files") !== "0";
    this.applyView();

    this.makeEditor();
    this.syncDarkBtn();
    this.setStatus("idle");
    this.updateIssues();
    this.tick = setInterval(() => this.tickStatus(), 1000);
  }
  get narrow() { return this.narrowMq.matches; }
  setView(v) {
    this.view = v;
    if (v !== "split") this.single = v;
    localStorage.setItem("ilx-view", v);
    this.applyView();
  }
  // Which panes show, and the grid columns for them.
  applyView() {
    const narrow = this.narrow;
    const view = narrow && this.view === "split" ? this.single || "editor" : this.view;
    this.shown = view;
    const showEd = view !== "pdf", showPdf = view !== "editor";
    const filesDocked = !narrow && this.filesOn, filesDrawer = narrow && this.filesDrawer;
    this.editorEl.hidden = !showEd; this.pdfEl.hidden = !showPdf;
    // the prompt sits at the bottom of the source pane, or of the PDF when that's all that shows
    const dock = showEd ? this.editorEl : this.pdfEl;
    if (this.askWrap.parentNode !== dock) dock.append(this.askWrap);
    this.rz2.hidden = !(showEd && showPdf);
    this.filesEl.hidden = !(filesDocked || filesDrawer); this.rz1.hidden = !filesDocked;
    this.filesEl.classList.toggle("drawer", narrow);
    this.scrim.hidden = !filesDrawer;
    const cols = [];
    if (filesDocked) cols.push("var(--lx-files, 240px)", "5px");
    if (showEd) cols.push("minmax(0, 1fr)");
    if (showEd && showPdf) cols.push("5px", "var(--lx-pdf, minmax(320px, 1fr))");
    else if (showPdf) cols.push("minmax(0, 1fr)");
    this.main.style.gridTemplateColumns = cols.join(" ");
    this.main.classList.toggle("narrow", narrow);
    for (const b of this.viewSeg.children) { b.classList.toggle("on", b.dataset.v === view); if (b.dataset.v === "split") b.hidden = narrow; }
    this.filesBtn.classList.toggle("on", narrow ? !!this.filesDrawer : this.filesOn);
    if (showPdf) this.pdfResize(true);
    if (showEd) requestAnimationFrame(() => this.cm?.requestMeasure());
  }
  toggleFiles(force) {
    if (this.narrow) this.filesDrawer = force ?? !this.filesDrawer;
    else { this.filesOn = force ?? !this.filesOn; localStorage.setItem("ilx-files", this.filesOn ? "1" : "0"); }
    this.applyView();
  }
  // On a phone, going from the PDF to the source (or back) switches the pane shown.
  // Editor font and size: kept in this browser and shared by every project.
  fontMenu() {
    const old = document.querySelector(".lx-fontpop");
    if (old) { old.remove(); return; }
    const fontSel = h("select", { class: "lx-sel", onchange: () => { localStorage.setItem("ilx-ed-font", fontSel.value); applyEdFont(); this.cm.requestMeasure(); } },
      ED_FONTS.map(([v, l]) => h("option", { value: v, text: l })));
    fontSel.value = edFont();
    const sizeEl = h("span", { class: "lx-fs-val" });
    const showSize = () => { const n = edSize(); sizeEl.textContent = n + " px"; minus.disabled = n <= ED_MIN; plus.disabled = n >= ED_MAX; };
    const step = (d) => { localStorage.setItem("ilx-ed-size", Math.min(ED_MAX, Math.max(ED_MIN, edSize() + d))); applyEdFont(); showSize(); this.cm.requestMeasure(); };
    const minus = h("button", { type: "button", class: "lx-ib", title: "Smaller", "aria-label": "Smaller", onclick: () => step(-1) }, "−");
    const plus = h("button", { type: "button", class: "lx-ib", title: "Larger", "aria-label": "Larger", onclick: () => step(1) }, "+");
    const reset = h("button", { type: "button", class: "lx-fs-reset", text: "Reset", onclick: () => { localStorage.removeItem("ilx-ed-font"); localStorage.removeItem("ilx-ed-size"); applyEdFont(); fontSel.value = ""; showSize(); this.cm.requestMeasure(); } });
    const pop = h("div", { class: "app-menu lx-fontpop", role: "dialog", "aria-label": "Editor font and size" },
      h("label", { class: "lx-fs-row" }, h("span", { text: "Font" }), fontSel),
      h("div", { class: "lx-fs-row" }, h("span", { text: "Size" }), h("div", { class: "lx-fs-step" }, minus, sizeEl, plus)),
      h("div", { class: "lx-fs-foot" }, h("span", { class: "hint", text: "Uses fonts installed on this device." }), reset));
    showSize();
    const r = this.fontBtn.getBoundingClientRect();
    document.body.append(pop);
    pop.style.top = `${r.bottom + 6}px`;
    pop.style.left = `${Math.max(8, Math.min(r.right - pop.offsetWidth, innerWidth - pop.offsetWidth - 8))}px`;
    setTimeout(() => document.addEventListener("click", function off(e) { if (!pop.contains(e.target)) { pop.remove(); document.removeEventListener("click", off); } }), 0);
  }

  showPane(v) { if (this.shown !== v && this.shown !== "split") { this.single = v; if (this.view !== "split") this.view = v, localStorage.setItem("ilx-view", v); this.applyView(); } }
  dragEdge(el, k, toW, min, max) {
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault(); el.setPointerCapture(e.pointerId); document.body.classList.add("resizing");
      const move = (ev) => { const mx = typeof max === "function" ? max() : max; const w = Math.max(min, Math.min(mx, toW(ev.clientX))); this.main.style.setProperty(`--lx-${k}`, w + "px"); };
      const up = () => { el.removeEventListener("pointermove", move); document.body.classList.remove("resizing"); const v = parseInt(this.main.style.getPropertyValue(`--lx-${k}`)); if (v) localStorage.setItem(`ilx-w-${k}`, v); this.pdfResize(); };
      el.addEventListener("pointermove", move); el.addEventListener("pointerup", up, { once: true });
    });
    el.addEventListener("dblclick", () => { this.main.style.removeProperty(`--lx-${k}`); localStorage.removeItem(`ilx-w-${k}`); this.pdfResize(); });
  }

  // ---------- the editor ----------
  makeEditor() {
    const hl = HighlightStyle.define([
      { tag: [t.tagName, t.keyword], color: "var(--lx-cmd)" },
      { tag: [t.atom, t.bracket], color: "var(--lx-env)" },
      { tag: t.comment, color: "var(--lx-comment)", fontStyle: "italic" },
      { tag: [t.string, t.special(t.variableName)], color: "var(--lx-math)" },
      { tag: [t.number], color: "var(--lx-num)" },
      { tag: t.invalid, color: "var(--err)" },
      { tag: [t.meta, t.definition(t.variableName)], color: "var(--lx-env)" },
    ]);
    this.langConf = new Compartment();
    const complete = (ctx) => this.complete(ctx);
    this.extensions = [
      lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), foldGutter(), drawSelection(), dropCursor(),
      EditorState.allowMultipleSelections.of(true), indentOnInput(), indentUnit.of("  "), EditorState.tabSize.of(2), bracketMatching(), closeBrackets(), rectangularSelection(),
      highlightActiveLine(), highlightSelectionMatches(), lintGutter(), syntaxHighlighting(hl), EditorView.lineWrapping, changedField, reviewField,
      EditorView.contentAttributes.of({ spellcheck: "true", autocorrect: "off", autocapitalize: "off" }),
      autocompletion({ override: [complete], icons: false }),
      this.langConf.of(StreamLanguage.define(stex)),
      keymap.of([
        { key: "Mod-s", preventDefault: true, run: () => { this.saveNow("user"); return true; } },
        { key: "Mod-Enter", preventDefault: true, run: () => { this.saveNow("compile"); return true; } },
        { key: "Mod-k", preventDefault: true, run: () => { this.focusAsk(); return true; } },
        { key: "Ctrl-Alt-ArrowRight", run: () => { this.syncToPdf(); return true; } },
        { key: "Mod-]", preventDefault: true, run: (v) => indentParagraph(v, indentMore) },
        { key: "Mod-[", preventDefault: true, run: (v) => indentParagraph(v, indentLess) },
        { key: "Mod-b", preventDefault: true, run: (v) => wrapWith(v, "\\textbf{", "}") },
        { key: "Mod-i", preventDefault: true, run: (v) => wrapWith(v, "\\textit{", "}") },
        { key: "Mod-u", preventDefault: true, run: (v) => wrapWith(v, "\\underline{", "}") },
        { key: "Mod-Shift-e", preventDefault: true, run: (v) => wrapWith(v, "\\emph{", "}") },
        { key: "Mod-Shift-t", preventDefault: true, run: (v) => wrapWith(v, "\\texttt{", "}") },
        { key: "Mod-m", preventDefault: true, run: (v) => wrapWith(v, "$", "$") },
        { key: "Mod-Shift-m", preventDefault: true, run: (v) => wrapWith(v, "\\[\n  ", "\n\\]") },
        { key: "Mod-/", preventDefault: true, run: (v) => toggleComment(v) },
        { key: "Mod-Shift-l", preventDefault: true, run: (v) => wrapWith(v, "\\begin{itemize}\n  \\item ", "\n\\end{itemize}") },
        { key: "Mod-Shift-f", preventDefault: true, run: (v) => wrapWith(v, "\\begin{figure}[h]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{", "}\n  \\caption{}\n  \\label{fig:}\n\\end{figure}") },
        ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, indentWithTab]),
      EditorView.updateListener.of((u) => this.onUpdate(u)),
      EditorView.theme({}, { dark: matchMedia("(prefers-color-scheme: dark)").matches }),
    ];
    applyEdFont();
    this.cm = new EditorView({ parent: this.cmHost, state: EditorState.create({ doc: "", extensions: this.extensions }) });
    this.cm.scrollDOM.addEventListener("scroll", () => { this.placeAskFloat(); this.drawRevPills(); }, { passive: true });
    this.cm.contentDOM.addEventListener("focus", () => { if (!this.chatRunning && !this.threadBox.hidden) this.showThread(false); }); // back to writing: fold the conversation away
  }
  onUpdate(u) {
    if (u.docChanged && this.current && !this._loading) {
      const d = this.docs.get(this.current);
      d.dirty = true;
      this.setSave("edited");
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => this.saveNow(), 900); // keeps your typing on disk; doesn't compile
      clearTimeout(this.outlineTimer); this.outlineTimer = setTimeout(() => this.drawOutline(), 600);
      if (d.reviewBase != null) { clearTimeout(this.reviewTimer); this.reviewTimer = setTimeout(() => this.drawReview(), 250); }
    }
    if (u.geometryChanged) this.drawRevPills();
    if (u.selectionSet || u.docChanged || u.geometryChanged) { this.placeAskFloat(); if (u.selectionSet) this.updateSelectionChip(); }
  }
  complete(ctx) {
    const sy = this.symbols || {}, before = ctx.state.doc.sliceString(Math.max(0, ctx.pos - 2000), ctx.pos);
    // inside \cref{…}, \citep[..]{…}: any command named like a reference or citation, so your own too;
    // in a list (\cref{a,b}) only the key being typed is replaced
    const key = before.match(/\\([a-zA-Z]+)\*?\s*(?:\[[^\]]*\]\s*)*\{([^{}\\%]*)$/);
    const isRef = key && /ref(?:s|range)?$/i.test(key[1]) && key[1] !== "href", isCite = key && /cite/i.test(key[1]);
    if (isRef || isCite) {
      const from = ctx.pos - key[2].match(/[^,\s]*$/)[0].length;
      const options = isRef ? [...this.collectLabels()].map(([label, file]) => ({ label, type: "variable", detail: file && file !== this.current ? baseName(file) : undefined }))
        : (sy.cites || []).map((c) => ({ label: c.key, type: "constant", detail: c.by || undefined, info: c.title || undefined }));
      return { from, options, validFor: /^[^{},\s]*$/ };
    }
    const env = ctx.matchBefore(/\\(?:begin|end)\{[a-zA-Z*]*/);
    if (env) return { from: env.from + env.text.indexOf("{") + 1, options: [...new Set([...(sy.envs || []), ...ENVS])].map((e) => ({ label: e, type: "type" })), validFor: /^[a-zA-Z*]*$/ };
    const cmd = ctx.matchBefore(/\\[a-zA-Z]*/);
    if (!cmd || (cmd.from === cmd.to && !ctx.explicit)) return null;
    // your own macros first, then the usual commands, then what local class and package files define
    const own = new Map((sy.macros || []).map((m) => [`\\${m.name}`, m]));
    const options = [...own].map(([label, m]) => ({ label, apply: applyCmd(label + "{}".repeat(m.args)), detail: m.body || undefined, type: "keyword", boost: !m.pkg ? 20 : m.file.includes("/") ? -20 : 10 }));
    for (const [label, apply, info] of CMDS) if (!own.has(label)) options.push({ label, apply: applyCmd(apply), detail: info, type: "keyword" });
    return { from: cmd.from, options, validFor: /^\\[a-zA-Z]*$/ };
  }
  // label -> file: the document's, plus those just typed in the open file
  collectLabels() {
    const map = new Map((this.symbols?.labels || []).filter((l) => l.file !== this.current).map((l) => [l.label, l.file]));
    if (this.current) for (const m of this.cm.state.doc.toString().matchAll(/\\label\{([^{}#\\]+)\}/g)) map.set(m[1].trim(), this.current);
    return map;
  }
  // The project's macros, labels and citation keys, read again shortly after files change.
  loadSymbols(wait = 0) {
    clearTimeout(this.symTimer);
    this.symTimer = setTimeout(async () => {
      try { const r = await lapi(this.pid, `symbols?file=${encodeURIComponent(this.current || "")}`); if (!this.disposed) this.symbols = r; } catch {}
    }, wait);
  }

  // ---------- files ----------
  async loadTree() {
    try { const r = await lapi(this.pid, "tree"); this.tree = r.files; this.proj.main = r.main; } catch (e) { C.toast(e.message); return; }
    this.drawTree();
    this.loadSymbols();
  }
  drawTree() {
    const byParent = new Map();
    for (const f of this.tree) { const par = f.path.includes("/") ? f.path.replace(/\/[^/]+$/, "") : ""; if (!byParent.has(par)) byParent.set(par, []); byParent.get(par).push(f); }
    const rows = [];
    const walk = (par, depth) => {
      for (const f of byParent.get(par) || []) {
        const isOpen = this.open.has(f.path);
        const row = h("div", { class: `lx-node${f.dir ? " dir" : ""}${f.path === this.current ? " on" : ""}`, role: "treeitem", tabindex: -1, title: f.path, style: `--d:${depth}`, "data-path": f.path,
          onclick: () => { if (f.dir) { isOpen ? this.open.delete(f.path) : this.open.add(f.path); localStorage.setItem(`ilx-open-${this.pid}`, JSON.stringify([...this.open])); this.drawTree(); } else { this.openFile(f.path); if (this.narrow) { this.filesDrawer = false; this.showPane("editor"); this.applyView(); } } },
          oncontextmenu: (e) => { e.preventDefault(); this.nodeMenu(e, f); } },
          f.dir ? h("span", { class: "lx-tw" }, ic(isOpen ? "chevD" : "chevR", 12)) : h("span", { class: "lx-tw" }),
          ic(f.dir ? "folder" : fileIcon(f.path), 15), h("span", { class: "lx-nn", text: baseName(f.path) }),
          f.path === this.proj.main ? h("span", { class: "lx-mainbadge", text: "main", title: "The file that gets compiled" }) : null,
          (f.dir ? !isOpen && [...this.reviewPaths].some((r) => r.startsWith(f.path + "/")) : this.reviewPaths.has(f.path)) ? h("span", { class: "lx-rvdot", title: "Changes to review" }) : null,
          h("button", { type: "button", class: "lx-nm", title: "More", "aria-label": "More", onclick: (e) => { e.stopPropagation(); this.nodeMenu(e, f); } }, ic("more", 14)));
        rows.push(row);
        if (f.dir && isOpen) walk(f.path, depth + 1);
      }
    };
    walk("", 0);
    this.treeEl.replaceChildren(...rows);
  }
  nodeMenu(e, f) {
    document.querySelector(".lx-menu")?.remove();
    const item = (label, fn, danger) => h("button", { type: "button", class: `lx-mi${danger ? " danger" : ""}`, text: label, onclick: () => { menu.remove(); fn(); } });
    const menu = h("div", { class: "lx-menu", style: `left:${e.clientX}px;top:${e.clientY}px` },
      !f.dir && /\.tex$/i.test(f.path) && f.path !== this.proj.main ? item("Set as main file", () => this.setMain(f.path)) : null,
      f.dir ? item("New file here", () => this.newEntry(false, f.path)) : null,
      f.dir ? null : item("Download", () => this.downloadFile(f.path)),
      item("Rename…", () => this.renameEntry(f)),
      item("Delete…", () => this.deleteEntry(f), true));
    document.body.append(menu);
    const r = menu.getBoundingClientRect();
    if (r.bottom > innerHeight) menu.style.top = `${innerHeight - r.height - 8}px`;
    setTimeout(() => document.addEventListener("pointerdown", function off(ev) { if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener("pointerdown", off); } }), 0);
  }
  async newEntry(dir, parent) {
    const cur = parent ?? (this.current?.includes("/") ? this.current.replace(/\/[^/]+$/, "") : "");
    const name = prompt(dir ? "New folder name" : "New file name (e.g. sections/intro.tex)", dir ? "" : "untitled.tex");
    if (!name?.trim()) return;
    const path = (cur ? cur + "/" : "") + name.trim().replace(/^\/+/, "");
    try { const r = await lapi(this.pid, "create", { method: "POST", body: { path, dir } }); if (path.includes("/")) this.open.add(path.replace(/\/[^/]+$/, "")); await this.loadTree(); if (!dir) this.openFile(r.path); } catch (e) { C.toast(e.message); }
  }
  async renameEntry(f) {
    const name = prompt("Rename to", baseName(f.path));
    if (!name?.trim() || name === baseName(f.path)) return;
    const to = (f.path.includes("/") ? f.path.replace(/\/[^/]+$/, "") + "/" : "") + name.trim();
    try {
      await this.saveAllNow();
      const r = await lapi(this.pid, "rename", { method: "POST", body: { from: f.path, to } });
      const d = this.docs.get(f.path); if (d) { this.docs.delete(f.path); this.docs.set(r.path, d); }
      if (this.current === f.path) this.current = r.path;
      await this.loadTree(); this.drawCrumb();
      if (this.current === r.path && d && d.kind !== "text") this.openFile(r.path);
    } catch (e) { C.toast(e.message); }
  }
  async downloadFile(path) {
    if (this.docs.get(path)?.dirty || path === this.current) await this.saveAllNow().catch(() => {}); // include what you just typed
    const a = h("a", { href: `/api/latex/${this.pid}/raw?download=1&path=${encodeURIComponent(path)}`, download: baseName(path) });
    document.body.append(a); a.click(); a.remove();
  }
  async deleteEntry(f) {
    if (!confirm(`Delete ${f.path}${f.dir ? " and everything in it" : ""}?\n\nThis removes it from disk and can't be undone here.`)) return;
    try {
      await lapi(this.pid, "remove", { method: "POST", body: { path: f.path } });
      for (const k of [...this.docs.keys()]) if (k === f.path || k.startsWith(f.path + "/")) this.docs.delete(k);
      if (this.current && (this.current === f.path || this.current.startsWith(f.path + "/"))) { this.current = null; this.openFile(this.proj.main); }
      await this.loadTree();
    } catch (e) { C.toast(e.message); }
  }
  async openFile(path, { line, silent, select } = {}) {
    if (!path) return;
    if (path === this.current && this.docs.get(path)?.kind === "text" && !this.cmHost.hidden) { if (line) this.gotoLine(line, select); else this.cm.focus(); return; } // already open: just move there
    if (this.current && this.current !== path) { const d = this.docs.get(this.current); if (d) d.state = this.cm.state; }
    let d = this.docs.get(path);
    if (!d || d.kind !== "text") { // pictures and the like are looked up each time: they may have changed
      let r;
      try { r = await lapi(this.pid, `file?path=${encodeURIComponent(path)}`); } catch (e) { if (!silent) C.toast(e.message); throw e; }
      d = { kind: r.kind, size: r.size, hash: r.hash, dirty: false, state: r.kind === "text" ? EditorState.create({ doc: r.text, extensions: this.extensions }) : null };
      this.docs.set(path, d);
    }
    this.current = path;
    localStorage.setItem(`ilx-file-${this.pid}`, path);
    // reveal it in the tree
    let par = path; while (par.includes("/")) { par = par.replace(/\/[^/]+$/, ""); this.open.add(par); }
    this.drawTree(); this.drawCrumb();
    if (d.kind !== "text") {
      this.cmHost.hidden = true; this.preview.hidden = false; this.askFloat.hidden = true;
      this.reviewBar.hidden = true;
      this.showPreview(path, d);
      this.setSave("");
      this.drawOutline();
      return;
    }
    this.cmHost.hidden = false; this.preview.hidden = true;
    this._loading = true; this.cm.setState(d.state); this._loading = false;
    this.applyDiagnostics();
    this.syncReview(path);
    this.setSave(d.dirty ? "edited" : "saved");
    this.drawOutline();
    if (line) this.gotoLine(line, select);
    else this.cm.focus();
  }
  // A file the editor can't open as text: a picture or a PDF figure is shown, anything else offers a download.
  showPreview(path, d) {
    const src = `/api/latex/${this.pid}/raw?path=${encodeURIComponent(path)}&t=${Date.now()}`;
    const info = h("span", { class: "lx-pv-info", text: fmtSize(d.size || 0) });
    const dl = (cls) => h("button", { type: "button", class: `btn small${cls}`, onclick: () => this.downloadFile(path) }, ic("download", 14), "Download");
    const body = h("div", { class: "lx-pv-body" }), bar = h("div", { class: "lx-pv-bar" }, h("span", { class: "lx-pv-name", text: baseName(path), title: path }), info, h("span", { class: "lx-grow" }), dl(""));
    const none = (why) => {
      bar.hidden = true;
      body.replaceChildren(h("div", { class: "lx-pv-none" }, ic(fileIcon(path), 34), h("div", { class: "lx-pv-name", text: baseName(path) }), h("div", { class: "lx-pv-info", text: `${why} · ${fmtSize(d.size || 0)}` }), dl(" primary")));
    };
    this.preview.replaceChildren(bar, body);
    if (d.kind === "image") {
      const img = h("img", { src, alt: baseName(path), title: "Click for full size", onclick: () => { const full = body.classList.toggle("full"); img.title = full ? "Click to fit" : "Click for full size"; } });
      img.onload = () => { if (img.naturalWidth) info.textContent = `${img.naturalWidth} × ${img.naturalHeight} · ${fmtSize(d.size || 0)}`; };
      img.onerror = () => none("This picture can't be shown");
      body.append(img);
    } else if (d.kind === "pdf") this.previewPdf(src, body, info, d, none);
    else none(/\.eps$/i.test(path) ? "EPS pictures can't be shown here" : (d.size || 0) > 4 * 1024 ** 2 ? "Too big to open in the editor" : "This file can't be opened in the editor");
  }
  // The first pages of a PDF in the project (usually a figure).
  async previewPdf(src, body, info, d, none) {
    const MAX = 20;
    let task;
    try {
      const res = await fetch(src);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      task = pdfjs.getDocument({ data: new Uint8Array(await res.arrayBuffer()), isEvalSupported: false });
      const doc = await task.promise;
      info.textContent = `${doc.numPages} page${doc.numPages === 1 ? "" : "s"} · ${fmtSize(d.size || 0)}`;
      body.classList.add("pages");
      for (let i = 1; i <= Math.min(doc.numPages, MAX) && body.isConnected; i++) {
        const page = await doc.getPage(i), one = page.getViewport({ scale: 1 }), box = this.preview.getBoundingClientRect();
        const w = Math.max(160, (box.width || 600) - 60), hh = Math.max(160, (box.height || 600) - 90);
        const scale = Math.min(w / one.width, doc.numPages === 1 ? hh / one.height : Infinity, 4), vp = page.getViewport({ scale: scale * Math.min(devicePixelRatio || 1, 2) });
        const canvas = h("canvas", { width: Math.ceil(vp.width), height: Math.ceil(vp.height), style: `width:${Math.floor(one.width * scale)}px` });
        await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
        body.append(canvas);
      }
      if (doc.numPages > MAX) body.append(h("div", { class: "lx-pv-info", text: `Showing the first ${MAX} pages. Download the file for the rest.` }));
    } catch (e) { console.warn("PDF preview:", e); if (body.isConnected) none("This PDF can't be shown"); }
    finally { task?.destroy(); }
  }
  drawCrumb() {
    const parts = (this.current || "").split("/");
    this.crumb.replaceChildren(ic(fileIcon(this.current || ""), 14), ...parts.flatMap((p, i) => [...(i ? [h("span", { class: "lx-sep", text: "/" })] : []), h("span", { class: i === parts.length - 1 ? "lx-crumb-f" : "", text: p })]));
  }
  gotoLine(line, select) {
    const doc = this.cm.state.doc, ln = doc.line(Math.max(1, Math.min(doc.lines, line)));
    this.cm.dispatch({ selection: select ? { anchor: ln.from, head: ln.to } : { anchor: ln.from }, effects: EditorView.scrollIntoView(ln.from, { y: "center" }) });
    this.cm.focus();
    // a short highlight on the line
    requestAnimationFrame(() => { const el = this.cm.domAtPos(ln.from)?.node; const lineEl = (el?.nodeType === 3 ? el.parentElement : el)?.closest?.(".cm-line"); if (lineEl) { lineEl.classList.remove("lx-flash"); void lineEl.offsetWidth; lineEl.classList.add("lx-flash"); } });
  }
  drawWords() {
    const d = this.current && this.docs.get(this.current);
    if (!d || d.kind !== "text") { this.wordsEl.textContent = ""; return; }
    let t = this.cm.state.doc.toString();
    const body = t.indexOf("\\begin{document}"); if (body >= 0) t = t.slice(body + 16);
    t = t.replace(/(^|[^\\])%.*$/gm, "$1").replace(/\\(begin|end|label|ref|eqref|cref|cite\w*|includegraphics|input|include|usepackage|bibliography\w*)\*?(\[[^\]]*\])?\{[^}]*\}/g, " ")
      .replace(/\$\$[\s\S]*?\$\$|\$[^$]*\$/g, " ").replace(/\\[a-zA-Z@]+\*?/g, " ").replace(/[{}\[\]~\\&#^_]/g, " ");
    const n = (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;
    this.wordsEl.textContent = `${n.toLocaleString()} word${n === 1 ? "" : "s"}`;
  }
  drawOutline() {
    this.drawWords();
    const d = this.current && this.docs.get(this.current);
    if (!d || d.kind !== "text") { this.outlineEl.replaceChildren(h("div", { class: "lx-outline-none", text: "No outline" })); return; }
    const text = this.cm.state.doc.toString(), items = [];
    const LV = { part: 0, chapter: 0, section: 1, subsection: 2, subsubsection: 3, paragraph: 4 };
    for (const m of text.matchAll(/^[^%\n]*?\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\s*(?:\[[^\]]*\])?\{([^}\n]*)\}/gm)) {
      const line = text.slice(0, m.index).split("\n").length;
      items.push(h("button", { type: "button", class: "lx-oi", style: `--d:${LV[m[1]]}`, title: `Line ${line}`, onclick: () => this.gotoLine(line) }, h("span", { text: m[2].replace(/\\[a-zA-Z]+\s*/g, "").trim() || m[1] })));
      if (items.length > 300) break;
    }
    this.outlineEl.replaceChildren(...(items.length ? items : [h("div", { class: "lx-outline-none", text: "No sections in this file" })]));
  }

  // ---------- saving ----------
  setSave(s) {
    this.saveState.className = `lx-save ${s}`;
    this.saveState.textContent = { edited: "Edited", saving: "Saving…", saved: "Saved", conflict: "Changed on disk", error: "Not saved" }[s] || "";
  }
  // mode: undefined = just keep it on disk (autosave), "user" = you saved (Ctrl+S: compiles when Auto
  // is on), "compile" = compile now (the Compile button, Ctrl+Enter).
  async saveNow(mode) {
    clearTimeout(this.saveTimer);
    const path = this.current, d = path && this.docs.get(path);
    if (d?.kind === "text" && d.dirty) await this.saveDoc(path, d, this.cm.state);
    if (mode === "compile" || (mode === "user" && this.autoCompile)) this.compile({ trigger: "save" });
    else if (mode === "user") this.flashSave("Saved");
  }
  async setMain(path) {
    try { this.proj = (await lapi(this.pid, "settings", { method: "POST", body: { main: path } })).project; this.drawTree(); this.flashStatus(`Main file: ${baseName(path)} · save or press Compile to build it`); }
    catch (ex) { C.toast(ex.message); }
  }
  flashStatus(text) { if (this.statusKind === "compiling") return; this.statusEl.className = "lx-status note"; this.statusEl.textContent = text; this.noteUntil = Date.now() + 4000; clearTimeout(this.noteTimer); this.noteTimer = setTimeout(() => this.restoreStatus(), 4000); }
  restoreStatus() {
    if (this.statusKind === "compiling") return;
    const errs = this.issues.filter((i) => i.level === "error").length;
    if (errs) this.setStatus("error", `${errs} error${errs > 1 ? "s" : ""}`);
    else this.setStatus(this.lastCompile ? "ok" : "idle", this.lastCompile ? this.compiledText() : "");
  }
  async saveAllNow() {
    if (this.current) { const d = this.docs.get(this.current); if (d) d.state = this.cm.state; }
    for (const [path, d] of this.docs) if (d.kind === "text" && d.dirty) await this.saveDoc(path, d, d.state);
  }
  async saveDoc(path, d, state, force) {
    const text = state.doc.toString();
    if (path === this.current) this.setSave("saving");
    try {
      this.ownSaves.set(path, Date.now());
      d.sending = text;
      const r = await lapi(this.pid, "save", { method: "POST", body: { path, text, base: force ? null : d.hash } });
      if (r.conflict) { d.diskText = r.text; d.diskHash = r.hash; if (path === this.current) { this.setSave("conflict"); this.showConflict(path, d); } return false; }
      d.hash = r.hash;
      if ((path === this.current ? this.cm.state : d.state).doc.toString() === text) d.dirty = false;
      if (path === this.current) this.setSave(d.dirty ? "edited" : "saved");
      return true;
    } catch (e) { if (path === this.current) this.setSave("error"); C.toast(`Couldn't save ${path}: ${e.message}`); return false; }
    finally { if (d.sending === text) d.sending = null; }
  }
  showConflict(path, d) {
    this.banner.hidden = false;
    this.banner.replaceChildren(ic("warn", 15), h("span", { text: `${baseName(path)} changed on disk while you were editing it.` }), h("span", { class: "lx-grow" }),
      h("button", { class: "btn small", type: "button", text: "Load the disk version", onclick: () => { this.banner.hidden = true; this.replaceDoc(path, d, d.diskText, d.diskHash); } }),
      h("button", { class: "btn small", type: "button", text: "Keep mine", onclick: async () => { this.banner.hidden = true; await this.saveDoc(path, d, this.cm.state, true); if (this.autoCompile) this.compile(); } }));
  }
  replaceDoc(path, d, text, hash, byClaude) {
    d.hash = hash; d.dirty = false;
    if (path === this.current) {
      const sel = this.cm.state.selection.main, len = text.length, before = this.cm.state.doc.toString();
      const spots = changedSpots(before, text), lines = spots.lines;
      this._loading = true;
      this.cm.dispatch({ changes: { from: 0, to: this.cm.state.doc.length, insert: text }, selection: { anchor: Math.min(sel.anchor, len), head: Math.min(sel.head, len) } });
      if (lines.length && !byClaude) this.cm.dispatch({ effects: [markLines.of(spots), EditorView.scrollIntoView(this.cm.state.doc.line(Math.min(lines[0], this.cm.state.doc.lines)).from, { y: "nearest" })] });
      this._loading = false;
      if (byClaude && lines.length) this.cm.dispatch({ effects: EditorView.scrollIntoView(this.cm.state.doc.line(Math.min(lines[0], this.cm.state.doc.lines)).from, { y: "nearest" }) });
      this.syncReview(path);
      this.setSave("saved"); this.drawOutline();
    } else d.state = EditorState.create({ doc: text, extensions: this.extensions });
  }

  // ---------- changes on disk (Claude editing, git, another editor) ----------
  watch() {
    this.es = new EventSource(`/api/latex/${this.pid}/events`);
    this.es.onmessage = (m) => {
      const e = JSON.parse(m.data);
      if (this.disposed) return;
      if (e.kind === "review") { this.onReviews(e.paths); return; }
      if (e.kind !== "changed") return;
      // Every change is checked against what the editor shows (so our own saves are no-ops); no
      // time window, since Claude can edit a file a moment after you saved it.
      const foreign = e.paths;
      if (foreign.some((p) => !this.tree.some((f) => f.path === p))) { clearTimeout(this.treeTimer); this.treeTimer = setTimeout(() => this.loadTree(), 300); }
      if (foreign.some((p) => /\.(tex|bib|sty|cls|ltx)$/i.test(p))) this.loadSymbols(400);
      for (const p of foreign) {
        const d = this.docs.get(p);
        if (d?.kind === "text") this.syncFromDisk(p, d, this.chatRunning).catch(() => {});
        else if (d && p === this.current) { clearTimeout(this.previewTimer); this.previewTimer = setTimeout(() => { if (!this.disposed && this.current === p) this.openFile(p, { silent: true }).catch(() => {}); }, 500); }
      }
      if (foreign.some((p) => /\.(tex|bib|sty|cls|bst|png|jpe?g|pdf|eps|svg)$/i.test(p))) {
        if (this.chatRunning) this.compileAfterTurn = true; // Claude saved: compile once its turn is done
        // changes from anything else (git, another editor) only reload; they don't compile
      }
    };
  }
  // Bring an open file up to date with the disk (or flag a conflict if you have unsaved typing).
  async syncFromDisk(p, d, byClaude) {
    const r = await lapi(this.pid, `file?path=${encodeURIComponent(p)}`);
    if (this.docs.get(p) !== d) return;
    const shown = p === this.current ? this.cm.state.doc.toString() : d.state?.doc.toString();
    if (r.text === shown) { d.hash = r.hash; return; }
    // Our own save, and you have typed since (or its reply is still on the way): nobody else changed it.
    if (d.dirty && (r.hash === d.hash || r.text === d.sending)) return;
    if (d.dirty) { d.diskText = r.text; d.diskHash = r.hash; if (p === this.current) { this.setSave("conflict"); this.showConflict(p, d); } return; }
    this.replaceDoc(p, d, r.text, r.hash, byClaude);
    if (p === this.current) this.flashSave(byClaude ? "Edited by the assistant" : "Updated on disk");
  }
  // When a turn ends, check every open file against the disk before showing the review: if a change
  // notice was missed, the review would be worked out against stale text (showing changes that never
  // happened, or closing a review because the stale text matched the text from before the turn).
  async recheckDocs() {
    this.rechecking = true;
    try { await Promise.all([...this.docs].filter(([, d]) => d.kind === "text").map(([p, d]) => this.syncFromDisk(p, d, true).catch(() => {}))); }
    finally { this.rechecking = false; }
    if (this.cm && this.current) this.drawReview();
  }
  flashSave(text) { this.saveState.className = "lx-save updated"; this.saveState.textContent = text; setTimeout(() => this.setSave(this.docs.get(this.current)?.dirty ? "edited" : "saved"), 2500); }

  // ---------- review ----------
  async loadReviews() {
    try { this.onReviews((await lapi(this.pid, "review")).paths); } catch {}
  }
  onReviews(paths) {
    const was = this.reviewPaths; this.reviewPaths = new Set(paths);
    for (const [p, d] of this.docs) {
      if (d.kind !== "text") continue;
      if (!this.reviewPaths.has(p)) { if (d.reviewBase != null || d.reviewBase === undefined) { d.reviewBase = null; if (p === this.current) this.drawReview(); } }
      else if (!was.has(p) || d.reviewBase == null) { d.reviewBase = undefined; if (p === this.current) this.syncReview(p); }
    }
    this.drawTree();
  }
  // make sure the open file's base is loaded, then draw
  async syncReview(path) {
    const d = this.docs.get(path); if (!d || d.kind !== "text") return;
    if (!this.reviewPaths.has(path)) { d.reviewBase = null; if (path === this.current) this.drawReview(); return; }
    if (d.reviewBase === undefined) {
      const tok = (d.reviewTok = (d.reviewTok || 0) + 1);
      try { const r = await lapi(this.pid, `review?path=${encodeURIComponent(path)}`); if (d.reviewTok !== tok) return; d.reviewBase = r.base; } catch { return; }
    }
    if (path === this.current) this.drawReview();
  }
  drawReview() {
    const path = this.current, d = path && this.docs.get(path);
    const base = d?.kind === "text" ? d.reviewBase : null;
    if (this.rechecking) return; // the end-of-turn disk check draws when it's done
    if (base == null || this.chatRunning) { // nothing to review, or Claude is still working: wait for the turn to end
      this.hunks = []; this.reviewBar.hidden = true; this.cm.dispatch({ effects: setReviewDeco.of(Decoration.none) }); this.drawRevPills(); return;
    }
    const docText = this.cm.state.doc.toString();
    if (docText === base) { this.finishReview(path); return; }
    const hunks = (this.hunks = reviewHunks(base, docText)), doc = this.cm.state.doc, deco = [];
    const lineStart = (k) => (k < doc.lines ? doc.line(k + 1).from : doc.length); // k: 0-based line
    hunks.forEach((hk, k) => {
      const from = lineStart(hk.bFrom), to = hk.bTo > hk.bFrom ? doc.line(hk.bTo).to : from;
      for (let ln = hk.bFrom; ln < hk.bTo; ln++) deco.push(Decoration.line({ class: "lx-rv-line" }).range(doc.line(ln + 1).from));
      const bar = Decoration.widget({ widget: new HunkBar(this, k, hunks.length), block: true, side: 1 });
      if (!hk.b) { // only removed: the old text as a block, then the buttons
        const atEnd = hk.bFrom >= doc.lines && docText.length > 0;
        deco.push(Decoration.widget({ widget: new DelWidget(hk.a, true), block: true, side: atEnd ? 1 : -2 }).range(from));
        deco.push(Decoration.widget({ widget: new HunkBar(this, k, hunks.length), block: true, side: atEnd ? 2 : -1 }).range(from));
        return;
      }
      const wd = hk.a ? C.wordDiff(hk.a, hk.b) : null;
      if (!wd || wd.sim < 0.35) { // new, or rewritten: old paragraph above, all new text marked
        if (hk.a) deco.push(Decoration.widget({ widget: new DelWidget(hk.a, true), block: true, side: -2 }).range(from));
        deco.push(Decoration.mark({ class: "lx-rv-ins" }).range(from, to));
      } else {
        let pos = from;
        for (const bl of wd.blocks) {
          if (bl.eq != null) { pos += bl.eq.length; continue; }
          if (bl.del && bl.del.trim()) deco.push(Decoration.widget({ widget: new DelWidget(bl.del, false), side: -1 }).range(pos));
          if (bl.ins) { if (bl.ins.trim()) deco.push(Decoration.mark({ class: "lx-rv-ins" }).range(pos, pos + bl.ins.length)); pos += bl.ins.length; }
        }
      }
      deco.push(bar.range(to));
    });
    this.cm.dispatch({ effects: setReviewDeco.of(Decoration.set(deco, true)) });
    const n = hunks.length;
    this.reviewBar.hidden = false;
    const btn = (cls, icon, label, title, fn) => h("button", { type: "button", class: `btn small ${cls}`, title, onclick: fn }, ic(icon, 13), label);
    this.reviewBar.replaceChildren(
      h("span", { class: "lx-rvdot" }),
      h("span", { class: "lx-review-t" }, h("b", { text: `${n} change${n === 1 ? "" : "s"} from the assistant` }), h("span", { class: "lx-review-sub", text: " · already in the PDF; reject what you don't want" })),
      tbtn("chevU", "Previous change", { onclick: () => this.jumpHunk(-1) }), tbtn("chevD", "Next change", { onclick: () => this.jumpHunk(1) }),
      btn("", "x", "Reject all", "Put back the text from before the assistant's changes in this file", () => this.reviewAll(false)),
      btn("primary", "check", "Accept all", "Keep all of the assistant's changes in this file", () => this.reviewAll(true)));
    requestAnimationFrame(() => this.drawRevPills());
  }
  // How many changes are above and below what's on screen.
  visibleLines() {
    const sd = this.cm.scrollDOM, r = sd.getBoundingClientRect(), doc = this.cm.state.doc;
    const x = r.left + Math.min(80, r.width / 2);
    const top = this.cm.posAtCoords({ x, y: r.top + 6 }, false), bot = this.cm.posAtCoords({ x, y: Math.max(r.top + 10, r.bottom - 34) }, false);
    return [doc.lineAt(top).number - 1, doc.lineAt(bot).number - 1];
  }
  revSides() {
    if (!this.hunks?.length || this.cmHost.hidden) return { up: [], down: [] };
    const [top, bot] = this.visibleLines();
    return { up: this.hunks.filter((hk) => Math.max(hk.bFrom, hk.bTo - 1) < top), down: this.hunks.filter((hk) => hk.bFrom > bot) };
  }
  drawRevPills() {
    if (!this.revUp) return;
    const { up, down } = this.revSides();
    const say = (n, w) => `${n} change${n === 1 ? "" : "s"} ${w}`;
    this.revUp.hidden = !up.length; this.revDown.hidden = !down.length;
    if (up.length) this.revUp.replaceChildren(ic("chevU", 13), h("span", { text: say(up.length, "above") }));
    if (down.length) this.revDown.replaceChildren(ic("chevD", 13), h("span", { text: say(down.length, "below") }));
  }
  jumpOut(dir) {
    const { up, down } = this.revSides(), hk = dir < 0 ? up.at(-1) : down[0];
    if (!hk) return;
    const doc = this.cm.state.doc, pos = hk.bFrom < doc.lines ? doc.line(hk.bFrom + 1).from : doc.length;
    this.cm.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
  }
  jumpHunk(dir) {
    if (!this.hunks?.length) return;
    const doc = this.cm.state.doc, at = doc.lineAt(this.cm.state.selection.main.head).number - 1;
    const order = this.hunks.map((hk) => hk.bFrom);
    let k = dir > 0 ? order.findIndex((l) => l > at) : order.findLastIndex((l) => l < at);
    if (k < 0) k = dir > 0 ? 0 : order.length - 1;
    const pos = order[k] < doc.lines ? doc.line(order[k] + 1).from : doc.length;
    this.cm.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
    this.cm.focus();
  }
  // accept: the base takes Claude's text for this hunk; reject: the file takes the base's text.
  async reviewHunk(k, accept) {
    const path = this.current, d = this.docs.get(path), hk = this.hunks?.[k];
    if (!d || d.reviewBase == null || !hk) return;
    const docText = this.cm.state.doc.toString();
    if (accept) {
      const nb = spliceLines(d.reviewBase.split("\n"), hk.aFrom, hk.aTo, hk.bTo > hk.bFrom ? docText.split("\n").slice(hk.bFrom, hk.bTo) : []);
      await this.setBase(path, d, nb);
    } else {
      const nd = spliceLines(docText.split("\n"), hk.bFrom, hk.bTo, hk.aTo > hk.aFrom ? d.reviewBase.split("\n").slice(hk.aFrom, hk.aTo) : []);
      this.cm.dispatch({ changes: minimalChange(docText, nd) });
      await this.saveNow("user");
    }
    this.drawReview();
  }
  async reviewAll(accept) {
    const path = this.current, d = this.docs.get(path);
    if (!d || d.reviewBase == null) return;
    if (!accept) { this.cm.dispatch({ changes: minimalChange(this.cm.state.doc.toString(), d.reviewBase) }); await this.saveNow("user"); }
    await this.finishReview(path);
  }
  async setBase(path, d, base) {
    d.reviewBase = base;
    if (base === (path === this.current ? this.cm.state.doc.toString() : d.state?.doc.toString())) return this.finishReview(path);
    try { await lapi(this.pid, "review", { method: "POST", body: { path, base } }); } catch (e) { C.toast(e.message); }
  }
  async finishReview(path) {
    const d = this.docs.get(path); if (d) d.reviewBase = null;
    this.reviewPaths.delete(path); this.drawTree();
    if (path === this.current) this.drawReview();
    try { await lapi(this.pid, "review", { method: "POST", body: { path, clear: true } }); } catch (e) { C.toast(e.message); }
  }

  showEdited(path, n) {
    this.banner.hidden = false;
    this.banner.className = "lx-banner info";
    this.banner.replaceChildren(ic("sparkle", 15), h("span", { text: `The assistant changed ${n} line${n === 1 ? "" : "s"} in ${baseName(path)}.` }), h("span", { class: "lx-grow" }),
      h("button", { class: "btn small", type: "button", onclick: () => { if (this.current === path) { undo(this.cm); this.cm.dispatch({ effects: markLines.of(null) }); this.saveNow("user"); } this.banner.hidden = true; } }, ic("undo", 13), "Undo"),
      h("button", { class: "btn small", type: "button", text: "Keep", onclick: () => { this.cm.dispatch({ effects: markLines.of(null) }); this.banner.hidden = true; } }));
    clearTimeout(this.bannerTimer);
    this.bannerTimer = setTimeout(() => { if (this.banner.classList.contains("info")) { this.banner.hidden = true; this.cm.dispatch({ effects: markLines.of(null) }); } }, 30_000);
  }

  // ---------- uploads ----------
  pickUpload() {
    const inp = h("input", { type: "file", multiple: true, onchange: () => this.upload([...inp.files], this.current?.includes("/") ? this.current.replace(/\/[^/]+$/, "") : "") });
    inp.click();
  }
  async upload(files, dir) {
    for (const f of files) {
      if (f.size > 25 << 20) { C.toast(`${f.name} is over 25 MB.`); continue; }
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = rej; r.readAsDataURL(f); });
      try { const r = await lapi(this.pid, "upload", { method: "POST", body: { path: (dir ? dir + "/" : "") + f.name, data } }); this.ownSaves.set(r.path, Date.now()); if (dir) this.open.add(dir); }
      catch (e) { C.toast(`${f.name}: ${e.message}`); }
    }
    await this.loadTree();
  }

  // ---------- history ----------
  toggleHistory(force) {
    const on = force ?? this.histEl.hidden;
    this.histEl.hidden = !on;
    if (on) this.drawHistory();
  }
  async drawHistory(openId) {
    const el = this.histEl;
    let versions = [];
    try { versions = (await lapi(this.pid, "history")).versions; } catch (e) { C.toast(e.message); }
    const KIND = { claude: ["Assistant", "sparkle"], auto: ["Auto", "history"], manual: ["Saved", "bookmark"], restore: ["Restore", "undo"] };
    const fmt = (t) => new Date(t).toLocaleString([], C.tOpts({ month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }));
    const day = (t) => { const d = new Date(t), now = new Date(); const diff = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 86_400_000); return diff === 0 ? "Today" : diff === 1 ? "Yesterday" : d.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" }); };
    const rows = []; let lastDay = "";
    for (const v of versions) {
      const dname = day(v.t); if (dname !== lastDay) { rows.push(h("div", { class: "lx-hday", text: dname })); lastDay = dname; }
      const [kl, ki] = KIND[v.kind] || ["Version", "history"];
      const item = h("div", { class: `lx-hv${openId === v.id ? " open" : ""}` },
        h("button", { type: "button", class: "lx-hv-h", onclick: () => { const was = item.classList.contains("open"); el.querySelectorAll(".lx-hv.open").forEach((x) => x.classList.remove("open")); if (!was) { item.classList.add("open"); this.drawVersion(item, v); } } },
          h("span", { class: `lx-hk ${v.kind}` }, ic(ki, 12), kl),
          h("span", { class: "lx-hv-l", text: v.label || "Version" }),
          h("span", { class: "lx-hv-t", text: new Date(v.t).toLocaleTimeString([], C.tOpts({ hour: "2-digit", minute: "2-digit" })), title: fmt(v.t) })),
        h("div", { class: "lx-hv-files" }, v.changed.length ? v.changed.slice(0, 6).map((f) => h("span", { class: "lx-hf", text: baseName(f) })) : h("span", { class: "lx-hf none", text: "no file changes" }), v.changed.length > 6 ? h("span", { class: "lx-hf", text: `+${v.changed.length - 6}` }) : null),
        h("div", { class: "lx-hv-body" }));
      rows.push(item);
    }
    el.replaceChildren(
      h("div", { class: "lx-hist-h" }, ic("history", 15), h("b", { text: "History" }), h("span", { class: "lx-grow" }),
        h("button", { type: "button", class: "btn small", onclick: async () => { const label = prompt("Name this version", "Draft " + new Date().toLocaleDateString()); if (label === null) return; try { await this.saveAllNow(); await lapi(this.pid, "snapshot", { method: "POST", body: { label } }); this.drawHistory(); } catch (e) { C.toast(e.message); } } }, ic("bookmark", 13), "Save version"),
        tbtn("x", "Close", { onclick: () => this.toggleHistory(false) })),
      h("div", { class: "lx-hist-note", text: "Snapshots are kept before each request to the assistant, every 10 minutes while you edit, and when you save a version. Older ones thin out to one per hour, then one per day." }),
      h("div", { class: "lx-hist-list" }, ...(rows.length ? rows : [h("div", { class: "lx-hist-none", text: "No history yet. A snapshot is taken before the assistant edits, and as you work." })])));
    if (openId) { const it = el.querySelector(".lx-hv.open"); const v = versions.find((x) => x.id === openId); if (it && v) this.drawVersion(it, v); }
  }
  async drawVersion(item, v) {
    const body = item.querySelector(".lx-hv-body");
    body.replaceChildren(h("div", { class: "lx-hv-loading", text: "Comparing with now…" }));
    await this.saveAllNow();
    const files = v.changed.length ? v.changed : [];
    const parts = [];
    for (const f of files.slice(0, 12)) {
      let then = "", now = "";
      try { then = (await lapi(this.pid, `history?snap=${v.id}&path=${encodeURIComponent(f)}`)).text; } catch { then = null; }
      try { now = (await lapi(this.pid, `file?path=${encodeURIComponent(f)}`)).text ?? ""; } catch { now = null; }
      if (then === now) { parts.push(h("div", { class: "lx-hdf" }, h("div", { class: "lx-hdf-h" }, h("b", { text: f }), h("span", { class: "lx-hdf-same", text: "same as now" })))); continue; }
      const diff = then == null ? [{ t: "+", s: "(not in this version)" }] : now == null ? [{ t: "-", s: "(deleted since)" }] : lineDiff(now, then);
      // show only changed lines with 2 lines of context
      const words = C.pairWords(diff, (x) => x.t, (x) => x.s);
      const keep = new Set(); diff.forEach((x, i) => { if (x.t !== " ") for (let k = i - 2; k <= i + 2; k++) keep.add(k); });
      const lines = []; let gap = false;
      diff.forEach((x, i) => { if (keep.has(i)) { gap = false; lines.push(h("div", { class: `lx-dl ${x.t === "+" ? "add" : x.t === "-" ? "del" : ""}${words.has(i) ? " wl" : ""}` }, h("span", { class: "lx-dm", text: x.t === " " ? "" : x.t === "+" ? "+" : "−" }), words.has(i) ? h("span", {}, ...C.wordSpans(words.get(i))) : h("span", { text: x.s || " " }))); } else if (!gap) { gap = true; lines.push(h("div", { class: "lx-dl gap", text: "⋯" })); } });
      parts.push(h("div", { class: "lx-hdf" },
        h("div", { class: "lx-hdf-h" }, h("b", { text: f }), h("span", { class: "lx-grow" }), then != null ? h("button", { type: "button", class: "btn small", text: "Restore this file", onclick: () => this.restore(v, [f]) }) : null),
        h("div", { class: "lx-diff" }, lines.slice(0, 400))));
    }
    body.replaceChildren(
      h("div", { class: "lx-hv-hint", text: files.length ? "Changes from now back to this version (red: in your current file, green: in this version)" : "This snapshot didn't change any files." }),
      ...parts,
      h("div", { class: "lx-hv-acts" }, h("button", { type: "button", class: "btn small primary", onclick: () => this.restore(v) }, ic("undo", 13), "Restore all files to this version")));
  }
  async restore(v, paths) {
    if (!confirm(paths ? `Restore ${paths[0]} to the version from ${new Date(v.t).toLocaleString()}?` : `Restore every file to the version from ${new Date(v.t).toLocaleString()}?\n\nYour current files are saved in History first, so you can come back.`)) return;
    try {
      await this.saveAllNow();
      const r = await lapi(this.pid, "restore", { method: "POST", body: { version: v.id, paths } });
      C.toast(r.restored.length ? `Restored ${r.restored.length} file${r.restored.length > 1 ? "s" : ""}.` : "Nothing to restore: the files already match.");
      this.drawHistory(v.id);
    } catch (e) { C.toast(e.message); }
  }

  // ---------- dark pages ----------
  get darkPdf() { const v = localStorage.getItem("ilx-pdfdark"); return v === "1" || (v !== "0" && matchMedia("(prefers-color-scheme: dark)").matches); }
  toggleDark() {
    localStorage.setItem("ilx-pdfdark", this.darkPdf ? "0" : "1");
    this.syncDarkBtn();
    for (const pg of this.pdfScroll.querySelectorAll(".lx-pg")) pg._drawn = 0;
    this.renderPdf(true);
  }
  syncDarkBtn() {
    const on = this.darkPdf;
    this.darkBtn.replaceChildren(ic(on ? "sun" : "moon", 16));
    this.darkBtn.title = on ? "Light pages" : "Dark pages (soft: pictures keep their colours)";
    this.darkBtn.classList.toggle("on", on);
    this.pdfScroll.classList.toggle("dark", on);
  }

  // ---------- compiling ----------
  setStatus(kind, text) {
    this.statusKind = kind;
    this.statusEl.className = `lx-status ${kind}`;
    this.statusEl.textContent = text || "";
    this.compileBtn.classList.toggle("busy", kind === "compiling");
    this.compileBtn.querySelector(".lx-compile-t").textContent = kind === "compiling" ? "Stop" : "Compile";
    this.compileBtn.replaceChild(ic(kind === "compiling" ? "stop" : "play", 13), this.compileBtn.firstChild);
    this.compileBtn.title = kind === "compiling" ? "Stop compiling" : "Compile (Ctrl+S saves and compiles)";
  }
  tickStatus() {
    if (Date.now() < (this.noteUntil || 0)) return; // a short note is showing
    if (this.statusKind === "compiling") this.statusEl.textContent = `Compiling… ${Math.round((Date.now() - this.compileStart) / 1000)}s`;
    else if (this.lastCompile && this.statusKind !== "error") this.statusEl.textContent = this.compiledText();
  }
  compiledText() { const r = this.lastCompile; return r ? `Compiled ${ago(r.at)} · ${(r.ms / 1000).toFixed(1)}s` : ""; }
  async openPdf() {
    if (!this.info.available) { this.showPdfEmpty("LaTeX isn't installed on this computer, so the PDF can't be built here."); return; }
    await this.loadPdf().catch(() => {});
    if (!this.pdfDoc) this.showPdfEmpty("No PDF yet. Press Compile, or save with Ctrl+S, to build it.");
  }
  async compile({ quiet, onlyIfNeeded, trigger } = {}) {
    if (!this.info.available) { if (!quiet) C.toast("latexmk isn't installed on this computer."); this.showPdfEmpty("LaTeX isn't installed on this computer, so the PDF can't be built here."); return; }
    if (onlyIfNeeded) { // opening a project: show the last PDF right away, then bring it up to date
      this.loadPdf().catch(() => {});
    }
    await this.saveAllNow();
    const run = (this.runId = (this.runId || 0) + 1);
    this.compiling = true; this.compileStart = Date.now();
    this.setStatus("compiling", "Compiling…");
    let r;
    try { r = await lapi(this.pid, "compile", { method: "POST" }); }
    catch (e) { if (run === this.runId) { this.compiling = false; this.setStatus("error", "Couldn't compile"); C.toast(e.message); } return; }
    if (run !== this.runId || r.cancelled) return; // a newer compile replaced this one
    this.compiling = false;
    this.lastCompile = { ...r, at: Date.now() };
    this.issues = r.issues || [];
    const errs = this.issues.filter((i) => i.level === "error").length;
    this.setStatus(errs ? "error" : "ok", errs ? `${errs} error${errs > 1 ? "s" : ""}` : this.compiledText());
    this.updateIssues(); this.applyDiagnostics();
    if (r.tail && !this.issues.length) this.issues = [{ level: "error", msg: "LaTeX stopped without a readable error. See the raw log." }];
    // Reload when the PDF on disk isn't the one shown, not only when this compile wrote it: the
    // assistant may have built it already, and then latexmk has nothing left to do.
    if (r.pdf && (r.fresh || r.pdfAt !== this.pdfAt)) await this.loadPdf();
    else if (!r.pdf) this.showPdfEmpty(errs ? "No PDF yet: fix the errors to build it." : "No PDF was produced. Open the logs to see why.");
    if (errs && !this.logEl.hidden) this.drawLog();
    this.afterCompile(trigger, this.issues.filter((i) => i.level === "error"));
  }
  // ---------- fixing errors automatically ----------
  get autoFixOn() { return localStorage.getItem("ilx-autofix") !== "0"; }
  afterCompile(trigger, errs) {
    const sig = errs.map((i) => `${i.file || ""}:${i.line || ""}:${i.msg}`).join("|");
    if (!errs.length) { this.lastFixSig = null; this.hideFixCard(); return; }
    if (trigger === "fix") { // the compile after an auto-fix: did it work?
      if (!this.fixAsked) this.showFixCard("The quick fix didn't clear the errors.", "Try harder", () => this.fixHarder(errs));
      return;
    }
    if (trigger !== "save" || !this.autoFixOn || this.chatRunning || sig === this.lastFixSig) return;
    this.lastFixSig = sig; // never twice for the same errors
    this.autoFix(errs);
  }
  errList(errs) { return errs.slice(0, 8).map((i) => `- ${i.file || this.proj.main}${i.line ? `:${i.line}` : ""}: ${i.msg}${i.context ? ` (near: ${i.context})` : ""}`).join("\n"); }
  // The lines of the TeX log around each error, so Claude needn't go and read the log itself.
  async logExcerpt(errs) {
    let log = "";
    try { log = await (await fetch(`/api/latex/${this.pid}/log`, { credentials: "same-origin" })).text(); } catch { return ""; }
    const lines = log.split(/\r?\n/), keep = new Set();
    lines.forEach((l, i) => { if (/^(\.{0,2}\/?\S+\.(tex|sty|cls|bib)):\d+: |^! /.test(l)) for (let k = i - 2; k <= i + 8; k++) if (k >= 0 && k < lines.length) keep.add(k); });
    const out = []; let last = -2;
    for (const i of [...keep].sort((a, b) => a - b).slice(0, 120)) { if (i !== last + 1) out.push("…"); out.push(lines[i]); last = i; }
    return out.join("\n");
  }
  async autoFix(errs) {
    this.fixTurn = true; this.fixAsked = false; this.fixReply = "";
    this.hideFixCard();
    this.flashStatus("Compile errors: trying a quick fix…");
    const ex = await this.logExcerpt(errs);
    this.send(`Auto-fix after a save: the document no longer compiles.\nErrors:\n${this.errList(errs)}${ex ? `\n\nFrom the TeX log:\n\`\`\`\n${ex}\n\`\`\`` : ""}\n\nDon't run shell commands: everything you need is above and in the source files.\nThis is a quick, low-effort pass. Fix it only if the cause is an obvious slip (a misspelled command or environment name, a missing or extra brace, an unclosed environment, a stray or missing $, a missing standard package), with the smallest possible edit. Don't change wording or anything unrelated. If the cause isn't obvious, or fixing it means choosing between meanings, change nothing and reply with one line that starts with "NEEDS INPUT:" saying what's wrong and what you would do.`,
      { noSelection: true, label: `Auto-fix: ${errs[0].msg.slice(0, 60)}`, model: this.quickModel(), effort: "low", quiet: true });
  }
  async fixHarder(errs) {
    this.hideFixCard();
    this.fixTurn = true; this.fixAsked = true; this.fixReply = "";
    const ex = await this.logExcerpt(errs);
    this.send(`Go ahead and fix these LaTeX compile errors properly. Take the time you need: check the source around each error and make the changes that are needed. If something must be invented (a name, a value), choose a sensible placeholder and say so in your reply.\nErrors:\n${this.errList(errs)}${ex ? `\n\nFrom the TeX log:\n\`\`\`\n${ex}\n\`\`\`` : ""}\n\nDon't run shell commands (they need the user's approval); read and edit the files directly.`,
      { noSelection: true, label: `Fix errors (more effort)`, effort: "high" });
  }
  // A small card over the prompt: Claude's question, or an offer to try harder.
  showFixCard(text, goLabel, go) {
    this.fixCard.hidden = false;
    this.fixCard.replaceChildren(ic("sparkle", 14), h("div", { class: "lx-fix-t", text }),
      h("div", { class: "lx-fix-acts" },
        h("button", { type: "button", class: "btn small primary", text: goLabel, onclick: () => go() }),
        h("button", { type: "button", class: "btn small", text: "I'll fix it", onclick: () => this.hideFixCard() })));
  }
  hideFixCard() { if (this.fixCard) this.fixCard.hidden = true; }
  async cancelCompile() {
    this.runId = (this.runId || 0) + 1;
    this.compiling = false;
    await lapi(this.pid, "cancel", { method: "POST" }).catch(() => {});
    this.setStatus(this.lastCompile ? "ok" : "idle", this.lastCompile ? this.compiledText() : "Stopped");
  }
  updateIssues() {
    const n = (l) => this.issues.filter((i) => i.level === l).length;
    const e = n("error"), w = n("warning") + n("typesetting");
    this.issueBtn.replaceChildren(h("span", { class: `lx-ic-e${e ? " on" : ""}` }, ic("err", 13), String(e)), h("span", { class: `lx-ic-w${w ? " on" : ""}` }, ic("warn", 13), String(w)));
    this.issueBtn.title = `${e} error${e === 1 ? "" : "s"}, ${w} warning${w === 1 ? "" : "s"} · open the logs`;
    if (!this.logEl.hidden) this.drawLog();
  }
  applyDiagnostics() {
    if (!this.current || !this.cm) return;
    const doc = this.cm.state.doc, diags = [];
    for (const i of this.issues) {
      if (!i.line || (i.file && i.file !== this.current) || (!i.file && this.current !== this.proj.main)) continue;
      if (i.line > doc.lines) continue;
      const ln = doc.line(i.line);
      diags.push({ from: ln.from, to: Math.max(ln.from, ln.to), severity: i.level === "error" ? "error" : i.level === "warning" ? "warning" : "info", message: i.msg + (i.context ? `\n${i.context}` : "") });
    }
    this.cm.dispatch(setDiagnostics(this.cm.state, diags));
  }
  // Download: a dialog with the first and last page of the range (whole document by default).
  download() {
    if (!this.lastCompile?.pdf && !this.pdfDoc) return C.toast("Compile the project first.");
    const doc = this.pdfDoc, n = doc?.numPages || 1, name = this.proj.main.replace(/\.tex$/i, "").split("/").pop();
    const range = { from: 1, to: n };
    const side = (key, label) => {
      const canvas = h("canvas", { class: "lx-dl-canvas" });
      const input = h("input", { type: "number", min: 1, max: n, value: range[key], inputmode: "numeric", "aria-label": label,
        onchange: () => set(key, input.value), onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); set(key, input.value); } } });
      const step = (d, icon, title) => h("button", { type: "button", class: "lx-dl-step", title, "aria-label": title, onclick: () => set(key, range[key] + d) }, ic(icon, 15));
      const el = h("div", { class: "lx-dl-side" },
        h("div", { class: "lx-dl-label", text: label }),
        h("div", { class: "lx-dl-prev" }, canvas),
        h("div", { class: "lx-dl-ctl" }, step(-1, "chevL", "Previous page"), input, h("span", { class: "lx-dl-of", text: `/ ${n}` }), step(1, "chevR", "Next page")));
      return { el, canvas, input, task: null, shown: 0 };
    };
    const A = side("from", "First page"), B = side("to", "Last page");
    const summary = h("div", { class: "lx-dl-sum" });
    const go = h("button", { class: "btn primary", type: "button", onclick: () => save() }, ic("download", 14), "Download");
    const dlg = h("dialog", { class: "lx-dialog lx-dlpick" },
      h("h2", { text: "Download PDF" }),
      h("p", { class: "hint", text: "Pick the first and last page to save. It's the whole document unless you change them." }),
      h("div", { class: "lx-dl-sides" }, A.el, B.el),
      summary,
      h("div", { class: "lx-dlg-btns" }, h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => dlg.close() }), go));
    dlg.addEventListener("close", () => { A.task?.cancel(); B.task?.cancel(); dlg.remove(); });
    const draw = async (S, page) => {
      if (!doc || S.shown === page) return;
      S.shown = page; S.task?.cancel();
      try {
        const pg = await doc.getPage(page); if (S.shown !== page) return;
        const base = pg.getViewport({ scale: 1 }), w = S.canvas.parentElement.clientWidth || 200, dpr = Math.min(2, devicePixelRatio || 1);
        const vp = pg.getViewport({ scale: (w / base.width) * dpr });
        S.canvas.width = vp.width; S.canvas.height = vp.height; S.canvas.style.aspectRatio = `${vp.width} / ${vp.height}`;
        S.task = pg.render({ canvasContext: S.canvas.getContext("2d"), viewport: vp });
        await S.task.promise;
      } catch {}
    };
    const update = () => {
      A.input.value = range.from; B.input.value = range.to;
      const k = range.to - range.from + 1, whole = range.from === 1 && range.to === n;
      summary.textContent = whole ? `All ${n} page${n === 1 ? "" : "s"} (the whole document)` : k === 1 ? `Page ${range.from} only` : `Pages ${range.from}–${range.to} · ${k} of ${n}`;
      draw(A, range.from); draw(B, range.to);
    };
    const set = (key, v) => {
      v = Math.max(1, Math.min(n, Math.round(Number(v)) || range[key]));
      range[key] = v;
      if (range.from > range.to) { if (key === "from") range.to = v; else range.from = v; } // keep first <= last
      update();
    };
    const save = async () => {
      const whole = range.from === 1 && range.to === n;
      const file = whole ? `${name}.pdf` : range.from === range.to ? `${name}-p${range.from}.pdf` : `${name}-pp${range.from}-${range.to}.pdf`;
      const url = whole ? `/api/latex/${this.pid}/pdf?t=${Date.now()}` : `/api/latex/${this.pid}/pdf?from=${range.from}&to=${range.to}&name=${encodeURIComponent(file.replace(/\.pdf$/, ""))}`;
      go.disabled = true;
      try {
        const res = await fetch(url, { headers: { "x-ilx": "1" } });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Download failed (${res.status})`);
        const blob = await res.blob(), href = URL.createObjectURL(blob);
        const a = h("a", { href, download: file }); document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(href), 30_000);
        dlg.close();
      } catch (e) { C.toast(e.message); go.disabled = false; }
    };
    document.body.append(dlg); dlg.showModal();
    requestAnimationFrame(update);
  }


  // ---------- logs ----------
  toggleLog(force) {
    this.logEl.hidden = force === undefined ? !this.logEl.hidden : !force;
    if (!this.logEl.hidden) this.drawLog();
  }
  drawLog() {
    const lv = this.logFilter || "all";
    const errs = this.issues.filter((i) => i.level === "error");
    const shown = this.issues.filter((i) => lv === "all" || (lv === "warning" ? i.level !== "error" : i.level === lv));
    const count = (l) => this.issues.filter((i) => (l === "warning" ? i.level !== "error" : i.level === l)).length;
    const tab = (k, label) => h("button", { type: "button", class: `lx-ltab${lv === k ? " on" : ""}`, onclick: () => { this.logFilter = k; this.drawLog(); } }, label, h("span", { class: "lx-lcount", text: String(k === "all" ? this.issues.length : count(k)) }));
    this.logEl.replaceChildren(
      h("div", { class: "lx-log-h" },
        tab("all", "All"), tab("error", "Errors"), tab("warning", "Warnings"),
        h("span", { class: "lx-grow" }),
        h("label", { class: "lx-auto", title: "When a save leaves compile errors, let the assistant try a quick fix (with Claude: Haiku, low effort). If the cause isn't obvious it asks you first." },
          h("input", { type: "checkbox", checked: this.autoFixOn, onchange: (e) => localStorage.setItem("ilx-autofix", e.target.checked ? "1" : "0") }), h("span", { text: "Auto-fix" })),
        errs.length ? h("button", { type: "button", class: "btn small lx-fixall", onclick: () => this.fixWithAI(errs) }, ic("sparkle", 13), errs.length > 1 ? `Fix ${errs.length} errors with AI` : "Fix with AI") : null,
        h("a", { class: "btn small", href: `/api/latex/${this.pid}/log`, target: "_blank", rel: "noopener", text: "Raw log" }),
        tbtn("x", "Close", { onclick: () => this.toggleLog(false) })),
      h("div", { class: "lx-log-list" }, ...(shown.length ? shown.map((i) => h("div", { class: `lx-li ${i.level}` },
        h("span", { class: "lx-li-ic" }, ic(i.level === "error" ? "err" : i.level === "warning" ? "warn" : "info", 15)),
        h("div", { class: "lx-li-body", role: i.line ? "button" : null, tabindex: i.line ? 0 : null, onclick: () => this.jumpTo(i) },
          h("div", { class: "lx-li-msg", text: i.msg }),
          i.context ? h("code", { class: "lx-li-ctx", text: i.context }) : null,
          h("div", { class: "lx-li-loc", text: [i.file || (i.line ? this.proj.main : ""), i.line ? `line ${i.line}` : ""].filter(Boolean).join(" · ") })),
        i.level === "error" ? h("button", { type: "button", class: "btn small lx-fix", onclick: () => this.fixWithAI([i]) }, ic("sparkle", 13), "Fix with AI") : null))
        : [h("div", { class: "lx-log-none" }, ic("check", 18), h("span", { text: this.lastCompile ? (lv === "all" ? "No errors or warnings." : "None.") : "Compile to see errors and warnings." }))])));
  }
  jumpTo(i) { if (!i.line) return; this.openFile(i.file || this.proj.main, { line: i.line, select: true }); }
  fixWithAI(errs) {
    const list = errs.slice(0, 20).map((i) => `- ${i.file || this.proj.main}${i.line ? `:${i.line}` : ""}: ${i.msg}${i.context ? ` (near: ${i.context})` : ""}`).join("\n");
    this.send(`Fix ${errs.length > 1 ? "these LaTeX compile errors" : "this LaTeX compile error"}:\n${list}\n\nRead the log at the build output if you need more detail (latexmk's log). Change the source, not the output.`, { noSelection: true, label: errs.length > 1 ? `Fix ${errs.length} errors` : `Fix: ${errs[0].msg.slice(0, 60)}` });
  }

  // ---------- the PDF ----------
  showPdfEmpty(text) { this.pdfEmpty.hidden = !text; this.pdfEmpty.textContent = text || ""; }
  async loadPdf() {
    const res = await fetch(`/api/latex/${this.pid}/pdf?t=${Date.now()}`, { credentials: "same-origin" });
    if (!res.ok) { if (!this.pdfDoc) this.showPdfEmpty(this.info.available ? "Compile to see the PDF." : "LaTeX isn't installed on this computer."); return; }
    const data = new Uint8Array(await res.arrayBuffer());
    this.pdfAt = Number(res.headers.get("x-pdf-at")) || 0; // which build is shown
    const task = pdfjs.getDocument({ data, isEvalSupported: false });
    const doc = await task.promise;
    if (this.disposed) return task.destroy();
    // keep the reader's place: same page, same spot on it
    const keep = this.pdfDoc ? this.scrollAnchor() : null;
    const old = this.pdfTask;
    this.pdfDoc = doc; this.pdfTask = task;
    this.showPdfEmpty("");
    await this.renderPdf(false, keep);
    old?.destroy();
  }
  scrollAnchor() {
    const pages = [...this.pdfScroll.querySelectorAll(".lx-pg")], top = this.pdfScroll.scrollTop;
    const pg = pages.find((p) => p.offsetTop + p.offsetHeight > top) || pages[0];
    return pg ? { page: Number(pg.dataset.n), frac: (top - pg.offsetTop) / pg.offsetHeight } : null;
  }
  scale(page) {
    const vp = page.getViewport({ scale: 1 }), w = (this.pdfScroll.clientWidth || this.main.clientWidth || 800) - 32, hgt = (this.pdfScroll.clientHeight || 900) - 24;
    if (this.zoom === "fit") return Math.max(0.25, w / vp.width);
    if (this.zoom === "page") return Math.max(0.25, Math.min(w / vp.width, hgt / vp.height));
    return Number(this.zoom) * 96 / 72;
  }
  async renderPdf(keepPlace, anchor) {
    const doc = this.pdfDoc;
    if (!doc) return;
    anchor = anchor || (keepPlace ? this.scrollAnchor() : null);
    const first = await doc.getPage(1);
    const s = this.scale(first);
    this.curScale = s;
    const frag = document.createDocumentFragment(), pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = n === 1 ? first : await doc.getPage(n);
      const vp = page.getViewport({ scale: s });
      const el = h("div", { class: "lx-pg", "data-n": n, style: `width:${Math.floor(vp.width)}px;height:${Math.floor(vp.height)}px` });
      el._page = page; el._vp = vp;
      pages.push(el); frag.append(el);
    }
    this.pdfScroll.replaceChildren(frag);
    this.io?.disconnect();
    this.io = new IntersectionObserver((ents) => { for (const e of ents) if (e.isIntersecting) this.drawPage(e.target); }, { root: this.pdfScroll, rootMargin: "600px 0px" });
    pages.forEach((p) => this.io.observe(p));
    if (anchor) { const pg = pages[anchor.page - 1] || pages.at(-1); if (pg) this.pdfScroll.scrollTop = pg.offsetTop + anchor.frac * pg.offsetHeight; }
    this.updatePage();
  }
  async drawPage(el) {
    if (el._drawn === this.curScale) return;
    el._drawn = this.curScale;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5), vp = el._vp;
    const canvas = h("canvas", { width: Math.floor(vp.width * dpr), height: Math.floor(vp.height * dpr) });
    canvas.style.width = `${Math.floor(vp.width)}px`; canvas.style.height = `${Math.floor(vp.height)}px`;
    try {
      const ctx = canvas.getContext("2d", { willReadFrequently: this.darkPdf });
      await el._page.render({ canvasContext: ctx, viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null }).promise;
      if (this.darkPdf) { el._rects ||= await imageRects(el._page, vp).catch((e) => { console.warn("dark pages: couldn't find images", e); return []; }); darken(ctx, canvas.width, canvas.height, el._rects, dpr); }
      if (el._drawn !== this.curScale) return; // zoom changed meanwhile
      el.querySelector("canvas")?.remove(); el.prepend(canvas);
    } catch { el._drawn = 0; }
  }
  pdfResize() {
    if (!this.pdfDoc || !["fit", "page"].includes(this.zoom) || this.pdfEl.hidden) return;
    const w = this.pdfScroll.clientWidth; if (w === this._pdfW) return; this._pdfW = w; // only when its width really changed
    clearTimeout(this.rsTimer); this.rsTimer = setTimeout(() => this.renderPdf(true), 150);
  }
  zoomStep(dir) {
    const steps = [0.5, 0.75, 1, 1.25, 1.5, 2, 3], cur = (this.curScale || 1) * 72 / 96;
    const next = dir > 0 ? steps.find((x) => x > cur + 0.01) || 3 : [...steps].reverse().find((x) => x < cur - 0.01) || 0.5;
    this.zoom = String(next);
    if (![...this.zoomSel.options].some((o) => o.value === this.zoom)) this.zoomSel.append(h("option", { value: this.zoom, text: `${Math.round(next * 100)}%` }));
    this.zoomSel.value = this.zoom; localStorage.setItem("ilx-zoom", this.zoom);
    this.renderPdf(true);
  }
  updatePage() {
    const n = this.pdfDoc?.numPages || 0;
    if (!n) { this.pageLabel.textContent = ""; return; }
    const mid = this.pdfScroll.scrollTop + this.pdfScroll.clientHeight / 3;
    const pg = [...this.pdfScroll.querySelectorAll(".lx-pg")].find((p) => p.offsetTop + p.offsetHeight > mid);
    this.pageLabel.textContent = `${pg?.dataset.n || 1} / ${n}`;
  }
  async syncFromPdf(e) {
    const pg = e.target.closest(".lx-pg");
    if (!pg || !this.info.synctex) return;
    const r = pg.getBoundingClientRect();
    const x = (e.clientX - r.left) / this.curScale, y = (e.clientY - r.top) / this.curScale;
    try {
      const q = `synctex?page=${pg.dataset.n}&x=${x.toFixed(2)}&y=${y.toFixed(2)}`;
      let [{ at }, word] = await Promise.all([lapi(this.pid, q), this.wordAt(pg, x, y).catch(() => null)]);
      if (at?.stale) { // the last build had no SyncTeX data (the assistant built it): rebuild, then look again
        C.toast("Rebuilding the PDF's link to the source…");
        await this.compile({ quiet: true, trigger: "sync" });
        ({ at } = await lapi(this.pid, q));
      }
      if (!at?.file) return C.toast("Couldn't find that spot in the source.");
      this.showPane("editor");
      await this.openFile(at.file, { line: at.line });
      if (word) this.selectNear(at.line, word);
    } catch (ex) { C.toast(ex.message); }
  }
  // The word printed at a point of the page (from the PDF's own text), to pin a jump down to it.
  async wordAt(pg, x, y) {
    pg._text ||= await pg._page.getTextContent();
    const H = pg._page.getViewport({ scale: 1 }).height;
    for (const it of pg._text.items) {
      if (!it.str?.trim()) continue;
      const [a, b, c, d, e, f] = it.transform, hgt = Math.hypot(c, d) || it.height, left = e, top = H - f - hgt, w = it.width;
      if (x < left - 1 || x > left + w + 1 || y < top - 2 || y > top + hgt + 3) continue;
      // which word of this run: by character position (proportional, close enough to pick the word)
      const k = Math.max(0, Math.min(it.str.length - 1, Math.floor(((x - left) / (w || 1)) * it.str.length)));
      let s0 = k, s1 = k; const isW = (ch) => /[\p{L}\p{N}'’-]/u.test(ch);
      while (s0 > 0 && isW(it.str[s0 - 1])) s0--; while (s1 < it.str.length && isW(it.str[s1])) s1++;
      const word = it.str.slice(s0, s1);
      return word.length > 1 ? word : null;
    }
    return null;
  }
  selectNear(line, word) {
    const doc = this.cm.state.doc;
    for (const n of [line, line + 1, line - 1, line + 2, line - 2]) {
      if (n < 1 || n > doc.lines) continue;
      const l = doc.line(n), i = l.text.indexOf(word);
      if (i >= 0) { this.cm.dispatch({ selection: { anchor: l.from + i, head: l.from + i + word.length }, effects: EditorView.scrollIntoView(l.from + i, { y: "center" }) }); return true; }
    }
    return false;
  }
  async syncToPdf() {
    if (!this.current || !this.pdfDoc) return;
    const line = this.cm.state.doc.lineAt(this.cm.state.selection.main.head).number;
    try {
      const q = `synctex?file=${encodeURIComponent(this.current)}&line=${line}`;
      let { at } = await lapi(this.pid, q);
      if (at?.stale) { C.toast("Rebuilding the PDF's link to the source…"); await this.compile({ quiet: true, trigger: "sync" }); ({ at } = await lapi(this.pid, q)); }
      if (!at?.page) return C.toast("That line isn't in the PDF (compile first, or it may be in an unused file).");
      if (this.shown === "editor") { this.showPane("pdf"); await new Promise((r) => setTimeout(r, 250)); }
      const pg = this.pdfScroll.querySelector(`.lx-pg[data-n="${at.page}"]`);
      if (!pg) return;
      const s = this.curScale, top = (at.v - at.H) * s;
      this.pdfScroll.scrollTo({ top: pg.offsetTop + top - this.pdfScroll.clientHeight / 3, behavior: "smooth" });
      const mark = h("div", { class: "lx-syncmark", style: `left:${Math.max(0, at.h * s - 4)}px;top:${top - 3}px;width:${Math.max(40, at.W * s + 8)}px;height:${Math.max(14, at.H * s + 6)}px` });
      pg.append(mark); setTimeout(() => mark.remove(), 1800);
    } catch (ex) { C.toast(ex.message); }
  }

  // ---------- asking Claude ----------
  buildAsk() {
    this.ctxChip = h("div", { class: "lx-ctx", hidden: true });
    this.input = h("textarea", { rows: 1, class: "lx-input", placeholder: "Ask the assistant to change the document…  (select text to include it)" });
    this.input.addEventListener("input", () => { this.input.style.height = "auto"; this.input.style.height = Math.min(this.input.scrollHeight, 200) + "px"; this.sendBtn.classList.toggle("is-empty", !this.input.value.trim()); });
    this.input.addEventListener("keydown", (e) => {
      // Enter sends (queued if the assistant is working); Ctrl+Enter puts it into the running turn now
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.send(undefined, { now: (e.ctrlKey || e.metaKey) && this.chatRunning }); }
      else if (e.key === "Tab" && !e.shiftKey && !this.input.value && this.suggestion) { e.preventDefault(); this.input.value = this.suggestion; this.input.dispatchEvent(new Event("input")); }
      else if (e.key === "Escape") { if (this.chatRunning) { e.preventDefault(); this.stopClaude(); } else { this.input.blur(); this.cm.focus(); } }
    });
    // Files and pictures: the paperclip, pasting, or dropping them on the message box
    this.attached = [];
    this.fileInput = h("input", { type: "file", multiple: true, hidden: true, onchange: () => { this.addFiles([...this.fileInput.files]); this.fileInput.value = ""; } });
    this.input.addEventListener("paste", (e) => { const fs_ = [...(e.clipboardData?.files || [])]; if (fs_.length) { e.preventDefault(); this.addFiles(fs_); } });
    this.attachEl = h("div", { class: "lx-attach", hidden: true });
    this.queueEl = h("div", { class: "lx-queue", hidden: true });
    this.tasksEl = h("div", { class: "lx-tasks", hidden: true });
    this.ctxMeter = h("span", { class: "lx-ctxm", hidden: true });
    // LaTeX edits are small and frequent: Haiku at medium effort unless you pick something else.
    this.model = C.modelSelect(localStorage.getItem("ilx-model") || (C.state.app?.claude !== false ? "haiku" : ""));
    this.effort = C.effortSelect(this.model, localStorage.getItem("ilx-effort") || "medium");
    this.model.addEventListener("change", () => localStorage.setItem("ilx-model", this.model.value));
    this.effort.addEventListener("change", () => localStorage.setItem("ilx-effort", this.effort.value));
    this.sendBtn = h("button", { type: "button", class: "lx-send is-empty", title: "Send (Enter)", "aria-label": "Send", onclick: () => (this.chatRunning && !this.input.value.trim() ? this.stopClaude() : this.send()) }, ic("send", 16));
    this.thread = h("div", { class: "lx-thread" });
    this.actEl = h("div", { class: "lx-act", hidden: true });
    this.threadBox = h("div", { class: "lx-threadbox", hidden: true },
      h("div", { class: "lx-th-h" }, ic("sparkle", 14), h("span", { text: "Assistant" }), h("span", { class: "lx-grow" }),
        h("button", { type: "button", class: "lx-th-b", title: "Replace the conversation so far with a short summary, to free up context", onclick: () => this.compactChat() }, ic("compact", 13), h("span", { text: "Compact" })),
        h("button", { type: "button", class: "lx-th-b", title: "Delete this conversation and start a new one", onclick: () => this.newChat() }, ic("plus", 13), h("span", { text: "New" })),
        tbtn("collapse", "Hide", { onclick: () => this.showThread(false) })),
      this.thread, this.tasksEl, this.actEl);
    this.showBtn = h("button", { type: "button", class: "lx-showthread", hidden: true, onclick: () => this.showThread(true) }, ic("expand", 13), h("span", { text: "Show conversation" }));
    this.askRz = h("div", { class: "lx-ask-rz", title: "Drag to resize · double-click for the default size" });
    this.askWrap = h("div", { class: "lx-ask" }, this.askRz,
      h("div", { class: "lx-askcard" },
        this.threadBox, this.showBtn,
        (this.fixCard = h("div", { class: "lx-fixcard", hidden: true })),
        this.queueEl,
        this.ctxChip,
        this.attachEl,
        this.input, this.fileInput,
        h("div", { class: "lx-askbar" }, tbtn("attach", "Attach files or pictures (or paste or drop them here)", { onclick: () => this.fileInput.click() }),
          h("div", { class: "copts" }, this.model, this.effort, C.usageRing()), h("span", { class: "lx-grow" }), this.ctxMeter, this.sendBtn)));
    const card = this.askWrap.querySelector(".lx-askcard");
    card.addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.types || [])].includes("Files")) { e.preventDefault(); e.stopPropagation(); card.classList.add("drop"); } });
    card.addEventListener("dragleave", () => card.classList.remove("drop"));
    card.addEventListener("drop", (e) => { if (!e.dataTransfer?.files?.length) return; e.preventDefault(); e.stopPropagation(); card.classList.remove("drop"); this.addFiles([...e.dataTransfer.files]); });
    C.loadUsage();
    requestAnimationFrame(() => C.refitSelects?.());
    this.askResizer();
  }
  // Drag the prompt's top edge to make it taller or shorter: more of the conversation when it's
  // open, a bigger box to type in when it's folded away. Kept in this browser; double-click resets.
  askResizer() {
    const card = this.askWrap.querySelector(".lx-askcard");
    const set = (px) => {
      if (!px) { this.askWrap.classList.remove("sized"); this.askWrap.style.removeProperty("--lx-ask-size"); return; }
      this.askWrap.classList.add("sized"); this.askWrap.style.setProperty("--lx-ask-size", `${px}px`);
    };
    set(Number(localStorage.getItem("ilx-ask-h")) || 0);
    this.askRz.addEventListener("pointerdown", (e) => {
      e.preventDefault(); this.askRz.setPointerCapture(e.pointerId); document.body.classList.add("resizing-y");
      const y0 = e.clientY, h0 = card.offsetHeight, room = () => (this.askWrap.parentNode?.clientHeight || innerHeight) - 120;
      const move = (ev) => {
        set(Math.round(Math.max(110, Math.min(room(), h0 + y0 - ev.clientY))));
        if (y0 - ev.clientY > 20 && this.threadBox.hidden && this.thread.childElementCount) this.showThread(true);
      };
      const up = () => { this.askRz.removeEventListener("pointermove", move); document.body.classList.remove("resizing-y"); const v = parseInt(this.askWrap.style.getPropertyValue("--lx-ask-size")); if (v) localStorage.setItem("ilx-ask-h", v); };
      this.askRz.addEventListener("pointermove", move); this.askRz.addEventListener("pointerup", up, { once: true });
    });
    this.askRz.addEventListener("dblclick", () => { set(0); localStorage.removeItem("ilx-ask-h"); });
  }
  updateSelectionChip() {
    const sel = this.cm.state.selection.main;
    if (!sel.empty && this.current) {
      const doc = this.cm.state.doc, a = doc.lineAt(sel.from).number;
      let b = doc.lineAt(sel.to).number;
      if (b > a && doc.lineAt(sel.to).from === sel.to) b--; // a whole-line selection ends at the start of the next line
      this.selection = { file: this.current, from: a, to: b, text: doc.sliceString(sel.from, sel.to) };
    } else if (!this.ctxPinned) this.selection = null;
    this.drawChip();
  }
  drawChip() {
    const s = this.selection;
    this.ctxChip.hidden = !s;
    if (!s) return;
    this.ctxChip.replaceChildren(ic("tex", 13), h("span", { class: "lx-ctx-f", text: baseName(s.file) }), h("span", { class: "lx-ctx-l", text: s.from === s.to ? `line ${s.from}` : `lines ${s.from}–${s.to}` }),
      h("span", { class: "lx-ctx-q", text: s.text.replace(/\s+/g, " ").slice(0, 70) + (s.text.length > 70 ? "…" : "") }),
      h("button", { type: "button", class: "lx-ctx-x", title: "Don't include the selection", "aria-label": "Remove", onclick: () => { this.selection = null; this.ctxPinned = false; this.drawChip(); } }, ic("x", 12)));
  }
  placeAskFloat() {
    const sel = this.cm.state.selection.main;
    if (sel.empty || this.cmHost.hidden || !this.cm.hasFocus) { this.askFloat.hidden = true; return; }
    const c = this.cm.coordsAtPos(sel.head), wrap = this.cmHost.getBoundingClientRect();
    if (!c || c.top < wrap.top || c.bottom > wrap.bottom) { this.askFloat.hidden = true; return; }
    this.askFloat.hidden = false;
    this.askFloat.style.top = `${c.bottom - wrap.top + 6}px`;
    this.askFloat.style.left = `${Math.min(Math.max(8, c.left - wrap.left - 20), wrap.width - 160)}px`;
  }
  focusAsk() {
    if (this.selection) this.ctxPinned = true;
    this.askFloat.hidden = true;
    this.drawChip();
    this.input.focus();
  }
  async send(text, { noSelection, label, model, effort, quiet, now } = {}) {
    const typed = text == null;
    text = (text ?? this.input.value).trim();
    if (!text) return;
    const files = typed ? this.attached.splice(0) : [];
    if (typed) this.drawFiles();
    const sel = noSelection ? null : this.selection;
    const line = this.current && !this.cmHost.hidden ? this.cm.state.doc.lineAt(this.cm.state.selection.main.head).number : undefined;
    await this.saveAllNow();
    const body = { text, label, file: this.current, line, model: model || this.model.value, effort: effort || this.effort.value, ...(sel ? { selection: sel.text, from: sel.from, to: sel.to, file: sel.file } : {}),
      ...(files.length ? { attachments: files.map(({ name, type, data }) => ({ name, type, data })) } : {}), ...(now ? { now: true } : {}) };
    if (!label) { this.input.value = ""; this.input.style.height = "auto"; this.sendBtn.classList.add("is-empty"); }
    this.selection = null; this.ctxPinned = false; this.drawChip();
    this.pendingLabel = label;
    if (!quiet) this.showThread(true);
    this.setRunning(true, Date.now());
    try {
      const { sessionId } = await lapi(this.pid, "ask", { method: "POST", body });
      this.proj.sessionId = sessionId;
      if (!this.chatEs) this.connectChat();
    } catch (e) { if (!this.queue?.length) this.setRunning(false); C.toast(e.message); if (!label) { this.input.value = text; this.attached.push(...files); this.drawFiles(); } }
  }
  // ---- attachments ----
  async addFiles(list) {
    const total = () => this.attached.reduce((n, f) => n + f.size, 0);
    for (const f of list) {
      if (this.attached.length >= 10) { C.toast("At most 10 files per message."); break; }
      if (total() + f.size > 25 * 2 ** 20) { C.toast(`${f.name} is too big: a message can carry 25 MB of files.`); continue; }
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = () => rej(r.error); r.readAsDataURL(f); }).catch(() => null);
      if (data == null) { C.toast(`Couldn't read ${f.name}.`); continue; }
      this.attached.push({ name: f.name || "pasted.png", type: f.type, size: f.size, data, url: f.type.startsWith("image/") ? URL.createObjectURL(f) : null });
    }
    this.drawFiles();
    this.input.focus();
  }
  drawFiles() {
    this.attachEl.hidden = !this.attached.length;
    this.attachEl.replaceChildren(...this.attached.map((f, i) => h("span", { class: "lx-att big", title: f.name },
      f.url ? h("img", { src: f.url, alt: "" }) : ic("attach", 12), h("span", { class: "lx-att-n", text: f.name }),
      h("button", { type: "button", class: "lx-ctx-x", title: "Remove", "aria-label": "Remove", onclick: () => { const [x] = this.attached.splice(i, 1); if (x?.url) URL.revokeObjectURL(x.url); this.drawFiles(); } }, ic("x", 11)))));
  }
  // ---- messages waiting for the turn to end ----
  drawQueue() {
    const q = this.queue || [];
    this.queueEl.hidden = !q.length;
    this.queueEl.replaceChildren(...q.map((m) => h("div", { class: "lx-queue-i" },
      h("span", { class: "lx-queue-l", text: "Queued" }),
      h("span", { class: "lx-queue-t", text: m.text + (m.files ? ` (+${m.files} file${m.files > 1 ? "s" : ""})` : "") }),
      h("button", { type: "button", class: "btn small", text: "Send now", title: "Put it into the running turn", onclick: () => lapi(this.pid, "queue", { method: "POST", body: { qid: m.qid } }).catch((e) => C.toast(e.message)) }),
      h("button", { type: "button", class: "lx-ctx-x", title: "Don't send it", "aria-label": "Remove", onclick: () => lapi(this.pid, "queue", { method: "POST", body: { qid: m.qid, drop: true } }).catch((e) => C.toast(e.message)) }, ic("x", 12)))));
  }
  // ---- suggested next request (Tab takes it) ----
  drawSuggestion() {
    this.input.placeholder = this.suggestion ? `${this.suggestion}   (Tab)` : "Ask the assistant to change the document…  (select text to include it)";
    this.input.classList.toggle("suggest", !!this.suggestion);
  }
  // ---- background tasks (commands and subagents the assistant runs) ----
  drawTasks() {
    const all = this.tasks || [], running = all.filter((t) => t.status === "running");
    const shown = this.tasksAll ? all : running;
    this.tasksEl.hidden = !all.length || (!running.length && !this.tasksAll);
    clearInterval(this.taskTimer); this.taskTimer = running.length ? setInterval(() => this.drawTasks(), 1000) : null;
    const secs = (t) => { const n = Math.round(((t.ended || Date.now()) - t.started) / 1000); return n < 60 ? `${n}s` : `${Math.floor(n / 60)}m ${n % 60}s`; };
    const rows = shown.slice(0, 12).map((t) => {
      const out = h("pre", { class: "lx-task-out", hidden: true });
      const row = h("div", { class: `lx-task ${t.status}` },
        h("button", { type: "button", class: "lx-task-n", title: t.hasOutput ? "Show its output" : t.summary || "", onclick: async () => {
          if (!t.hasOutput) return;
          out.hidden = !out.hidden; if (out.hidden) return;
          out.textContent = "…"; out.textContent = (await fetch(`/api/latex/${this.pid}/taskout?task=${encodeURIComponent(t.id)}`, { credentials: "same-origin" }).then((r) => r.text()).catch(() => "")) || "(no output)";
          out.scrollTop = out.scrollHeight;
        } }, t.status === "running" ? h("span", { class: "lx-spin" }) : ic(t.status === "completed" ? "check" : "x", 11), h("span", { text: t.description || (t.agent ? `Subagent: ${t.agent}` : "Background task") })),
        h("span", { class: "lx-task-s", text: t.status === "running" ? secs(t) : `${t.status} · ${secs(t)}` }),
        t.status === "running" ? h("button", { type: "button", class: "btn small", text: "Stop", onclick: () => lapi(this.pid, "stoptask", { method: "POST", body: { task: t.id } }).catch((e) => C.toast(e.message)) }) : null);
      return h("div", {}, row, out);
    });
    this.tasksEl.replaceChildren(h("div", { class: "lx-tasks-h" }, ic("task", 12), h("span", { text: running.length ? `${running.length} running in the background` : "Background tasks" }), h("span", { class: "lx-grow" }),
      all.length > running.length ? h("button", { type: "button", class: "lx-link", text: this.tasksAll ? "Running only" : `All (${all.length})`, onclick: () => { this.tasksAll = !this.tasksAll; this.drawTasks(); } }) : null), ...rows);
  }
  // ---- how full the conversation is ----
  async loadContext() {
    const c = (await lapi(this.pid, "context").catch(() => null))?.context;
    this.ctxMeter.hidden = !c;
    if (!c) return;
    const k = (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
    this.ctxMeter.textContent = `${c.pct}% context`;
    this.ctxMeter.title = `This conversation uses ${k(c.used)} of ${k(c.max)} tokens. Older messages are summarized when it fills up.`;
    this.ctxMeter.classList.toggle("high", c.pct >= 75);
  }
  // ---- edit a message: the conversation goes back to before it ----
  async editMessage(uuid, text) {
    if (this.chatRunning) return C.toast("Wait for the assistant to finish (or stop it) first.");
    if (!confirm("Edit this message? The conversation goes back to just before it, and you can change and resend it. Changes it made to files stay: undo those with Reject or History.")) return;
    try { await lapi(this.pid, "rewind", { method: "POST", body: { uuid } }); } catch (e) { return C.toast(e.message); }
    this.input.value = text; this.input.dispatchEvent(new Event("input")); this.input.focus();
  }
  async stopClaude() { await lapi(this.pid, "interrupt", { method: "POST" }).catch(() => {}); }
  // Quick fixes use Haiku when Claude is the provider in use, otherwise the model you picked.
  quickModel() { return C.state.app?.claude !== false && !this.model.value.includes("/") ? "haiku" : this.model.value; }
  async compactChat() {
    if (this.chatRunning) return C.toast("Wait for the assistant to finish (or stop it) first.");
    this.setRunning(true, Date.now());
    try { await lapi(this.pid, "compact", { method: "POST", body: { model: this.model.value, effort: this.effort.value } }); }
    catch (e) { this.setRunning(false); C.toast(e.message); }
  }
  async newChat() {
    if (!confirm(`${this.chatRunning ? "The assistant is still working and will be stopped.\n\n" : ""}Delete this conversation and start a new one?\n\nIt is deleted for good, and the assistant won't remember it. Your files and their history stay as they are.`)) return;
    try { await lapi(this.pid, "newchat", { method: "POST" }); } catch (e) { return C.toast(e.message); }
    this.proj.sessionId = null;
    this.thread.replaceChildren(); this.showThread(false); this.showBtn.hidden = true; this.setRunning(false);
    this.planItems = []; this.planEl = null; this.queue = []; this.drawQueue(); this.suggestion = null; this.drawSuggestion(); this.tasks = []; this.drawTasks(); this.ctxMeter.hidden = true;
  }
  showThread(on) {
    this.threadBox.hidden = !on;
    this.showBtn.hidden = on || !this.thread.childElementCount;
    if (on) this.thread.scrollTop = this.thread.scrollHeight;
  }
  setRunning(on, since) {
    const was = this.chatRunning;
    this.chatRunning = on;
    if (was !== on && on && this.cm && this.current) this.drawReview(); // review waits for the turn to end
    if (was && !on) this.recheckDocs(); // ...then is drawn against what's really on disk
    this.sendBtn.classList.toggle("stop", on);
    this.sendBtn.title = on ? "Stop (or type to queue a message)" : "Send (Enter)";
    this.sendBtn.replaceChildren(ic(on ? "stop" : "send", on ? 13 : 16));
    if (on) { this.runSince = this.runSince || since || Date.now(); this.drawAct(); this.actTimer ||= setInterval(() => this.drawAct(), 1000); }
    else {
      this.runSince = null; clearInterval(this.actTimer); this.actTimer = null; this.actEl.hidden = true;
      const touched = this.compileAfterTurn || this.turnTouched, fix = this.fixTurn;
      this.compileAfterTurn = false; this.turnTouched = false; this.fixTurn = false;
      if (fix) {
        const q = (this.fixReply || "").match(/NEEDS INPUT:\s*([\s\S]*)/i);
        if (q && !touched) { this.showFixCard(q[1].trim().slice(0, 400) || "The assistant needs your direction to fix this.", "Go ahead", () => this.fixHarder(this.issues.filter((i) => i.level === "error"))); return; }
        if (touched) this.compile({ trigger: "fix" });
        else if (!this.fixAsked) this.showFixCard("The assistant didn't find a quick fix for these errors.", "Try harder", () => this.fixHarder(this.issues.filter((i) => i.level === "error")));
        return;
      }
      if (touched && this.autoCompile) this.compile({ trigger: "claude" });
    }
  }
  drawAct() {
    if (!this.chatRunning) return;
    const a = this.activity, secs = Math.round((Date.now() - (a?.since || this.runSince || Date.now())) / 1000);
    const what = a?.phase === "waiting" ? "Waiting for your approval" : a?.phase === "writing" ? "Writing" : a?.phase === "tool" ? (a.act?.text || "Working") : "Thinking";
    this.actEl.hidden = false;
    this.actEl.replaceChildren(h("span", { class: "lx-spin" }), h("span", { text: what }), h("span", { class: "lx-act-t", text: secs >= 1 ? `${secs}s` : "" }));
  }
  async connectChat() {
    this.chatEs?.close(); this.chatEs = null;
    let d;
    try { d = await lapi(this.pid, "chat?limit=60"); } catch { return; }
    if (this.disposed) return;
    this.thread.replaceChildren();
    this.lastSeq = 0; this.planItems = []; this.planEl = null;
    for (const e of d.events || []) this.chatEvent(e, true);
    if (!(d.live && (d.live.status === "running" || d.live.status === "starting"))) this.foldSteps();
    this.queue = d.live?.queue || []; this.drawQueue();
    this.suggestion = d.live?.suggestion || null; this.drawSuggestion();
    this.tasks = d.live?.tasks || []; this.drawTasks();
    this.loadContext();
    this.showBtn.hidden = !this.thread.childElementCount || !this.threadBox.hidden;
    const running = d.live && (d.live.status === "running" || d.live.status === "starting");
    if (running) this.setRunning(true, Date.now()); else this.endTurn();
    for (const p of d.live?.pending || []) if (!this.thread.querySelector(`.lx-pend[data-pid="${p.pid}"]`)) { this.thread.append(this.pendingCard(p)); this.showThread(true); }
    const es = this.chatEs = new EventSource(`/api/latex/${this.pid}/chatstream?after=${this.lastSeq}`);
    es.onmessage = (m) => {
      if (this.disposed || es !== this.chatEs) return es.close();
      const e = JSON.parse(m.data);
      if (e.kind === "reload") { this.connectChat(); return; }
      if (e.kind === "hello") return;
      if (e.seq && e.seq <= this.lastSeq) return;
      this.chatEvent(e, false);
    };
  }
  chatEvent(e, history) {
    if (e.seq) this.lastSeq = Math.max(this.lastSeq, e.seq);
    const stick = this.thread.scrollHeight - this.thread.scrollTop - this.thread.clientHeight < 60;
    switch (e.kind) {
      case "user": {
        const text = String(e.text || "");
        const req = text.match(/(?:^|\n\n)Request: ([\s\S]*?)(?:\n\nMake the changes directly|$)/);
        const sel = text.match(/selected this text in (\S+), lines (\d+)-(\d+)/);
        const isFix = /^Request: (Fix (these LaTeX compile errors|this LaTeX compile error)|Auto-fix after a save|Go ahead and fix these)/m.test(text);
        const shown = isFix ? (req ? req[1].split("\n")[0].replace(/:$/, "") : "Fix errors") : req ? req[1] : text;
        this.endTurn(); // the turn before this message is over
        this.foldSteps();
        this.planEl = null; // a plan made in this turn gets its own card
        const edit = e.uuid && !isFix ? h("button", { type: "button", class: "lx-ma-btn", title: "Edit and resend", "aria-label": "Edit and resend", onclick: (ev) => { ev.stopPropagation(); this.editMessage(e.uuid, shown); } }, ic("edit", 14)) : null;
        this.thread.append(h("div", { class: "lx-msg you" }, sel ? h("div", { class: "lx-msg-ctx" }, ic("tex", 12), `${baseName(sel[1])} · lines ${sel[2]}–${sel[3]}`) : null, h("div", { class: "lx-msg-t", text: shown.slice(0, 2000) }),
          e.files?.length ? h("div", { class: "lx-msg-files" }, ...e.files.map((f) => h("span", { class: "lx-att" }, ic("attach", 11), f))) : null,
          msgActs(e.t, () => shown, "you", edit ? [edit] : [])));
        if (!history) this.turnTouched = false;
        break;
      }
      case "text": {
        this.dropDraft();
        this.foldSteps();
        if (this.fixTurn && !history) this.fixReply = e.text;
        const raw = String(e.text).replace(/^\s*NEEDS INPUT:\s*/i, ""), el = C.renderMarkdown(raw, "lx-msg claude md");
        el._raw = raw; if (typeof e.t === "number") el.dataset.t = e.t;
        this.thread.append(el);
        break;
      }
      case "tool": {
        if (e.parent) break;
        this.dropDraft();
        if (e.plan || /^Task(List|Get)$/.test(e.name)) { if (e.plan) this.applyPlan(e.plan); break; } // the to-do card shows these
        const label = e.label || e.summary?.split("\n")[0] || e.name;
        const edit = /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(e.name);
        if ((edit || e.name === "Bash") && !history) this.turnTouched = true; // shell commands edit files too (sed, scripts)
        const row = h("div", { class: `lx-step${edit ? " edit" : ""}`, title: e.summary || "" }, ic(edit ? "edit" : "check", 12), h("span", { text: `${e.name === "Bash" ? "Ran" : edit ? "Edited" : e.name} ${String(label || "").replace(/^(Ran|Edited|Read)\s+/, "")}`.slice(0, 140) }));
        this.addStep(row, stepKind(e.name));
        break;
      }
      case "tool_result": if (e.plan) this.applyPlan(e.plan); return;
      case "thinking": {
        this.dropDraft();
        const body = h("div", { class: "lx-think-t", hidden: true, text: e.text });
        const row = h("div", { class: "lx-step think", title: "Show what the assistant was thinking", onclick: () => { body.hidden = !body.hidden; row.classList.toggle("open", !body.hidden); } },
          ic("think", 12), h("span", { text: "Thought" }));
        this.addStep(h("div", { class: "lx-think" }, row, body), null);
        break;
      }
      case "queue": this.queue = e.items || []; this.drawQueue(); return;
      case "suggestion": this.suggestion = e.text || null; this.drawSuggestion(); return;
      case "tasks": this.tasks = e.tasks || []; this.drawTasks(); return;
      case "draft": {
        if (e.reset || !this.draftEl) { this.dropDraft(); this.draftText = ""; this.draftEl = h("div", { class: "lx-msg claude md draft" }); this.thread.append(this.draftEl); }
        this.draftText += e.text || "";
        this.draftEl.replaceChildren(...C.renderMarkdown(this.draftText, "x").childNodes);
        break;
      }
      case "activity": this.activity = e; if (this.chatRunning) this.drawAct(); return;
      case "status": {
        const on = e.status === "running" || e.status === "starting";
        if (!history) { if (on && !this.chatRunning) this.setRunning(true, Date.now()); else if (!on && this.chatRunning) { this.dropDraft(); this.setRunning(false); C.loadUsage(true); this.endTurn(); this.foldSteps(); this.loadContext(); } }
        for (const el of this.thread.querySelectorAll(".lx-pend:not(.done)")) if (!(e.pending || []).some((p) => p.pid === el.dataset.pid)) { el.classList.add("done"); el.querySelector(".lx-pend-acts")?.remove(); }
        return;
      }
      case "pending": if (!history) { this.thread.append(this.pendingCard(e)); this.showThread(true); } break;
      case "answered": { const el = this.thread.querySelector(`.lx-pend[data-pid="${e.pid}"]`); if (el) { el.classList.add("done"); el.querySelector(".lx-pend-acts")?.replaceWith(h("div", { class: "lx-pend-res", text: e.decision === "deny" ? "Denied" : "Allowed" })); } break; }
      case "error": this.thread.append(h("div", { class: "lx-msg err", text: e.text || "Something went wrong" })); break;
      case "compacted": {
        const k = (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
        this.foldSteps();
        this.thread.querySelectorAll('.lx-msg.you [title="Edit and resend"]').forEach((b) => b.remove()); // can't go back past the summary
        this.thread.append(h("div", { class: "lx-note", text: `Conversation compacted${e.auto ? " automatically" : ""}${e.pre && e.post ? `: ${k(e.pre)} → ${k(e.post)} tokens` : ""}`, title: "The assistant now works from a summary of everything above." }));
        break;
      }
      case "note": this.thread.append(h("div", { class: "lx-note", text: e.text })); break;
      default: return;
    }
    this.showBtn.hidden = !this.thread.childElementCount || !this.threadBox.hidden;
    if (stick || !history) this.thread.scrollTop = this.thread.scrollHeight;
  }
  // A turn ended at the bottom of the thread: its newest reply gets a copy-and-time row.
  endTurn() {
    let last = null; const rows = [];
    for (let n = this.thread.lastElementChild; n && !n.classList.contains("you"); n = n.previousElementSibling) {
      if (n.classList.contains("lx-ma")) rows.push(n);
      else if (!last && n.classList.contains("claude") && !n.classList.contains("draft")) last = n;
    }
    const keep = last?.nextElementSibling?.classList.contains("lx-ma") ? last.nextElementSibling : null;
    for (const r of rows) if (r !== keep) r.remove();
    if (last && !keep) last.after(msgActs(+last.dataset.t || undefined, () => last._raw || last.innerText, "reply"));
  }
  dropDraft() { this.draftEl?.remove(); this.draftEl = null; this.draftText = ""; }
  // ---- steps: listed while the assistant works, then folded into one summary line ----
  addStep(row, kind) {
    let g = this.thread.lastElementChild;
    if (!g?.classList.contains("lx-steps")) {
      g = h("div", { class: "lx-steps" }, h("button", { type: "button", class: "lx-steps-h", onclick: () => g.classList.toggle("closed") }, ic("chevR", 12), h("span")));
      g._n = {};
      this.thread.append(g);
    }
    if (kind) g._n[kind] = (g._n[kind] || 0) + 1;
    g.append(row);
    g.querySelector(".lx-steps-h span").textContent = stepSummary(g._n, g.querySelectorAll(".lx-think").length);
  }
  foldSteps() { for (const g of this.thread.querySelectorAll(".lx-steps:not(.folded)")) g.classList.add("folded", "closed"); }
  // ---- the assistant's to-do list ----
  applyPlan(p) {
    let items = this.planItems || [];
    if (p.items) items = p.items.map((t, i) => ({ ...t, id: t.id || String(i + 1) }));
    if (p.add) { const n = items.reduce((m, t) => Math.max(m, Number(t.id) || 0), 0) + 1; items = [...items, { ...p.add, id: String(n) }]; }
    if (p.bind) { const t = items.find((x) => x.tool === p.bind.tool); if (t) t.id = p.bind.id; }
    if (p.update) {
      const t = items.find((x) => x.id === p.update.id);
      if (t && p.update.status === "deleted") items = items.filter((x) => x !== t);
      else if (t) { for (const k of ["status", "content", "active"]) if (p.update[k]) t[k] = p.update[k]; t.changed = Date.now(); }
    }
    this.planItems = items;
    this.drawPlan();
  }
  drawPlan() {
    const items = this.planItems || [];
    if (!items.length) { this.planEl?.remove(); this.planEl = null; return; }
    const rows = items.map((t) => h("div", { class: `lx-plan-i ${t.status || "pending"}${t.changed && Date.now() - t.changed < 1500 ? " flash" : ""}` },
      h("span", { class: "lx-plan-dot" }, t.status === "completed" ? ic("check", 10) : t.status === "in_progress" ? "⋯" : ""),
      h("span", { class: "lx-plan-tx", text: t.status === "in_progress" && t.active ? t.active : t.content })));
    const done = items.filter((t) => t.status === "completed").length;
    const card = h("div", { class: "lx-plan" }, h("div", { class: "lx-plan-h" }, h("span", { text: "Plan" }), h("span", { class: "lx-plan-n", text: `${done} of ${items.length} done` })), ...rows);
    if (this.planEl?.isConnected) this.planEl.replaceWith(card); else { this.foldSteps(); this.thread.append(card); }
    this.planEl = card;
  }
  pendingCard(p) {
    const ans = async (body) => { el.querySelectorAll("button").forEach((b) => (b.disabled = true)); try { await lapi(this.pid, "answer", { method: "POST", body: { pid: p.pid, ...body } }); } catch (ex) { C.toast(ex.message); el.querySelectorAll("button").forEach((b) => (b.disabled = false)); } };
    let body;
    if (p.isQuestion) {
      const picks = {};
      const qs = (p.questions || []).map((q) => h("div", { class: "lx-q" },
        h("div", { class: "lx-q-t", text: q.question }),
        h("div", { class: "lx-q-opts" }, ...(q.options || []).map((o) => {
          const b = h("button", { type: "button", class: "btn small", text: o.label, title: o.description || "", onclick: () => {
            const cur = picks[q.question] ? picks[q.question].split(", ") : [];
            if (q.multiSelect) { const i = cur.indexOf(o.label); if (i >= 0) cur.splice(i, 1); else cur.push(o.label); picks[q.question] = cur.join(", "); b.classList.toggle("on", i < 0); }
            else { picks[q.question] = o.label; b.parentNode.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); }
          } });
          return b;
        })),
        h("input", { type: "text", class: "lx-q-other", placeholder: "Or type an answer", oninput: (e) => { picks[q.question] = e.target.value; } })));
      body = [...qs, h("div", { class: "lx-pend-acts" },
        h("button", { class: "btn small primary", type: "button", text: "Answer", onclick: () => ans({ decision: "allow", answers: picks }) }),
        h("button", { class: "btn small", type: "button", text: "Skip", onclick: () => ans({ decision: "deny" }) }))];
    } else body = [h("div", { class: "lx-pend-acts" },
      h("button", { class: "btn small primary", type: "button", text: "Allow", onclick: () => ans({ decision: "allow" }) }),
      p.canAlways ? h("button", { class: "btn small", type: "button", text: "Always allow", onclick: () => ans({ decision: "allow", always: true }) }) : null,
      h("button", { class: "btn small", type: "button", text: "Deny", onclick: () => ans({ decision: "deny" }) }))];
    const el = h("div", { class: "lx-pend", "data-pid": p.pid },
      h("div", { class: "lx-pend-t", text: p.title || "The assistant wants to do something" }),
      p.summary ? h("pre", { text: p.summary }) : null, ...body);
    return el;
  }

  onKey(e) {
    if (!root?.isConnected) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); if (!this.cm.hasFocus) this.saveNow("user"); }
    else if (mod && e.key === "Enter" && !this.cm.hasFocus && !e.target.closest?.(".lx-ask")) { e.preventDefault(); this.saveNow("compile"); }
    else if (mod && e.key.toLowerCase() === "k" && !this.cm.hasFocus) { e.preventDefault(); this.focusAsk(); }
    // Esc stops the assistant (outside the editor and text boxes, where Esc has its own uses)
    else if (e.key === "Escape" && this.chatRunning && !this.cm.hasFocus && !e.target.closest?.("input, textarea, select, dialog, .modal") && !e.defaultPrevented) { e.preventDefault(); this.stopClaude(); }
  }
}

const ENVS = ["document", "abstract", "figure", "figure*", "table", "table*", "tabular", "tabularx", "equation", "equation*", "align", "align*", "gather", "gather*", "multline", "split", "cases", "itemize", "enumerate", "description", "center", "minipage", "verbatim", "lstlisting", "theorem", "lemma", "proof", "definition", "corollary", "remark", "example", "quote", "quotation", "thebibliography", "frame", "columns", "column", "tikzpicture", "algorithm", "algorithmic", "subfigure", "matrix", "pmatrix", "bmatrix"];
const CMDS = [
  ["\\section", "\\section{}", "heading"], ["\\subsection", "\\subsection{}", "heading"], ["\\subsubsection", "\\subsubsection{}", "heading"], ["\\paragraph", "\\paragraph{}", "heading"], ["\\chapter", "\\chapter{}", "heading"],
  ["\\begin", "\\begin{}", "environment"], ["\\end", "\\end{}", "environment"], ["\\label", "\\label{}", "label"], ["\\ref", "\\ref{}", "reference"], ["\\eqref", "\\eqref{}", "reference"], ["\\cref", "\\cref{}", "reference"],
  ["\\cite", "\\cite{}", "citation"], ["\\citep", "\\citep{}", "citation"], ["\\citet", "\\citet{}", "citation"], ["\\footnote", "\\footnote{}", ""], ["\\emph", "\\emph{}", "text"], ["\\textbf", "\\textbf{}", "text"], ["\\textit", "\\textit{}", "text"],
  ["\\texttt", "\\texttt{}", "text"], ["\\underline", "\\underline{}", "text"], ["\\url", "\\url{}", "link"], ["\\href", "\\href{}{}", "link"], ["\\includegraphics", "\\includegraphics[width=\\linewidth]{}", "figure"], ["\\caption", "\\caption{}", "figure"],
  ["\\centering", "\\centering", "layout"], ["\\item", "\\item ", "list"], ["\\usepackage", "\\usepackage{}", "preamble"], ["\\documentclass", "\\documentclass{article}", "preamble"], ["\\title", "\\title{}", "preamble"], ["\\author", "\\author{}", "preamble"],
  ["\\maketitle", "\\maketitle", ""], ["\\tableofcontents", "\\tableofcontents", ""], ["\\bibliography", "\\bibliography{}", ""], ["\\bibliographystyle", "\\bibliographystyle{plain}", ""], ["\\input", "\\input{}", "file"], ["\\include", "\\include{}", "file"],
  ["\\frac", "\\frac{}{}", "math"], ["\\sqrt", "\\sqrt{}", "math"], ["\\sum", "\\sum_{}^{}", "math"], ["\\int", "\\int_{}^{}", "math"], ["\\mathbf", "\\mathbf{}", "math"], ["\\mathrm", "\\mathrm{}", "math"], ["\\mathcal", "\\mathcal{}", "math"], ["\\mathbb", "\\mathbb{}", "math"],
  ["\\left", "\\left(", "math"], ["\\right", "\\right)", "math"], ["\\alpha", "\\alpha", "greek"], ["\\beta", "\\beta", "greek"], ["\\gamma", "\\gamma", "greek"], ["\\delta", "\\delta", "greek"], ["\\epsilon", "\\epsilon", "greek"], ["\\theta", "\\theta", "greek"],
  ["\\lambda", "\\lambda", "greek"], ["\\mu", "\\mu", "greek"], ["\\sigma", "\\sigma", "greek"], ["\\pi", "\\pi", "greek"], ["\\phi", "\\phi", "greek"], ["\\omega", "\\omega", "greek"], ["\\cdot", "\\cdot", "math"], ["\\times", "\\times", "math"],
  ["\\leq", "\\leq", "math"], ["\\geq", "\\geq", "math"], ["\\neq", "\\neq", "math"], ["\\approx", "\\approx", "math"], ["\\infty", "\\infty", "math"], ["\\partial", "\\partial", "math"], ["\\nabla", "\\nabla", "math"], ["\\hline", "\\hline", "table"],
  ["\\newcommand", "\\newcommand{}{}", "preamble"], ["\\vspace", "\\vspace{}", "layout"], ["\\hspace", "\\hspace{}", "layout"], ["\\newpage", "\\newpage", "layout"], ["\\noindent", "\\noindent", "layout"], ["\\textwidth", "\\textwidth", "length"], ["\\linewidth", "\\linewidth", "length"],
];
