// LaTeX projects: a folder on this computer with a main .tex file. The editor reads and saves its
// files, compiles it with the local TeX installation (latexmk), maps between PDF and source with
// SyncTeX, and tells open editors when files change on disk (Claude editing them, say).
// Everything is confined to the project's folder, and TeX runs without shell escape.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import zlib from "node:zlib";
import { resolveIn } from "./paths.mjs";

import { parseTex, parseBib, projectSymbols } from "./symbols.mjs";
const CACHE = path.join(os.homedir(), ".cache/ilatex");
const REVIEW_FILE = /\.(tex|bib)$/i; // what Claude's edits are reviewed in
const HIST_FILE = /\.(tex|bib|sty|cls|bst|bbx|cbx|ltx|txt|md|cfg|def|tikz|csv|dat)$|^(latexmkrc|\.latexmkrc)$/i; // what history keeps
const AUTO_EVERY = 10 * 60_000; // at most one automatic snapshot per 10 minutes of editing
const ENGINES = { pdflatex: "-pdf", xelatex: "-xelatex", lualatex: "-lualatex" };
const SKIP_DIRS = new Set([".git", "node_modules", ".cache", "__pycache__", ".venv", "venv", ".idea", ".vscode"]);
// Files LaTeX tools leave behind. Hidden from the file list and the history, and ignored by the watcher.
const BUILD_FILE = new RegExp("\\.(" + [
  "aux", "log", "fls", "fdb_latexmk", "synctex\\.gz", "synctex", "synctex\\(busy\\)", "synctex\\.gz\\(busy\\)", "out", "toc", "lof", "lot", "loa", "lol", "lox", "loe",
  "bbl", "blg", "bcf", "run\\.xml", "bbl-SAVE-ERROR", "bcf-SAVE-ERROR", "nav", "snm", "vrb", "xdv", "dvi",
  "idx", "ind", "ilg", "glo", "gls", "glg", "glsdefs", "ist", "acn", "acr", "alg", "slg", "syg", "syi", "nlo", "nls", "nlg", "brf", "thm",
  "ptc", "maf", "mtc\\d*", "stc\\d*", "minitoc", "fff", "ttt", "tdo", "spl", "soc", "upa", "upb", "pyg", "pytxcode", "auxlock", "figlist", "xref", "4ct", "4tc", "idv", "lg", "tmp", "trc", "cb", "cb2",
].join("|") + ")$|-blx\\.bib$|^\\.#|~$", "i");
const TEXT_FILE = /\.(tex|bib|sty|cls|bst|bbx|cbx|dtx|ins|ltx|txt|md|csv|tsv|dat|json|yaml|yml|cfg|def|clo|fd|lua|py|m|r|sh|tikz|pgf|latexmkrc)$|^(latexmkrc|\.latexmkrc|Makefile|README)$/i;
const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon", svg: "image/svg+xml", pdf: "application/pdf", eps: "application/postscript" };
const sha = (s) => crypto.createHash("sha1").update(s).digest("hex");
const has = (cmd) => { try { execFileSync("sh", ["-c", `command -v ${cmd}`], { stdio: "ignore" }); return true; } catch { return false; } };

export class Latex {
  constructor({ home, log }) {
    this.file = path.join(home, "latex.json");
    this.histRoot = path.join(home, "latex-history");
    this.reviewRoot = path.join(home, "latex-review");
    this.armed = new Map(); // id -> {path: text} of .tex/.bib files as they were when Claude was asked
    this.log = log;
    this.projects = [];
    try { this.projects = JSON.parse(fs.readFileSync(this.file, "utf8")).projects || []; } catch {}
    this.available = has("latexmk");
    this.synctex = has("synctex");
    this.jobs = new Map(); // id -> running compile promise
    this.watchers = new Map(); // id -> {dirs:Map, subs:Set, timer, paths:Set, close}
  }
  save() {
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ projects: this.projects }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
  info() { return { available: this.available, synctex: this.synctex, engines: Object.keys(ENGINES), projects: this.projects.map((p) => ({ ...p, missing: !fs.existsSync(p.dir) })) }; }
  get(id) {
    const p = this.projects.find((x) => x.id === id);
    if (!p) throw Object.assign(new Error("No such project"), { status: 404 });
    return p;
  }
  outDir(p) { return path.join(CACHE, p.id); }

