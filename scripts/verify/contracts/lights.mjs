import { resolve } from "node:path";

import { ROOT, check, checkWireUnion, constMembers, readOrEmpty, rustEnumWireValues, stripComments, tsConstValues } from "./lib.mjs";
import { hueSource } from "./sources.mjs";

// ---------------------------------------------------------------------------
// The lights by id — their wire enums held equal to the contract's values, and
// the codes of each command, read off its one status constructor.
// ---------------------------------------------------------------------------
console.log("\n[ Lights by id — Rust → lights.ts parity ]");

const lightsSource = readOrEmpty(resolve(ROOT, "src/shared/contracts/lights.ts"), "lights");
const rustWire = stripComments(readOrEmpty(resolve(ROOT, "src-tauri/src/lights/wire.rs"), "rust lights/wire"));

const rustRestore = stripComments(
  readOrEmpty(resolve(ROOT, "src-tauri/src/commands/hue/light_restore.rs"), "rust hue/light_restore")
);

for (const [rustSource, rustEnum, tsSource, tsConst] of [
  [rustWire, "LightState", lightsSource, "LIGHT_STATE"],
  [rustWire, "LightReason", lightsSource, "LIGHT_REASON"],
  [rustWire, "LightSearchState", lightsSource, "LIGHT_SEARCH_STATE"],
  [rustWire, "LightCountFrom", lightsSource, "LIGHT_COUNT_FROM"],
  [rustWire, "LightPartKind", lightsSource, "LIGHT_PART_KIND"],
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

const rustCommands = ["adding", "commands", "firewall", "pairing", "reporting"]
  .map((name) => stripComments(readOrEmpty(resolve(ROOT, `src-tauri/src/lights/${name}.rs`), `rust lights/${name}`)))
  .join("\n");
for (const [union, constructor, tsConst, count] of [
  ["FindLightStatusCode", "find_status", "FIND_LIGHT_STATUS", 5],
  ["AddLightStatusCode", "add_status", "ADD_LIGHT_STATUS", 9],
  ["ReplaceLightStatusCode", "replace_status", "REPLACE_LIGHT_STATUS", 10],
  ["UpdateLightStatusCode", "update_status", "UPDATE_LIGHT_STATUS", 4],
  ["BlinkLightStatusCode", "blink_status", "BLINK_LIGHT_STATUS", 5],
  ["FirewallSettingsStatusCode", "firewall_status", "FIREWALL_SETTINGS_STATUS", 3],
  ["RetryLightStatusCode", "retry_status", "RETRY_LIGHT_STATUS", 3],
  ["PairLightStatusCode", "pair_status", "PAIR_LIGHT_STATUS", 9],
  ["ReportLightStatusCode", "report_status", "REPORT_LIGHT_STATUS", 2],
  ["ForgetLightStatusCode", "forget_status", "FORGET_LIGHT_STATUS", 5],
]) {
  const calls = rustCommands.matchAll(new RegExp(`${constructor}\\(\\s*"([A-Z][A-Z0-9_]*)"`, "g"));
  checkWireUnion(union, [...calls].map((m) => m[1]), constMembers(lightsSource, tsConst), count);
}
