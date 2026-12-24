#!/usr/bin/env node
// Fails when a Linux build needs a newer glibc than the systems it is promised for. The build
// host sets that floor silently: the program builds, starts there, and cannot load elsewhere.
//
//   node scripts/verify/glibc-floor.mjs --max 2.35 <file or folder>...
import { spawnSync } from "node:child_process";
import { closeSync, lstatSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const older = (a, b) => {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  }
  return false;
};

/** The newest `GLIBC_x.y` an `objdump -T` listing names, or null for a file that names none. */
export function newestGlibc(listing) {
  let newest = null;
  for (const [, version] of listing.matchAll(/\bGLIBC_(\d+(?:\.\d+)+)\b/g)) {
    if (newest === null || older(newest, version)) newest = version;
  }
  return newest;
}

/** Files that need more than `max`, given `[file, listing]` pairs. */
export function aboveFloor(max, listings) {
  return listings
    .map(([file, listing]) => ({ file, needs: newestGlibc(listing) }))
    .filter(({ needs }) => needs !== null && older(max, needs));
}

function isElf(file) {
  const fd = openSync(file, "r");
  try {
    const magic = Buffer.alloc(4);
    return readSync(fd, magic, 0, 4, 0) === 4 && magic.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
  } finally {
    closeSync(fd);
  }
}

/** Regular files only: an AppDir links into itself, and a linked file is listed under its own name. */
export function elfFiles(path) {
  const stat = lstatSync(path);
  if (stat.isDirectory()) return readdirSync(path).flatMap((name) => elfFiles(join(path, name)));
  return stat.isFile() && isElf(path) ? [path] : [];
}

function dynamicSymbols(file) {
  const { status, stdout, stderr, error } = spawnSync("objdump", ["-T", file], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (status === 0) return stdout;
  // A static program brings its own libc, and objdump calls that an error.
  if (stderr?.includes("not a dynamic object")) return "";
  throw new Error(`objdump failed on ${file}: ${error?.message ?? stderr}`);
}

function main() {
  const [flag, max, ...paths] = process.argv.slice(2);
  if (flag !== "--max" || !/^\d+(\.\d+)+$/.test(max ?? "") || paths.length === 0) {
    console.error("::error::usage: glibc-floor.mjs --max 2.35 <file or folder>...");
    process.exit(1);
  }
  const files = paths.flatMap((path) => {
    const found = elfFiles(path);
    if (found.length === 0) {
      console.error(`::error::no ELF file at ${path}, so nothing was checked`);
      process.exit(1);
    }
    return found;
  });
  const listings = files.map((file) => [file, dynamicSymbols(file)]);
  const problems = aboveFloor(max, listings);
  for (const { file, needs } of problems) console.error(`::error::${file} needs glibc ${needs}, above ${max}`);
  if (problems.length > 0) process.exit(1);
  console.log(`${files.length} files need glibc ${newestGlibc(listings.map(([, listing]) => listing).join("\n"))} at most (allowed: ${max}).`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
