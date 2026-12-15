// Small helpers shared by the page: DOM building, the API, model and effort pickers, the usage
// ring, the app menu and word-level diffs.
import { renderMarkdown } from "/md.js";

export const state = { app: {}, models: null, usage: null };

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

let onLoggedOut = () => {};
export const setLoggedOutHandler = (fn) => { onLoggedOut = fn; };
export async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, { method, credentials: "same-origin", headers: { "x-ilx": "1", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== "/api/login") { onLoggedOut(); throw new Error("Not logged in"); }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
export function toast(msg) { alert(msg); }
// Times follow this computer's 12/24-hour setting when the server knows it.
export const tOpts = (o) => (typeof state.app.hour12 === "boolean" ? { ...o, hour12: state.app.hour12 } : o);
export { renderMarkdown };

// ---------- the app menu (logo button in the top bar) ----------
export function appMenu() {
  const btn = h("button", { type: "button", class: "app-btn", title: "iLaTeX", "aria-label": "Menu", "aria-haspopup": "menu", onclick: (e) => { e.stopPropagation(); toggleMenu(btn); } }, h("img", { src: "/icon.svg", alt: "", width: 22, height: 22 }));
  return btn;
}
function toggleMenu(btn) {
  const old = document.querySelector(".app-menu");
  if (old) { old.remove(); return; }
  const item = (label, fn) => h("button", { type: "button", class: "am-item", onclick: () => { menu.remove(); fn(); } }, label);
  const menu = h("div", { class: "app-menu", role: "menu" },
    item("Projects", () => { location.hash = "#/latex"; }),
    // "{host}" in a link is this page's host name, so a link to another app on the same machine works from any address.
    ...(state.app.links || []).map((l) => h("a", { class: "am-item", href: l.url.replace("{host}", location.hostname), target: "_blank", rel: "noopener", text: l.label })),
    item("Log out", async () => { await api("/api/logout", { method: "POST" }).catch(() => {}); onLoggedOut(); }));
  const r = btn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, r.left)}px`;
  menu.style.top = `${r.bottom + 6}px`;
  document.body.append(menu);
  setTimeout(() => document.addEventListener("click", function off(e) { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener("click", off); } }), 0);
}

// ---------- models and effort ----------
export async function loadModels() {
  try { state.models = (await api("/api/models")).models; } catch { state.models = null; }
  for (const sel of document.querySelectorAll("select.model-sel:not(.effort-sel)")) fillModels(sel, sel.value);
  for (const sel of document.querySelectorAll("select.effort-sel")) sel._refill?.();
}
function fillModels(sel, value) {
  if (value && value !== "default") sel.dataset.want = value;
  value = sel.dataset.want || value;
  const list = state.models || [];
  if (!list.length) { sel.replaceChildren(h("option", { value: value || "default", text: "Loading models…" })); return; }
  // Claude's own choices first, older Claude versions and each other server in their own groups.
  const groups = new Map();
  for (const m of list) { const g = m.group || (m.value.startsWith("claude-") ? "Other Claude versions" : ""); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(m); }
  const opt = (m) => h("option", { value: m.value, text: m.value === "default" ? (m.description || "").split(" · ")[0] || "Default model" : m.displayName, title: m.description || "" });
  sel.replaceChildren(...[...groups].flatMap(([g, ms]) => g ? [h("optgroup", { label: g }, ms.map(opt))] : ms.map(opt)));
  sel.value = list.some((m) => m.value === value) ? value : list[0].value;
  fitSelect(sel);
}
const measureCtx = document.createElement("canvas").getContext("2d");
function fitSelect(sel) {
  if (!sel?.isConnected || !sel.closest(".copts")) return;
  const cs = getComputedStyle(sel);
  measureCtx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const w = measureCtx.measureText(sel.selectedOptions[0]?.textContent || "").width;
  sel.style.width = Math.ceil(w + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 6) + "px";
}
document.addEventListener("change", (e) => { if (e.target.matches?.(".copts select")) fitSelect(e.target); });
export const refitSelects = () => requestAnimationFrame(() => document.querySelectorAll(".copts select").forEach(fitSelect));
const EFFORT_LABELS = { default: "Default effort", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
function fillEffort(sel, modelValue, value) {
  const m = (state.models || []).find((x) => x.value === modelValue);
  const levels = m ? (m.supportsEffort === false ? [] : m.supportedEffortLevels || ["low", "medium", "high"]) : [];
  sel.replaceChildren(...["default", ...levels].map((v) => h("option", { value: v, text: EFFORT_LABELS[v] || v })));
  sel.value = ["default", ...levels].includes(value) ? value : "default";
  sel.style.display = levels.length ? "" : "none";
  fitSelect(sel);
}
export function effortSelect(modelSel, value = "default") {
  const sel = h("select", { class: "model-sel effort-sel", title: "Effort: how much the model thinks before answering" });
  sel._refill = () => fillEffort(sel, modelSel.value, sel.dataset.want || sel.value);
  sel.addEventListener("change", () => { sel.dataset.want = sel.value; });
  sel.dataset.want = value;
  fillEffort(sel, modelSel.value, value);
  modelSel.addEventListener("change", sel._refill);
  return sel;
}
export function modelSelect(value = "default") {
  const sel = h("select", { class: "model-sel", title: "Model" });
  sel.addEventListener("change", () => { sel.dataset.want = sel.value; });
  fillModels(sel, value);
  return sel;
}

// ---------- Claude plan usage: a small ring (the 5-hour window); click for every window ----------
const WINDOW_NAMES = { "5h": "5-hour limit", Week: "Weekly · all models" };
let usageTimer;
export async function loadUsage(soon, fresh) {
  if (soon) { clearTimeout(usageTimer); usageTimer = setTimeout(() => loadUsage(), 3000); return; }
  try { state.usage = (await api(fresh ? "/api/usage?fresh=1" : "/api/usage")).usage; } catch { return; }
  for (const el of document.querySelectorAll(".usage-ring")) el.update?.();
}
// Reset times come a little off the mark (03:59:59.6, or 04:00:00.4), so they're rounded to the
// nearest 10 minutes: both read 04:00.
const resetDate = (t) => new Date(Math.round(new Date(t).getTime() / 600_000) * 600_000);
const resetText = (t) => {
  if (!t) return "";
  const d = resetDate(t), time = d.toLocaleTimeString([], tOpts({ hour: "numeric", minute: "2-digit" }));
  return d.toDateString() === new Date().toDateString() ? `Resets at ${time}` : `Resets ${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
};
export function usageRing() {
  const NS = "http://www.w3.org/2000/svg", R = 6, C = 2 * Math.PI * R;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("width", 16); svg.setAttribute("height", 16); svg.setAttribute("viewBox", "0 0 16 16");
  const circ = (cls) => { const c = document.createElementNS(NS, "circle"); for (const [k, v] of Object.entries({ cx: 8, cy: 8, r: R, fill: "none", "stroke-width": 2, class: cls, transform: "rotate(-90 8 8)" })) c.setAttribute(k, v); return c; };
  const fg = circ("cr-fg");
  fg.setAttribute("stroke-dasharray", `0 ${C}`); fg.setAttribute("stroke-linecap", "round");
  svg.append(circ("cr-bg"), fg);
  const btn = h("button", { type: "button", class: "ctx-ring-btn usage-ring", "aria-label": "Usage limits", hidden: true, onclick: (e) => { e.stopPropagation(); toggleUsagePop(btn); } }, svg);
  btn.update = () => {
    const w = state.usage?.windows?.[0];
    btn.hidden = !w;
    if (!w) return;
    fg.setAttribute("stroke-dasharray", `${(C * Math.min(100, w.pct)) / 100} ${C}`);
    btn.dataset.level = w.pct >= 90 ? "hot" : w.pct >= 75 ? "warm" : "";
    btn.title = `${WINDOW_NAMES[w.label] || w.label}: ${w.pct}% used`;
  };
  btn.update();
  return btn;
}
// Blue, then amber from 75% and red from 90%: the same levels and colours as the ring.
function usagePopKids() {
  const u = state.usage || {};
  const plan = u.plan ? u.plan.charAt(0).toUpperCase() + u.plan.slice(1) : "";
  return [
    h("div", { class: "up-head" }, h("span", { text: `Claude usage limits${plan ? ` · ${plan}` : ""}` })),
    ...(u.windows || []).map((w) => h("div", { class: `up-row${w.pct >= 90 ? " hot" : w.pct >= 75 ? " warm" : ""}` },
      h("div", { class: "up-line" }, h("span", { class: "up-name", text: WINDOW_NAMES[w.label] || w.label }), h("span", { class: "up-reset", text: resetText(w.resetsAt) }), h("span", { class: "up-pct", text: `${w.pct}%` })),
      h("div", { class: "up-bar" }, h("span", { style: `width:${Math.min(100, w.pct)}%` }))))];
}
function toggleUsagePop(btn) {
  const old = document.querySelector(".usage-pop");
  if (old) { old.remove(); return; }
  const pop = h("div", { class: "usage-pop", role: "dialog", "aria-label": "Usage limits" }, ...usagePopKids());
  const place = () => {
    const r = btn.getBoundingClientRect();
    pop.style.bottom = `${window.innerHeight - r.top + 6}px`;
    pop.style.left = `${Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.right + 4 - pop.offsetWidth))}px`;
  };
  document.body.append(pop);
  place();
  // Show what we have at once, then fetch fresh numbers and redraw in place.
  loadUsage(false, true).then(() => { if (pop.isConnected) { pop.replaceChildren(...usagePopKids().filter(Boolean)); place(); } });
  const close = () => { pop.remove(); document.removeEventListener("click", off); window.removeEventListener("resize", close); };
  function off(e) { if (!pop.contains(e.target)) close(); }
  setTimeout(() => document.addEventListener("click", off), 0);
  window.addEventListener("resize", close);
}

