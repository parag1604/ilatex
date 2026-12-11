// iLaTeX — the page: log in, then the project list (#/latex) or an open project (#/latex/<id>).
import * as ui from "/ui.js";
import { mountLatex, unmountLatex } from "/latex.js";

const $app = document.getElementById("app");
const { h, api } = ui;
const ctx = { ...ui, usageRing: ui.usageRing, appMenu: ui.appMenu };

function showLogin() {
  unmountLatex();
  const err = h("div", { class: "error" });
  const pw = h("input", { type: "password", placeholder: "Password", autocomplete: "current-password", required: true });
  const form = h("form", { class: "login", onsubmit: async (e) => {
    e.preventDefault(); err.textContent = "";
    try { await api("/api/login", { method: "POST", body: { password: pw.value } }); pw.value = ""; boot(); }
    catch (ex) { err.textContent = ex.message; }
  } }, h("img", { class: "login-logo", src: "/icon.svg", alt: "" }), h("h1", { text: "iLaTeX" }), h("p", { class: "login-sub", text: "LaTeX with an AI assistant, on your own computer." }), pw, h("button", { class: "btn primary", type: "submit", text: "Log in" }), err);
  $app.replaceChildren(h("div", { class: "login-wrap" }, form));
  pw.focus();
}
ui.setLoggedOutHandler(showLogin);

function route() {
  const m = location.hash.match(/^#\/latex(?:\/([0-9a-f]{12}))?$/);
  if (!m) { location.replace("#/latex"); return; }
  mountLatex(ctx, $app, m[1]);
}

async function boot() {
  try { ui.state.app = await api("/api/app"); } catch { return; } // not logged in: the login form shows
  ui.loadModels();
  route();
}
window.addEventListener("hashchange", () => { if (ui.state.app && Object.keys(ui.state.app).length) route(); });

// The on-screen keyboard (phones): drop the bottom safe-area padding while it is open.
if (window.visualViewport) {
  const kb = () => document.documentElement.classList.toggle("kb-open", window.innerHeight - visualViewport.height > 120);
  visualViewport.addEventListener("resize", kb);
}
boot();
