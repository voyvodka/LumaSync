#!/usr/bin/env node
// Measures the whole app in a release build with an identifier, settings and a keychain name of its
// own: every load of lib/loads.mjs for a minute, with the processor time, memory and graphics use of
// the program and its page. docs/debugging.md, "What the whole app costs".
//
//   node scripts/perf/app-load.mjs --nobody-here [--only <load>] [--seconds 60] [--out <folder>]
//
// It opens windows, covers the screen and drives a WLED device this script plays itself, so it does
// nothing without --nobody-here. It never writes to the folder of the installed app, and says so with
// a failure if that folder changed meanwhile.

import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { browsersOf, startBrowser } from "./lib/browser.mjs";
import { holdDisplay } from "./lib/display.mjs";
import { longestStill, startFakeWled } from "./lib/fakeWled.mjs";
import {
  BENCH_CONFIG,
  BENCH_IDENTIFIER,
  fingerprint,
  folderInLog,
  foldersOf,
  isUntouched,
  REAL_IDENTIFIER,
  refuseRealFolder,
  refuseSharedIdentity,
} from "./lib/identity.mjs";
import { argumentsFor, LOADS, movesLights, needsPage, refusalFor, settingsFile, settingsFor } from "./lib/loads.mjs";
import { noiseOf, table } from "./lib/loadTable.mjs";
import { describeCommit, describeMachine, isElevated, othersShare, processorTimes } from "./lib/machine.mjs";
import { finds, invoke, press, reachPort } from "./lib/page.mjs";
import { readProcesses, spentBy, summary, treeOf, usage } from "./lib/processTree.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");
const PROGRAM = "lumasync.exe";
const LEDS = 164;
/** `ANOTHER_BUILD` in src-tauri/src/build_identity.rs. */
const ANOTHER_BUILD = 3;
/** The first check for an update, the first probes and the page's start are over by then, and a page
 *  in the tray has been asked for its memory (`REST_AFTER` in window_visibility.rs). */
const SETTLE_MS = 75_000;
const START_MS = 60_000;
/** Lights that follow a moving picture stand still for less: the film cuts every four seconds. */
const STILL_MS = 10_000;
const READY = /STARTUP_READY_MARKER = "([^"]+)"/.exec(
  readFileSync(path.join(REPO_ROOT, "src", "features", "shell", "windowLifecycle.ts"), "utf8"),
)[1];

const { values: options } = parseArgs({
  options: {
    "nobody-here": { type: "boolean", default: false },
    only: { type: "string", multiple: true, default: Object.keys(LOADS) },
    seconds: { type: "string", default: "60" },
    out: { type: "string" },
  },
});
const seconds = Number(options.seconds);
if (process.platform !== "win32") throw new Error("Windows only: how the screen is filled and the page is reached is its own");
if (!(seconds >= 1)) throw new Error(`--seconds ${options.seconds} is too short`);
for (const name of options.only) {
  if (!(name in LOADS)) throw new Error(`--only ${name} is none of ${Object.keys(LOADS).join(", ")}`);
}

const real = foldersOf(REAL_IDENTIFIER);
const bench = foldersOf(BENCH_IDENTIFIER);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

if (!options["nobody-here"]) {
  console.log(`Nothing was run. With --nobody-here this takes over the screen for about ${Math.ceil((options.only.length * (seconds + SETTLE_MS / 1000 + 15)) / 60)} minutes:`);
  for (const name of options.only) console.log(`  ${name}: ${JSON.stringify(LOADS[name])}`);
  process.exit(0);
}

const refusal = refusalFor(options.only, isElevated());
if (refusal !== null) {
  console.error(refusal);
  process.exit(1);
}

function build() {
  const built = spawnSync("bun", ["run", "tauri", "build", "--no-bundle", "--config", `"${BENCH_CONFIG}"`], {
    cwd: REPO_ROOT,
    stdio: "inherit",
    // `bun` may be a script there.
    shell: true,
  });
  if (built.status !== 0) throw new Error("the app did not build");
  const program = path.join(process.env.CARGO_TARGET_DIR ?? path.join(REPO_ROOT, "src-tauri", "target"), "release", PROGRAM);
  if (!readFileSync(program).includes(BENCH_IDENTIFIER)) throw new Error("refused: the program was built without the bench's identifier");
  // Set aside, or the next ordinary release build would sit where this one is looked for.
  const kept = path.join(work, PROGRAM);
  copyFileSync(program, kept);
  return kept;
}

/** Ends a process this script started, and what that one started. */
function end(child) {
  if (child === null || child.exitCode !== null || child.signalCode !== null) return;
  spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
}

/** Over the whole screen. */
const show = (kind) =>
  startBrowser(work, [`--app=${pathToFileURL(path.join(HERE, "screen.html"))}?${kind}`, "--start-fullscreen", "--disable-features=CalculateNativeWinOcclusion"]);

const sizeOf = (file) => (existsSync(file) ? statSync(file).size : 0);

/** Waits until `found` answers something, and stops at once if the program ends. */
async function waitFor(what, child, ms, found) {
  for (const until = Date.now() + ms; ; ) {
    const answer = found();
    if (answer) return answer;
    if (child.exitCode === ANOTHER_BUILD) throw new Error("refused: the program is not the bench build");
    if (child.exitCode !== null) throw new Error(`the app ended with ${child.exitCode} before ${what}`);
    if (Date.now() > until) throw new Error(`waited ${ms / 1000} s for ${what}`);
    await sleep(100);
  }
}

