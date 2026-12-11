// One-time setup: sets the login password and writes config.json (in ~/.config/ilatex, or
// $ILATEX_HOME). Re-run any time to change the password; other settings are kept.
//   npm run setup                 asks for a password
//   npm run setup -- --lan        also listens on your local network, with a self-signed certificate
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hashPassword } from "./lib/auth.mjs";
import { makeCerts, lanAddresses } from "./lib/certs.mjs";

const DATA = process.env.ILATEX_HOME || path.join(os.homedir(), ".config", "ilatex");
fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
fs.chmodSync(DATA, 0o700);
const CONFIG_PATH = path.join(DATA, "config.json");
const cfg = fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) : {};

function askHidden(q) {
  const stdin = process.stdin;
  if (!stdin.isTTY) { askHidden.lines ??= fs.readFileSync(0, "utf8").split(/\r?\n/); return Promise.resolve(askHidden.lines.shift() ?? ""); }
  return new Promise((resolve) => {
    process.stdout.write(q);
    let buf = "";
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding("utf8");
    const done = (val) => { stdin.setRawMode(false); stdin.pause(); stdin.removeListener("data", onData); process.stdout.write("\n"); if (val === null) process.exit(130); resolve(val); };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return done(buf);
        if (ch === "\u0003" || ch === "\u0004") return done(null);
        if (ch === "\u007f" || ch === "\b") { if (buf.length) { buf = buf.slice(0, -1); process.stdout.write("\b \b"); } }
        else if (ch >= " ") { buf += ch; process.stdout.write("*"); }
      }
    };
    stdin.on("data", onData);
  });
}

let pw = process.env.ILATEX_PASSWORD;
if (!pw) {
  pw = await askHidden("Login password (min 10 chars): ");
  if (pw !== await askHidden("Repeat password: ")) { console.error("Passwords don't match."); process.exit(1); }
}
if (pw.length < 10) { console.error("Use at least 10 characters."); process.exit(1); }
cfg.password = hashPassword(pw);
cfg.port ??= 8766;

if (process.argv.includes("--lan")) {
  const certDir = path.join(DATA, "certs");
  if (!fs.existsSync(path.join(certDir, "chain.pem"))) console.log(`Made a certificate for: ${makeCerts(certDir).sans.join(", ")}`);
  cfg.host = "0.0.0.0";
  cfg.tls = { key: "certs/key.pem", cert: "certs/chain.pem" };
  const nets = lanAddresses().map((a) => a.split(".").slice(0, 3).join(".") + ".0/24");
  cfg.allowedCidrs = [...new Set(["127.0.0.1/32", "::1/128", ...nets])];
} else {
  cfg.host ??= "127.0.0.1";
  cfg.allowedCidrs ??= ["127.0.0.1/32", "::1/128"];
}
cfg.endpoints ??= [];
fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
console.log(`Saved ${CONFIG_PATH}\nStart with:  npm start   →  ${cfg.tls ? "https" : "http"}://${cfg.host === "0.0.0.0" ? "localhost" : cfg.host}:${cfg.port}`);
