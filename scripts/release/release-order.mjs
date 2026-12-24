#!/usr/bin/env node
// Refuses a tag that is not the newest release, or no longer names the commit this run built.
// It runs before the build and again before publishing: the approval in between can take days,
// in which a newer version can go out or the tag can be deleted and set again.
//
//   node scripts/release/release-order.mjs --repo owner/name --tag v2.0.0 --sha <commit>
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { failWith, requiredArg } from "./lib/args.mjs";

const RELEASE_TAG = /^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/** Semver order. `sort -V` is not it: that puts 1.5.4-rc.1 above 1.5.4. */
export function compareVersions(a, b) {
  const split = (version) => {
    const dash = version.indexOf("-");
    const core = dash === -1 ? version : version.slice(0, dash);
    return { core: core.split("."), suffix: dash === -1 ? null : version.slice(dash + 1).split(".") };
  };
  const [x, y] = [split(a), split(b)];
  const byCore = compareIdentifiers(x.core, y.core);
  if (byCore !== 0) return byCore;
  if (!x.suffix || !y.suffix) return (x.suffix ? 0 : 1) - (y.suffix ? 0 : 1);
  return compareIdentifiers(x.suffix, y.suffix);
}

function compareIdentifiers(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] === b[i]) continue;
    const numeric = [a[i], b[i]].map((part) => /^\d+$/.test(part));
    if (numeric[0] && numeric[1]) return Math.sign(Number(a[i]) - Number(b[i]));
    if (numeric[0] !== numeric[1]) return numeric[0] ? -1 : 1;
    return a[i] < b[i] ? -1 : 1;
  }
  return Math.sign(a.length - b.length);
}

/** `commit` is what the tag names now, or null when it is gone; `sha` is what the run built. */
export function releaseOrderProblems({ tag, tags, commit, sha }) {
  const problems = [];
  if (!commit) problems.push(`the tag ${tag} no longer exists`);
  else if (commit !== sha) problems.push(`${tag} points at ${commit}, but this run was built from ${sha}`);

  const newest = tags
    .filter((other) => other !== tag && RELEASE_TAG.test(other))
    .sort((a, b) => compareVersions(a.slice(1), b.slice(1)))
    .at(-1);
  if (newest && compareVersions(tag.slice(1), newest.slice(1)) <= 0) {
    problems.push(`${tag} is not newer than the existing ${newest}; refusing to publish a backwards release`);
  }
  return problems;
}

function gh(...args) {
  const { status, stdout, stderr, error } = spawnSync("gh", ["api", ...args], { encoding: "utf8" });
  return { ok: status === 0, stdout, message: stderr?.trim() || error?.message };
}

function readTags(repo, tag) {
  const list = gh(`repos/${repo}/tags`, "--paginate", "--jq", ".[].name");
  if (!list.ok) throw new Error(`could not list the tags: ${list.message}`);
  const tags = list.stdout.split(/\r?\n/).filter(Boolean);
  if (!tags.includes(tag)) return { tags, commit: null };
  // Follows an annotated tag to its commit.
  const target = gh(`repos/${repo}/commits/refs/tags/${encodeURIComponent(tag)}`, "--jq", ".sha");
  if (!target.ok) throw new Error(`could not read the tag ${tag}: ${target.message}`);
  return { tags, commit: target.stdout.trim() };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const tag = requiredArg("tag");
  let problems;
  try {
    problems = releaseOrderProblems({ tag, sha: requiredArg("sha"), ...readTags(requiredArg("repo"), tag) });
  } catch (error) {
    problems = [error.message];
  }
  if (problems.length > 0) failWith(problems);
  console.log(`${tag} is the newest release tag and names the commit of this run.`);
}
