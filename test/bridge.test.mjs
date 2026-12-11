// The OpenAI translator: Anthropic Messages requests in, Chat Completions out, and back.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { toOpenAI, fromOpenAI, streamTranslator, OpenAIBridge } from "../lib/openai-bridge.mjs";

test("request: system, text, tool calls and tool results map to OpenAI messages", () => {
  const out = toOpenAI({
    system: [{ type: "text", text: "Be brief." }],
    max_tokens: 100, stream: true,
    tools: [{ name: "Edit", description: "edit a file", input_schema: { type: "object", properties: { path: { type: "string" } } } }],
    tool_choice: { type: "any" },
    messages: [
      { role: "user", content: "Fix the typo" },
      { role: "assistant", content: [{ type: "text", text: "Looking." }, { type: "tool_use", id: "t1", name: "Edit", input: { path: "main.tex" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "done" }] }, { type: "text", text: "thanks" }] },
    ],
  }, "m1");
  assert.equal(out.model, "m1");
  assert.deepEqual(out.messages[0], { role: "system", content: "Be brief." });
  assert.deepEqual(out.messages[1], { role: "user", content: "Fix the typo" });
  assert.equal(out.messages[2].tool_calls[0].function.name, "Edit");
  assert.deepEqual(JSON.parse(out.messages[2].tool_calls[0].function.arguments), { path: "main.tex" });
  assert.deepEqual(out.messages[3], { role: "tool", tool_call_id: "t1", content: "done" });
  assert.deepEqual(out.messages[4], { role: "user", content: "thanks" });
  assert.equal(out.tools[0].function.parameters.type, "object");
  assert.equal(out.tool_choice, "required");
  assert.deepEqual(out.stream_options, { include_usage: true });
});

test("response: content and tool calls map back to Anthropic blocks", () => {
  const r = fromOpenAI({ choices: [{ finish_reason: "tool_calls", message: { content: "ok", tool_calls: [{ id: "c1", function: { name: "Read", arguments: "{\"file_path\":\"a.tex\"}" } }] } }], usage: { prompt_tokens: 5, completion_tokens: 7 } }, "m1");
  assert.equal(r.stop_reason, "tool_use");
  assert.deepEqual(r.content[0], { type: "text", text: "ok" });
  assert.deepEqual(r.content[1], { type: "tool_use", id: "c1", name: "Read", input: { file_path: "a.tex" } });
  assert.deepEqual(r.usage, { input_tokens: 5, output_tokens: 7 });
});

test("stream: text then a tool call become proper content blocks", () => {
  const tr = streamTranslator("m1");
  const evs = [
    ...tr.chunk({ choices: [{ delta: { content: "Hi" } }] }),
    ...tr.chunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "Edit", arguments: "{\"a\":" } }] } }] }),
    ...tr.chunk({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "1}" } }] }, finish_reason: "tool_calls" }] }),
    ...tr.end(),
  ].map((e) => e.type + (e.data.delta?.type ? ":" + e.data.delta.type : "") + (e.data.content_block ? ":" + e.data.content_block.type : ""));
  assert.deepEqual(evs, ["message_start", "content_block_start:text", "content_block_delta:text_delta", "content_block_stop", "content_block_start:tool_use",
    "content_block_delta:input_json_delta", "content_block_delta:input_json_delta", "content_block_stop", "message_delta", "message_stop"]);
});

test("bridge: refuses requests without its token and forwards with the endpoint's key", async (t) => {
  let seen;
  const upstream = http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      seen = { auth: req.headers.authorization, path: req.url, body: JSON.parse(b) };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "pong" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const ep = { id: "local", api: "openai", baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, apiKey: "upstream-key", models: ["m1"] };
  const bridge = await new OpenAIBridge({ log: () => {}, endpoints: () => [ep] }).start();
  t.after(() => { bridge.stop(); upstream.close(); });
  const url = `${bridge.url("local")}/v1/messages`, body = JSON.stringify({ model: "m1", max_tokens: 10, messages: [{ role: "user", content: "ping" }] });
  assert.equal((await fetch(url, { method: "POST", body, headers: { "x-api-key": "wrong" } })).status, 401);
  const r = await fetch(url, { method: "POST", body, headers: { "x-api-key": bridge.token, "content-type": "application/json" } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).content[0].text, "pong");
  assert.equal(seen.auth, "Bearer upstream-key");
  assert.equal(seen.path, "/v1/chat/completions");
  assert.equal(seen.body.messages[0].content, "ping");
});
