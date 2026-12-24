#!/usr/bin/env node
// Signs every update payload of a release with the updater key, bound to its version.
//
//   UPDATER_SIGNING_KEY=... node scripts/release/sign-bundles.mjs --dir out --version 2.0.0
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { failWith, requiredArg } from "./lib/args.mjs";
import { bundlesFor } from "./lib/bundles.mjs";

const TAURI = fileURLToPath(new URL("../../node_modules/@tauri-apps/cli/tauri.js", import.meta.url));

/** Without `--app-version` the CLI signs without a version, and a 2.x copy refuses the update. */
function signFile(file, { version, key, password }) {
  const { status, stderr, error } = spawnSync(
    process.execPath,
    [TAURI, "signer", "sign", "--app-version", version, file],
    {
      encoding: "utf8",
      env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY: key, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password },
    },
  );
  return status === 0 ? null : (stderr?.trim() || error?.message || `exit code ${status}`);
}

export function signBundles({ dir, version, key, password = "", sign = signFile }) {
  if (!key) return ["UPDATER_SIGNING_KEY is empty; add it to the environment this job runs in"];
  const payloads = bundlesFor(version).filter(({ keys }) => keys.length > 0);
  const missing = payloads.filter(({ file }) => !existsSync(join(dir, file)));
  if (missing.length > 0) return missing.map(({ file }) => `missing ${file}`);

  for (const { file } of payloads) {
    const problem = sign(join(dir, file), { version, key, password });
    if (problem) return [`could not sign ${file}: ${problem}`];
    console.log(`signed ${file}`);
  }
  return [];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const problems = signBundles({
    dir: requiredArg("dir"),
    version: requiredArg("version"),
    key: process.env.UPDATER_SIGNING_KEY,
    password: process.env.UPDATER_SIGNING_KEY_PASSWORD,
  });
  if (problems.length > 0) failWith(problems);
}