async function measure(program, name, strip, display) {
  const load = LOADS[name];
  refuseRealFolder(bench.data, { bench: bench.data, real: real.data });
  mkdirSync(bench.data, { recursive: true });
  writeFileSync(settingsFile(bench.data), JSON.stringify(settingsFor(load, strip.address), null, 2));

  const logFile = path.join(bench.logs, "lumasync.log");
  const logStart = sizeOf(logFile);
  const log = () => (existsSync(logFile) ? readFileSync(logFile).subarray(sizeOf(logFile) < logStart ? 0 : logStart).toString("utf8") : "");
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  let screen = null;
  let app = null;
  try {
    screen = show(load.screen);
    await sleep(3_000);
    app = spawn(program, argumentsFor(load), {
      stdio: "ignore",
      env: {
        ...process.env,
        // The program ends itself before it touches anything if it is not the bench build.
        LUMASYNC_EXPECT_IDENTIFIER: BENCH_IDENTIFIER,
        ...(needsPage(load) && { WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` }),
      },
    });
    const folder = await waitFor("it named its settings", app, START_MS, () => folderInLog(log()));
    refuseRealFolder(folder, { bench: bench.data, real: real.data });
    await waitFor("its page was up", app, START_MS, () => log().includes(READY));
    if (load.mode !== "off") await waitFor("the strip was lit", app, START_MS, () => strip.packets() > strip.seen);
    if (needsPage(load)) await reachPort(port);
    for (const [command, args, window] of load.act ?? []) {
      await sleep(5_000);
      await invoke(port, command, args, window);
    }
    if (load.logs) await waitFor(`"${load.logs}" was in the log`, app, START_MS, () => log().includes(load.logs));
    if (load.press) await press(port, load.press);
    await sleep(SETTLE_MS);
    const isShown = async () => load.shows === undefined || (await finds(port, load.shows));
    if (!(await isShown())) throw new Error(`the page has no ${load.shows}`);

    const allBefore = await readProcesses();
    const before = treeOf(allBefore, app.pid);
    const [from, packets, machineBefore] = [Date.now(), strip.packets(), processorTimes()];
    await sleep(seconds * 1000);
    const [to, packetsAfter, machineAfter] = [Date.now(), strip.packets(), processorTimes()];
    const allAfter = await readProcesses();
    const after = treeOf(allAfter, app.pid);
    if (app.exitCode !== null) throw new Error(`the app ended with ${app.exitCode} while it was measured`);
    const lasted = after[0].at - before[0].at;
    const rows = usage(before, after);
    const packetsPerSecond = (packetsAfter - packets) / ((to - from) / 1000);
    if ((packetsPerSecond > 0) !== (load.mode !== "off")) throw new Error(`the strip got ${packetsPerSecond.toFixed(1)} packets a second`);
    if (!display.holds()) throw new Error("nothing kept the display on");
    const still = longestStill(strip.changes(), from, to);
    if (movesLights(load) && still > STILL_MS) {
      throw new Error(`the lights stood still for ${(still / 1000).toFixed(0)} s under a moving picture; is the display on?`);
    }
    if (!(await isShown())) throw new Error(`${load.shows} went away while it was measured`);
    // The browser on its own: started by an administrator it is no child of this script.
    const ours = [process.pid, ...browsersOf(screen.profile).map(Number)];
    const share = othersShare(machineBefore, machineAfter, { cpu: spentBy(ours, allBefore, allAfter), seconds: lasted });
    return { name, ...load, seconds: lasted, packetsPerSecond, othersShare: share, ...summary(rows, PROGRAM), processes: rows };
  } finally {
    end(app);
    screen?.end();
    strip.seen = strip.packets();
  }
}

refuseSharedIdentity();
refuseRealFolder(bench.data, { bench: bench.data, real: real.data });
if ((await readProcesses()).some(({ name }) => name.toLowerCase() === PROGRAM)) {
  throw new Error("LumaSync is running. Quit it first: it would light its own strips and be measured beside this one");
}

const work = mkdtempSync(path.join(os.tmpdir(), "lumasync-load-"));
const realBefore = fingerprint(settingsFile(real.data));
const results = [];
let display = null;
let strip = null;
try {
  // From before the build, which takes longer than many a power plan waits.
  display = await holdDisplay();
  strip = await startFakeWled(LEDS);
  strip.seen = 0;
  const program = build();
  for (const name of options.only) {
    console.error(`[app-load] ${name}`);
    try {
      results.push(await measure(program, name, strip, display));
    } catch (error) {
      // A refusal ends the run; anything else costs one load.
      if (error.message.startsWith("refused")) throw error;
      results.push({ name, failed: error.message });
    }
  }
} finally {
  await strip?.stop();
  await display?.release();
  // The browser lets go of its profile a moment after it ended.
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  if (!isUntouched(realBefore, fingerprint(settingsFile(real.data)))) {
    process.exitCode = 1;
    console.error("FAIL: the settings of the installed LumaSync changed during the run");
  }
}

const machine = describeMachine();
const commit = describeCommit(REPO_ROOT);
console.log(`${JSON.stringify(machine, null, 1)}\n${commit}\n\n${table(results)}`);
const noisy = results.filter((result) => result.failed === undefined && noiseOf(result) !== null);
if (noisy.length > 0) console.log(`\nNOISY, no verdict: ${noisy.map(({ name }) => name).join(", ")}`);
if (options.out !== undefined) {
  mkdirSync(options.out, { recursive: true });
  writeFileSync(path.join(options.out, "app-load.json"), `${JSON.stringify({ machine, commit, results }, null, 2)}\n`);
}
if (noisy.length > 0 || results.some((result) => result.failed !== undefined)) process.exitCode = 1;
