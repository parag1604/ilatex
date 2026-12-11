// Password login, session cookies, brute-force lockout, and network allowlist.
import crypto from "node:crypto";
import fs from "node:fs";

const COOKIE = "ilx_sid";
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
const MAX_FAILS_PER_IP = 5;
const IP_LOCK_MS = 15 * 60 * 1000;
const MAX_FAILS_GLOBAL_PER_HOUR = 20;

export function hashPassword(password, saltHex = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), 64, { N: 1 << 15, r: 8, p: 1, maxmem: 64 << 20 });
  return { salt: saltHex, hash: hash.toString("hex") };
}

function verifyPassword(password, cfg) {
  const { hash } = hashPassword(password, cfg.salt);
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(cfg.hash, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- IP allowlist (CIDR) ----------
function ipToBigInt(ip) {
  if (ip.includes(".") && !ip.includes(":")) {
    return { v: 4, n: ip.split(".").reduce((acc, p) => (acc << 8n) + BigInt(Number(p)), 0n) };
  }
  // IPv6: expand ::
  let [head, tail] = ip.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined && tail !== "" ? tail.split(":") : [];
  const fill = tail !== undefined ? Array(8 - h.length - t.length).fill("0") : [];
  const parts = [...h, ...fill, ...t];
  return { v: 6, n: parts.reduce((acc, p) => (acc << 16n) + BigInt(parseInt(p || "0", 16)), 0n) };
}

export function normalizeIp(ip = "") {
  return ip.startsWith("::ffff:") && ip.includes(".") ? ip.slice(7) : ip;
}

export function ipAllowed(rawIp, cidrs) {
  const ip = normalizeIp(rawIp);
  let addr;
  try { addr = ipToBigInt(ip); } catch { return false; }
  for (const c of cidrs) {
    const [base, bitsStr] = c.split("/");
    let b;
    try { b = ipToBigInt(base); } catch { continue; }
    if (b.v !== addr.v) continue;
    const width = addr.v === 4 ? 32 : 128;
    const bits = bitsStr === undefined ? width : Number(bitsStr);
    const shift = BigInt(width - bits);
    if ((addr.n >> shift) === (b.n >> shift)) return true;
  }
  return false;
}

// ---------- sessions ----------
export class Auth {
  constructor(cfg, log, storePath) {
    this.cfg = cfg;
    this.log = log;
    this.storePath = storePath; // logins survive restarts; only token hashes are stored
    this.sessions = new Map(); // sha256(token) -> {created, lastSeen, ip}
    try {
      const saved = JSON.parse(fs.readFileSync(storePath, "utf8"));
      for (const [k, v] of Object.entries(saved)) if (Date.now() - v.created < SESSION_TTL_MS) this.sessions.set(k, v);
    } catch {}
    this.ipFails = new Map(); // ip -> {count, lockedUntil}
    this.globalFails = []; // timestamps
  }

  key(tok) { return crypto.createHash("sha256").update(tok).digest("hex"); }

  save() {
    if (!this.storePath) return;
    try {
      fs.writeFileSync(this.storePath, JSON.stringify(Object.fromEntries(this.sessions)), { mode: 0o600 });
    } catch (e) { this.log(`could not save logins: ${e.message}`); }
  }

  parseCookies(req) {
    const out = {};
    for (const part of (req.headers.cookie || "").split(";")) {
      const i = part.indexOf("=");
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  }

  isAuthed(req) {
    const tok = this.parseCookies(req)[COOKIE];
    if (!tok) return false;
    const k = this.key(tok);
    const s = this.sessions.get(k);
    if (!s) return false;
    if (Date.now() - s.created > SESSION_TTL_MS) { this.sessions.delete(k); this.save(); return false; }
    s.lastSeen = Date.now();
    return true;
  }

  // returns {ok, status, error, cookie}
  login(req, password) {
    const ip = normalizeIp(req.socket.remoteAddress);
    const now = Date.now();
    const f = this.ipFails.get(ip);
    if (f && f.lockedUntil > now) {
      return { ok: false, status: 429, error: `Too many attempts. Try again in ${Math.ceil((f.lockedUntil - now) / 60000)} min.` };
    }
    this.globalFails = this.globalFails.filter((t) => now - t < 3600_000);
    if (this.globalFails.length >= MAX_FAILS_GLOBAL_PER_HOUR) {
      return { ok: false, status: 429, error: "Login temporarily disabled after too many failed attempts. Try again later." };
    }
    if (typeof password !== "string" || password.length > 1024 || !verifyPassword(password, this.cfg.password)) {
      const rec = f && f.lockedUntil <= now && f.count >= MAX_FAILS_PER_IP ? { count: 0, lockedUntil: 0 } : (f || { count: 0, lockedUntil: 0 });
      rec.count += 1;
      if (rec.count >= MAX_FAILS_PER_IP) rec.lockedUntil = now + IP_LOCK_MS;
      this.ipFails.set(ip, rec);
      this.globalFails.push(now);
      this.log(`login FAILED from ${ip} (${rec.count})`);
      return { ok: false, status: 401, error: "Wrong password." };
    }
    this.ipFails.delete(ip);
    const tok = crypto.randomBytes(32).toString("base64url");
    this.sessions.set(this.key(tok), { created: now, lastSeen: now, ip });
    this.save();
    this.log(`login ok from ${ip}`);
    return {
      ok: true,
      cookie: `${COOKIE}=${tok}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`,
    };
  }

  logout(req) {
    const tok = this.parseCookies(req)[COOKIE];
    if (tok) { this.sessions.delete(this.key(tok)); this.save(); }
    return `${COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;
  }
}
