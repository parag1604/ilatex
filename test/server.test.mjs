// The server: login, CSRF protection, and the project API, on a temporary data folder.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { hashPassword } from "../lib/auth.mjs";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "ilx-server-"));
const port = 20000 + Math.floor(Math.random() * 20000);
fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ port, host: "127.0.0.1", claude: false, password: hashPassword("correct horse battery") }));
const srv = spawn(process.execPath, ["server.mjs"], { cwd: path.dirname(path.dirname(new URL(import.meta.url).pathname)), env: { ...process.env, ILATEX_HOME: home }, stdio: "ignore" });
test.after(() => { srv.kill(); fs.rmSync(home, { recursive: true, force: true }); });
const U = `http://127.0.0.1:${port}`;
const H = { "x-ilx": "1", "Content-Type": "application/json" };

test("serves the page, guards the API, logs in", async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(U + "/"); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const page = await fetch(U + "/");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /default-src 'self'/);
  assert.equal((await fetch(U + "/api/latex")).status, 401);
  assert.equal((await fetch(U + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "x" }) })).status, 403); // no CSRF header
  assert.equal((await fetch(U + "/api/login", { method: "POST", headers: H, body: JSON.stringify({ password: "wrong" }) })).status, 401);
  const ok = await fetch(U + "/api/login", { method: "POST", headers: H, body: JSON.stringify({ password: "correct horse battery" }) });
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get("set-cookie").split(";")[0];
  const info = await (await fetch(U + "/api/latex", { headers: { ...H, cookie } })).json();
  assert.deepEqual(info.projects, []);
  assert.equal((await fetch(U + "/api/latex", { method: "POST", headers: { cookie, "Content-Type": "application/json" }, body: "{}" })).status, 403); // CSRF
  const app = await (await fetch(U + "/api/app", { headers: { ...H, cookie } })).json();
  assert.equal(app.claude, false);
});
