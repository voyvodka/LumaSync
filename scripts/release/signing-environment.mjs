#!/usr/bin/env node
// Refuses a release whose signing environment is missing or open. GitHub creates an environment
// the first time a job names it, with no protection at all, so the signing job itself cannot
// notice: this has to run before it. docs/architecture/release-checklist.md has the setup.
//
//   node scripts/release/signing-environment.mjs --repo owner/name --environment release-signing [--advisory]
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { failWith, requiredArg } from "./lib/args.mjs";

/** What release.yml starts on. */
const TAG_PATTERN = "v*.*.*";

/** `environment` is GitHub's answer, or null when it knows no such environment; `rules` are the refs it lets in. */
export function environmentProblems(name, environment, rules = []) {
  if (!environment) return [`the environment "${name}" does not exist`];

  const problems = [];
  const review = environment.protection_rules?.find((rule) => rule.type === "required_reviewers");
  if (!review || !(review.reviewers?.length > 0)) {
    problems.push(`the environment "${name}" has no required reviewer, so nobody is asked before the updater key is used`);
  } else if (review.prevent_self_review && review.reviewers.length === 1) {
    problems.push(`the environment "${name}" prevents self-review and has one reviewer, who could never approve their own tag`);
  }
  if (!environment.deployment_branch_policy?.custom_branch_policies) {
    problems.push(`the environment "${name}" is not limited to chosen refs; limit it to the tags ${TAG_PATTERN}`);
    return problems;
  }
  const isTagRule = ({ type, name: pattern }) => type === "tag" && pattern === TAG_PATTERN;
  if (!rules.some(isTagRule)) {
    problems.push(`the environment "${name}" has no tag rule ${TAG_PATTERN}, so GitHub would refuse the signing job after the build`);
  }
  for (const rule of rules.filter((rule) => !isTagRule(rule))) {
    problems.push(`the environment "${name}" also lets in the ${rule.type} rule ${rule.name}; remove it`);
  }
  return problems;
}

function read(path, what) {
  const { status, stdout, stderr, error } = spawnSync("gh", ["api", path], { encoding: "utf8" });
  if (status === 0) return JSON.parse(stdout);
  if (stderr?.includes("HTTP 404")) return null;
  throw new Error(`could not read ${what}: ${stderr?.trim() || error?.message}`);
}

function readEnvironment(repo, name) {
  const path = `repos/${repo}/environments/${encodeURIComponent(name)}`;
  const environment = read(path, `the environment "${name}"`);
  if (!environment?.deployment_branch_policy?.custom_branch_policies) return { environment, rules: [] };
  const answer = read(`${path}/deployment-branch-policies?per_page=100`, `the tag rules of the environment "${name}"`);
  return { environment, rules: answer?.branch_policies ?? [] };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const name = requiredArg("environment");
  let problems;
  try {
    const { environment, rules } = readEnvironment(requiredArg("repo"), name);
    problems = environmentProblems(name, environment, rules);
  } catch (error) {
    problems = [error.message];
  }
  // Set by the workflow from an expression: true means the key sits where every workflow can read it.
  if (process.env.KEY_OUTSIDE_ENVIRONMENT === "true") {
    problems.push(`UPDATER_SIGNING_KEY is a repository secret; it belongs in the environment "${name}" only`);
  }

  if (problems.length === 0) {
    console.log(`The environment "${name}" is in place.`);
  } else if (process.argv.includes("--advisory")) {
    for (const problem of problems) console.log(`::warning::A tag would be refused: ${problem}`);
  } else {
    failWith([...problems, "Nothing was built. The setup is in docs/architecture/release-checklist.md."]);
  }
}
