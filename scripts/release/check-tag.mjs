#!/usr/bin/env node
// The tag against the tree, whole version included. `version-parity.mjs` keeps the places in the
// tree equal to each other; this is the only check that knows the tag.
//
//   node scripts/release/check-tag.mjs --tag v2.0.0
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { failWith, requiredArg } from "./lib/args.mjs";

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export function tagProblem(tag, treeVersion) {
  if (!tag.startsWith("v") || !VERSION.test(tag.slice(1))) return `${tag} is not a release tag (vX.Y.Z or vX.Y.Z-rc.N)`;
  const version = tag.slice(1);
  if (version === treeVersion) return null;
  const [core] = version.split("-");
  const [treeCore, ...treeSuffix] = treeVersion.split("-");
  if (core === treeCore && version === core && treeSuffix.length > 0) {
    return `the tag says ${version}, but the tree still reads ${treeVersion}; drop the pre-release suffix first`;
  }
  return `the tag says ${version}, but the tree reads ${treeVersion}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const tag = requiredArg("tag");
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  const problem = tagProblem(tag, version);
  if (problem) failWith([problem]);
  console.log(`${tag} matches the tree.`);
}
