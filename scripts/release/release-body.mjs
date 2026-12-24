#!/usr/bin/env node
// The text of the release page: the changelog notes and the line that says where the source is.
// Section 6 of the GPL asks for that line beside the installers. The updater feed takes the notes
// without it, because the update prompt reads the text as a list of changes.
//
//   node scripts/release/release-body.mjs --notes notes.md --repo owner/name --tag v2.0.0 --sha <commit> --out body.md
//   node scripts/release/release-body.mjs --check <text of the release> --repo ... --tag ... --sha ...
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { failWith, requiredArg } from "./lib/args.mjs";
import { bundlesFor } from "./lib/bundles.mjs";

export function sourceLine({ repo, tag, sha }) {
  const at = `https://github.com/${repo}`;
  const list = bundlesFor(tag.replace(/^v/, "")).find(({ file }) => file.endsWith("-libraries.txt")).file;
  return (
    `**Source code of exactly this version:** [${tag}](${at}/tree/${sha}), as ` +
    `[.zip](${at}/archive/refs/tags/${tag}.zip) or [.tar.gz](${at}/archive/refs/tags/${tag}.tar.gz). ` +
    `[The libraries inside the AppImage and their source](${at}/releases/download/${tag}/${list}).`
  );
}

export const releaseBody = (notes, release) => `${notes.trim()}\n\n---\n\n${sourceLine(release)}\n`;

/** Asked of the page itself before it is published: an older draft or an edit by hand can lack it. */
export function bodyProblems(body, release) {
  return body.includes(sourceLine(release)) ? [] : [`the text of ${release.tag} does not say where its source is. Add this line: ${sourceLine(release)}`];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const release = { repo: requiredArg("repo"), tag: requiredArg("tag"), sha: requiredArg("sha") };
  if (process.argv.includes("--check")) {
    const problems = bodyProblems(readFileSync(requiredArg("check"), "utf8"), release);
    if (problems.length > 0) failWith(problems);
  } else {
    writeFileSync(requiredArg("out"), releaseBody(readFileSync(requiredArg("notes"), "utf8"), release));
  }
}
