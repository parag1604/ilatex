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

test("downloads a project file under its own name, and nothing outside the project", async () => {
  const dir = path.join(home, "proj"), name = "données \"1\".bin", data = Buffer.from([0, 1, 2, 255]);
  fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, "main.tex"), "\\documentclass{article}\\begin{document}x\\end{document}");
  fs.writeFileSync(path.join(dir, name), data); fs.writeFileSync(path.join(dir, "empty.txt"), "");
  const login = await fetch(U + "/api/login", { method: "POST", headers: H, body: JSON.stringify({ password: "correct horse battery" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const { project } = await (await fetch(U + "/api/latex", { method: "POST", headers: { ...H, cookie }, body: JSON.stringify({ dir }) })).json();
  const get = (p, extra = "&download=1", headers = { cookie }) => fetch(`${U}/api/latex/${project.id}/raw?path=${encodeURIComponent(p)}${extra}`, { headers });
  const r = await get(name);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-disposition"), `attachment; filename="donn_es _1_.bin"; filename*=UTF-8''donn%C3%A9es%20%221%22.bin`);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), data);
  assert.equal((await get(name, "")).headers.get("content-disposition"), null);
  assert.equal((await (await get("empty.txt")).arrayBuffer()).byteLength, 0);
  assert.equal((await get("../config.json")).status, 404);
  assert.equal((await get(name, "&download=1", {})).status, 401);
});
