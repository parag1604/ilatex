// A small translator that lets the agent (which speaks the Anthropic Messages API) use a server that
// only speaks the OpenAI Chat Completions API (llama.cpp, LM Studio, older vLLM, hosted APIs, ...).
// It listens on 127.0.0.1 only, on a random port, and accepts only a random token made at start.
//
//   POST /ep/<endpoint id>/v1/messages               → POST <baseUrl>/chat/completions
//   POST /ep/<endpoint id>/v1/messages/count_tokens  → a rough estimate
import http from "node:http";
import crypto from "node:crypto";

const STOP = { stop: "end_turn", length: "max_tokens", tool_calls: "tool_use", function_call: "tool_use", content_filter: "end_turn" };
const textOf = (c) => typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b.type === "text" ? b.text : "").join("") : "";

// ---------- Anthropic request → OpenAI request ----------
export function toOpenAI(body, model) {
  const messages = [];
  const sys = textOf(body.system);
  if (sys) messages.push({ role: "system", content: sys });
  for (const m of body.messages || []) {
    const blocks = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content || [];
    if (m.role === "assistant") {
      const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
      const calls = blocks.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
      messages.push({ role: "assistant", content: text || (calls.length ? null : ""), ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // user: tool results become "tool" messages (they must directly follow the assistant's calls)
    const parts = [];
    for (const b of blocks) {
      if (b.type === "tool_result") {
        const t = typeof b.content === "string" ? b.content : textOf(b.content);
        messages.push({ role: "tool", tool_call_id: b.tool_use_id, content: (b.is_error ? "Error: " : "") + (t || "(no output)") });
      } else if (b.type === "text" && b.text) parts.push({ type: "text", text: b.text });
      else if (b.type === "image" && b.source?.type === "base64") parts.push({ type: "image_url", image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } });
    }
    if (parts.length) messages.push({ role: "user", content: parts.every((p) => p.type === "text") ? parts.map((p) => p.text).join("\n\n") : parts });
  }
  const out = { model, messages, stream: !!body.stream };
  if (body.max_tokens) out.max_tokens = body.max_tokens;
  if (body.temperature != null) out.temperature = body.temperature;
  if (body.top_p != null) out.top_p = body.top_p;
  if (body.stop_sequences?.length) out.stop = body.stop_sequences.slice(0, 4);
  if (body.stream) out.stream_options = { include_usage: true };
  const tools = (body.tools || []).filter((t) => t.name && t.input_schema);
  if (tools.length) {
    out.tools = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description || "", parameters: t.input_schema } }));
    const tc = body.tool_choice;
    if (tc?.type === "any") out.tool_choice = "required";
    else if (tc?.type === "tool") out.tool_choice = { type: "function", function: { name: tc.name } };
    else if (tc?.type === "none") out.tool_choice = "none";
    else out.tool_choice = "auto";
  }
  return out;
}

