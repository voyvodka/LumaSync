import { resolve } from "node:path";

import { ROOT, check, checkWireUnion, constMembers, readOrEmpty, rustEnumWireValues, stripComments, stripRustTestModules, tsConstValues } from "./lib.mjs";

// ---------------------------------------------------------------------------
// Displays — the choice's status codes and the states of the captured display
// ---------------------------------------------------------------------------
const displaySource = readOrEmpty(resolve(ROOT, "src/shared/contracts/display.ts"), "display");
const rustDisplaysSource = readOrEmpty(resolve(ROOT, "src-tauri/src/commands/displays.rs"), "rust displays");

console.log("\n[ Displays — the choice and the captured display ]");
// `choose_status` is the only constructor of the choice's status.
checkWireUnion(
  "ChooseCaptureDisplayStatusCode",
  [...stripComments(stripRustTestModules(rustDisplaysSource)).matchAll(/choose_status\(\s*"([A-Z][A-Z0-9_]*)"/g)]
    .map((m) => m[1]),
  constMembers(displaySource, "CHOOSE_CAPTURE_DISPLAY_STATUS"),
  2
);

const rustStates = rustEnumWireValues(rustDisplaysSource, "CaptureDisplayState") ?? [];
const tsStates = tsConstValues(displaySource, "CAPTURE_DISPLAY_STATE");
check(
  rustStates.length > 0 && rustStates.join(",") === tsStates.join(","),
  `CAPTURE_DISPLAY_STATE matches Rust CaptureDisplayState (${tsStates.join(" ")})`,
  `CAPTURE_DISPLAY_STATE DRIFT:\n     Rust: ${rustStates.join(" ")}\n     TS  : ${tsStates.join(" ")}`
);
