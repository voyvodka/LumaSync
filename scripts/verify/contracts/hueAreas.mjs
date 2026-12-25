import { resolve } from "node:path";

import { ROOT, check, checkWireUnion, constMembers, readOrEmpty, rustEnumWireValues, stripComments, tsConstValues } from "./lib.mjs";

// ---------------------------------------------------------------------------
// Hue's areas — their wire enums held equal to the contract's values, the codes
// of each command read off its one status constructor, and the name's length.
// ---------------------------------------------------------------------------
console.log("\n[ Hue areas — Rust → hueAreas.ts parity ]");

const areasSource = readOrEmpty(resolve(ROOT, "src/shared/contracts/hueAreas.ts"), "hueAreas");
const rust = (file) =>
  stripComments(readOrEmpty(resolve(ROOT, "src-tauri/src/commands/hue/areas", file), `rust hue/areas/${file}`));

const rustWire = rust("wire.rs");
for (const [rustEnum, tsConst] of [
  ["HueAreaSpot", "HUE_AREA_SPOT"],
  ["HueAreaPlaceFrom", "HUE_AREA_PLACE_FROM"],
  ["HueAreaStreamer", "HUE_AREA_STREAMER"],
  ["HueAreaPart", "HUE_AREA_PART"],
  ["HueAreaUndoOf", "HUE_AREA_UNDO_OF"],
]) {
  const wire = (rustEnumWireValues(rustWire, rustEnum) ?? []).sort();
  const ts = tsConstValues(areasSource, tsConst).sort();
  check(
    wire.length > 0 && wire.join(",") === ts.join(","),
    `${tsConst} matches Rust ${rustEnum} (${ts.join(" ")})`,
    `WIRE ENUM DRIFT: ${rustEnum} [${wire.join(" ")}] vs ${tsConst} [${ts.join(" ")}]`
  );
}

const rustCommands = rust("commands.rs");
const BRIDGE_CODES = ["HUE_IP_INVALID", "AUTH_INVALID_RE_PAIR_REQUIRED"];
for (const [union, constructor, tsConst, shared, count] of [
  ["ReadHueAreaStatusCode", "read_status", "READ_HUE_AREA_STATUS", BRIDGE_CODES, 5],
  ["CreateHueAreaStatusCode", "create_status", "CREATE_HUE_AREA_STATUS", BRIDGE_CODES, 10],
  ["SaveHueAreaStatusCode", "save_status", "SAVE_HUE_AREA_STATUS", BRIDGE_CODES, 14],
  ["DeleteHueAreaStatusCode", "delete_status", "DELETE_HUE_AREA_STATUS", BRIDGE_CODES, 11],
  ["UndoHueAreaStatusCode", "undo_status", "UNDO_HUE_AREA_STATUS", BRIDGE_CODES, 14],
  ["AllowHueAreaStatusCode", "allow_status", "ALLOW_HUE_AREA_STATUS", [], 3],
]) {
  const calls = rustCommands.matchAll(new RegExp(`\\b${constructor}\\(\\s*"([A-Z][A-Z0-9_]*)"`, "g"));
  checkWireUnion(union, [...calls].map((m) => m[1]), [...constMembers(areasSource, tsConst), ...shared], count);
}

const rustNameMax = rust("assumptions.rs").match(/NAME_MAX_CHARS: usize = ([0-9]+);/)?.[1];
const tsNameMax = areasSource.match(/HUE_AREA_NAME_MAX = ([0-9]+);/)?.[1];
check(
  rustNameMax !== undefined && rustNameMax === tsNameMax,
  `an area's name is as long in both (${tsNameMax})`,
  `NAME LENGTH DRIFT: ${rustNameMax ?? "missing"} in assumptions.rs, ${tsNameMax ?? "missing"} in hueAreas.ts`
);

// The nine places, which the page keeps in the room where the bridge did not take one.
const rustPlaces = rust("place.rs");
const lengths = Object.fromEntries([...rustPlaces.matchAll(/const ([A-Z]+): f64 = (-?[0-9.]+);/g)].map((m) => [m[1], Number(m[2])]));
const lengthOf = (word) => (/^-?[0-9.]+$/.test(word) ? Number(word) : word.startsWith("-") ? -lengths[word.slice(1)] : lengths[word]);
const rustSpots = [...rustPlaces.matchAll(/\(HueAreaSpot::([A-Za-z]+),\s*(-?[\w.]+),\s*(-?[\w.]+)\)/g)].map(
  ([, spot, x, y]) => `${spot[0].toLowerCase()}${spot.slice(1)} ${lengthOf(x)} ${lengthOf(y)}`
);
const spotNames = Object.fromEntries(
  [...(areasSource.match(/HUE_AREA_SPOT = \{([\s\S]*?)\} as const/)?.[1] ?? "").matchAll(/([A-Z_]+): "([A-Za-z]+)"/g)].map((m) => [m[1], m[2]])
);
const tsSpots = [...areasSource.matchAll(/\[HUE_AREA_SPOT\.([A-Z_]+)\]: \[(-?[0-9.]+), (-?[0-9.]+)\]/g)].map(
  ([, key, x, y]) => `${spotNames[key]} ${Number(x)} ${Number(y)}`
);
check(
  rustSpots.length === 9 && [...rustSpots].sort().join() === [...tsSpots].sort().join(),
  "the nine places are the same in both",
  `SPOT DRIFT: place.rs [${rustSpots.join("; ")}] vs HUE_AREA_SPOT_AT [${tsSpots.join("; ")}]`
);
