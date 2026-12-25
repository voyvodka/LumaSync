import { resolve } from "node:path";

import { ROOT, check, readOrEmpty, rustEnumWireValues, stripComments, tsConstValues } from "./lib.mjs";
import { hueSource } from "./sources.mjs";

// ---------------------------------------------------------------------------
// The lights by id — their wire enums held equal to the contract's values.
// ---------------------------------------------------------------------------
console.log("\n[ Lights by id — Rust → lights.ts parity ]");

const lightsSource = readOrEmpty(resolve(ROOT, "src/shared/contracts/lights.ts"), "lights");
const rustWire = stripComments(readOrEmpty(resolve(ROOT, "src-tauri/src/lights/wire.rs"), "rust lights/wire"));

const rustRestore = stripComments(
  readOrEmpty(resolve(ROOT, "src-tauri/src/commands/hue/light_restore.rs"), "rust hue/light_restore")
);

for (const [rustSource, rustEnum, tsSource, tsConst] of [
  [rustWire, "LightBrand", lightsSource, "LIGHT_BRAND"],
  [rustWire, "LightState", lightsSource, "LIGHT_STATE"],
  [rustWire, "LightReason", lightsSource, "LIGHT_REASON"],
  // `afterOff` of the Hue row.
  [rustRestore, "HueLightsAfterStop", hueSource, "HUE_OFF_BEHAVIOR"],
]) {
  const rust = (rustEnumWireValues(rustSource, rustEnum) ?? []).sort();
  const ts = tsConstValues(tsSource, tsConst).sort();
  check(
    rust.length > 0 && rust.join(",") === ts.join(","),
    `${tsConst} matches Rust ${rustEnum} (${ts.join(" ")})`,
    `WIRE ENUM DRIFT: ${rustEnum} [${rust.join(" ")}] vs ${tsConst} [${ts.join(" ")}]`
  );
}
