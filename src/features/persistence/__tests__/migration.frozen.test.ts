import { describe, expect, it } from "vitest";

import cubeZones from "../cubeZonesV12.ts?raw";
import frozenHue from "../frozenHueSteps.ts?raw";
import migrations from "../migrations.ts?raw";
import resizedLights from "../resizedLightsV12.ts?raw";

// `stripsFromLegacy` stays live on purpose: its parity fixture holds it to Rust's reading of an
// unmigrated file, which a frozen copy here would let drift.
const LIVE = ["@/shared/contracts/shell", "@/features/strips/model/legacyStrips"];

const valueImports = (source: string) =>
  [...source.matchAll(/^import (?!type )[^;]*?from "([^"]+)";/gms)].map((match) => match[1]!);

describe("released migration steps", () => {
  it.each([
    ["migrations.ts", migrations],
    ["frozenHueSteps.ts", frozenHue],
    ["cubeZonesV12.ts", cubeZones],
    ["resizedLightsV12.ts", resizedLights],
  ])("%s runs no live feature code", (_name, source) => {
    expect(valueImports(source).filter((from) => !from.startsWith("./") && !LIVE.includes(from))).toEqual([]);
  });
});
