#!/usr/bin/env node
// Writes `latest.json` from the finished bundles and their signatures, and refuses to when an
// installed copy could not use one of them. It never sees the signing key.
//
//   node scripts/release/make-update-feed.mjs --dir out --tag v2.0.0 --repo owner/name \
//     --notes notes.md --out latest.json
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { checkFeed, shippedUpdaterPolicy } from "../verify/updater-signatures.mjs";
import { failWith, requiredArg } from "./lib/args.mjs";
import { bundlesFor } from "./lib/bundles.mjs";

export function buildFeed({ dir, tag, repo, notes, date, policy }) {
  const version = tag.replace(/^v/, "");
  const names = new Set(readdirSync(dir));
  const bundles = bundlesFor(version);

  const expected = bundles.flatMap(({ file, keys }) => (keys.length > 0 ? [file, `${file}.sig`] : [file]));
  const problems = [
    ...expected.filter((name) => !names.has(name)).map((name) => `missing ${name}`),
    ...[...names].filter((name) => !expected.includes(name)).map((name) => `unexpected file ${name}`),
  ];
  if (problems.length > 0) return { problems, feed: null };

  const platforms = {};
  const files = new Map();
  for (const { file, keys } of bundles) {
    const url = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(file)}`;
    files.set(url, file);
    for (const key of keys) platforms[key] = { signature: readFileSync(join(dir, `${file}.sig`), "utf8").trim(), url };
  }
  const feed = { version, notes, pub_date: date, platforms };

  // Again after the upload, against the draft. Here a wrong key stops the run before a draft exists.
  const results = checkFeed({ feed, ...policy, fetchArtefact: (url) => readFileSync(join(dir, files.get(url))) });
  return {
    problems: results.filter(({ problem }) => problem).map(({ platform, problem }) => `${platform}: ${problem}`),
    feed,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { problems, feed } = buildFeed({
    dir: requiredArg("dir"),
    tag: requiredArg("tag"),
    repo: requiredArg("repo"),
    notes: readFileSync(requiredArg("notes"), "utf8").trim(),
    date: new Date().toISOString(),
    policy: shippedUpdaterPolicy(),
  });
  if (problems.length > 0) failWith(problems);
  writeFileSync(requiredArg("out"), `${JSON.stringify(feed, null, 2)}\n`);
  console.log(`${Object.keys(feed.platforms).length} platform keys for ${feed.version}.`);
}