// ---------- word-level diffs ----------
// Splits text into words, runs of spaces and single symbols, and finds which of them changed,
// so an edit of one word highlights that word instead of the whole (often paragraph-long) line.
const WD_TOK = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;
export function wordDiff(a, b, maxCells = 400_000) {
  const A = a.match(WD_TOK) || [], B = b.match(WD_TOK) || [];
  let i = 0; while (i < A.length && i < B.length && A[i] === B[i]) i++;
  let j = 0; while (j < A.length - i && j < B.length - i && A[A.length - 1 - j] === B[B.length - 1 - j]) j++;
  const n = A.length - i - j, m = B.length - i - j;
  // token ops in order: ["=", tok] | ["-", tok] | ["+", tok]
  const ops = [];
  for (let k = 0; k < i; k++) ops.push(["=", A[k]]);
  if (n && m && n * m <= maxCells) {
    const w = m + 1, dp = new Uint32Array((n + 1) * w);
    for (let x = n - 1; x >= 0; x--) for (let y = m - 1; y >= 0; y--)
      dp[x * w + y] = A[i + x] === B[i + y] ? dp[(x + 1) * w + y + 1] + 1 : Math.max(dp[(x + 1) * w + y], dp[x * w + y + 1]);
    let x = 0, y = 0;
    while (x < n && y < m) {
      if (A[i + x] === B[i + y]) { ops.push(["=", A[i + x]]); x++; y++; }
      else if (dp[(x + 1) * w + y] >= dp[x * w + y + 1]) ops.push(["-", A[i + x++]]); else ops.push(["+", B[i + y++]]);
    }
    while (x < n) ops.push(["-", A[i + x++]]); while (y < m) ops.push(["+", B[i + y++]]);
  } else { for (let k = i; k < A.length - j; k++) ops.push(["-", A[k]]); for (let k = i; k < B.length - j; k++) ops.push(["+", B[k]]); }
  for (let k = A.length - j; k < A.length; k++) ops.push(["=", A[k]]);
  // a space between two changes counts as changed, so "two words" is one mark, not two
  for (let k = 1; k < ops.length - 1; k++) if (ops[k][0] === "=" && /^\s+$/.test(ops[k][1]) && ops[k - 1][0] !== "=" && ops[k + 1][0] !== "=") { ops.splice(k, 1, ["-", ops[k][1]], ["+", ops[k][1]]); k++; }
  // blocks: {eq} or {del, ins}
  const blocks = []; let eq = 0;
  for (const [t, s] of ops) {
    const last = blocks[blocks.length - 1];
    if (t === "=") { eq += s.length; if (last && last.eq != null) last.eq += s; else blocks.push({ eq: s }); }
    else { const blk = last && last.eq == null ? last : (blocks.push({ del: "", ins: "" }), blocks[blocks.length - 1]); if (t === "-") blk.del += s; else blk.ins += s; }
  }
  const segs = (side) => {
    const out = []; let from = 0;
    for (const bl of blocks) {
      const s = bl.eq != null ? bl.eq : side === "a" ? bl.del : bl.ins, ch = bl.eq == null;
      if (!s) continue;
      const last = out[out.length - 1];
      if (last && last.ch === ch) last.s += s; else out.push({ s, ch, from });
      from += s.length;
    }
    return out;
  };
  return { a: segs("a"), b: segs("b"), blocks, sim: (2 * eq) / Math.max(1, a.length + b.length) };
}
// For a list of diff lines, pair each run of removed lines with the added lines after it and
// return word segments for the pairs that are similar enough to be "the same line, edited".
export function pairWords(items, kind, text) {
  const segs = new Map();
  for (let k = 0; k < items.length;) {
    if (kind(items[k]) !== "-") { k++; continue; }
    let d = k; while (d < items.length && kind(items[d]) === "-") d++;
    let e = d; while (e < items.length && kind(items[e]) === "+") e++;
    const nd = d - k, na = e - d;
    for (let p = 0; p < Math.min(nd, na); p++) {
      const a = text(items[k + p]), b = text(items[d + p]);
      if (a.length + b.length > 40_000) continue;
      const r = wordDiff(a, b);
      if (r.sim >= 0.35) { segs.set(k + p, r.a); segs.set(d + p, r.b); }
    }
    k = e;
  }
  return segs;
}
export const wordSpans = (segs) => segs.map((x) => (x.ch ? h("span", { class: "wd", text: x.s }) : x.s));
