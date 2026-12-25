#!/usr/bin/env node
/**
 * Proves each window's capability grants exactly the app commands its frontend
 * can invoke.
 *
 * A missing grant compiles, builds and passes every other test; it fails only
 * as a rejected invoke in that one window at runtime — an updater modal at
 * startup, a Devices card that never fills. So the required set is derived
 * here from the code, not written down: from each window's entry modules, walk
 * the imports, keep only the exported functions and components something live
 * actually imports, and collect every `*_COMMANDS.X` (or literal `invoke("x")`)
 * they reference. That set must be granted, and nothing beyond it may be,
 * except the exceptions below — each with its reason.
 *
 * The walk (`lib/commandWalk.mjs`) is a static over-approximation at module and export granularity: an
 * export counts as called once a live module imports it. Where that is wider
 * than what a window really calls, the command is listed as withheld with the
 * call site that proves it. Policy: docs/architecture/ui-and-shell.md,
 * "Capabilities".
 *
 *   node scripts/verify/window-grants.mjs
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createCommandWalk } from "./lib/commandWalk.mjs";
import { createReport } from "./lib/report.mjs";
import { stripComments, walkFiles } from "./lib/source.mjs";

const walk = (dir) => walkFiles(dir, (name) => /\.tsx?$/.test(name), ["__tests__"]);

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SRC = join(ROOT, "src");

const report = createReport();
const { check } = report;

// ---------------------------------------------------------------------------
// Windows, their entries, and the deliberate differences
// ---------------------------------------------------------------------------

/** Mounted by `src/main.tsx` in every window before the per-label tree. */
const BOOTSTRAP = [
  "src/app/providers.tsx",
  "src/features/i18n/languagePolicy.ts",
  "src/features/i18n/i18n.ts",
];

const WINDOWS = [
  {
    label: "main",
    capability: "default.json",
    root: "<App",
    entries: ["src/App.tsx", "src/features/shell/GlobalErrorBoundary.tsx", ...BOOTSTRAP],
    // Granted though no src/ module calls it: the dev mock's panel passes it
    // through to Rust from this window (`mock/ui/DevPanel.tsx`).
    extraGrants: {
      simulate_hue_fault: "mock/ui/DevPanel.tsx fault injection under tauri:mock",
      // The list of lights is in Rust before the pages that read it; the first bridge that does drops this.
      get_lights: "lights by id, ahead of the pages that read it",
      update_light: "lights by id, ahead of the strip's page",
      blink_light: "lights by id, ahead of the strip's page and the room's Blink",
      retry_light: "lights by id, ahead of the strip's page",
      forget_light: "lights by id, ahead of the strip's page",
    },
    withheld: {},
  },
  {
    label: "led-control-popup-0",
    capability: "preview-popup.json",
    root: "<ControlPopupApp",
    entries: [
      "src/features/preview/ui/ControlPopupApp.tsx",
      "src/features/shell/GlobalErrorBoundary.tsx",
      ...BOOTSTRAP,
    ],
    extraGrants: {},
    withheld: {
      replace_shell_state:
        "reached through loadShellState; the migration write-back runs in the main window first, and a refused one is logged and not fatal",
    },
  },
  {
    label: "led-twin-overlay-0",
    capability: "preview-overlay.json",
    root: "<LedTwinOverlay",
    entries: [
      "src/features/preview/ui/LedTwinOverlay.tsx",
      "src/features/preview/ui/TwinErrorBoundary.tsx",
      ...BOOTSTRAP,
    ],
    extraGrants: {},
    withheld: {
      patch_shell_state:
        "reached through the shared shellStore object; the twin only reads the shell state at boot",
      replace_shell_state:
        "reached through loadShellState; the migration write-back runs in the main window first, and a refused one is logged and not fatal",
    },
  },
  {
    label: "led-preview-scene-0",
    capability: "preview-scene.json",
    root: "<SceneApp",
    entries: [
      "src/features/preview/ui/SceneApp.tsx",
      "src/features/preview/ui/TwinErrorBoundary.tsx",
      ...BOOTSTRAP,
    ],
    extraGrants: {},
    withheld: {
      patch_shell_state:
        "reached through the shared shellStore object; the scene only reads the shell state at boot",
      replace_shell_state:
        "reached through loadShellState; the migration write-back runs in the main window first, and a refused one is logged and not fatal",
    },
  },
];

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

const read = (path) => readFileSync(path, "utf-8");

