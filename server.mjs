// iLaTeX — a self-hosted LaTeX editor with an AI assistant. Files stay on this computer, TeX runs
// here (latexmk, no shell escape), and the assistant edits the project as reviewable proposals.
import http2 from "node:http2";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { Auth, ipAllowed, normalizeIp } from "./lib/auth.mjs";
import { Latex } from "./lib/latex.mjs";
import { Agent } from "./lib/agent.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.ILATEX_HOME || path.join(os.homedir(), ".config", "ilatex");
const CONFIG_PATH = path.join(DATA, "config.json");
if (!fs.existsSync(CONFIG_PATH)) { console.error("No config yet. Run:  npm run setup"); process.exit(1); }
const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
cfg.port ??= 8766;
cfg.host ??= "127.0.0.1";
cfg.allowedCidrs ??= ["127.0.0.1/32", "::1/128"];

const logFile = fs.createWriteStream(path.join(DATA, "ilatex.log"), { flags: "a" });
const log = (msg) => { const line = `${new Date().toISOString()} ${msg}`; console.log(line); logFile.write(line + "\n"); };

const auth = new Auth(cfg, log, path.join(DATA, "logins.json"));
const latex = new Latex({ home: DATA, log });
const agent = new Agent({ cfg, home: DATA, log });

// The assistant's edits become reviews (proposals you accept or reject), offered once its whole
// turn is over: the project's .tex/.bib files are remembered when you ask, and compared at the end.
const turns = new Set();
// A queued request starts once the turn before it is over: it gets its own snapshot and review.
agent.beforeQueued = (pid, label) => {
  try { latex.snapshot(pid, { kind: "claude", label: `Before the assistant: ${String(label).replace(/\s+/g, " ").slice(0, 120)}` }); } catch (e) { log(`snapshot failed: ${e.message}`); }
  try { latex.reviewArm(pid); } catch (e) { log(`review arm failed: ${e.message}`); }
};
agent.onStatus = (pid, status) => {
  if (status === "running" || status === "starting") { turns.add(pid); return; }
  if (!turns.has(pid)) return;
  turns.delete(pid);
  setTimeout(() => {
    if (agent.busy(pid)) return;
    try { latex.reviewScan(pid); } catch (e) { log(`review scan failed: ${e.message}`); }
    latex.reviewDisarm(pid);
  }, 400);
};

// 12- or 24-hour clock, as set on this computer (GNOME), so times match it. null = no setting.
let _h12 = { at: 0, v: null };
function osHour12() {
  if (Date.now() - _h12.at < 60_000) return _h12.v;
  let v = null;
  try { const out = execFileSync("gsettings", ["get", "org.gnome.desktop.interface", "clock-format"], { encoding: "utf8", timeout: 2000 }); v = out.includes("24h") ? false : out.includes("12h") ? true : null; } catch {}
  _h12 = { at: Date.now(), v };
  return v;
}

