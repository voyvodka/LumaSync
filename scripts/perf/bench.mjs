#!/usr/bin/env node
// Runs the bench of src-tauri/src/bench and prints its table; with --base, two builds in turn.
//
//   node scripts/perf/bench.mjs [--only steps|sends|live] [--rounds 20] [--out <folder>]
//   node scripts/perf/bench.mjs --base <another checkout> [--limit 1.25]
//
// Ends with 1 when a row takes more than --limit times as long as at the base and the machine was
// quiet, and never judges on a busy one. `live` flashes a square on the screen, so it runs only when
// it is named. docs/architecture/testing-and-verification.md, "The bench".

import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { describeCommit, describeMachine } from "./lib/machine.mjs";
import { compare, noise, slower, table } from "./lib/samples.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TESTS = { steps: "bench_steps", sends: "bench_sends", live: "live_pixel_to_packet" };

const { values: options } = parseArgs({
  options: {
    base: { type: "string" },
    only: { type: "string", multiple: true, default: ["steps", "sends"] },
    rounds: { type: "string", default: "20" },
    limit: { type: "string", default: "1.25" },
    out: { type: "string" },
  },
});
const rounds = Number(options.rounds);
const limit = Number(options.limit);
if (!Number.isInteger(rounds) || rounds < 1) throw new Error(`--rounds ${options.rounds} is no count`);
if (!(limit > 1)) throw new Error(`--limit ${options.limit} is not above 1`);
for (const bench of options.only) {
  if (!(bench in TESTS)) throw new Error(`--only ${bench} is none of ${Object.keys(TESTS).join(", ")}`);
}

const work = mkdtempSync(path.join(os.tmpdir(), "lumasync-bench-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));

/** Builds the test program of `checkout` and puts it aside, where no later build replaces it. */
function build(name, checkout) {
  console.error(`[bench] building ${name}: ${describeCommit(checkout)}`);
  const cwd = path.join(checkout, "src-tauri");
  const built = spawnSync(
    "cargo",
    ["test", "--release", "--lib", "--no-run", "--message-format=json-render-diagnostics"],
    { cwd, encoding: "utf8", maxBuffer: 2 ** 28, stdio: ["ignore", "pipe", "inherit"] },
  );
  if (built.status !== 0) throw new Error(`the bench of ${name} did not build`);
  const program = built.stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line))
    .findLast((message) => message.reason === "compiler-artifact" && message.executable)?.executable;
  if (program === undefined) throw new Error(`cargo named no test program for ${name}`);
  const kept = path.join(work, `${name}${path.extname(program)}`);
  copyFileSync(program, kept);
  return { name, program: kept, cwd };
}

/** One run of one bench; `null` when this build has none of that name, or it measured nothing. */
function run({ name, program, cwd }, bench, itsRounds) {
  const folder = mkdtempSync(path.join(work, `${name}-`));
  const { status, stdout } = spawnSync(
    program,
    ["--ignored", "--nocapture", "--test-threads=1", TESTS[bench]],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        ...process.env,
        LUMASYNC_BENCH_DIR: folder,
        LUMASYNC_BENCH_ROUNDS: String(itsRounds),
        LUMASYNC_BENCH_LIVE: bench === "live" ? "1" : "0",
      },
    },
  );
  if (status !== 0) throw new Error(`${bench} failed at ${name}:\n${stdout}`);
  try {
    return JSON.parse(readFileSync(path.join(folder, `${bench}.json`), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    console.error(`[bench] ${name} measured no ${bench}:\n${stdout}`);
    return null;
  }
}

function measure(head, base, bench) {
  if (base === null) return { head: [run(head, bench, rounds)].filter(Boolean), base: [] };
  const reports = { head: [], base: [] };
  for (let round = 0; round < rounds; round += 1) {
    console.error(`[bench] ${bench}, round ${round + 1} of ${rounds}`);
    // Who goes first alternates too.
    const pair = round % 2 === 0 ? [base, head] : [head, base];
    for (const build of pair) {
      const report = run(build, bench, 1);
      if (report === null) return { head: [], base: [], missing: build.name };
      reports[build.name].push(report);
    }
  }
  return reports;
}

const machine = describeMachine();
const head = build("head", REPO_ROOT);
const base = options.base === undefined ? null : build("base", path.resolve(options.base));

const results = [];
let failed = false;
let text = `${JSON.stringify(machine, null, 1)}\nhead: ${describeCommit(REPO_ROOT)}\n`;
if (base !== null) text += `base: ${describeCommit(path.resolve(options.base))}\n`;
for (const bench of options.only) {
  let reports = measure(head, base, bench);
  if (reports.missing === "base") {
    text += `\n${bench}: the base has no such bench, so this is the head alone\n`;
    reports = measure(head, null, bench);
  }
  if (reports.head.length === 0) {
    text += `\n${bench}: nothing was measured\n`;
    continue;
  }
  const rows = compare(reports.head, reports.base);
  const why = noise([...reports.head, ...reports.base]);
  const slow = slower(rows, limit);
  text += `\n${bench}\n${table(rows)}\n`;
  if (why.length > 0) text += `NOISY, no verdict: ${why.join("; ")}\n`;
  else if (slow.length > 0) text += `SLOWER than ${limit} times the base: ${slow.map((row) => row.name).join("; ")}\n`;
  else text += "quiet\n";
  failed ||= why.length === 0 && slow.length > 0;
  results.push({ bench, rows, noise: why, slower: slow.map((row) => row.name) });
}

console.log(text);
if (options.out !== undefined) {
  mkdirSync(options.out, { recursive: true });
  const file = { machine, head: describeCommit(REPO_ROOT), base: base && describeCommit(path.resolve(options.base)), limit, results };
  writeFileSync(path.join(options.out, "bench.json"), `${JSON.stringify(file, null, 2)}\n`);
  writeFileSync(path.join(options.out, "bench.txt"), text);
}
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`text\n${text}\n\`\`\`\n`);
process.exitCode = failed ? 1 : 0;
