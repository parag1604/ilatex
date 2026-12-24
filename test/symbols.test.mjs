// What the editor suggests from a project: macros, environments, labels and citation keys.
import test from "node:test";
import assert from "node:assert/strict";
import { parseTex, parseBib, projectSymbols } from "../lib/symbols.mjs";

test("macros in their different forms, with how many {} they take", () => {
  const m = Object.fromEntries(parseTex(String.raw`
\newcommand{\method}{\textsc{Foo}\xspace}
\newcommand\two[2]{#1 #2}
\renewcommand*{\opt}[2][x]{#1#2}
\DeclareMathOperator*{\argmax}{arg\,max}
\NewDocumentCommand{\nd}{s O{a m} m m}{#1}
\def\dd#1#2{x}
\let\eps\varepsilon
% \newcommand{\commented}{no}
\newcommand{\in@ternal}{no} 50\% \newcommand{\after}{yes}
`).macros.map((x) => [x.name, x.args]));
  assert.deepEqual(m, { method: 0, two: 2, opt: 1, argmax: 0, nd: 2, dd: 2, eps: 0, after: 0 });
});

test("bib entries: keys, authors and titles; not @string or @comment", () => {
  const b = parseBib(`@string{x = "y"}\n@comment{z, }\n@article{doe2024,\n  title = {The {Big} Paper},\n  author = {Doe, Jane and Roe, R.},\n  year = 2024\n}\n@misc{solo, author="Ann Lee", booktitle={No}, year="2020"}`);
  assert.deepEqual(b, [{ key: "doe2024", by: "Doe et al. 2024", title: "The Big Paper" }, { key: "solo", by: "Lee 2020", title: "" }]);
});

test("only files the document uses count, plus the open one", () => {
  const src = {
    "main.tex": String.raw`\documentclass{own}\usepackage{amsmath,helper}\input{sections/a}\bibliography{refs}\label{sec:main}`,
    "own.cls": String.raw`\newcommand{\fromclass}{x}\label{no}`, "vendor/helper.sty": String.raw`\newcommand{\helper}[1]{x}\input{\weird/path}`,
    "sections/a.tex": String.raw`\newcommand{\mine}{x}\label{fig:a}\newtheorem{claim}{Claim}`,
    "archive/old.tex": String.raw`\newcommand{\stale}{x}\label{fig:old}`, "refs.bib": "@article{k1,\n title={T}\n}", "old.bib": "@article{k2,\n title={T}\n}",
  };
  const read = (f) => (f.endsWith(".bib") ? parseBib : parseTex)(src[f]);
  const get = (also) => projectSymbols({ files: Object.keys(src), read, main: "main.tex", also });
  const s = get();
  assert.deepEqual(s.macros.map((m) => m.name).sort(), ["fromclass", "helper", "mine"]);
  assert.deepEqual(s.labels, [{ label: "sec:main", file: "main.tex" }, { label: "fig:a", file: "sections/a.tex" }].sort((a, b) => s.labels.findIndex((x) => x.label === a.label) - s.labels.findIndex((x) => x.label === b.label)));
  assert.deepEqual(s.envs, ["claim"]);
  assert.deepEqual(s.cites.map((c) => c.key), ["k1"]);
  assert.ok(get("archive/old.tex").macros.some((m) => m.name === "stale"));
});
