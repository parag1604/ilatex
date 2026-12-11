// Model resolution and the environment given to Claude Code for other model servers.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Agent } from "../lib/agent.mjs";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "ilx-agent-"));
const cfg = { endpoints: [
  { id: "box", name: "My server", baseUrl: "http://127.0.0.1:30000", models: ["qwen"], efforts: ["low", "medium"], effort: "medium" },
  { id: "oa", api: "openai", baseUrl: "http://127.0.0.1:8000/v1", apiKey: "k", models: ["llama"] },
  { id: "bad id!", baseUrl: "http://x", models: ["m"] },
] };
const agent = new Agent({ cfg, home, log: () => {} });
test.after(() => { agent.closeAll(); fs.rmSync(home, { recursive: true, force: true }); });

test("resolve: Claude names, endpoint models, and unknown ones", () => {
  assert.deepEqual(agent.resolve("sonnet"), { provider: "claude", model: "sonnet" });
  assert.equal(agent.resolve("default").model, undefined);
  assert.equal(agent.resolve("box/qwen").endpoint.id, "box");
  assert.throws(() => agent.resolve("box/other"), /Unknown model/);
  assert.throws(() => agent.resolve("nope/qwen"), /Unknown model/);
  assert.equal(agent.endpoints().length, 2); // the malformed one is ignored
});

test("endpoint runs never see the Claude login or inherited Anthropic settings", () => {
  process.env.ANTHROPIC_API_KEY = "sk-ant-should-not-leak";
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "oauth-should-not-leak";
  const env = agent.endpointEnv(agent.resolve("box/qwen").endpoint, "qwen");
  assert.equal(env.ANTHROPIC_BASE_URL, "http://127.0.0.1:30000");
  assert.equal(env.ANTHROPIC_API_KEY, "none");
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(env.CLAUDE_CONFIG_DIR, path.join(home, "endpoint-claude"));
  assert.equal(env.ANTHROPIC_MODEL, "qwen");
  delete process.env.ANTHROPIC_API_KEY; delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
});

test("OpenAI-compatible endpoints go through the local translator with its own token", () => {
  const env = agent.endpointEnv(agent.resolve("oa/llama").endpoint, "llama");
  assert.match(env.ANTHROPIC_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+\/ep\/oa$/);
  assert.equal(env.ANTHROPIC_API_KEY, agent.bridge.token);
  assert.notEqual(env.ANTHROPIC_API_KEY, "k");
});

test("models list endpoint models with their effort levels", async () => {
  const a = new Agent({ cfg: { ...cfg, claude: false }, home, log: () => {} });
  const ms = await a.models();
  assert.deepEqual(ms.map((m) => m.value), ["box/qwen", "oa/llama"]);
  assert.deepEqual(ms[0].supportedEffortLevels, ["low", "medium"]);
  assert.equal(ms[1].supportsEffort, false);
});