  // Open a folder as a project (or make a new one with a starter document).
  open({ dir, create, name }) {
    dir = path.resolve(String(dir || "").replace(/^~(?=\/|$)/, os.homedir()));
    if (create) {
      const nm = String(name || "").trim();
      if (!/^[\w .()+-]{1,80}$/.test(nm)) throw Object.assign(new Error("Use a simple folder name"), { status: 400 });
      if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw Object.assign(new Error("That parent folder doesn't exist"), { status: 400 });
      dir = path.join(dir, nm);
      if (fs.existsSync(dir)) throw Object.assign(new Error("A folder with that name already exists"), { status: 409 });
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "main.tex"), STARTER(nm));
    }
    const st = fs.statSync(dir, { throwIfNoEntry: false });
    if (!st?.isDirectory()) throw Object.assign(new Error("That folder doesn't exist"), { status: 400 });
    const old = this.projects.find((x) => x.dir === dir);
    if (old) return old;
    const main = findMain(dir);
    if (!main) throw Object.assign(new Error("No .tex file with \\documentclass in that folder"), { status: 400 });
    const p = { id: crypto.randomBytes(6).toString("hex"), dir, title: path.basename(dir), main, engine: guessEngine(path.join(dir, main)), sessionId: null, created: Date.now() };
    this.projects.unshift(p);
    this.save();
    return p;
  }
  forget(id) { this.get(id); this.projects = this.projects.filter((x) => x.id !== id); this.save(); this.unwatchAll(id); }
  update(id, b) {
    const p = this.get(id);
    if (b.engine !== undefined) { if (!ENGINES[b.engine]) throw Object.assign(new Error("Unknown engine"), { status: 400 }); p.engine = b.engine; }
    if (b.main !== undefined) {
      const r = resolveIn(p.dir, b.main);
      if (!r || !/\.tex$/i.test(r.rel) || !fs.statSync(r.abs).isFile()) throw Object.assign(new Error("Pick a .tex file in the project"), { status: 400 });
      p.main = r.rel;
    }
    if (b.sessionId !== undefined) p.sessionId = b.sessionId;
    if (b.touched) p.touched = Date.now();
    this.save();
    return p;
  }

  tree(id) {
    const p = this.get(id);
    const out = [];
    // The main file's PDF is shown in the PDF pane already.
    const mainPdf = p.main.replace(/\.tex$/i, ".pdf").toLowerCase();
    const walk = (rel, depth) => {
      if (depth > 8 || out.length > 3000) return;
      let ents = [];
      try { ents = fs.readdirSync(path.join(p.dir, rel), { withFileTypes: true }); } catch { return; }
      ents.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
      for (const d of ents) {
        const r = rel ? `${rel}/${d.name}` : d.name;
        if (d.isDirectory()) { if (SKIP_DIRS.has(d.name)) continue; out.push({ path: r, dir: true }); walk(r, depth + 1); }
        else if (d.isFile() || d.isSymbolicLink()) { if (BUILD_FILE.test(d.name) || r.toLowerCase() === mainPdf) continue; out.push({ path: r, dir: false }); }
      }
    };
    walk("", 0);
    return { files: out, main: p.main };
  }

  // Macros, environments, labels and citation keys for the editor's suggestions. Files are parsed
  // again only when they change.
  symbols(id, also) {
    const p = this.get(id), old = this.symCache?.id === id ? this.symCache.files : new Map(), files = new Map();
    const read = (rel) => {
      try {
        const abs = path.join(p.dir, rel), st = fs.statSync(abs), tag = `${st.mtimeMs}:${st.size}`;
        if (st.size > 8 << 20) return null;
        const hit = old.get(rel);
        const e = hit?.tag === tag ? hit : { tag, v: (/\.bib$/i.test(rel) ? parseBib : parseTex)(fs.readFileSync(abs, "utf8")) };
        files.set(rel, e);
        return e.v;
      } catch { return null; }
    };
    const out = projectSymbols({ files: this.tree(id).files.filter((f) => !f.dir).map((f) => f.path), read, main: p.main, also });
    this.symCache = { id, files };
    return out;
  }

  read(id, rel) {
    const p = this.get(id);
    const r = resolveIn(p.dir, rel);
    if (!r) throw Object.assign(new Error("Not found"), { status: 404 });
    const st = fs.statSync(r.abs);
    if (!st.isFile()) throw Object.assign(new Error("Not a file"), { status: 400 });
    const ext = (r.abs.match(/\.([^./]+)$/) || [])[1]?.toLowerCase() || "";
    if (MIME[ext]) return { path: r.rel, kind: ext === "pdf" ? "pdf" : ext === "eps" ? "binary" : "image", size: st.size };
    if (st.size > 4 << 20) return { path: r.rel, kind: "binary", size: st.size };
    const buf = fs.readFileSync(r.abs);
    if (!TEXT_FILE.test(path.basename(r.abs)) && buf.subarray(0, 8192).includes(0)) return { path: r.rel, kind: "binary", size: st.size };
    const text = buf.toString("utf8");
    return { path: r.rel, kind: "text", size: st.size, text, hash: sha(text), mtime: st.mtimeMs };
  }
  raw(id, rel) {
    const p = this.get(id);
    const r = resolveIn(p.dir, rel);
    if (!r || !fs.statSync(r.abs).isFile()) throw Object.assign(new Error("Not found"), { status: 404 });
    const ext = (r.abs.match(/\.([^./]+)$/) || [])[1]?.toLowerCase() || "";
    return { file: r.abs, name: path.basename(rel), type: MIME[ext] || "application/octet-stream" };
  }

  // Save a file. `base` is the hash of the text the editor started from: if the file changed on
  // disk since (Claude edited it), refuse rather than overwrite, and send back what's there now.
  write(id, rel, text, base) {
    const p = this.get(id);
    if (typeof text !== "string" || text.length > 8 << 20) throw Object.assign(new Error("Too large"), { status: 400 });
    const r = resolveIn(p.dir, path.dirname(rel));
    if (!r) throw Object.assign(new Error("Not found"), { status: 404 });
    const abs = path.join(r.abs, path.basename(rel));
    const real = fs.existsSync(abs) ? resolveIn(p.dir, rel) : { abs, rel: path.relative(r.root, abs) };
    if (!real) throw Object.assign(new Error("Not found"), { status: 404 });
    if (base && fs.existsSync(real.abs)) {
      const now = fs.readFileSync(real.abs, "utf8");
      if (sha(now) !== base && now !== text) return { conflict: true, text: now, hash: sha(now) };
    }
    // Keep the version from before this burst of editing (at most one every 10 minutes).
    if (HIST_FILE.test(path.basename(real.abs))) { const last = this.history(id).at(-1); if (!last || Date.now() - last.t > AUTO_EVERY) this.snapshot(id, { kind: "auto", label: "While editing" }); }
    let mode = 0o644; try { mode = fs.statSync(real.abs).mode & 0o777; } catch {}
    const tmp = `${real.abs}.ilx-${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, { mode });
    fs.renameSync(tmp, real.abs);
    return { ok: true, hash: sha(text) };
  }
  upload(id, rel, b64) {
    const p = this.get(id);
    const parent = resolveIn(p.dir, path.dirname(rel));
    const name = path.basename(String(rel || ""));
    if (!parent || !name || name.startsWith(".") || /[\0/]/.test(name)) throw Object.assign(new Error("Bad name"), { status: 400 });
    const buf = Buffer.from(String(b64 || ""), "base64");
    if (!buf.length || buf.length > 25 << 20) throw Object.assign(new Error("Files up to 25 MB"), { status: 400 });
    let abs = path.join(parent.abs, name);
    for (let i = 2; fs.existsSync(abs); i++) abs = path.join(parent.abs, name.replace(/(\.[^.]*)?$/, `-${i}$1`));
    fs.writeFileSync(abs, buf, { flag: "wx" });
    return { path: path.relative(parent.root, abs) };
  }
  create(id, rel, dir) {
    const p = this.get(id);
    const parent = resolveIn(p.dir, path.dirname(rel));
    const name = path.basename(String(rel || ""));
    if (!parent || !name || name.startsWith(".") && name.length < 2 || /[\0/]/.test(name)) throw Object.assign(new Error("Bad name"), { status: 400 });
    const abs = path.join(parent.abs, name);
    if (fs.existsSync(abs)) throw Object.assign(new Error("That name is taken"), { status: 409 });
    if (dir) fs.mkdirSync(abs); else fs.writeFileSync(abs, "", { flag: "wx" });
    return { path: path.relative(parent.root, abs) };
  }
  rename(id, from, to) {
    const p = this.get(id);
    const a = resolveIn(p.dir, from), parent = resolveIn(p.dir, path.dirname(to));
    const name = path.basename(String(to || ""));
    if (!a || !parent || !name || /[\0/]/.test(name) || a.rel === "") throw Object.assign(new Error("Bad name"), { status: 400 });
    const dest = path.join(parent.abs, name);
    if (fs.existsSync(dest)) throw Object.assign(new Error("That name is taken"), { status: 409 });
    fs.renameSync(a.abs, dest);
    const rel = path.relative(parent.root, dest);
    if (p.main === a.rel) { p.main = rel; this.save(); }
    this._reviewMove(id, a.rel, rel);
    return { path: rel };
  }
  remove(id, rel) {
    const p = this.get(id);
    const r = resolveIn(p.dir, rel);
    if (!r || r.rel === "") throw Object.assign(new Error("Not found"), { status: 404 });
    if (r.rel === p.main) throw Object.assign(new Error("That's the main file. Pick another main file first."), { status: 400 });
    fs.rmSync(r.abs, { recursive: true });
    this._reviewMove(id, r.rel, null);
    return { ok: true };
  }

  // ---- compiling ----
  compile(id) {
    const p = this.get(id);
    if (!this.available) throw Object.assign(new Error("latexmk isn't installed on this computer"), { status: 400 });
    // A newer save makes a running compile pointless: stop it and start over with the new files.
    const running = this.jobs.get(id);
    if (running) { running.cancelled = true; try { process.kill(-running.child.pid, "SIGKILL"); } catch {} }
    const job = { cancelled: false, child: null };
    this.jobs.set(id, job);
    const done = (running?.promise || Promise.resolve()).catch(() => {}).then(() => this._compile(p, job));
    job.promise = done.finally(() => { if (this.jobs.get(id) === job) this.jobs.delete(id); });
    return job.promise;
  }
  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return false;
    job.cancelled = true;
    try { process.kill(-job.child.pid, "SIGKILL"); } catch {}
    return true;
  }
  _compile(p, job) {
    const out = this.outDir(p);
    fs.mkdirSync(out, { recursive: true, mode: 0o700 });
    const t0 = Date.now();
    const args = [ENGINES[p.engine] || "-pdf", "-f", "-interaction=nonstopmode", "-file-line-error", "-synctex=1", `-outdir=${out}`, p.main];
    // A build without SyncTeX (the assistant's own latexmk, say) leaves latexmk nothing to redo, and
    // jumping between PDF and source stops working: rebuild in full when the SyncTeX file is behind.
    if (this.syncStale(p)) args.unshift("-g");
    return new Promise((resolve) => {
      let tail = "";
      if (job.cancelled) return resolve({ cancelled: true });
      const child = job.child = spawn("latexmk", args, { cwd: p.dir, detached: true, env: { ...process.env, max_print_line: "10000", openout_any: "p", shell_escape: "f" } });
      const keep = (d) => { tail = (tail + d.toString()).slice(-20000); };
      child.stdout.on("data", keep); child.stderr.on("data", keep);
      const timer = setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch {} }, 180_000);
      child.on("close", (code, sig) => {
        clearTimeout(timer);
        if (job.cancelled) return resolve({ cancelled: true });
        const base = p.main.replace(/\.tex$/i, "");
        const pdf = path.join(out, `${path.basename(base)}.pdf`);
        let log = "";
        try { log = fs.readFileSync(path.join(out, `${path.basename(base)}.log`), "latin1"); } catch {}
        const issues = parseLog(log, p.dir);
        const st = fs.statSync(pdf, { throwIfNoEntry: false });
        const fresh = st && st.mtimeMs >= t0 - 1000;
        resolve({
          ok: code === 0 && !issues.some((i) => i.level === "error"), code, killed: sig === "SIGKILL",
          ms: Date.now() - t0, pdf: !!st, fresh: !!fresh, pdfAt: st ? Math.floor(st.mtimeMs) : 0, pages: st ? pdfPages(pdf) : 0,
          issues, tail: issues.length || code === 0 ? "" : tail.slice(-4000),
        });
      });
      child.on("error", (e) => { clearTimeout(timer); resolve({ ok: false, ms: Date.now() - t0, pdf: false, issues: [{ level: "error", msg: `Couldn't run latexmk: ${e.message}` }], tail: "" }); });
    });
  }
  syncStale(p) {
    const base = path.join(this.outDir(p), path.basename(p.main.replace(/\.tex$/i, "")));
    const pdf = fs.statSync(`${base}.pdf`, { throwIfNoEntry: false }), stx = fs.statSync(`${base}.synctex.gz`, { throwIfNoEntry: false });
    return !!pdf && this.synctex && (!stx || stx.mtimeMs < pdf.mtimeMs - 2000);
  }
  pdf(id) {
    const p = this.get(id);
    const f = path.join(this.outDir(p), `${path.basename(p.main.replace(/\.tex$/i, ""))}.pdf`);
    if (!fs.existsSync(f)) throw Object.assign(new Error("Not compiled yet"), { status: 404 });
    return f;
  }
  // Pages from..to of the compiled PDF (copied as they are, not re-rendered).
  async pdfRange(id, from, to) {
    const f = this.pdf(id);
    from = Math.floor(Number(from)); to = Math.floor(Number(to));
    if (!(from >= 1) || !(to >= from) || to - from > 5000) throw Object.assign(new Error("Pick a page range"), { status: 400 });
    if (!has("pdfseparate") || !has("pdfunite")) throw Object.assign(new Error("Saving some pages needs poppler-utils (pdfseparate, pdfunite) on this computer"), { status: 400 });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ilx-pages-"));
    const exec = (cmd, args) => new Promise((res, rej) => {
      const c = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] }); let err = "";
      const t = setTimeout(() => c.kill("SIGKILL"), 60_000);
      c.stderr.on("data", (d) => { err += d; });
      c.on("error", rej);
      c.on("close", (code) => { clearTimeout(t); code === 0 ? res() : rej(Object.assign(new Error(/Illegal|wrong page|range/i.test(err) ? "Those pages aren't in the PDF" : `${cmd} failed: ${err.trim().split("\n").pop() || code}`), { status: 400 })); });
    });
    try {
      await exec("pdfseparate", ["-f", String(from), "-l", String(to), f, path.join(tmp, "p-%d.pdf")]);
      const parts = []; for (let k = from; k <= to; k++) parts.push(path.join(tmp, `p-${k}.pdf`));
      if (parts.length === 1) return fs.readFileSync(parts[0]);
      await exec("pdfunite", [...parts, path.join(tmp, "out.pdf")]);
      return fs.readFileSync(path.join(tmp, "out.pdf"));
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  logText(id) {
    const p = this.get(id);
    try { return fs.readFileSync(path.join(this.outDir(p), `${path.basename(p.main.replace(/\.tex$/i, ""))}.log`), "latin1"); } catch { return ""; }
  }

  // ---- SyncTeX: PDF position -> source line, and back ----
  syncEdit(id, page, x, y) {
    const p = this.get(id);
    const out = run("synctex", ["edit", "-o", `${page}:${x}:${y}:${this.pdf(id)}`], p.dir);
    const input = out.match(/^Input:(.+)$/m)?.[1], line = Number(out.match(/^Line:(-?\d+)$/m)?.[1]);
    if (!input || !(line > 0)) return this.syncStale(p) ? { stale: true } : null;
    const rel = relInProject(p.dir, input);
    return rel ? { file: rel, line } : null;
  }
  syncView(id, file, line, col = 0) {
    const p = this.get(id);
    const r = resolveIn(p.dir, file);
    if (!r) return null;
    const out = run("synctex", ["view", "-i", `${line}:${col}:${r.abs}`, "-o", this.pdf(id)], p.dir);
    const page = Number(out.match(/^Page:(\d+)$/m)?.[1]);
    if (!page) return this.syncStale(p) ? { stale: true } : null;
    const num = (k) => Number(out.match(new RegExp(`^${k}:(-?[\\d.]+)$`, "m"))?.[1] || 0);
    return { page, x: num("x"), y: num("y"), h: num("h"), v: num("v"), W: num("W"), H: num("H") };
  }

  // ---- watching for changes on disk ----
  // One plain watcher per folder, not fs.watch's recursive mode: on Linux that one follows each
  // file, and loses a file for good once it is replaced by a rename (how sed -i, Claude Code and
  // most editors save), so later edits to it went unseen. A folder watcher sees every name in it.
  watch(id, fn) {
    const p = this.get(id);
    let w = this.watchers.get(id);
    if (!w) {
      w = { subs: new Set(), paths: new Set(), timer: null, dirs: new Map() };
      const report = (rel) => {
        w.paths.add(rel);
        clearTimeout(w.timer);
        w.timer = setTimeout(() => { const paths = [...w.paths]; w.paths.clear(); for (const f of w.subs) { try { f({ kind: "changed", paths }); } catch {} } }, 250);
      };
      const addDir = (rel, isNew) => {
        if (w.dirs.has(rel) || w.dirs.size >= 2000) return;
        const abs = rel ? path.join(p.dir, rel) : p.dir;
        let fw;
        try {
          fw = fs.watch(abs, (_ev, name) => {
            if (!name) return;
            if (!fs.existsSync(abs)) { fw.close(); w.dirs.delete(rel); return; } // this folder itself went away (its parent reports it)
            name = String(name);
            if (/\.ilx-\d+\.tmp$/.test(name) || /^sed[A-Za-z0-9]{6}$/.test(name)) return; // our own save, or sed -i, mid-write
            // Editors (Claude Code included) save by writing "x.tex.tmp.<id>" and renaming it over x.tex.
            const base = name.replace(/\.tmp\.[\w.]+$/, "").replace(/~$/, "");
            if (SKIP_DIRS.has(base) || BUILD_FILE.test(base)) return;
            const sub = rel ? `${rel}/${base}` : base;
            const st = fs.statSync(path.join(p.dir, sub), { throwIfNoEntry: false });
            if (st?.isDirectory()) addDir(sub, true);
            else if (!st) for (const k of [...w.dirs.keys()]) if (k === sub || k.startsWith(sub + "/")) { w.dirs.get(k).close(); w.dirs.delete(k); }
            report(sub);
          });
        } catch (e) { if (!rel) this.log?.(`latex watch failed for ${p.dir}: ${e.message}`); return; }
        fw.on("error", () => { fw.close(); w.dirs.delete(rel); });
        w.dirs.set(rel, fw);
        let ents = [];
        try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch {}
        for (const e of ents) {
          const sub = rel ? `${rel}/${e.name}` : e.name;
          if (e.isDirectory() && !SKIP_DIRS.has(e.name)) addDir(sub, isNew);
          else if (isNew && !BUILD_FILE.test(e.name)) report(sub); // a folder that just appeared: its files are new too
        }
      };
      addDir("", false);
      w.close = () => { for (const fw of w.dirs.values()) fw.close(); w.dirs.clear(); clearTimeout(w.timer); };
      this.watchers.set(id, w);
    }
    w.subs.add(fn);
    return () => { w.subs.delete(fn); if (!w.subs.size) { w.close(); this.watchers.delete(id); } };
  }
  unwatchAll(id) { const w = this.watchers.get(id); if (w) { w.close(); this.watchers.delete(id); } }

  // ---- review: Claude's edits stay in the files (so the PDF shows them) but are proposals ----
  // For each file Claude changed we keep the text as it was before ("base"); the difference is
  // what's left to review. Accepting moves the base forward, rejecting puts base text back in the
  // file; when they match, the review is done.
  reviewPath(id) { return path.join(this.reviewRoot, `${id}.json`); }
  reviews(id) { try { return JSON.parse(fs.readFileSync(this.reviewPath(id), "utf8")); } catch { return {}; } }
  saveReviews(id, r) {
    fs.mkdirSync(this.reviewRoot, { recursive: true, mode: 0o700 });
    const f = this.reviewPath(id);
    if (!Object.keys(r).length) { try { fs.unlinkSync(f); } catch {} return; }
    const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(r), { mode: 0o600 }); fs.renameSync(tmp, f);
  }
  notify(id, evt) { const w = this.watchers.get(id); if (w) for (const f of w.subs) { try { f(evt); } catch {} } }
  reviewList(id) { this.get(id); return Object.keys(this.reviews(id)); }
  reviewBase(id, rel) { this.get(id); const b = this.reviews(id)[rel]; return b == null ? null : b; }
  _reviewText(p, rel) { try { const abs = path.join(p.dir, rel); if (fs.statSync(abs).size > 2 << 20) return undefined; return fs.readFileSync(abs, "utf8"); } catch { return null; } }
  // Claude is about to work: remember every .tex/.bib as it is now.
  reviewArm(id) {
    const p = this.get(id), texts = {};
    for (const f of this.tree(id).files) if (!f.dir && REVIEW_FILE.test(f.path)) { const t = this._reviewText(p, f.path); if (typeof t === "string") texts[f.path] = t; }
    this.armed.set(id, texts);
  }
  // a file or folder was renamed (to) or deleted (to = null): its reviews follow it
  _reviewMove(id, from, to) {
    const r = this.reviews(id); let hit = false;
    for (const k of Object.keys(r)) if (k === from || k.startsWith(from + "/")) { if (to != null) r[to + k.slice(from.length)] = r[k]; delete r[k]; hit = true; }
    if (hit) { this.saveReviews(id, r); this.notify(id, { kind: "review", paths: Object.keys(r) }); }
  }
  reviewDisarm(id) { this.armed.delete(id); }
  // Files that differ from how they were when Claude was asked get a review (unless they have one).
  reviewScan(id) {
    const texts = this.armed.get(id); if (!texts) return [];
    const p = this.get(id), r = this.reviews(id), changed = [];
    const paths = new Set([...Object.keys(texts), ...this.tree(id).files.filter((f) => !f.dir && REVIEW_FILE.test(f.path)).map((f) => f.path)]);
    for (const rel of paths) {
      const now = this._reviewText(p, rel);
      if (typeof now !== "string") continue; // gone or too big
      const before = texts[rel] ?? "";
      if (now === before || rel in r) continue;
      r[rel] = before; changed.push(rel);
    }
    if (changed.length) { this.saveReviews(id, r); this.notify(id, { kind: "review", paths: Object.keys(r) }); }
    return changed;
  }
  // base: the new base text (after accepting part of it); null: done with this file.
  reviewSet(id, rel, base) {
    const p = this.get(id), r = this.reviews(id);
    const res = resolveIn(p.dir, rel); if (!res) throw Object.assign(new Error("Bad path"), { status: 400 });
    const now = this._reviewText(p, res.rel);
    if (base == null || base === now) delete r[res.rel]; else r[res.rel] = String(base);
    // mid-turn, what was decided is the new starting point (so the next scan doesn't bring it back)
    const armed = this.armed.get(id); if (armed && typeof now === "string") armed[res.rel] = res.rel in r ? r[res.rel] : now;
    this.saveReviews(id, r); this.notify(id, { kind: "review", paths: Object.keys(r) });
    return { paths: Object.keys(r) };
  }

  // ---- history: snapshots of the source files at meaningful moments ----
  // Each file version is stored once (gzip, named by its hash) and shared by every snapshot that
  // has it; a snapshot is a small list of path -> hash. Old snapshots thin out over time.
  histDir(id) { return path.join(this.histRoot, id); }
  history(id) {
    try { return JSON.parse(fs.readFileSync(path.join(this.histDir(id), "log.json"), "utf8")); } catch { return []; }
  }
  saveHistory(id, log) {
    const f = path.join(this.histDir(id), "log.json"), tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(log), { mode: 0o600 }); fs.renameSync(tmp, f);
  }
  snapshot(id, { kind = "manual", label = "" } = {}) {
    const p = this.get(id);
    const dir = this.histDir(id), blobs = path.join(dir, "blobs");
    fs.mkdirSync(blobs, { recursive: true, mode: 0o700 });
    const files = {};
    for (const f of this.tree(id).files) {
      if (f.dir || !HIST_FILE.test(path.basename(f.path))) continue;
      let buf;
      try { const abs = path.join(p.dir, f.path); if (fs.statSync(abs).size > 2 << 20) continue; buf = fs.readFileSync(abs); } catch { continue; }
      const hsh = crypto.createHash("sha1").update(buf).digest("hex");
      const bf = path.join(blobs, hsh + ".gz");
      if (!fs.existsSync(bf)) fs.writeFileSync(bf, zlib.gzipSync(buf, { level: 9 }), { mode: 0o600 });
      files[f.path] = hsh;
    }
    const log = this.history(id), last = log.at(-1);
    const same = last && JSON.stringify(last.files) === JSON.stringify(files);
    if (same) { if (kind === "manual" && label) { last.label = label; last.kind = "manual"; this.saveHistory(id, log); return last; } return null; }
    const snap = { id: crypto.randomBytes(5).toString("hex"), t: Date.now(), kind, label: String(label).slice(0, 200), files };
    log.push(snap);
    this.saveHistory(id, this.thin(id, log));
    return snap;
  }
  // Keep everything from the last day; for the past week the newest per hour; older, the newest
  // per day. Named versions are always kept. Then delete file versions nothing points to.
  thin(id, log) {
    const now = Date.now(), seen = new Set(), keep = [];
    for (const s of [...log].reverse()) {
      const age = now - s.t;
      const bucket = age < 86_400_000 ? s.id : age < 7 * 86_400_000 ? `h${Math.floor(s.t / 3_600_000)}` : `d${Math.floor(s.t / 86_400_000)}`;
      if (s.kind === "manual" || !seen.has(bucket)) { keep.push(s); seen.add(bucket); }
    }
    keep.reverse();
    if (keep.length !== log.length) {
      const used = new Set(keep.flatMap((s) => Object.values(s.files)));
      const blobs = path.join(this.histDir(id), "blobs");
      for (const f of fs.readdirSync(blobs)) if (!used.has(f.replace(/\.gz$/, ""))) fs.rmSync(path.join(blobs, f), { force: true });
    }
    return keep;
  }
  historyList(id) {
    const log = this.history(id);
    return log.map((s, i) => {
      const prev = log[i - 1]?.files || {};
      const changed = [...new Set([...Object.keys(s.files), ...Object.keys(prev)])].filter((f) => s.files[f] !== prev[f]);
      return { id: s.id, t: s.t, kind: s.kind, label: s.label, files: Object.keys(s.files).length, changed };
    }).reverse();
  }
  snapshotFile(id, sid, rel) {
    const s = this.history(id).find((x) => x.id === sid);
    const hsh = s?.files[rel];
    if (!hsh || !/^[0-9a-f]{40}$/.test(hsh)) throw Object.assign(new Error("Not in that version"), { status: 404 });
    return zlib.gunzipSync(fs.readFileSync(path.join(this.histDir(id), "blobs", hsh + ".gz"))).toString("utf8");
  }
  restore(id, sid, only) {
    const p = this.get(id);
    const s = this.history(id).find((x) => x.id === sid);
    if (!s) throw Object.assign(new Error("No such version"), { status: 404 });
    this.snapshot(id, { kind: "restore", label: "Before restoring an earlier version" });
    const out = [];
    for (const rel of Object.keys(s.files)) {
      if (only && !only.includes(rel)) continue;
      const parent = resolveIn(p.dir, path.dirname(rel));
      if (!parent) { fs.mkdirSync(path.join(p.dir, path.dirname(rel)), { recursive: true }); }
      const r = resolveIn(p.dir, path.dirname(rel));
      if (!r) continue;
      const abs = path.join(r.abs, path.basename(rel)), text = this.snapshotFile(id, sid, rel);
      let cur = null; try { cur = fs.readFileSync(abs, "utf8"); } catch {}
      if (cur === text) continue;
      const tmp = `${abs}.ilx-${process.pid}.tmp`;
      fs.writeFileSync(tmp, text); fs.renameSync(tmp, abs);
      out.push(rel);
    }
    return { restored: out };
  }

  // The message Claude gets: the instruction, plus where the user is and what they selected.
  prompt(id, { text, file, line, selection, from, to }) {
    const p = this.get(id);
    const parts = [];
    parts.push(`[LaTeX editor] Project folder: ${p.dir} (main file: ${p.main}, engine: ${p.engine}).`);
    if (file) parts.push(`The user has ${file} open${line ? `, cursor on line ${line}` : ""}.`);
    if (selection) parts.push(`They selected this text in ${file}, lines ${from}-${to}:\n\`\`\`latex\n${String(selection).slice(0, 20000)}\n\`\`\``);
    parts.push(`Request: ${text}`);
    parts.push("Make the changes directly in the project's files (they reload in the editor and the PDF recompiles after your turn). Keep the document compiling. Don't run latexmk yourself unless you need to check an error.");
    // Builds go to a cache folder outside the project, so no build files appear in the project folder.
    const out = this.outDir(p);
    parts.push(`The last build's log and PDF are in ${out} (read ${path.join(out, path.basename(p.main.replace(/\.tex$/i, "")) + ".log")} to see errors). If you do run latexmk, add -synctex=1 -outdir=${out} (so no build files land in the project folder and jumping between the PDF and the source keeps working). Reply briefly: say what you changed.`);
    return parts.join("\n\n");
  }
}

