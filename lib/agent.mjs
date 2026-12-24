// The assistant: one Claude Code agent per project, run through the Claude Agent SDK, working in
// the project's folder. It can use Claude (your Claude Code login) or other model servers listed under
// "endpoints" in the config: ones that speak the Anthropic Messages API (SGLang, vLLM, Ollama, LiteLLM)
// directly, and OpenAI-compatible ones (api: "openai") through a small local translator.
//
// The browser gets a stream of small events: user, text, thinking, tool (with "plan" for to-do
// changes), tool_result, draft (streamed text), activity (what the agent is doing), status, pending
// (a permission request or a question), answered, compacted, error and note; and, not stored: queue (messages
// waiting for the turn to end), suggestion (a suggested next prompt) and tasks (background work).
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { OpenAIBridge } from "./openai-bridge.mjs";

const MAX_EVENTS = 400;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const IDLE_CLOSE_MS = 15 * 60_000;
const clip = (s, n = 600) => { s = typeof s === "string" ? s : JSON.stringify(s ?? ""); return s.length > n ? s.slice(0, n) + ` … (${s.length - n} more chars)` : s; };
const base = (f) => String(f || "").split("/").filter(Boolean).pop() || "";
const first = (x, n = 70) => { x = String(x || "").split("\n")[0].trim(); return x.length > n ? x.slice(0, n - 1) + "…" : x; };

// Async queue used as the streaming prompt of a live query.
class InputQueue {
  constructor() { this.items = []; this.waiters = []; this.closed = false; }
  push(msg) { if (this.closed) return; const w = this.waiters.shift(); if (w) w({ value: msg, done: false }); else this.items.push(msg); }
  close() { this.closed = true; for (const w of this.waiters.splice(0)) w({ value: undefined, done: true }); }
  [Symbol.asyncIterator]() {
    return {
      next: () => this.items.length ? Promise.resolve({ value: this.items.shift(), done: false })
        : this.closed ? Promise.resolve({ value: undefined, done: true }) : new Promise((r) => this.waiters.push(r)),
      return: () => { this.close(); return Promise.resolve({ value: undefined, done: true }); },
    };
  }
}
// A prompt that never sends anything: for asking a short-lived process about models or usage.
const idlePrompt = () => ({ [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}), return: async () => ({ done: true }) }; } });

export function toolSummary(name, input = {}) {
  switch (name) {
    case "Bash": return input.description ? `${input.description}\n$ ${input.command}` : `$ ${input.command}`;
    case "Read": case "Write": case "Edit": case "MultiEdit": case "NotebookEdit": return input.file_path || input.notebook_path || "";
    case "Glob": case "Grep": return `${input.pattern || ""}${input.path ? "  in " + input.path : ""}`;
    case "AskUserQuestion": return (input.questions || []).map((q) => q.question).join("\n");
    case "WebFetch": return input.url || "";
    case "WebSearch": return input.query || "";
    case "Agent": case "Task": return input.description || clip(input.prompt, 200);
    default: return clip(input, 400);
  }
}
export function toolLabel(name, input = {}) {
  switch (name) {
    case "Bash": return first(input.description || input.command);
    case "Read": case "Write": case "Edit": case "MultiEdit": case "NotebookEdit": return base(input.file_path || input.notebook_path);
    case "Glob": case "Grep": return first(input.pattern, 50);
    case "WebFetch": try { return new URL(input.url).hostname; } catch { return first(input.url, 50); }
    case "WebSearch": return first(input.query, 60);
    case "Agent": case "Task": return first(input.description);
    case "TodoWrite": case "TaskCreate": case "TaskUpdate": return "updated the plan";
    case "AskUserQuestion": return first((input.questions || [])[0]?.question);
    default: return "";
  }
}
// A short line for what a tool call is doing ("Editing main.tex").
export function stepActivity(name, input = {}) {
  const cap = (x) => { x = first(x, 60); return x.charAt(0).toUpperCase() + x.slice(1); };
  switch (String(name || "")) {
    case "Bash": return { kind: "shell", text: input.description ? cap(input.description) : "Running a command" };
    case "Read": return { kind: "read", text: `Reading ${base(input.file_path) || "a file"}` };
    case "Write": return { kind: "edit", text: `Writing ${base(input.file_path) || "a file"}` };
    case "Edit": case "MultiEdit": case "NotebookEdit": return { kind: "edit", text: `Editing ${base(input.file_path || input.notebook_path) || "a file"}` };
    case "Grep": return { kind: "search", text: input.pattern ? `Searching for “${cap(input.pattern).slice(0, 40)}”` : "Searching" };
    case "Glob": return { kind: "search", text: "Finding files" };
    case "WebSearch": return { kind: "web", text: "Searching the web" };
    case "WebFetch": return { kind: "web", text: "Reading a web page" };
    case "Agent": case "Task": return { kind: "agent", text: input.description ? cap(input.description) : "Running a subagent" };
    case "TodoWrite": case "TaskCreate": case "TaskUpdate": case "TaskList": return { kind: "plan", text: "Updating the plan" };
    case "AskUserQuestion": return { kind: "wait", text: "Asking you" };
    default: return { kind: "tool", text: name ? `Using ${String(name).replace(/^mcp__.+?__/, "").replace(/_/g, " ")}` : "Running a tool" };
  }
}

