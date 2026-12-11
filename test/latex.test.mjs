// Projects, saving, and review of the assistant's edits (no TeX installation needed).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Latex, parseLog } from "../lib/latex.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ilx-latex-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const latex = new Latex({ home: path.join(tmp, "data"), log: () => {} });
fs.mkdirSync(path.join(tmp, "data"));

test("a new project gets a starter document", () => {
  const p = latex.open({ dir: tmp, create: true, name: "paper" });
  assert.equal(p.main, "main.tex");
  assert.match(fs.readFileSync(path.join(tmp, "paper/main.tex"), "utf8"), /\\documentclass/);
});

test("paths can't leave the project folder", () => {
  const p = latex.projects[0];
  assert.throws(() => latex.read(p.id, "../../etc/passwd"));
});

test("edits made during a turn become a review, and accepting clears it", () => {
  const p = latex.projects[0], file = path.join(p.dir, "main.tex");
  const before = fs.readFileSync(file, "utf8");
  latex.reviewArm(p.id);
  fs.writeFileSync(file, before.replace("Start writing here.", "Begin here."));
  latex.reviewScan(p.id);
  latex.reviewDisarm(p.id);
  assert.deepEqual(latex.reviewList(p.id), ["main.tex"]);
  assert.equal(latex.reviewBase(p.id, "main.tex"), before);
  latex.reviewSet(p.id, "main.tex", null);
  assert.deepEqual(latex.reviewList(p.id), []);
});

test("compile errors are read from the log", () => {
  const issues = parseLog("./main.tex:12: Undefined control sequence.\nl.12 \\foo\n\nLaTeX Warning: Reference `x' on page 1 undefined on input line 3.\n", tmp);
  assert.equal(issues[0].level, "error");
  assert.equal(issues[0].line, 12);
  assert.equal(issues[1].level, "warning");
});