function findMain(dir) {
  const cands = [];
  for (const name of fs.readdirSync(dir)) {
    if (!/\.tex$/i.test(name)) continue;
    let head = "";
    try { const fd = fs.openSync(path.join(dir, name), "r"); const b = Buffer.alloc(16384); const n = fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd); head = b.subarray(0, n).toString("utf8"); } catch { continue; }
    if (/^[^%\n]*\\documentclass/m.test(head)) cands.push(name);
  }
  return cands.find((n) => /^main\.tex$/i.test(n)) || cands.find((n) => /^(paper|thesis|report|article|document|manuscript)\.tex$/i.test(n)) || cands.sort()[0] || null;
}
function guessEngine(file) {
  try { const t = fs.readFileSync(file, "utf8").slice(0, 20000); if (/\\usepackage(\[[^\]]*\])?\{(fontspec|unicode-math|polyglossia)\}/.test(t)) return "xelatex"; } catch {}
  return "pdflatex";
}
function run(cmd, args, cwd) { try { return execFileSync(cmd, args, { cwd, encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }); } catch (e) { return String(e.stdout || ""); } }
function relInProject(dir, p) {
  const abs = path.resolve(dir, p.replace(/\/\.\//g, "/"));
  const rel = path.relative(dir, abs);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : null;
}
function pdfPages(file) {
  try { const s = fs.readFileSync(file, "latin1"); const m = s.match(/\/Type\s*\/Pages[^>]*?\/Count\s+(\d+)/); return m ? Number(m[1]) : 0; } catch { return 0; }
}

// Errors and warnings from a TeX log (written with -file-line-error).
export function parseLog(log, dir) {
  const issues = [];
  const lines = log.split(/\r?\n/);
  const seen = new Set();
  const add = (i) => { const k = `${i.level}|${i.file}|${i.line}|${i.msg}`; if (!seen.has(k) && issues.length < 300) { seen.add(k); issues.push(i); } };
  const files = []; // a rough stack of the file being read, for warnings that name only a line
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m = l.match(/^(\.{0,2}\/?[^:\s][^:]*\.(?:tex|sty|cls|bib|ltx|bbl)):(\d+): (.*)$/);
    if (m) {
      let msg = m[3];
      // the next lines show where: "l.12 \foo" and its continuation
      const ctx = lines.slice(i + 1, i + 4).find((x) => /^l\.\d+/.test(x));
      add({ level: "error", file: relInProject(dir, m[1]) || m[1], line: Number(m[2]), msg: msg.replace(/\s+/g, " ").trim(), context: ctx ? ctx.replace(/^l\.\d+\s?/, "").trim().slice(0, 160) : undefined });
      continue;
    }
    if (/^! /.test(l)) { add({ level: "error", msg: l.slice(2).trim() }); continue; }
    m = l.match(/^(?:LaTeX|Package (\S+)|Class (\S+)) Warning: (.*)$/);
    if (m) {
      let msg = m[3];
      for (let j = i + 1; j < i + 6 && lines[j] && /^\(\S*\)\s+|^\s{2,}/.test(lines[j]); j++) msg += " " + lines[j].replace(/^\(\S*\)\s+/, "").trim();
      const ln = msg.match(/on input line (\d+)/);
      add({ level: "warning", line: ln ? Number(ln[1]) : undefined, msg: (m[1] || m[2] ? `${m[1] || m[2]}: ` : "") + msg.replace(/\s+/g, " ").trim(), file: files.at(-1) });
      continue;
    }
    m = l.match(/^(Overfull|Underfull) \\[hv]box (.*?)(?: in paragraph at lines (\d+)--(\d+)| detected at line (\d+))/);
    if (m) { add({ level: "typesetting", line: Number(m[3] || m[5]), msg: `${m[1]} box ${m[2].trim()}`, file: files.at(-1) }); continue; }
    for (const fm of l.matchAll(/\((\.{0,2}\/[^\s()]+\.tex)/g)) { const r = relInProject(dir, fm[1]); if (r) files.push(r); }
  }
  return issues;
}

const STARTER = (title) => `\\documentclass[11pt]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage{graphicx}
\\usepackage{hyperref}

\\title{${title.replace(/[\\{}$&#^_%~]/g, "")}}
\\author{}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
A short summary of the document.
\\end{abstract}

\\section{Introduction}
Start writing here.

\\end{document}
`;