// Claude's to-do list. TodoWrite sends the whole list; newer Claude Code makes one task per
// TaskCreate (numbered from 1; the real number comes back in its result) and changes it with
// TaskUpdate. The browser folds these, in order, into the current list.
function planOf(name, input = {}, toolId) {
  const cut = (x) => (x ? String(x).slice(0, 300) : undefined);
  if (name === "TodoWrite") return { items: (Array.isArray(input.todos) ? input.todos : []).slice(0, 40).map((t) => ({ content: cut(t.content || t.subject) || "", status: ["completed", "in_progress"].includes(t.status) ? t.status : "pending", active: cut(t.activeForm) })) };
  if (name === "TaskCreate") return { add: { content: cut(input.subject) || "", status: "pending", active: cut(input.activeForm), tool: toolId } };
  if (name === "TaskUpdate" && input.taskId != null) return { update: { id: String(input.taskId), status: input.status, content: cut(input.subject), active: cut(input.activeForm) } };
  return undefined;
}
// What a task tool's result says: TaskCreate's real number, or TaskList's whole list.
function planOfResult(txt, toolId) {
  const t = String(txt || "").trim();
  const made = t.match(/^Task #(\d+) created/);
  if (made) return { bind: { tool: toolId, id: made[1] } };
  if (/^No tasks found\.?$/.test(t)) return { items: [] };
  const rows = t.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => l.match(/^#(\d+)\s+\[(pending|in_progress|completed)\]\s+(.*)$/));
  if (rows.length && rows.every(Boolean)) return { items: rows.slice(0, 40).map((m) => ({ id: m[1], status: m[2], content: m[3].replace(/\s*\((?:owner|blocked by)[^)]*\)\s*$/i, "").slice(0, 300) })) };
  return undefined;
}
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_IMAGE = 3.5 * 2 ** 20; // bytes: bigger pictures are only saved as files (keeps the transcript small)

// One SDK message → zero or more UI events (only what the editor's chat shows).
export function messageToEvents(m) {
  const out = [];
  if (m.parent_tool_use_id) return out; // subagent chatter
  const content = Array.isArray(m.message?.content) ? m.message.content : [];
  if (m.type === "assistant") {
    for (const b of content) {
      if (b.type === "text" && b.text?.trim()) out.push({ kind: "text", text: b.text });
      else if (b.type === "thinking" && b.thinking?.trim()) out.push({ kind: "thinking", text: clip(b.thinking, 8000) });
      else if (b.type === "tool_use") {
        const inp = b.input || {};
        out.push({ kind: "tool", id: b.id, name: b.name, label: toolLabel(b.name, inp), summary: toolSummary(b.name, inp), act: stepActivity(b.name, inp), plan: planOf(b.name, inp, b.id) });
      }
    }
  } else if (m.type === "user") {
    for (const b of content) {
      if (b.type !== "tool_result") continue;
      const txt = Array.isArray(b.content) ? b.content.map((x) => x.text || "").join("\n") : b.content;
      out.push({ kind: "tool_result", id: b.tool_use_id, error: !!b.is_error, text: clip(txt || "", 800), plan: b.is_error ? undefined : planOfResult(txt, b.tool_use_id) });
    }
  } else if (m.type === "result") {
    out.push({ kind: "result", subtype: m.subtype, turns: m.num_turns, ms: m.duration_ms, text: m.subtype === "success" ? undefined : (m.errors || []).join("\n") || undefined });
  }
  return out;
}

export class Agent {
  // cfg: { claudePath?, claude?: false, endpoints?: [{ id, name, api?: "anthropic"|"openai", baseUrl, apiKey?, models: [string],
  //        efforts?: [string] (levels the server accepts, shown in the picker), effort?: string (its default) }] }
  constructor({ cfg, home, log }) {
    this.cfg = cfg;
    this.log = log;
    this.dir = path.join(home, "chats");
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.live = new Map(); // project id -> live agent
    this.stored = new Map(); // project id -> { events, seq }
    this.watchers = new Map(); // project id -> Set(fn): open editors, whether or not the agent runs
    this.onStatus = null; // (projectId, status) => void
    this.bridge = new OpenAIBridge({ log, endpoints: () => this.endpoints() });
    this.endpointHome = path.join(home, "endpoint-claude"); // Claude Code's config for endpoint runs: no Claude login
    fs.mkdirSync(this.endpointHome, { recursive: true, mode: 0o700 });
    setInterval(() => this.reapIdle(), 60_000).unref();
  }

  // ---- endpoints and models ----
  endpoints() {
    return (this.cfg.endpoints || []).filter((e) => e && /^[\w-]{1,40}$/.test(e.id) && /^https?:\/\//.test(e.baseUrl || "") && Array.isArray(e.models))
      .map((e) => ({ ...e, api: e.api === "openai" ? "openai" : "anthropic" }));
  }
  // A model value is a Claude model ("sonnet", "default") or "<endpoint id>/<model>".
  resolve(model) {
    const v = String(model || "default");
    const i = v.indexOf("/");
    if (i > 0) {
      const ep = this.endpoints().find((e) => e.id === v.slice(0, i));
      const name = v.slice(i + 1);
      if (!ep || !(ep.models || []).includes(name)) throw Object.assign(new Error("Unknown model"), { status: 400 });
      return { provider: ep.id, endpoint: ep, model: name };
    }
    if (!/^[\w.[\]-]{1,80}$/.test(v)) throw Object.assign(new Error("Unknown model"), { status: 400 });
    return { provider: "claude", model: v === "default" ? undefined : v };
  }
  baseOptions(extra = {}) {
    const o = { settingSources: [], ...extra };
    if (this.cfg.claudePath && fs.existsSync(this.cfg.claudePath)) o.pathToClaudeCodeExecutable = this.cfg.claudePath;
    return o;
  }
  // Environment for a Claude Code process talking to another server: its URL and key only.
  // Claude Code sends your Claude login to whatever base URL it is given when it can find one, so
  // these processes get their own config folder with no login in it, and no inherited
  // ANTHROPIC_* / OAuth variables. Nothing goes to Anthropic in the background either.
  endpointEnv(ep, model) {
    const viaBridge = ep.api === "openai";
    const key = viaBridge ? this.bridge.token : ep.apiKey || "none";
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_CODE_OAUTH|CLAUDE_CONFIG_DIR$)/.test(k)));
    return {
      ...env,
      CLAUDE_CONFIG_DIR: this.endpointHome,
      ANTHROPIC_BASE_URL: viaBridge ? this.bridge.url(ep.id) : ep.baseUrl.replace(/\/+$/, ""),
      ANTHROPIC_API_KEY: key, ANTHROPIC_AUTH_TOKEN: key,
      ANTHROPIC_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_HAIKU_MODEL: model, ANTHROPIC_SMALL_FAST_MODEL: model,
      CLAUDE_CODE_SUBAGENT_MODEL: model,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1",
      ...(ep.maxOutputTokens ? { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(ep.maxOutputTokens) } : {}),
    };
  }

  // Claude's models (asked from a short-lived idle process: no prompt is sent, so no tokens),
  // then each endpoint's.
  async models() {
    const extra = this.endpoints().flatMap((ep) => (ep.models || []).map((m) => ({ value: `${ep.id}/${m}`, displayName: m, description: ep.name || ep.id, group: ep.name || ep.id, supportsEffort: !!ep.efforts?.length, supportedEffortLevels: ep.efforts?.length ? ep.efforts : undefined })));
    if (this.cfg.claude === false) return extra;
    if (!this._models || Date.now() - this._models.at > 6 * 3600_000) {
      const ac = new AbortController();
      try {
        const q = query({ prompt: idlePrompt(), options: this.baseOptions({ cwd: this.dir, abortController: ac }) });
        const list = await Promise.race([q.supportedModels(), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 20_000))]);
        this._models = { at: Date.now(), list: list.map(({ value, displayName, description, supportsEffort, supportedEffortLevels }) => ({ value, displayName, description, supportsEffort, supportedEffortLevels })) };
      } catch (e) {
        this.log(`could not list Claude models: ${e.message}`);
        if (!this._models) return [{ value: "default", displayName: "Claude", description: "" }, ...extra];
      } finally { ac.abort(); }
    }
    return [...this._models.list, ...extra];
  }

  // Claude plan usage (5-hour and weekly windows). Experimental SDK call: any failure hides it.
  async usage(maxAge = 60_000) {
    if (this.cfg.claude === false) return null;
    if (this._usage && Date.now() - this._usage.at < maxAge) return this._usage.value;
    if (this._usageP) return this._usageP;
    this._usageP = (async () => {
      const ac = new AbortController();
      try {
        const q = query({ prompt: idlePrompt(), options: this.baseOptions({ cwd: this.dir, abortController: ac }) });
        const u = await Promise.race([q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 20_000))]);
        const rl = u.rate_limits_available ? u.rate_limits || {} : null;
        const win = (w, label) => w && w.utilization != null ? { label, pct: Math.round(w.utilization_precise ?? w.utilization), resetsAt: w.resets_at } : null;
        const value = !rl ? null : { plan: u.subscription_type, windows: [win(rl.five_hour, "5h"), win(rl.seven_day, "Week"), win(rl.seven_day_opus, "Opus week"), win(rl.seven_day_sonnet, "Sonnet week")].filter(Boolean) };
        this._usage = { at: Date.now(), value };
        return value;
      } catch (e) {
        this.log(`could not read usage: ${e.message}`);
        return this._usage?.value || null;
      } finally { ac.abort(); this._usageP = null; }
    })();
    return this._usageP;
  }

  // ---- stored conversation (what the editor shows; Claude Code keeps the real transcript) ----
  file(pid) { return path.join(this.dir, `${pid}.json`); }
  load(pid) {
    if (this.stored.has(pid)) return this.stored.get(pid);
    let d = { events: [], seq: 0 };
    try { d = JSON.parse(fs.readFileSync(this.file(pid), "utf8")); } catch {}
    const st = { events: Array.isArray(d.events) ? d.events : [], seq: d.seq || 0, rewindAt: d.rewindAt };
    this.stored.set(pid, st);
    return st;
  }
  persist(pid) {
    const st = this.stored.get(pid);
    if (!st || st._t) return;
    st._t = setTimeout(() => {
      st._t = null;
      const tmp = `${this.file(pid)}.${process.pid}.tmp`;
      try { fs.writeFileSync(tmp, JSON.stringify({ events: st.events, seq: st.seq, rewindAt: st.rewindAt }), { mode: 0o600 }); fs.renameSync(tmp, this.file(pid)); } catch (e) { this.log(`could not save chat ${pid}: ${e.message}`); }
    }, 500);
  }
  clear(pid) {
    this.close(pid);
    const st = this.load(pid);
    st.events = []; st.rewindAt = undefined;
    this.persist(pid);
    this.send_(pid, { kind: "reload" });
  }
  history(pid, limit = 60) {
    const s = this.live.get(pid), st = this.load(pid);
    const events = st.events.slice(-Math.max(10, Math.min(limit, MAX_EVENTS)));
    return { events, live: s ? { status: s.status, pending: [...s.pending.values()].map((p) => p.public), queue: this.queueOf(s), suggestion: s.suggestion, tasks: this.tasksOf(s) } : null };
  }
  // Watch a project's conversation: events after `after` first, then new ones as they come.
  subscribe(pid, fn, after = 0) {
    for (const e of this.load(pid).events) if (e.seq > after) fn(e);
    const s = this.live.get(pid);
    if (s) { fn({ kind: "status", status: s.status, pending: [...s.pending.values()].map((p) => p.public) }); fn(this.activityOf(s)); fn({ kind: "queue", items: this.queueOf(s) }); fn({ kind: "suggestion", text: s.suggestion }); fn({ kind: "tasks", tasks: this.tasksOf(s) }); }
    if (!this.watchers.has(pid)) this.watchers.set(pid, new Set());
    const set = this.watchers.get(pid);
    set.add(fn);
    return () => { set.delete(fn); if (!set.size) this.watchers.delete(pid); };
  }
  send_(pid, evt) { for (const fn of this.watchers.get(pid) || []) { try { fn(evt); } catch {} } }

  emit(s, evt) {
    const st = this.load(s.pid);
    evt.t = Date.now();
    if (evt.kind === "text" || evt.kind === "tool") s.draft = "";
    evt.seq = ++st.seq;
    st.events.push(evt);
    if (st.events.length > MAX_EVENTS) st.events.splice(0, st.events.length - MAX_EVENTS);
    s.lastActivity = Date.now();
    this.persist(s.pid);
    this.send_(s.pid, evt);
  }
  pulse(s, evt) { this.send_(s.pid, evt); }
  activityOf(s) {
    const a = s.turn;
    if (!a) return { kind: "activity", phase: "idle" };
    return { kind: "activity", phase: s.pending.size ? "waiting" : a.phase, act: a.phase === "tool" ? a.act || undefined : undefined, since: a.start };
  }
  setStatus(s, status) {
    s.status = status;
    this.emit(s, { kind: "status", status, pending: [...s.pending.values()].map((p) => p.public) });
    this.pulse(s, this.activityOf(s));
    try { this.onStatus?.(s.pid, status); } catch {}
  }

  // ---- running ----
  // Send a request. Starts (or resumes) the agent for this project if needed. Returns the session id.
  // A request sent while the assistant works waits in a queue (shown above the message box) until
  // the turn ends, unless sent with now: true, which puts it into the running turn.
  async ask(pid, { cwd, prompt, model, effort, sessionId, systemAppend, att, shown, now, compact }) {
    const r = this.resolve(model);
    if (effort && effort !== "default" && !EFFORTS.includes(effort)) throw Object.assign(new Error("Unknown effort"), { status: 400 });
    // Endpoints: only the effort levels the config lists for that server, else its default (if any).
    if (r.endpoint) effort = (r.endpoint.efforts || []).includes(effort) ? effort : r.endpoint.effort || undefined;
    if (effort === "default") effort = undefined;
    let s = this.live.get(pid);
    // A different provider can't continue the same conversation (each keeps its own reasoning
    // format), so switching starts a fresh one.
    if (s && s.provider !== r.provider) { this.close(pid); s = null; sessionId = null; this.emit_(pid, { kind: "note", text: "Switched model provider: started a new conversation." }); }
    else if (!s && sessionId && this.lastProvider(pid) && this.lastProvider(pid) !== r.provider) { sessionId = null; this.emit_(pid, { kind: "note", text: "Switched model provider: started a new conversation." }); }
    if (s && s.status !== "closed") {
      if (!now && (s.status === "running" || s.status === "starting")) {
        s.queue.push({ qid: crypto.randomUUID(), prompt, att, shown: String(shown || "").slice(0, 2000), model: r.model, effort, at: Date.now() });
        this.pulse(s, { kind: "queue", items: this.queueOf(s) });
        return s.sid;
      }
      await this._settings(s, r.model, effort);
      this._send(s, prompt, att, compact);
      return s.sid;
    }
    // An edited message: continue from just before it (or, for the first message, start afresh).
    const st = this.load(pid), at = st.rewindAt;
    if (at !== undefined) { st.rewindAt = undefined; this.persist(pid); if (at === null) sessionId = null; }
    // Endpoint runs keep their transcripts in their own config folder: resume only what is there.
    if (sessionId && !this.hasTranscript(sessionId, r.provider)) sessionId = null;
    if (r.endpoint?.api === "openai") await this.bridge.start();
    s = this._start(pid, { cwd, resume: sessionId || undefined, resumeAt: sessionId && at ? at : undefined, ...r, effort, systemAppend });
    this._send(s, prompt, att, compact);
    await Promise.race([s.ready, new Promise((_, rej) => setTimeout(() => rej(new Error("The assistant did not start within 90 s")), 90_000))]);
    return s.sid;
  }
  // Replace the conversation so far with a short summary (Claude Code's /compact). The chat on
  // screen stays; what the model remembers of it is the summary.
  async compact(pid, { cwd, model, effort, sessionId }) {
    const fail = (msg) => { throw Object.assign(new Error(msg), { status: 409 }); };
    if (this.busy(pid)) fail("Wait for the assistant to finish (or stop it) first.");
    const r = this.resolve(model), last = this.live.get(pid)?.provider || this.lastProvider(pid);
    if (!sessionId || this.load(pid).rewindAt === null || !this.hasTranscript(sessionId, r.provider)) {
      if (last && last !== r.provider) fail("Pick a model from the same provider as this conversation to compact it.");
      fail("There is no conversation to compact yet.");
    }
    return this.ask(pid, { cwd, prompt: "/compact", model, effort, sessionId, compact: true });
  }
  // Start over: the conversation is deleted, both what the editor shows and Claude Code's transcript.
  async reset(pid, sessionId) {
    const s = this.live.get(pid), sids = new Set([sessionId, s?.sid]);
    this.close(pid);
    for (let k = 0; k < 50 && this.live.has(pid); k++) await new Promise((r) => setTimeout(r, 100)); // let it finish writing
    this.clear(pid);
    for (const sid of sids) this._deleteTranscript(sid);
  }
  _deleteTranscript(sid) {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(String(sid))) return;
    for (const home of [process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), this.endpointHome]) {
      const dir = path.join(home, "projects");
      let subs = [];
      try { subs = fs.readdirSync(dir); } catch {}
      for (const d of subs) {
        if (!fs.existsSync(path.join(dir, d, `${sid}.jsonl`))) continue;
        fs.rmSync(path.join(dir, d, `${sid}.jsonl`), { force: true });
        fs.rmSync(path.join(dir, d, sid), { recursive: true, force: true }); // its subagents' transcripts
      }
    }
  }

  async _settings(s, model, effort) {
    if ((model || "default") !== s.model) { try { await s.q.setModel(model); s.model = model || "default"; } catch (e) { this.log(`setModel: ${e.message}`); } }
    if ((effort || "default") !== s.effort) { try { await s.q.applyFlagSettings({ effortLevel: !effort || effort === "default" ? null : effort }); s.effort = effort || "default"; } catch (e) { this.log(`effort: ${e.message}`); } }
  }

  // ---- queued messages ----
  queueOf(s) { return (s?.queue || []).map((q) => ({ qid: q.qid, text: q.shown, files: q.att?.names.length || 0, at: q.at })); }
  sendQueuedNow(pid, qid) {
    const s = this.live.get(pid), i = s?.queue.findIndex((q) => q.qid === qid) ?? -1;
    if (i < 0) throw Object.assign(new Error("That message was already sent."), { status: 409 });
    const [q] = s.queue.splice(i, 1);
    this.pulse(s, { kind: "queue", items: this.queueOf(s) });
    this._send(s, q.prompt, q.att);
  }
  dropQueued(pid, qid) {
    const s = this.live.get(pid);
    if (!s?.queue.some((q) => q.qid === qid)) throw Object.assign(new Error("That message was already sent."), { status: 409 });
    s.queue = s.queue.filter((q) => q.qid !== qid);
    this.pulse(s, { kind: "queue", items: this.queueOf(s) });
  }
  // The turn ended: start the next queued message (after the server has looked at the finished turn).
  _drain(s) {
    setTimeout(async () => {
      if (this.live.get(s.pid) !== s || s.status !== "idle" || s.pending.size || !s.queue.length) return;
      const q = s.queue.shift();
      this.pulse(s, { kind: "queue", items: this.queueOf(s) });
      try { this.beforeQueued?.(s.pid, q.shown); } catch {}
      await this._settings(s, q.model, q.effort);
      this._send(s, q.prompt, q.att);
    }, 800);
  }

  // ---- background tasks (shells and subagents the assistant started) ----
  _task(s, m) {
    const t = (id) => { let x = s.tasks.get(id); if (!x) { x = { id, started: Date.now(), status: "running" }; s.tasks.set(id, x); } return x; };
    if (m.subtype === "background_tasks_changed") {
      for (const b of m.tasks || []) Object.assign(t(b.task_id), { description: b.description, type: b.task_type, agent: b.subagent_type, background: true });
    } else if (m.task_id) {
      const x = t(m.task_id);
      if (m.description) x.description = String(m.description).slice(0, 200);
      if (m.subagent_type) x.agent = m.subagent_type;
      if (m.task_type) x.type = m.task_type;
      if (m.is_backgrounded != null) x.background = m.is_backgrounded;
      if (m.last_tool_name) x.lastTool = m.last_tool_name;
      if (m.subtype === "task_notification") Object.assign(x, { status: m.status, summary: String(m.summary || "").slice(0, 500), outputFile: m.output_file, ended: Date.now() });
      if (m.subtype === "task_updated" && m.patch) {
        if (m.patch.status) x.status = m.patch.status;
        if (m.patch.is_backgrounded != null) x.background = m.patch.is_backgrounded;
        if (m.patch.description) x.description = String(m.patch.description).slice(0, 200);
        if (m.patch.end_time) x.ended = m.patch.end_time;
      }
    }
    if (s.tasks.size > 50) s.tasks.delete(s.tasks.keys().next().value);
    this.pulse(s, { kind: "tasks", tasks: this.tasksOf(s) });
  }
  tasksOf(s) { return [...(s?.tasks?.values() || [])].map(({ outputFile, ...t }) => ({ ...t, hasOutput: !!outputFile })).sort((a, b) => b.started - a.started); }
  async stopTask(pid, taskId) {
    const s = this.live.get(pid);
    if (!s?.tasks.has(taskId)) throw Object.assign(new Error("That task is not running."), { status: 409 });
    await s.q.stopTask(String(taskId));
  }
  // What a finished task printed: the tail of the output file Claude Code wrote for it.
  taskOutput(pid, taskId) {
    const f = this.live.get(pid)?.tasks.get(taskId)?.outputFile;
    if (!f) return "";
    try {
      const real = fs.realpathSync(f), home = fs.realpathSync(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"));
      if (!(real.startsWith(os.tmpdir() + path.sep) || real.startsWith("/tmp/") || real.startsWith(home + path.sep))) return "";
      const st = fs.statSync(real), n = Math.min(st.size, 64 << 10), fd = fs.openSync(real, "r");
      try { const buf = Buffer.alloc(n); fs.readSync(fd, buf, 0, n, st.size - n); return buf.toString("utf8"); } finally { fs.closeSync(fd); }
    } catch { return ""; }
  }

  // How full the conversation's context window is (only while the assistant runs).
  async context(pid) {
    const s = this.live.get(pid);
    if (!s?.q || s.provider !== "claude") return null;
    try {
      const c = await Promise.race([s.q.getContextUsage(), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 15_000))]);
      return { pct: Math.round(c.percentage), used: c.totalTokens, max: c.maxTokens };
    } catch (e) { this.log(`context: ${e.message}`); return null; }
  }

  // Edit a message: the conversation goes back to just before it (the next request continues from
  // there). Files keep their changes: the review and the version history undo those.
  async rewind(pid, uuid, sessionId) {
    const st = this.load(pid);
    const i = st.events.findIndex((e) => e.kind === "user" && e.uuid === uuid);
    if (i < 0) throw Object.assign(new Error("That message can't be edited."), { status: 409 });
    if (st.events.slice(i).some((e) => e.kind === "compacted")) throw Object.assign(new Error("The conversation was compacted after that message, so it can't go back to it."), { status: 409 });
    const parent = this._parentOf(sessionId || this.live.get(pid)?.sid, uuid);
    if (parent === undefined) throw Object.assign(new Error("That message can't be edited."), { status: 409 });
    this.close(pid);
    for (let k = 0; k < 30 && this.live.has(pid); k++) await new Promise((r) => setTimeout(r, 100));
    st.events.splice(i);
    st.rewindAt = parent; // null: the first message, so the next request starts a new conversation
    this.persist(pid);
    this.send_(pid, { kind: "reload" });
    return { fresh: parent === null };
  }
  // The transcript entry just before a message (null when it is the first one).
  _parentOf(sid, uuid) {
    if (!/^[0-9a-f-]{36}$/.test(String(sid))) return undefined;
    for (const home of [process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), this.endpointHome]) {
      const dir = path.join(home, "projects");
      let f = null;
      try { for (const d of fs.readdirSync(dir)) { const c = path.join(dir, d, `${sid}.jsonl`); if (fs.existsSync(c)) { f = c; break; } } } catch {}
      if (!f) continue;
      for (const line of fs.readFileSync(f, "utf8").split("\n")) {
        if (!line.includes(uuid)) continue;
        try { const e = JSON.parse(line); if (e.uuid === uuid) return e.parentUuid || null; } catch {}
      }
    }
    return undefined;
  }
  hasTranscript(sid, provider) {
    if (!/^[0-9a-f-]{36}$/.test(String(sid))) return false;
    const dir = path.join(provider === "claude" ? process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude") : this.endpointHome, "projects");
    try { return fs.readdirSync(dir).some((d) => fs.existsSync(path.join(dir, d, `${sid}.jsonl`))); } catch { return false; }
  }
  // Remember which provider a project's conversation used, across restarts.
  lastProvider(pid) { return this.load(pid).events.findLast?.((e) => e.kind === "init")?.provider; }
  // An event for a project whether or not its agent is running.
  emit_(pid, evt) {
    const s = this.live.get(pid);
    if (s) return this.emit(s, evt);
    const st = this.load(pid);
    evt.t = Date.now(); evt.seq = ++st.seq; st.events.push(evt); this.persist(pid);
    this.send_(pid, evt);
  }

  _start(pid, { cwd, resume, resumeAt, provider, endpoint, model, effort, systemAppend }) {
    if (!cwd || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw Object.assign(new Error("Project folder not found"), { status: 400 });
    const s = {
      pid, sid: resume || null, cwd, provider, model: model || "default", effort: effort || "default", status: "starting",
      input: new InputQueue(), pending: new Map(), queue: [], tasks: new Map(), suggestion: null,
      turn: null, draft: "", lastActivity: Date.now(), abort: new AbortController(),
    };
    const options = this.baseOptions({
      cwd, resume, model, abortController: s.abort,
      // Auto mode: a Claude classifier approves safe actions and blocks risky ones, so few prompts reach you.
      // It needs a Claude model, so other model servers keep accept-edits (commands ask first).
      permissionMode: provider === "claude" ? "auto" : "acceptEdits",
      // Project settings (CLAUDE.md, .claude/settings.json) apply; personal ones only with Claude.
      settingSources: provider === "claude" ? ["user", "project", "local"] : ["project", "local"],
      systemPrompt: { type: "preset", preset: "claude_code", ...(systemAppend ? { append: systemAppend } : {}) },
      canUseTool: (toolName, input, opts) => this._ask(s, toolName, input, opts),
      includePartialMessages: true,
      stderr: (d) => this.log(`[agent ${pid}] ${d.trimEnd()}`),
    });
    if (effort && effort !== "default") options.effort = effort;
    if (resumeAt) options.resumeSessionAt = resumeAt;
    if (endpoint) options.env = this.endpointEnv(endpoint, model);
    // Compact the conversation well before a 1M window fills (your own Claude Code window may be
    // larger): a long chat stays fast and cheap. "autoCompactWindow" in config.json changes it.
    else {
      options.env = { ...process.env, CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(this.cfg.autoCompactWindow || 400_000) };
      options.extraArgs = { "thinking-display": "summarized" }; // readable summaries of its thinking (the default leaves them empty)
      options.promptSuggestions = true; // a suggested next request after each turn
    }
    options.env.CLAUDE_CODE_ENABLE_TODO_TOOLS = "1"; // the to-do tools, off by default under the SDK
    this.live.set(pid, s);
    s.q = query({ prompt: s.input, options });
    s.ready = new Promise((resolve, reject) => { s._ready = resolve; s._fail = reject; });
    s.ready.catch(() => {});
    this._pump(s);
    return s;
  }

  async _pump(s) {
    try {
      for await (const m of s.q) {
        if (m.type === "system" && m.subtype === "init") {
          s.sid = m.session_id;
          this.emit(s, { kind: "init", provider: s.provider, model: m.model, sessionId: s.sid });
          s._ready(s.sid);
          continue;
        }
        if (m.type === "stream_event") { this._stream(s, m); continue; }
        if (m.type === "system" && m.subtype === "status") {
          if (m.status === "compacting") { if (s.turn) { s.turn.phase = "tool"; s.turn.act = { kind: "compact", text: "Compacting the conversation" }; this.pulse(s, this.activityOf(s)); } }
          else if (m.compact_result === "failed") this.emit(s, { kind: "error", text: `Couldn't compact the conversation${m.compact_error ? `: ${clip(m.compact_error, 300)}` : "."}` });
          continue;
        }
        if (m.type === "system" && m.subtype === "compact_boundary") {
          const c = m.compact_metadata || {};
          this.emit(s, { kind: "compacted", auto: c.trigger === "auto" || undefined, pre: c.pre_tokens, post: c.post_tokens });
          continue;
        }
        if (m.type === "prompt_suggestion") { s.suggestion = String(m.suggestion || "").slice(0, 500) || null; this.pulse(s, { kind: "suggestion", text: s.suggestion }); continue; }
        if (m.type === "system" && (/^task_/.test(m.subtype || "") || m.subtype === "background_tasks_changed")) { this._task(s, m); continue; }
        if (m.type === "assistant" && !m.parent_tool_use_id && s.turn) {
          const tu = (m.message?.content || []).filter((b) => b.type === "tool_use").pop();
          if (tu) { s.turn.phase = "tool"; s.turn.act = stepActivity(tu.name, tu.input || {}); this.pulse(s, this.activityOf(s)); }
        }
        if (m.type === "assistant" && m.error) this.emit(s, { kind: "error", text: `The model server said: ${m.error}` });
        for (const e of messageToEvents(m)) this.emit(s, e);
        if (m.type === "result") {
          s.turn = null; s.draft = "";
          this._usage = null;
          if (!s.input.items.length) { this.setStatus(s, "idle"); if (s.queue.length) this._drain(s); }
        }
      }
    } catch (err) {
      if (!s.abort.signal.aborted) {
        this.log(`agent ${s.pid} error: ${err.stack || err}`);
        this.emit(s, { kind: "error", text: String(err.message || err) });
      }
      s._fail?.(err);
    } finally {
      for (const p of s.pending.values()) p.resolve({ behavior: "deny", message: "Session closed." });
      s.pending.clear();
      s.input.close();
      s.turn = null; s.draft = "";
      // A process replaced by a newer one (provider switch) ends quietly: its "closed" would
      // otherwise look like the new turn ending.
      const current = this.live.get(s.pid) === s;
      if (current) this.live.delete(s.pid);
      if (current || !this.live.has(s.pid)) this.setStatus(s, "closed");
    }
  }

  _stream(s, m) {
    if (m.parent_tool_use_id || !s.turn) return;
    const ev = m.event || {}, a = s.turn;
    if (ev.type === "message_start") { a.phase = "thinking"; a.act = null; }
    else if (ev.type === "content_block_start") {
      const b = ev.content_block || {};
      if (b.type === "text") { a.phase = "writing"; s.draft = ""; this.pulse(s, { kind: "draft", reset: true }); }
      else if (b.type === "tool_use") { a.phase = "tool"; a.act = { ...stepActivity(b.name, {}), pending: true }; }
      else if (b.type === "thinking" || b.type === "redacted_thinking") a.phase = "thinking";
    } else if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) {
      s.draft += ev.delta.text;
      this.pulse(s, { kind: "draft", text: ev.delta.text });
    }
    const now = Date.now();
    if (now - (s._actAt || 0) > 700) { s._actAt = now; this.pulse(s, this.activityOf(s)); }
  }

  // att: { blocks (pictures for the model), names (attached file names), note (where they are saved) }
  _send(s, text, att, compact) {
    const midTurn = s.status === "running" && s.turn;
    if (!s.turn) s.turn = compact ? { start: Date.now(), phase: "tool", act: { kind: "compact", text: "Compacting the conversation" } } : { start: Date.now(), phase: "thinking" };
    if (s.suggestion) { s.suggestion = null; this.pulse(s, { kind: "suggestion", text: null }); }
    const full = [String(text), att?.note].filter(Boolean).join("\n\n");
    const content = att?.blocks?.length ? [...att.blocks, { type: "text", text: full }] : full;
    const uuid = crypto.randomUUID(); // kept on the event, so the message can be edited later
    s.input.push({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: s.sid || "", uuid });
    // Sent into a running turn: move a running command or subagent to the background so the
    // assistant reads it now rather than after that finishes.
    if (midTurn) s.q.backgroundTasks?.().catch((e) => this.log(`background tasks: ${e.message}`));
    if (!compact) this.emit(s, { kind: "user", text: String(text), uuid, files: att?.names?.length ? att.names : undefined });
    if (s.status !== "running") this.setStatus(s, "running");
  }
  // Files attached to a request: saved in the project's build folder (outside the project), and
  // pictures also shown to the model directly. list: [{ name, type, data (base64) }]
  attachments(list, dir) {
    if (!Array.isArray(list) || !list.length) return undefined;
    if (list.length > 10) throw Object.assign(new Error("At most 10 files per message"), { status: 400 });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const blocks = [], names = [], saved = [];
    for (const a of list) {
      const name = String(a?.name || "file").replace(/[^\w.+-]+/g, "_").slice(-100) || "file";
      const buf = Buffer.from(String(a?.data || ""), "base64");
      if (!buf.length) continue;
      const f = path.join(dir, `${Date.now().toString(36)}-${name}`);
      fs.writeFileSync(f, buf, { mode: 0o600 });
      names.push(name); saved.push(f);
      if (IMAGE_TYPES.includes(a.type) && buf.length <= MAX_IMAGE) blocks.push({ type: "image", source: { type: "base64", media_type: a.type, data: buf.toString("base64") } });
    }
    if (!names.length) return undefined;
    return { blocks, names, note: `Files attached to this request (saved on this computer; read them if you need to):\n${saved.map((f) => `- ${f}`).join("\n")}` };
  }

  // A permission request or a question from the agent: shown in the editor until answered.
  _ask(s, toolName, input, opts) {
    const id = crypto.randomBytes(9).toString("base64url");
    return new Promise((resolve) => {
      const isQuestion = toolName === "AskUserQuestion";
      const pub = {
        pid: id, toolName, isQuestion,
        title: opts.title || (isQuestion ? "The assistant has a question" : `The assistant wants to use ${toolName}`),
        reason: opts.decisionReason || opts.description || "",
        summary: isQuestion ? "" : toolSummary(toolName, input),
        questions: isQuestion ? (input.questions || []).slice(0, 4).map((q) => ({ question: String(q.question || ""), header: q.header, multiSelect: !!q.multiSelect, options: (q.options || []).slice(0, 6).map((o) => ({ label: String(o.label || ""), description: String(o.description || "") })) })) : undefined,
        canAlways: !opts.suppressAlwaysAllowRule && (opts.suggestions || []).length > 0,
      };
      s.pending.set(id, { public: pub, input, suggestions: opts.suggestions || [], resolve });
      opts.signal?.addEventListener("abort", () => { if (s.pending.delete(id)) this.setStatus(s, s.status); resolve({ behavior: "deny", message: "Cancelled." }); });
      this.emit(s, { kind: "pending", ...pub });
      this.setStatus(s, "running");
    });
  }
  answer(pid, id, body = {}) {
    const s = this.live.get(pid), p = s?.pending.get(id);
    if (!p) throw Object.assign(new Error("That request is no longer pending."), { status: 409 });
    s.pending.delete(id);
    let result;
    if (p.public.isQuestion) {
      const answers = {};
      for (const [k, v] of Object.entries(body.answers || {})) if (typeof v === "string") answers[String(k).slice(0, 500)] = v.slice(0, 2000);
      result = body.decision === "deny" ? { behavior: "deny", message: "The user declined to answer." } : { behavior: "allow", updatedInput: { questions: p.input.questions, answers } };
    } else if (body.decision === "allow") {
      result = { behavior: "allow", updatedInput: p.input };
      if (body.always) result.updatedPermissions = p.suggestions;
    } else result = { behavior: "deny", message: "The user denied this action." };
    this.emit(s, { kind: "answered", pid: id, decision: body.decision === "deny" ? "deny" : "allow" });
    p.resolve(result);
    this.setStatus(s, "running");
  }
  async interrupt(pid) {
    const s = this.live.get(pid);
    if (!s) return false;
    try { await s.q.interrupt(); } catch (e) { this.log(`interrupt: ${e.message}`); }
    this.emit(s, { kind: "note", text: "Stopped." });
    return true;
  }
  close(pid) {
    const s = this.live.get(pid);
    if (!s) return;
    s.input.close();
    try { s.q.close(); } catch {}
    s.abort.abort();
  }
  closeAll() { for (const pid of [...this.live.keys()]) this.close(pid); this.bridge.stop(); }
  busy(pid) { const s = this.live.get(pid); return !!s && (s.status === "running" || s.status === "starting"); }
  reapIdle() {
    for (const [pid, s] of this.live) if (s.status === "idle" && !s.pending.size && Date.now() - s.lastActivity > IDLE_CLOSE_MS) { this.log(`closing idle agent ${pid}`); this.close(pid); }
  }
}
