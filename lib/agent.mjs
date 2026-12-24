// The assistant: one Claude Code agent per project, run through the Claude Agent SDK, working in
// the project's folder. It can use Claude (your Claude Code login) or other model servers listed under
// "endpoints" in the config: ones that speak the Anthropic Messages API (SGLang, vLLM, Ollama, LiteLLM)
// directly, and OpenAI-compatible ones (api: "openai") through a small local translator.
//
// The browser gets a stream of small events: user, text, tool, tool_result, draft (streamed text),
// activity (what the agent is doing), status, pending (a permission request or a question),
// answered, error and note.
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
    case "TodoWrite": return "updated tasks";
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
    case "TodoWrite": return { kind: "plan", text: "Updating the plan" };
    case "AskUserQuestion": return { kind: "wait", text: "Asking you" };
    default: return { kind: "tool", text: name ? `Using ${String(name).replace(/^mcp__.+?__/, "").replace(/_/g, " ")}` : "Running a tool" };
  }
}

// One SDK message → zero or more UI events (only what the editor's chat shows).
export function messageToEvents(m) {
  const out = [];
  if (m.parent_tool_use_id) return out; // subagent chatter
  const content = Array.isArray(m.message?.content) ? m.message.content : [];
  if (m.type === "assistant") {
    for (const b of content) {
      if (b.type === "text" && b.text?.trim()) out.push({ kind: "text", text: b.text });
      else if (b.type === "tool_use") {
        const inp = b.input || {};
        out.push({ kind: "tool", id: b.id, name: b.name, label: toolLabel(b.name, inp), summary: toolSummary(b.name, inp), act: stepActivity(b.name, inp) });
      }
    }
  } else if (m.type === "user") {
    for (const b of content) {
      if (b.type !== "tool_result") continue;
      const txt = Array.isArray(b.content) ? b.content.map((x) => x.text || "").join("\n") : b.content;
      out.push({ kind: "tool_result", id: b.tool_use_id, error: !!b.is_error, text: clip(txt || "", 800) });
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
    const st = { events: Array.isArray(d.events) ? d.events : [], seq: d.seq || 0 };
    this.stored.set(pid, st);
    return st;
  }
  persist(pid) {
    const st = this.stored.get(pid);
    if (!st || st._t) return;
    st._t = setTimeout(() => {
      st._t = null;
      const tmp = `${this.file(pid)}.${process.pid}.tmp`;
      try { fs.writeFileSync(tmp, JSON.stringify({ events: st.events, seq: st.seq }), { mode: 0o600 }); fs.renameSync(tmp, this.file(pid)); } catch (e) { this.log(`could not save chat ${pid}: ${e.message}`); }
    }, 500);
  }
  clear(pid) {
    this.close(pid);
    const st = this.load(pid);
    st.events = [];
    this.persist(pid);
    this.send_(pid, { kind: "reload" });
  }
  history(pid, limit = 60) {
    const s = this.live.get(pid), st = this.load(pid);
    const events = st.events.slice(-Math.max(10, Math.min(limit, MAX_EVENTS)));
    return { events, live: s ? { status: s.status, pending: [...s.pending.values()].map((p) => p.public) } : null };
  }
  // Watch a project's conversation: events after `after` first, then new ones as they come.
  subscribe(pid, fn, after = 0) {
    for (const e of this.load(pid).events) if (e.seq > after) fn(e);
    const s = this.live.get(pid);
    if (s) { fn({ kind: "status", status: s.status, pending: [...s.pending.values()].map((p) => p.public) }); fn(this.activityOf(s)); }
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
  async ask(pid, { cwd, prompt, model, effort, sessionId, systemAppend }) {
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
      if ((r.model || "default") !== s.model) { try { await s.q.setModel(r.model); s.model = r.model || "default"; } catch (e) { this.log(`setModel: ${e.message}`); } }
      if ((effort || "default") !== s.effort) { try { await s.q.applyFlagSettings({ effortLevel: !effort || effort === "default" ? null : effort }); s.effort = effort || "default"; } catch (e) { this.log(`effort: ${e.message}`); } }
      this._send(s, prompt);
      return s.sid;
    }
    // Endpoint runs keep their transcripts in their own config folder: resume only what is there.
    if (sessionId && !this.hasTranscript(sessionId, r.provider)) sessionId = null;
    if (r.endpoint?.api === "openai") await this.bridge.start();
    s = this._start(pid, { cwd, resume: sessionId || undefined, ...r, effort, systemAppend });
    this._send(s, prompt);
    await Promise.race([s.ready, new Promise((_, rej) => setTimeout(() => rej(new Error("The assistant did not start within 90 s")), 90_000))]);
    return s.sid;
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

  _start(pid, { cwd, resume, provider, endpoint, model, effort, systemAppend }) {
    if (!cwd || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw Object.assign(new Error("Project folder not found"), { status: 400 });
    const s = {
      pid, sid: resume || null, cwd, provider, model: model || "default", effort: effort || "default", status: "starting",
      input: new InputQueue(), pending: new Map(),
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
    if (endpoint) options.env = this.endpointEnv(endpoint, model);
    // Compact the conversation well before a 1M window fills (your own Claude Code window may be
    // larger): a long chat stays fast and cheap. "autoCompactWindow" in config.json changes it.
    else options.env = { ...process.env, CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(this.cfg.autoCompactWindow || 400_000) };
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
        if (m.type === "assistant" && !m.parent_tool_use_id && s.turn) {
          const tu = (m.message?.content || []).filter((b) => b.type === "tool_use").pop();
          if (tu) { s.turn.phase = "tool"; s.turn.act = stepActivity(tu.name, tu.input || {}); this.pulse(s, this.activityOf(s)); }
        }
        if (m.type === "assistant" && m.error) this.emit(s, { kind: "error", text: `The model server said: ${m.error}` });
        for (const e of messageToEvents(m)) this.emit(s, e);
        if (m.type === "result") {
          s.turn = null; s.draft = "";
          this._usage = null;
          if (!s.input.items.length) this.setStatus(s, "idle");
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

  _send(s, text) {
    if (!s.turn) s.turn = { start: Date.now(), phase: "thinking" };
    s.input.push({ type: "user", message: { role: "user", content: String(text) }, parent_tool_use_id: null, session_id: s.sid || "" });
    this.emit(s, { kind: "user", text: String(text) });
    if (s.status !== "running") this.setStatus(s, "running");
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
