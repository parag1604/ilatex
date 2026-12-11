// HTTPS is served over HTTP/2, so live streams from many tabs never block other requests
// (HTTP/1.1 browsers allow only 6 connections per site). HTTP/1.1 clients still work.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http2 from "node:http2";
import https from "node:https";
import { spawn, execFileSync } from "node:child_process";
import { hashPassword } from "../lib/auth.mjs";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "ilx-h2-"));
const port = 20000 + Math.floor(Math.random() * 20000);
execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-subj", "/CN=localhost",
  "-keyout", path.join(home, "key.pem"), "-out", path.join(home, "cert.pem"), "-days", "1"], { stdio: "ignore" });
fs.mkdirSync(path.join(home, "paper"));
fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ port, host: "127.0.0.1", claude: false,
  allowedCidrs: ["127.0.0.1/32"], tls: { key: "key.pem", cert: "cert.pem" }, password: hashPassword("correct horse battery") }));
const srv = spawn(process.execPath, ["server.mjs"], { cwd: path.dirname(path.dirname(new URL(import.meta.url).pathname)), env: { ...process.env, ILATEX_HOME: home }, stdio: "ignore" });
const origin = `https://127.0.0.1:${port}`;
let client;
test.after(() => { client?.close(); srv.kill(); fs.rmSync(home, { recursive: true, force: true }); });

// One HTTP/2 request; resolves with status, headers and body (or just the headers, for a stream).
function req(path, { method = "GET", headers = {}, body, stream = false } = {}) {
  return new Promise((resolve, reject) => {
    const r = client.request({ ":method": method, ":path": path, "x-ilx": "1", origin, ...headers });
    r.on("error", reject);
    let head, data = "";
    r.on("response", (h) => { head = h; if (stream) resolve({ status: h[":status"], headers: h, r }); });
    r.on("data", (c) => { data += c; });
    r.on("end", () => resolve({ status: head[":status"], headers: head, body: data }));
    r.end(body);
  });
}

test("HTTPS speaks HTTP/2, and many live streams don't block other requests", async () => {
  for (let i = 0; i < 50; i++) {
    try { client = http2.connect(origin, { rejectUnauthorized: false }); await new Promise((ok, no) => { client.once("connect", ok); client.once("error", no); }); break; }
    catch { client?.close(); client = null; await new Promise((r) => setTimeout(r, 100)); }
  }
  assert.ok(client, "server did not start");
  assert.equal(client.alpnProtocol, "h2");

  const login = await req("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "correct horse battery" }) });
  assert.equal(login.status, 200, "login must pass the same-origin check over HTTP/2");
  const cookie = String(login.headers["set-cookie"]).split(";")[0];
  const H = { cookie, "content-type": "application/json" };
  const { project } = JSON.parse((await req("/api/latex", { method: "POST", headers: H, body: JSON.stringify({ dir: path.join(home, "paper"), create: true, name: "Paper" }) })).body);
  assert.ok(project?.id);

  // As many streams as four tabs hold (events + assistant), more than HTTP/1.1 would allow.
  const streams = [];
  for (let i = 0; i < 4; i++) {
    streams.push(await req(`/api/latex/${project.id}/events`, { headers: H, stream: true }));
    streams.push(await req(`/api/latex/${project.id}/chatstream`, { headers: H, stream: true }));
  }
  for (const s of streams) { assert.equal(s.status, 200); assert.equal(s.headers.connection, undefined); }
  const t0 = Date.now();
  const list = await req("/api/latex", { headers: H });
  assert.equal(list.status, 200);
  assert.ok(Date.now() - t0 < 2000);
  for (const s of streams) s.r.close();

  // HTTP/1.1 over TLS still works.
  const status = await new Promise((resolve, reject) => https.get(origin + "/", { rejectUnauthorized: false }, (r) => { r.resume(); resolve(r.statusCode); }).on("error", reject));
  assert.equal(status, 200);
});