// ---------- static files ----------
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/ui.js": ["ui.js", "text/javascript; charset=utf-8"],
  "/latex.js": ["latex.js", "text/javascript; charset=utf-8"],
  "/md.js": ["md.js", "text/javascript; charset=utf-8"],
  "/boot.js": ["boot.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/icon.svg": ["icon.svg", "image/svg+xml"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json"],
};
const NM = path.join(ROOT, "node_modules");
const VENDOR = {
  "/vendor/marked.esm.js": [path.join(NM, "marked/lib/marked.esm.js"), "text/javascript; charset=utf-8"],
  "/vendor/purify.es.mjs": [path.join(NM, "dompurify/dist/purify.es.mjs"), "text/javascript; charset=utf-8"],
  "/vendor/katex.mjs": [path.join(NM, "katex/dist/katex.mjs"), "text/javascript; charset=utf-8"],
  "/vendor/katex.min.css": [path.join(NM, "katex/dist/katex.min.css"), "text/css; charset=utf-8"],
};
// ES modules with package imports (CodeMirror, pdf.js), served at /vendor/m/<package>. Their bare
// imports are rewritten to these paths, so the browser needs no import map and there is no build step.
const ESM = {
  "codemirror": "codemirror/dist/index.js",
  "@codemirror/state": "@codemirror/state/dist/index.js",
  "@codemirror/view": "@codemirror/view/dist/index.js",
  "@codemirror/language": "@codemirror/language/dist/index.js",
  "@codemirror/commands": "@codemirror/commands/dist/index.js",
  "@codemirror/search": "@codemirror/search/dist/index.js",
  "@codemirror/autocomplete": "@codemirror/autocomplete/dist/index.js",
  "@codemirror/lint": "@codemirror/lint/dist/index.js",
  "@codemirror/legacy-modes/mode/stex": "@codemirror/legacy-modes/mode/stex.js",
  "@codemirror/streamparser": "@codemirror/streamparser/dist/index.js",
  "@lezer/common": "@lezer/common/dist/index.js",
  "@lezer/highlight": "@lezer/highlight/dist/index.js",
  "@marijn/find-cluster-break": "@marijn/find-cluster-break/src/index.js",
  "crelt": "crelt/index.js",
  "style-mod": "style-mod/src/style-mod.js",
  "w3c-keyname": "w3c-keyname/index.js",
  "pdfjs": "pdfjs-dist/build/pdf.min.mjs",
  "pdfjs-worker": "pdfjs-dist/build/pdf.worker.min.mjs",
};
const esmCache = new Map();
function esmModule(name) {
  if (esmCache.has(name)) return esmCache.get(name);
  let src = fs.readFileSync(path.join(NM, ESM[name]), "utf8");
  src = src.replace(/(\bfrom\s*|\bimport\s*)(['"])([^'"./][^'"]*)\2/g, (all, kw, q, spec) => ESM[spec] ? `${kw}${q}/vendor/m/${spec}${q}` : all);
  esmCache.set(name, src);
  return src;
}
const FONT_RE = /^\/vendor\/fonts\/(KaTeX_[A-Za-z0-9_-]+\.(woff2|woff|ttf))$/;
const FONT_TYPES = { woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf" };

const SEC_HEADERS = {
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'self'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};
function send(res, status, body, headers = {}) {
  const isObj = typeof body === "object" && !Buffer.isBuffer(body);
  res.writeHead(status, { ...SEC_HEADERS, ...(isObj ? { "Content-Type": "application/json" } : {}), ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}
// Sent as it is read, so a large file is never held in memory.
async function sendFile(res, file, headers) {
  const fh = await fs.promises.open(file);
  let size;
  try { ({ size } = await fh.stat()); } catch (e) { await fh.close(); throw e; }
  res.writeHead(200, { ...SEC_HEADERS, ...headers, "Content-Length": size });
  if (!size) { await fh.close(); return res.end(); }
  const src = fh.createReadStream({ end: size - 1 }); // closes the file when done
  src.on("error", () => res.destroy());
  res.on("close", () => src.destroy());
  src.pipe(res);
}
async function readJson(req, limit = 256 * 1024) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw Object.assign(new Error("Body too large"), { status: 413 }); chunks.push(c); }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw Object.assign(new Error("Bad JSON"), { status: 400 }); }
}
// Cross-site requests are refused: same origin, plus a header other sites can't send without CORS.
function csrfOk(req) {
  if (req.headers["x-ilx"] !== "1") return false;
  const origin = req.headers.origin;
  // HTTP/2 names the host in ":authority" rather than a Host header.
  try { return !origin || new URL(origin).host === (req.headers.host || req.headers[":authority"]); } catch { return false; }
}
function sse(res) {
  // No Connection header: HTTP/2 forbids it, and HTTP/1.1 keeps the connection open anyway.
  res.writeHead(200, { ...SEC_HEADERS, "Content-Type": "text/event-stream" });
  let open = true;
  const put = (s) => { if (open && !res.destroyed && !res.writableEnded) res.write(s); };
  put(": hi\n\n");
  const ping = setInterval(() => put(": ping\n\n"), 20_000);
  res.on("close", () => { open = false; clearInterval(ping); });
  return { write: (obj) => put(`data: ${JSON.stringify(obj)}\n\n`), onClose: (fn) => res.on("close", fn) };
}

// ---------- routes ----------
let clientLogTimes = [];
async function handle(req, res) {
  const ip = normalizeIp(req.socket.remoteAddress);
  if (!ipAllowed(ip, cfg.allowedCidrs)) { req.socket.destroy(); return; }
  const url = new URL(req.url, "http://x");
  const p = url.pathname;

  if (p === "/api/client-log" && req.method === "POST") {
    if (req.headers["x-ilx"] !== "1") return send(res, 403, { error: "Bad origin" });
    const now = Date.now();
    clientLogTimes = clientLogTimes.filter((x) => now - x < 60_000);
    if (clientLogTimes.length >= 20) return send(res, 429, { error: "Too many" });
    clientLogTimes.push(now);
    const b = await readJson(req, 8 * 1024);
    log(`CLIENT ERROR from ${ip}: ${String(b.msg).slice(0, 2000)} | ${String(b.ua).slice(0, 200)}`);
    return send(res, 204, "");
  }
  if (req.method === "GET" && STATIC[p]) {
    const [file, type] = STATIC[p];
    return send(res, 200, fs.readFileSync(path.join(ROOT, "public", file)), { "Content-Type": type });
  }
  if (req.method === "GET" && VENDOR[p]) {
    const [file, type] = VENDOR[p];
    return send(res, 200, fs.readFileSync(file), { "Content-Type": type, "Cache-Control": "max-age=86400" });
  }
  if (req.method === "GET" && p.startsWith("/vendor/m/") && ESM[p.slice(10)]) {
    return send(res, 200, esmModule(p.slice(10)), { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "max-age=86400" });
  }
  const fm = req.method === "GET" && FONT_RE.exec(p);
  if (fm) {
    const f = path.join(NM, "katex/dist/fonts", fm[1]);
    if (!fs.existsSync(f)) return send(res, 404, "");
    return send(res, 200, fs.readFileSync(f), { "Content-Type": FONT_TYPES[fm[2]], "Cache-Control": "max-age=604800" });
  }
  if (p === "/api/login" && req.method === "POST") {
    if (!csrfOk(req)) return send(res, 403, { error: "Bad origin" });
    const body = await readJson(req);
    const r = auth.login(req, body.password);
    return r.ok ? send(res, 200, { ok: true }, { "Set-Cookie": r.cookie }) : send(res, r.status, { error: r.error });
  }

  if (!p.startsWith("/api/")) return send(res, 404, "Not found");
  if (!auth.isAuthed(req)) return send(res, 401, { error: "Not logged in" });
  if (req.method !== "GET" && !csrfOk(req)) return send(res, 403, { error: "Bad origin" });

  if (p === "/api/logout" && req.method === "POST") return send(res, 200, { ok: true }, { "Set-Cookie": auth.logout(req) });
  // Settings the page needs: the clock style and any extra links for the menu (from the config).
  if (p === "/api/app" && req.method === "GET") {
    const links = (Array.isArray(cfg.links) ? cfg.links : []).filter((l) => l && /^https?:\/\//.test(l.url || "")).map((l) => ({ label: String(l.label || l.url).slice(0, 60), url: String(l.url) }));
    return send(res, 200, { hour12: osHour12(), links, claude: cfg.claude !== false });
  }
  if (p === "/api/models" && req.method === "GET") return send(res, 200, { models: await agent.models() });
  if (p === "/api/usage" && req.method === "GET") return send(res, 200, { usage: await agent.usage(url.searchParams.get("fresh") === "1" ? 10_000 : 60_000) }); // fresh: the popup was just opened

  if (p === "/api/latex" && req.method === "GET") return send(res, 200, latex.info());
  if (p === "/api/latex" && req.method === "POST") {
    const b = await readJson(req);
    return send(res, 200, { project: latex.open({ dir: b.dir, create: b.create === true, name: b.name }) });
  }
  const lm = p.match(/^\/api\/latex\/([0-9a-f]{12})(?:\/(\w+))?$/);
  if (!lm) return send(res, 404, { error: "Not found" });
  const [, lid, act] = lm;
  const q = (k) => url.searchParams.get(k) || "";
  if (req.method === "GET") {
    if (act === "symbols") return send(res, 200, latex.symbols(lid, q("file")));
    if (act === "tree") return send(res, 200, latex.tree(lid));
    if (act === "file") return send(res, 200, latex.read(lid, q("path")));
    if (act === "raw") { // to show in the editor, or (download=1) to save
      const f = latex.raw(lid, q("path")), head = { "Content-Type": f.type, "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox" };
      if (q("download") === "1") {
        const enc = encodeURIComponent(f.name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
        head["Content-Disposition"] = `attachment; filename="${f.name.replace(/[^\x20-\x7e]|["\\%]/g, "_")}"; filename*=UTF-8''${enc}`;
      }
      return sendFile(res, f.file, head);
    }
    if (act === "pdf" && url.searchParams.has("from")) {
      const name = (q("name") || "document").replace(/[^\w.+-]+/g, "_").slice(0, 120) || "document";
      return send(res, 200, await latex.pdfRange(lid, q("from"), q("to") || q("from")), { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}.pdf"` });
    }
    if (act === "pdf") { const f = latex.pdf(lid); return send(res, 200, fs.readFileSync(f), { "Content-Type": "application/pdf", "X-Pdf-At": String(Math.floor(fs.statSync(f).mtimeMs)) }); }
    if (act === "log") return send(res, 200, latex.logText(lid), { "Content-Type": "text/plain; charset=utf-8" });
    if (act === "review") return send(res, 200, url.searchParams.has("path") ? { base: latex.reviewBase(lid, q("path")) } : { paths: latex.reviewList(lid) });
    if (act === "history") return send(res, 200, url.searchParams.has("snap") ? { text: latex.snapshotFile(lid, q("snap"), q("path")) } : { versions: latex.historyList(lid) });
    if (act === "synctex") {
      if (url.searchParams.has("page")) return send(res, 200, { at: latex.syncEdit(lid, Number(q("page")), Number(q("x")), Number(q("y"))) });
      return send(res, 200, { at: latex.syncView(lid, q("file"), Number(q("line")) || 1, Number(q("col")) || 0) });
    }
    if (act === "events") {
      const stream = sse(res);
      stream.write({ kind: "hello" });
      stream.onClose(latex.watch(lid, (e) => stream.write(e)));
      return;
    }
    if (act === "chat") { latex.get(lid); return send(res, 200, agent.history(lid, Number(q("limit")) || 60)); }
    if (act === "context") { latex.get(lid); return send(res, 200, { context: await agent.context(lid) }); }
    if (act === "taskout") { latex.get(lid); return send(res, 200, agent.taskOutput(lid, q("task")), { "Content-Type": "text/plain; charset=utf-8" }); }
    if (act === "chatstream") {
      latex.get(lid);
      const stream = sse(res);
      stream.write({ kind: "hello" });
      stream.onClose(agent.subscribe(lid, (e) => stream.write(e), Number(q("after")) || 0));
      return;
    }
    return send(res, 404, { error: "Not found" });
  }
  if (req.method === "DELETE" && !act) { agent.clear(lid); latex.forget(lid); return send(res, 200, { ok: true }); }
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
  const b = await readJson(req, act === "save" ? 10 << 20 : act === "upload" || act === "ask" ? 36 << 20 : undefined);
  switch (act) {
    case "settings": return send(res, 200, { project: latex.update(lid, b) });
    case "save": return send(res, 200, latex.write(lid, String(b.path || ""), b.text, b.base));
    case "create": return send(res, 200, latex.create(lid, String(b.path || ""), b.dir === true));
    case "rename": return send(res, 200, latex.rename(lid, String(b.from || ""), String(b.to || "")));
    case "remove": return send(res, 200, latex.remove(lid, String(b.path || "")));
    case "compile": return send(res, 200, await latex.compile(lid));
    case "cancel": return send(res, 200, { cancelled: latex.cancel(lid) });
    case "upload": return send(res, 200, latex.upload(lid, String(b.path || ""), b.data));
    case "review": return send(res, 200, latex.reviewSet(lid, String(b.path || ""), b.clear ? null : b.base));
    case "snapshot": return send(res, 200, { version: latex.snapshot(lid, { kind: "manual", label: String(b.label || "").trim() || "Saved version" }) });
    case "restore": return send(res, 200, latex.restore(lid, String(b.version || ""), Array.isArray(b.paths) ? b.paths.map(String) : null));
    case "ask": {
      const proj = latex.get(lid);
      if (!String(b.text || "").trim()) return send(res, 400, { error: "Say what to change" });
      const busy = agent.busy(lid), shown = String(b.label || b.text);
      // A request sent while the assistant works waits for the turn to end (agent.beforeQueued then
      // takes its snapshot); "now" puts it into the running turn, whose snapshot covers it.
      if (!busy) try { latex.snapshot(lid, { kind: "claude", label: `Before the assistant: ${shown.replace(/\s+/g, " ").slice(0, 120)}` }); } catch (e) { log(`snapshot failed: ${e.message}`); }
      const prompt = latex.prompt(lid, { text: String(b.text).slice(0, 20000), file: b.file, line: b.line, selection: b.selection, from: b.from, to: b.to });
      const att = agent.attachments(b.attachments, path.join(latex.outDir(proj), "attachments"));
      if (!busy) { try { latex.reviewArm(lid); } catch (e) { log(`review arm failed: ${e.message}`); } }
      const sid = await agent.ask(lid, { cwd: proj.dir, prompt, model: b.model, effort: b.effort, sessionId: proj.sessionId, att, shown, now: b.now === true });
      if (sid && sid !== proj.sessionId) latex.update(lid, { sessionId: sid });
      return send(res, 200, { sessionId: sid });
    }
    case "interrupt": return send(res, 200, { ok: await agent.interrupt(lid) });
    case "answer": agent.answer(lid, String(b.pid || ""), b); return send(res, 200, { ok: true });
    case "newchat": { const proj = latex.get(lid); await agent.reset(lid, proj.sessionId); latex.update(lid, { sessionId: null }); return send(res, 200, { ok: true }); }
    case "compact": {
      const proj = latex.get(lid);
      const sid = await agent.compact(lid, { cwd: proj.dir, model: b.model, effort: b.effort, sessionId: proj.sessionId });
      if (sid && sid !== proj.sessionId) latex.update(lid, { sessionId: sid });
      return send(res, 200, { ok: true });
    }
    case "queue": if (b.drop) agent.dropQueued(lid, String(b.qid || "")); else agent.sendQueuedNow(lid, String(b.qid || "")); return send(res, 200, { ok: true });
    case "stoptask": await agent.stopTask(lid, String(b.task || "")); return send(res, 200, { ok: true });
    case "rewind": { const proj = latex.get(lid); const r = await agent.rewind(lid, String(b.uuid || ""), proj.sessionId); if (r.fresh) latex.update(lid, { sessionId: null }); return send(res, 200, r); }
  }
  return send(res, 404, { error: "Not found" });
}

const app = (req, res) => {
  // A browser that goes away mid-response must not take the server down.
  req.on("error", () => {}); res.on("error", () => {});
  handle(req, res).catch((err) => {
    if (!err.status || err.status >= 500) log(`error ${req.method} ${req.url}: ${err.stack || err}`);
    if (!res.headersSent) send(res, err.status || 500, { error: err.message || "Server error" });
    else res.end();
  });
};

// With a certificate (config "tls": {key, cert}), one port serves https, plain http from this
// computer (localhost is a secure context), and redirects other plain-http visits to https.
// Without one, plain http only: keep "host" at 127.0.0.1 then, or put a TLS proxy in front.
const tlsFile = (f) => path.resolve(DATA, f);
let listener;
if (cfg.tls?.key && cfg.tls?.cert) {
  // HTTP/2, so a browser can keep the live streams of any number of tabs open. Over HTTP/1.1 it
  // allows 6 connections per site, each tab holds 2 streams, and with 3 tabs open every other
  // request (saving, compiling, typing to the assistant) would wait forever. HTTP/1.1 clients still work.
  const server = http2.createSecureServer({ key: fs.readFileSync(tlsFile(cfg.tls.key)), cert: fs.readFileSync(tlsFile(cfg.tls.cert)), allowHTTP1: true }, app);
  server.on("sessionError", (err) => log(`http2 session error: ${err.code || err.message}`));
  const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
  const redirect = http.createServer((req, res) => {
    const host = String(req.headers.host || `localhost:${cfg.port}`).replace(/[^\w.:[\]-]/g, "");
    res.writeHead(301, { Location: `https://${host}${req.url.startsWith("/") ? req.url : "/"}`, "Cache-Control": "no-store" });
    res.end();
  });
  const localApp = http.createServer((req, res) => LOOPBACK_HOST.test(String(req.headers.host || "")) ? app(req, res) : redirect.emit("request", req, res));
  listener = net.createServer((sock) => {
    const ip = normalizeIp(sock.remoteAddress);
    if (!ipAllowed(ip, cfg.allowedCidrs)) { sock.destroy(); return; }
    sock.on("error", () => {});
    sock.setTimeout(30_000, () => sock.destroy());
    sock.once("data", (buf) => {
      sock.setTimeout(0); sock.pause(); sock.unshift(buf);
      if (buf[0] === 0x16) server.emit("connection", sock);
      else if (ip === "127.0.0.1" || ip === "::1") localApp.emit("connection", sock);
      else redirect.emit("connection", sock);
      process.nextTick(() => sock.resume());
    });
  });
} else {
  listener = http.createServer(app);
}
listener.listen(cfg.port, cfg.host, () => log(`iLaTeX listening on ${cfg.tls ? "https" : "http"}://${cfg.host}:${cfg.port}`));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { log(`shutting down (${sig})`); agent.closeAll(); setTimeout(() => process.exit(0), 500); });
