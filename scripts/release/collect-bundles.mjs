#!/usr/bin/env node
// Copies what `tauri build` wrote on one system into a flat folder, under the published names.
//
//   node scripts/release/collect-bundles.mjs --os Windows --version 2.0.0 --out out
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { failWith, requiredArg } from "./lib/args.mjs";
import { bundlesFor } from "./lib/bundles.mjs";

/** Copies nothing unless every bundle of this system is there. */
export function collectBundles({ os, version, root, out }) {
  const bundles = bundlesFor(version).filter((bundle) => bundle.os === os);
  if (bundles.length === 0) return { problems: [`no bundles are listed for ${os}`], files: [] };

  const problems = bundles
    .filter(({ from }) => !existsSync(join(root, from)))
    .map(({ from }) => `the build left no ${from}`);
  if (problems.length > 0) return { problems, files: [] };

  mkdirSync(out, { recursive: true });
  for (const { from, file } of bundles) copyFileSync(join(root, from), join(out, file));
  return { problems, files: bundles.map(({ file }) => file) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { problems, files } = collectBundles({
    os: requiredArg("os"),
    version: requiredArg("version"),
    root: ".",
    out: requiredArg("out"),
  });
  if (problems.length > 0) failWith(problems);
  for (const file of files) console.log(file);
}
