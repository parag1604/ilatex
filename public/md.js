// Markdown + math rendering for transcript text.
// Pipeline: pull math out (so markdown can't mangle it) → marked → DOMPurify →
// put KaTeX-rendered math back in. Untrusted HTML never reaches the page unsanitized.
import { Marked } from "/vendor/marked.esm.js";
import DOMPurify from "/vendor/purify.es.mjs";
import katex from "/vendor/katex.mjs";

const marked = new Marked({ gfm: true, breaks: true });

// Links open in a new tab and never leak the opener.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A" && node.getAttribute("href")) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

const PH = (i) => `${i}`;
const PH_RE = /(\d+)/g;

const ENV_RE = /\\begin\{(equation|align|alignat|gather|multline|flalign|eqnarray)(\*?)\}([\s\S]+?)\\end\{\1\2\}/g;
// KaTeX lacks multline, flalign and eqnarray: swap in the closest environment it has.
function texEnv(env, star, body, whole) {
  if (env === "multline") return `\\begin{gather${star}}${body}\\end{gather${star}}`;
  if (env === "flalign") return `\\begin{align${star}}${body}\\end{align${star}}`;
  if (env === "eqnarray") return `\\begin{array}{rcl}${body}\\end{array}`;
  return whole;
}

// Splits text into code (left untouched) and prose (scanned for math).
function extractMath(src) {
  const math = [];
  const keep = (tex, display) => { math.push({ tex, display }); return PH(math.length - 1); };
  const prose = (s) => s
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => keep(t, true))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => keep(t, true))
    // a bare \begin{align}…\end{align} (and friends) outside any delimiters is display math too
    .replace(ENV_RE, (whole, env, star, body) => keep(texEnv(env, star, body, whole), true))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => keep(t, false))
    // $x$: no space just inside the dollars, closing $ not followed by a digit (so "$5 and $10" stays text)
    .replace(/(^|[^\\$])\$(?!\s)([^$\n]+?)(?<![\s\\])\$(?!\d)/g, (_, pre, t) => pre + keep(t, false));
  // fenced blocks, then inline code spans
  const out = src.split(/(^ {0,3}(?:```|~~~)[^\n]*\n[\s\S]*?(?:\n {0,3}(?:```|~~~)[ \t]*(?=\n|$)|$))/m)
    .map((part, i) => i % 2 ? part : part.split(/(`+[^`]*?`+)/).map((p, j) => j % 2 ? p : prose(p)).join(""))
    .join("");
  return { out, math };
}

function mathNode(m) {
  const el = document.createElement(m.display ? "div" : "span");
  el.className = m.display ? "math-display" : "math-inline";
  try {
    katex.render(m.tex.replace(/\\label\{[^}]*\}/g, ""), el, { displayMode: m.display, throwOnError: false, trust: false, strict: "ignore", output: "htmlAndMathml" });
  } catch {
    el.textContent = m.display ? `$$${m.tex}$$` : `$${m.tex}$`;
  }
  return el;
}

function restoreMath(root, math) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const hits = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue.includes("")) hits.push(n);
  for (const n of hits) {
    const inCode = n.parentElement?.closest("code, pre");
    const frag = document.createDocumentFragment();
    let last = 0;
    n.nodeValue.replace(PH_RE, (whole, i, at) => {
      frag.append(n.nodeValue.slice(last, at));
      const m = math[Number(i)];
      frag.append(!m ? "" : inCode ? (m.display ? `$$${m.tex}$$` : `$${m.tex}$`) : mathNode(m));
      last = at + whole.length;
      return whole;
    });
    frag.append(n.nodeValue.slice(last));
    n.replaceWith(frag);
  }
  // A display equation alone in a paragraph: drop the wrapper <p>.
  for (const d of root.querySelectorAll("p > .math-display:only-child")) {
    if (d.parentElement.childNodes.length === 1) d.parentElement.replaceWith(d);
  }
}

// Copying a selection that includes rendered math puts the TeX on the clipboard, not the glyphs.
document.addEventListener("copy", (ev) => {
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return;
  const r = sel.getRangeAt(0).cloneRange();
  const whole = (n) => (n.nodeType === 1 ? n : n.parentElement)?.closest(".katex-display, .katex");
  const a = whole(r.startContainer), b = whole(r.endContainer);
  if (a) r.setStartBefore(a);
  if (b) r.setEndAfter(b);
  const frag = r.cloneContents();
  if (!frag.querySelector(".katex")) return;
  const tex = (k) => k.querySelector('annotation[encoding="application/x-tex"]')?.textContent.trim() ?? k.textContent;
  for (const k of frag.querySelectorAll(".katex-display")) k.replaceWith(`$$${tex(k)}$$`);
  for (const k of frag.querySelectorAll(".katex")) k.replaceWith(`$${tex(k)}$`);
  // innerText needs a laid-out element to keep line breaks between blocks
  const box = document.createElement("div");
  box.className = "md";
  box.style.cssText = "position:fixed;left:-99999px;top:0;width:800px";
  box.append(frag);
  document.body.append(box);
  ev.clipboardData.setData("text/plain", box.innerText.replace(/\n{3,}/g, "\n\n").trim());
  box.remove();
  ev.preventDefault();
});

// Returns a DOM element with the rendered markdown.
export function renderMarkdown(text, cls = "md") {
  const box = document.createElement("div");
  box.className = cls;
  try {
    const { out, math } = extractMath(String(text || ""));
    const html = DOMPurify.sanitize(marked.parse(out), { USE_PROFILES: { html: true }, FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select"] });
    box.innerHTML = html; // sanitized above
    restoreMath(box, math);
    for (const t of box.querySelectorAll("table")) { const w = document.createElement("div"); w.className = "md-table"; t.replaceWith(w); w.append(t); }
  } catch {
    box.textContent = String(text || "");
    box.classList.add("plain");
  }
  return box;
}
