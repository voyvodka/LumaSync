// Where a build keeps its files, and the guard that keeps a measured run out of the user's own.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TAURI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "src-tauri");
const identifierIn = (file) => JSON.parse(readFileSync(path.join(TAURI, file), "utf8")).identifier;

export const BENCH_CONFIG = path.join(TAURI, "tauri.bench.conf.json");
export const REAL_IDENTIFIER = identifierIn("tauri.conf.json");
export const BENCH_IDENTIFIER = identifierIn("tauri.bench.conf.json");
export const STATE_FILE = "shell-state.json";

/** The folders Tauri gives `identifier` on Windows. */
export function foldersOf(identifier, env = process.env) {
  if (!env.APPDATA || !env.LOCALAPPDATA) throw new Error("refused: Windows does not say where settings are kept");
  return {
    data: path.join(env.APPDATA, identifier),
    logs: path.join(env.LOCALAPPDATA, identifier, "logs"),
  };
}

/** One spelling for a folder, whether it is there yet or not: links followed, and no case where the
 *  system knows none. */
function resolved(folder) {
  let existing = path.resolve(folder);
  const missing = [];
  while (!existsSync(existing) && path.dirname(existing) !== existing) {
    missing.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  const real = path.join(realpathSync.native(existing), ...missing);
  return process.platform === "linux" ? real : real.toLowerCase();
}

function isWithin(folder, parent) {
  const way = path.relative(parent, folder);
  return way === "" || (!way.startsWith("..") && !path.isAbsolute(way));
}

/**
 * Throws unless `folder` is `bench` itself, and that is neither the installed app's folder nor inside
 * it nor around it. Asked before anything is written, and again of what the program says it uses.
 */
export function refuseRealFolder(folder, { bench, real }) {
  const [asked, ours, theirs] = [folder, bench, real].map(resolved);
  if (isWithin(asked, theirs) || isWithin(theirs, asked)) {
    throw new Error("refused: these are the settings of the installed LumaSync");
  }
  if (asked !== ours) throw new Error("refused: this is not the bench's own folder");
}

/** Throws where the two builds are one to the system: same folders, same keychain, same lights. */
export function refuseSharedIdentity(bench = BENCH_IDENTIFIER, real = REAL_IDENTIFIER) {
  if (!bench || bench.toLowerCase() === real.toLowerCase()) {
    throw new Error("refused: the bench build has no identifier of its own");
  }
}

/** The settings folder a started program names in its log, or `null` while it has not. */
export function folderInLog(log) {
  const named = /\[shell-state\] settings live in (.+)/.exec(log)?.[1].trim();
  return named === undefined ? null : path.dirname(named);
}

/** What must be the same after a run as before it; `null` for a file that is not there. */
export function fingerprint(file) {
  if (!existsSync(file)) return null;
  const { mtimeMs, size } = statSync(file);
  return { mtimeMs, size, sha256: createHash("sha256").update(readFileSync(file)).digest("hex") };
}

export function isUntouched(before, after) {
  return JSON.stringify(before) === JSON.stringify(after);
}