const parseArgs = (s) => { try { const v = JSON.parse(s || "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; } };
const msgId = () => "msg_" + crypto.randomBytes(12).toString("hex");

// ---------- OpenAI response → Anthropic response ----------
export function fromOpenAI(r, model) {
  const ch = r.choices?.[0] || {}, m = ch.message || {};
  const content = [];
  if (m.content) content.push({ type: "text", text: String(m.content) });
  for (const c of m.tool_calls || []) content.push({ type: "tool_use", id: c.id || "toolu_" + crypto.randomBytes(8).toString("hex"), name: c.function?.name, input: parseArgs(c.function?.arguments) });
  return {
    id: msgId(), type: "message", role: "assistant", model, content,
    stop_reason: (m.tool_calls?.length ? "tool_use" : STOP[ch.finish_reason]) || "end_turn", stop_sequence: null,
    usage: { input_tokens: r.usage?.prompt_tokens || 0, output_tokens: r.usage?.completion_tokens || 0 },
  };
}

// ---------- OpenAI stream → Anthropic stream ----------
// Feed it each parsed OpenAI chunk; it returns Anthropic SSE events to send.
export function streamTranslator(model) {
  let started = false, block = null, idx = -1, stop = null, usage = { input_tokens: 0, output_tokens: 0 };
  const tools = new Map(); // OpenAI tool index -> our block index
  const ev = (type, data) => ({ type, data: { type, ...data } });
  const open = (cb) => { const out = []; if (block) out.push(ev("content_block_stop", { index: idx })); idx++; block = cb.type; out.push(ev("content_block_start", { index: idx, content_block: cb })); return out; };
  const start = () => started ? [] : (started = true, [ev("message_start", { message: { id: msgId(), type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } })]);
  return {
    chunk(c) {
      const out = start();
      if (c.usage) usage = { input_tokens: c.usage.prompt_tokens || 0, output_tokens: c.usage.completion_tokens || 0 };
      const ch = c.choices?.[0];
      if (!ch) return out;
      const d = ch.delta || {};
      if (d.content) {
        if (block !== "text") out.push(...open({ type: "text", text: "" }));
        out.push(ev("content_block_delta", { index: idx, delta: { type: "text_delta", text: d.content } }));
      }
      for (const t of d.tool_calls || []) {
        const k = t.index ?? 0;
        if (!tools.has(k)) {
          out.push(...open({ type: "tool_use", id: t.id || "toolu_" + crypto.randomBytes(8).toString("hex"), name: t.function?.name || "", input: {} }));
          tools.set(k, idx);
        }
        if (t.function?.arguments && tools.get(k) === idx) out.push(ev("content_block_delta", { index: idx, delta: { type: "input_json_delta", partial_json: t.function.arguments } }));
      }
      if (ch.finish_reason) stop = STOP[ch.finish_reason] || "end_turn";
      return out;
    },
    end() {
      const out = start();
      if (block) out.push(ev("content_block_stop", { index: idx }));
      block = null;
      out.push(ev("message_delta", { delta: { stop_reason: tools.size ? "tool_use" : stop || "end_turn", stop_sequence: null }, usage: { output_tokens: usage.output_tokens, input_tokens: usage.input_tokens } }));
      out.push(ev("message_stop", {}));
      return out;
    },
  };
}

export class OpenAIBridge {
  constructor({ log, endpoints }) {
    this.log = log;
    this.endpoints = endpoints; // () => list
    this.token = crypto.randomBytes(24).toString("hex");
    this.port = 0;
  }
  start() {
    if (this.ready) return this.ready;
    this.server = http.createServer((req, res) => this.handle(req, res).catch((e) => {
      this.log(`bridge: ${e.message}`);
      if (!res.headersSent) { res.writeHead(502, { "Content-Type": "application/json" }); res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: e.message } })); } else res.end();
    }));
    this.ready = new Promise((resolve) => this.server.listen(0, "127.0.0.1", () => { this.port = this.server.address().port; resolve(this); }));
    return this.ready;
  }
  url(id) { return `http://127.0.0.1:${this.port}/ep/${id}`; }
  stop() { this.server?.close(); }

  async handle(req, res) {
    const key = String(req.headers["x-api-key"] || String(req.headers.authorization || "").replace(/^Bearer\s+/i, ""));
    const a = Buffer.from(key), b = Buffer.from(this.token);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) { res.writeHead(401); return res.end(); }
    const m = new URL(req.url, "http://x").pathname.match(/^\/ep\/([\w-]+)\/v1\/messages(\/count_tokens)?$/);
    const ep = m && this.endpoints().find((e) => e.id === m[1] && e.api === "openai");
    if (!ep || req.method !== "POST") { res.writeHead(404); return res.end(); }
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (m[2]) { // rough count: ~4 characters per token
      const n = JSON.stringify([body.system, body.messages, body.tools]).length;
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ input_tokens: Math.ceil(n / 4) }));
    }
    const model = (ep.models || []).includes(body.model) ? body.model : ep.models?.[0];
    const upstream = await fetch(`${ep.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(ep.apiKey ? { Authorization: `Bearer ${ep.apiKey}` } : {}) },
      body: JSON.stringify(toOpenAI(body, model)),
      signal: AbortSignal.timeout(30 * 60_000),
    });
    if (!upstream.ok) {
      const t = (await upstream.text()).slice(0, 2000);
      res.writeHead(upstream.status >= 500 ? 502 : upstream.status, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ type: "error", error: { type: upstream.status === 429 ? "rate_limit_error" : "api_error", message: `${ep.name || ep.id}: ${t || upstream.statusText}` } }));
    }
    if (!body.stream) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(fromOpenAI(await upstream.json(), model)));
    }
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    const tr = streamTranslator(model);
    const write = (evs) => { for (const e of evs) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e.data)}\n\n`); };
    const dec = new TextDecoder();
    let buf = "";
    for await (const piece of upstream.body) {
      buf += dec.decode(piece, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        try { write(tr.chunk(JSON.parse(data))); } catch {}
      }
    }
    write(tr.end());
    res.end();
  }
}
