// What the editor can suggest from the project itself: macros, environments, labels and citation
// keys. Read from the files the document really uses (followed from the main file through \input,
// its local class and packages, and its .bib files), so old copies in the folder don't get in the way.
import path from "node:path";

const uncomment = (s) => s.replace(/(^|[^\\])%.*$/gm, "$1");
// The {...} group starting at i (nested braces included), without its outer braces.
function group(s, i) {
  while (/\s/.test(s[i] || "")) i++;
  if (s[i] !== "{") return null;
  for (let k = i, n = 0; k < s.length && k < i + 4000; k++) {
    if (s[k] === "\\") { k++; continue; }
    if (s[k] === "{") n++; else if (s[k] === "}" && !--n) return { text: s.slice(i + 1, k), end: k + 1 };
  }
  return null;
}
const short = (s, n) => { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

export function parseTex(src) {
  const s = uncomment(src), macros = new Map(), envs = new Set(), labels = [], bibitems = [];
  const add = (name, args, body) => { if (!macros.has(name)) macros.set(name, { name, args: Math.max(0, Math.min(9, args || 0)), body: short(body, 48) }); };
  let m;
  // \newcommand{\x}[2][default]{...}, \renewcommand*\x{...}, \DeclareRobustCommand...
  const cmd = /\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand)\*?\s*(?:\{\s*\\([a-zA-Z]+)\s*\}|\\([a-zA-Z]+)(?![a-zA-Z@]))\s*(?:\[(\d)\])?\s*(\[[^\]]*\])?/g;
  while ((m = cmd.exec(s))) add(m[1] || m[2], (Number(m[3]) || 0) - (m[4] ? 1 : 0), group(s, cmd.lastIndex)?.text);
  // \NewDocumentCommand{\x}{s O{..} m m}{...}: one {} per "m" (mandatory) argument
  const doc = /\\(?:New|Renew|Provide|Declare)(?:Expandable)?DocumentCommand\s*(?:\{\s*\\([a-zA-Z]+)\s*\}|\\([a-zA-Z]+)(?![a-zA-Z@]))/g;
  while ((m = doc.exec(s))) {
    const spec = group(s, doc.lastIndex);
    add(m[1] || m[2], (spec?.text.replace(/\{[^{}]*\}/g, "").match(/m/g) || []).length, spec && group(s, spec.end)?.text);
  }
  const op = /\\DeclareMathOperator\*?\s*\{?\s*\\([a-zA-Z]+)\s*\}?/g;
  while ((m = op.exec(s))) add(m[1], 0, group(s, op.lastIndex)?.text);
  const pair = /\\DeclarePairedDelimiter(?:X|XPP)?\s*\{?\s*\\([a-zA-Z]+)\s*\}?/g;
  while ((m = pair.exec(s))) add(m[1], 1, "paired delimiter");
  // \def\x#1#2{...}
  const def = /\\[egx]?def\s*\\([a-zA-Z]+)(?![a-zA-Z@])((?:#\d)*)/g;
  while ((m = def.exec(s))) add(m[1], m[2].length / 2, group(s, def.lastIndex)?.text);
  for (m of s.matchAll(/\\let\s*\\([a-zA-Z]+)(?![a-zA-Z@])\s*=?\s*(\\[a-zA-Z@]+|.)/g)) add(m[1], 0, m[2]);
  for (m of s.matchAll(/\\(?:(?:re)?newenvironment|newtheorem|(?:New|Renew|Provide|Declare)DocumentEnvironment|newtcolorbox|newtcbtheorem|newlist)\*?\s*(?:\[[^\]]*\]\s*)?\{([a-zA-Z*]+)\}/g)) envs.add(m[1]);
  for (m of s.matchAll(/\\declaretheorem\s*(?:\[[^\]]*\])?\s*\{([a-zA-Z*,\s]+)\}/g)) for (const e of m[1].split(",")) if (e.trim()) envs.add(e.trim());
  for (m of s.matchAll(/\\label(?:\[[^\]]*\])?\{([^{}#\\]+)\}/g)) labels.push(m[1].trim());
  for (m of s.matchAll(/(?:^|[[,\s])label\s*=\s*\{?([a-zA-Z]+:[^{},\]\s#\\]+)/g)) labels.push(m[1]); // lstlisting, frames
  for (m of s.matchAll(/\\bibitem(?:\[(?:[^[\]{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\])?\s*\{([^{}#\\]+)\}/g)) bibitems.push(m[1].trim());
  // files this one brings in
  const uses = { tex: [], pkg: [], bib: [] };
  const list = (x) => x.split(",").map((y) => y.trim()).filter(Boolean);
  for (m of s.matchAll(/\\(?:input|include|subfile|subfileinclude|InputIfFileExists)\s*\{([^{}#]+)\}/g)) uses.tex.push(m[1].trim());
  for (m of s.matchAll(/\\(?:sub)?import\*?\s*\{([^{}#]*)\}\s*\{([^{}#]+)\}/g)) uses.tex.push(path.posix.join(m[1].trim(), m[2].trim()));
  for (m of s.matchAll(/\\(documentclass|LoadClass|usepackage|RequirePackage)(?:WithOptions)?\s*(?:\[[^\]]*\])?\s*\{([^{}#]+)\}/g)) for (const x of list(m[2])) uses.pkg.push(x + (/lass$/.test(m[1]) ? ".cls" : ".sty"));
  for (m of s.matchAll(/\\(?:bibliography|addbibresource)\s*(?:\[[^\]]*\])?\s*\{([^{}#]+)\}/g)) for (const x of list(m[1])) uses.bib.push(/\.bib$/i.test(x) ? x : `${x}.bib`);
  return { macros: [...macros.values()], envs: [...envs], labels, bibitems, uses };
}

export function parseBib(src) {
  const out = [];
  const re = /^[ \t]*@(\w+)\s*[{(]\s*([^,\s{}()]+)\s*,/gm;
  const heads = [...src.matchAll(re)].filter((m) => !/^(string|comment|preamble)$/i.test(m[1]));
  heads.forEach((m, i) => {
    const body = src.slice(m.index + m[0].length, Math.min(heads[i + 1]?.index ?? src.length, m.index + 6000));
    const field = (k) => { const f = body.match(new RegExp(`(?:^|[,\\s])${k}\\s*=\\s*`, "i")); if (!f) return ""; const at = f.index + f[0].length; return (group(body, at)?.text ?? body.slice(at).match(/^"([^"]*)"|^[\w-]+/)?.slice(0, 2).reverse().find(Boolean) ?? "").replace(/^"|"$|[{}]/g, ""); };
    const who = field("author").split(/\s+and\s+/i), last = (a) => (a.includes(",") ? a.split(",")[0] : a.trim().split(/\s+/).pop() || "").trim();
    const year = field("year") || field("date").slice(0, 4);
    out.push({ key: m[2], by: short(`${last(who[0] || "")}${who.length > 1 ? " et al." : ""} ${year}`, 40), title: short(field("title"), 90) });
  });
  return out;
}

// files: project paths; read(rel) -> text or null; main: the main file; also: a file to include
// whether or not the document uses it (the one open in the editor).
export function projectSymbols({ files, read, main, also }) {
  const all = new Set(files), byBase = new Map();
  for (const f of files) { const b = path.posix.basename(f); if (!byBase.has(b) || f.length < byBase.get(b).length) byBase.set(b, f); }
  const seen = new Set(), macros = new Map(), envs = new Set(), labels = new Map(), cites = new Map(), bibs = new Set();
  const mainDir = path.posix.dirname(main || "");
  const find = (name, from, ext) => {
    if (!path.posix.extname(name) || (ext && !all.has(name) && !name.toLowerCase().endsWith(ext))) name += ext || "";
    for (const d of ["", mainDir, path.posix.dirname(from)]) { const f = path.posix.normalize(path.posix.join(d, name)); if (all.has(f)) return f; }
    return null;
  };
  let everything = !all.has(main);
  const visit = (rel) => {
    if (!rel || seen.has(rel) || seen.size > 400) return;
    seen.add(rel);
    const p = read(rel);
    if (!p) return;
    const code = /\.(sty|cls)$/i.test(rel);
    for (const x of p.macros) { const old = macros.get(x.name); if (!old || (old.pkg && !code)) macros.set(x.name, { ...x, file: rel, pkg: code || undefined }); }
    for (const e of p.envs) envs.add(e);
    if (!code) for (const l of p.labels) if (!labels.has(l)) labels.set(l, rel);
    for (const k of p.bibitems) if (!cites.has(k)) cites.set(k, { key: k });
    for (const t of p.uses.tex) { if (t.includes("\\")) everything ||= !code; else visit(find(t, rel, ".tex")); }
    for (const t of p.uses.pkg) visit(find(t, rel) || byBase.get(path.posix.basename(t)));
    for (const t of p.uses.bib) { const f = find(t, rel); if (f) bibs.add(f); }
  };
  visit(all.has(main) ? main : null);
  if (also && all.has(also) && /\.(tex|sty|cls|ltx)$/i.test(also)) visit(also);
  if (everything) for (const f of files) if (/\.(tex|ltx)$/i.test(f)) visit(f); // paths built from macros, or no main file
  for (const f of bibs.size ? bibs : files.filter((x) => /\.bib$/i.test(x)).slice(0, 20)) for (const c of read(f) || []) if (!cites.get(c.key)?.title) cites.set(c.key, c);
  return { macros: [...macros.values()].slice(0, 3000), envs: [...envs], labels: [...labels].map(([label, file]) => ({ label, file })), cites: [...cites.values()].slice(0, 10000) };
}
