import { resolve } from "node:path";

import { ROOT, check, readOrEmpty, stripComments, constMembers, checkWireUnion } from "./lib.mjs";
import { ledTestSource, onScreenSource } from "./sources.mjs";

// ---------------------------------------------------------------------------
// What is set on the real screen, and the test patterns LED Setup and Devices use.
// ---------------------------------------------------------------------------

const rustOnScreen = ["session.rs", "colours.rs", "looks.rs", "scene.rs", "strip.rs", "windows.rs"]
  .map((file) =>
    stripComments(readOrEmpty(resolve(ROOT, "src-tauri/src/commands/on_screen", file), `rust on_screen ${file}`))
  )
  .join("\n");

console.log("\n[ On-screen status codes — Rust ↔ onScreen.ts ]");
checkWireUnion(
  "OnScreenStatusCode",
  [...new Set([...rustOnScreen.matchAll(/const ON_SCREEN_[A-Z_]+: &str = "([A-Z][A-Z0-9_]*)"/g)].map((m) => m[1]))],
  constMembers(onScreenSource, "ON_SCREEN_STATUS"),
  15
);

console.log("\n[ On-screen window labels — Rust ↔ onScreen.ts ]");
for (const name of ["ON_SCREEN_LABEL_PREFIX", "ON_SCREEN_PICTURE_LABEL_PREFIX"]) {
  const inRust = rustOnScreen.match(new RegExp(`${name}: &str = "([a-z-]+)"`))?.[1];
  const inContract = onScreenSource.match(new RegExp(`${name} = "([a-z-]+)"`))?.[1];
  check(
    inRust !== undefined && inRust === inContract,
    `${name} is "${inRust}" on both sides`,
    `LABEL DRIFT: ${name} is ${inRust} in Rust and ${inContract} in onScreen.ts`
  );
}

console.log("\n[ Test scenes — Rust ↔ onScreen.ts ]");
const rustScenes = [...(rustOnScreen.match(/pub enum TestScene\s*\{([\s\S]*?)\n\}/)?.[1] ?? "").matchAll(/^    ([A-Z][A-Za-z]*)\b/gm)].map((m) => m[1][0].toLowerCase() + m[1].slice(1));
const tsScenes = [...(onScreenSource.match(/TEST_SCENES = \[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1]);
check(
  rustScenes.length > 0 && rustScenes.join() === tsScenes.join(),
  `TEST_SCENES matches Rust TestScene in order (${tsScenes.join(" ")})`,
  `TEST SCENE DRIFT:\n     Rust: ${rustScenes.join(" ")}\n     TS  : ${tsScenes.join(" ")}`
);

console.log("\n[ LED test pattern kinds — Rust ↔ ledTest.ts parity ]");
const rustTestPatternSource = readOrEmpty(
  resolve(ROOT, "src-tauri/src/commands/test_pattern.rs"),
  "rust test_pattern"
);
const rustPatternBlock = rustTestPatternSource.match(/pub enum TestPatternKind\s*\{([\s\S]*?)\n\}/);
const rustPatternKinds = rustPatternBlock
  ? [...rustPatternBlock[1].matchAll(/^    ([A-Z][A-Za-z]*)\b/gm)].map(
      (m) => m[1][0].toLowerCase() + m[1].slice(1)
    )
  : [];
const tsPatternBlock = ledTestSource.match(/export type LedTestPattern =([\s\S]*?);\n\n/);
const tsPatternKinds = tsPatternBlock
  ? [...tsPatternBlock[1].matchAll(/kind: "([A-Za-z]+)"/g)].map((m) => m[1])
  : [];
check(
  rustPatternKinds.length > 0 && tsPatternKinds.length > 0,
  `extracted ${rustPatternKinds.length} Rust / ${tsPatternKinds.length} TS test pattern kinds`,
  "EXTRACTION FAILED: could not read Rust TestPatternKind or TS LedTestPattern"
);
check(
  rustPatternKinds.join(",") === tsPatternKinds.join(","),
  `LedTestPattern matches Rust TestPatternKind in order (${tsPatternKinds.join(" ")})`,
  `TEST PATTERN DRIFT:\n     Rust: ${rustPatternKinds.join(" ")}\n     TS  : ${tsPatternKinds.join(" ")}`
);
