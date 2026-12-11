// Compiles a real document (needs latexmk; run in CI, or locally with `node --test test/compile.ci.mjs`).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Latex } from "../lib/latex.mjs";

test("a new project compiles to a PDF, and a broken one reports the error line", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ilx-compile-"));
  fs.mkdirSync(path.join(tmp, "data"));
  const latex = new Latex({ home: path.join(tmp, "data"), log: () => {} });
  assert.ok(latex.available, "latexmk not found");
  const p = latex.open({ dir: tmp, create: true, name: "doc" });
  const ok = await latex.compile(p.id);
  assert.equal(ok.ok, true, JSON.stringify(ok.issues));
  assert.ok(fs.statSync(latex.pdf(p.id)).size > 1000);
  const main = path.join(p.dir, "main.tex");
  fs.writeFileSync(main, fs.readFileSync(main, "utf8").replace("Start writing here.", "Start \\undefinedmacro here."));
  const bad = await latex.compile(p.id);
  const err = bad.issues.find((i) => i.level === "error");
  assert.ok(err && err.line > 0, JSON.stringify(bad.issues));
  fs.rmSync(tmp, { recursive: true, force: true });
});