/** `SHELL_COMMANDS.GET_SHELL_STATE` → `get_shell_state`, from every contract map. */
const commandConstants = new Map();
for (const file of walk(join(SRC, "shared/contracts"))) {
  for (const block of read(file).matchAll(/export const (\w+_COMMANDS)\s*=\s*\{([\s\S]*?)\}\s*as const/g)) {
    for (const kv of stripComments(block[2]).matchAll(/(\w+)\s*:\s*"([a-z_0-9]+)"/g)) {
      commandConstants.set(`${block[1]}.${kv[1]}`, kv[2]);
    }
  }
}

const buildRs = read(join(ROOT, "src-tauri/build.rs"));
const manifestBlock = buildRs.match(/const APP_COMMANDS: &\[&str\] = &\[([\s\S]*?)\];/);
const appCommands = new Set(manifestBlock ? [...manifestBlock[1].matchAll(/"([a-z_0-9]+)"/g)].map((m) => m[1]) : []);

function commandsIn(text) {
  const found = new Set();
  for (const m of text.matchAll(/\b([A-Z][A-Z0-9_]*_COMMANDS)\.([A-Z0-9_]+)\b/g)) {
    const command = commandConstants.get(`${m[1]}.${m[2]}`);
    if (command) found.add(command);
  }
  for (const m of text.matchAll(/\binvoke(?:<[^>]*>)?\(\s*"([a-z_0-9]+)"/g)) {
    if (appCommands.has(m[1])) found.add(m[1]);
  }
  return found;
}

const requiredCommands = createCommandWalk({ root: ROOT, commandsIn });

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

console.log("\n[ Window command grants — capability files ↔ the code each window runs ]\n");

check(
  commandConstants.size > 0 && appCommands.size > 0,
  `read ${commandConstants.size} contract command constants and ${appCommands.size} manifest commands`,
  "EXTRACTION FAILED: no contract command maps or no build.rs APP_COMMANDS — every check below is empty",
);

const mainTsx = read(join(SRC, "main.tsx"));
for (const window of WINDOWS) {
  check(
    mainTsx.includes(window.root),
    `main.tsx still mounts ${window.root}> for ${window.label}`,
    `ENTRY DRIFT: main.tsx no longer mounts ${window.root}> — update this script's entry for ${window.label}`,
  );

  const capability = JSON.parse(read(join(ROOT, "src-tauri/capabilities", window.capability)));
  const granted = new Set(
    capability.permissions
      .filter((p) => typeof p === "string" && p.startsWith("allow-"))
      .map((p) => p.slice("allow-".length).replace(/-/g, "_")),
  );
  const required = requiredCommands(window.entries);

  const missing = [...required.keys()].filter((c) => !granted.has(c) && !(c in window.withheld)).sort();
  check(
    missing.length === 0,
    `${window.label}: all ${required.size - Object.keys(window.withheld).length} commands its code can invoke are granted`,
    `MISSING GRANT on ${window.label} — every invoke of these is refused at runtime:\n`
      + missing.map((c) => `       ${c}  ← ${required.get(c)}`).join("\n"),
  );

  const extra = [...granted].filter((c) => !required.has(c) && !(c in window.extraGrants)).sort();
  check(
    extra.length === 0,
    `${window.label}: grants nothing its code cannot invoke`,
    `EXCESS GRANT on ${window.label} — no reachable code invokes: ${extra.join(", ")}`,
  );

  for (const [command, reason] of Object.entries(window.withheld)) {
    check(
      required.has(command) && !granted.has(command),
      `${window.label}: withholds ${command} (${reason})`,
      `STALE EXCEPTION on ${window.label}: ${command} is ${granted.has(command) ? "granted" : "no longer reachable"} — drop it from "withheld"`,
    );
  }
  for (const [command, reason] of Object.entries(window.extraGrants)) {
    check(
      granted.has(command) && !required.has(command),
      `${window.label}: grants ${command} beyond its code (${reason})`,
      `STALE EXCEPTION on ${window.label}: ${command} — drop it from "extraGrants"`,
    );
  }
  const unknown = [...granted].filter((c) => !appCommands.has(c));
  check(
    unknown.length === 0,
    `${window.label}: every app grant names a registered command`,
    `UNKNOWN COMMAND GRANTED on ${window.label}: ${unknown.join(", ")}`,
  );
}

console.log("");
if (report.failures > 0) {
  console.log(`✘  ${report.failures} window-grant check(s) failed.`);
  process.exit(1);
}
console.log("✔  Every window is granted exactly the app commands its code can invoke.");
