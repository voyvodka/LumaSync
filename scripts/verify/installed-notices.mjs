#!/usr/bin/env node
// Fails when an unpacked installer lacks the licence, the notice or the third-party notices of its
// own build. Each folder is one installer, unpacked; the installers are not started or installed.
//
//   node scripts/verify/installed-notices.mjs <folder>...
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

import { NOTICES } from "../release/third-party-notices.mjs";

const EXPECTED = { LICENSE: "LICENSE", "NOTICE.md": "NOTICE.md", "THIRD-PARTY-NOTICES.txt": NOTICES };

/** @param expected file name → the bytes the build put in */
export function missingNotices(folder, expected) {
  // Links are not followed: a .dmg holds one to /Applications.
  const files = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  return Object.keys(expected).flatMap((name) => {
    const found = files.filter((path) => basename(path) === name);
    if (found.length === 0) return [`${folder} has no ${name}`];
    return found.some((path) => readFileSync(path).equals(expected[name])) ? [] : [`${name} in ${folder} is not the one of this build`];
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const folders = process.argv.slice(2);
  const expected = Object.fromEntries(Object.entries(EXPECTED).map(([name, path]) => [name, readFileSync(path)]));
  const problems = folders.length === 0 ? ["no folder given"] : folders.flatMap((folder) => missingNotices(folder, expected));
  // The stand-in of a development build is one line, and equal to itself in every installer.
  if (!expected["THIRD-PARTY-NOTICES.txt"].includes("SIL OPEN FONT LICENSE")) problems.push(`${NOTICES} is not a real notices file`);
  for (const problem of problems) console.error(`::error::${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`${folders.length} installer(s) carry ${Object.keys(expected).join(", ")}.`);
}
