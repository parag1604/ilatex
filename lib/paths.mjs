// Paths inside a project folder. Symlinks are resolved before checking, so nothing can reach outside.
import fs from "node:fs";
import path from "node:path";

const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
const inside = (root, p) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

// Absolute path of `rel` inside `cwd`, or null if it would leave the folder.
export function resolveIn(cwd, rel = "") {
  const root = real(cwd);
  if (!root || String(rel).includes("\0")) return null;
  const p = real(path.resolve(root, String(rel || ".").replace(/^\/+/, "")));
  return p && inside(root, p) ? { root, abs: p, rel: path.relative(root, p) } : null;
}
