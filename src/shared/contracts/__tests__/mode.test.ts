import { describe, expect, it } from "vitest";

import { DEFAULT_EFFECT, DEFAULT_SOLID_COLOR, LIGHTING_MODE_KIND, isLightingModeKind, normalizeAmbilightPayload, normalizeEffectPayload, normalizeLightingModeConfig, normalizeSolidColorPayload, type AmbilightPayload } from "../mode";
import outputDelay from "./fixtures/outputDelay.parity.json";

describe("lighting mode contracts", () => {
  it("accepts only off | ambilight | solid | effect mode kind values", () => {
    expect(LIGHTING_MODE_KIND).toEqual({
      OFF: "off",
      AMBILIGHT: "ambilight",
      SOLID: "solid",
      EFFECT: "effect",
    });

    expect(isLightingModeKind("off")).toBe(true);
    expect(isLightingModeKind("ambilight")).toBe(true);
    expect(isLightingModeKind("solid")).toBe(true);
    expect(isLightingModeKind("effect")).toBe(true);
    expect(isLightingModeKind("rainbow")).toBe(false);
  });

  // Rust reads an unknown id as the wave; so does the frontend, or the two would disagree.
  it("normalises an effect into range, an unknown id to the wave", () => {
    expect(normalizeEffectPayload({ id: "lightning", speed: 3, brightness: -1 })).toEqual({
      id: "wave",
      speed: 1,
      brightness: 0,
    });
    expect(normalizeLightingModeConfig({ kind: "effect" }).effect).toEqual(DEFAULT_EFFECT);
  });

  // Mirrors `a_v1_effect_reads_as_its_v2_equivalent` in effect_tests.rs.
  it("reads a v1 effect as what it became", () => {
    expect(normalizeEffectPayload({ id: "rainbow", speed: 0.3, brightness: 1 })).toMatchObject({
      id: "wave",
      palette: "rainbow",
    });
    expect(normalizeEffectPayload({ id: "cycle" })).toMatchObject({ id: "cycle", palette: "rainbow" });
    expect(normalizeEffectPayload({ id: "breathe", color: { r: 10, g: 20, b: 30 } })).toMatchObject({
      id: "breathe",
      palette: "custom",
      colors: [{ r: 10, g: 20, b: 30 }],
    });
    expect(normalizeEffectPayload({ id: "breathe" }).colors).toEqual([{ r: 255, g: 176, b: 32 }]);
  });

  // Mirrors `a_bad_field_fails_soft_on_its_own`.
  it("drops a bad effect field on its own and keeps the rest", () => {
    const effect = normalizeEffectPayload({
      id: "candle",
      speed: "fast" as never,
      palette: "neon" as never,
      direction: 7 as never,
      colors: [{ r: 300, g: 12.7, b: -4 }, "red" as never, { r: 1, g: 2, b: 3 }, { r: 4, g: 5, b: 6 }],
      intensity: 2,
      durationMinutes: 900,
    });
    expect(effect).toEqual({
      id: "candle",
      speed: 0.5,
      brightness: 1,
      colors: [
        { r: 255, g: 12, b: 0 },
        { r: 1, g: 2, b: 3 },
        { r: 4, g: 5, b: 6 },
      ],
      intensity: 1,
      durationMinutes: 120,
    });
  });

  // Mirrors `lenient_kelvin`: not a number is no kelvin; the rest rounds.
  it("reads a white's temperature the way Rust does", () => {
    expect(normalizeSolidColorPayload({ r: 1, g: 2, b: 3, brightness: 1, kelvin: "warm" as never })).not.toHaveProperty("kelvin");
    expect(normalizeSolidColorPayload({ r: 1, g: 2, b: 3, brightness: 1, kelvin: 2700.6 }).kelvin).toBe(2701);
  });

  it("normalizes solid mode payload as r,g,b,brightness", () => {
    expect(
      normalizeSolidColorPayload({
        r: 300,
        g: -10,
        b: 10.9,
        brightness: 2,
      }),
    ).toEqual({
      r: 255,
      g: 0,
      b: 10,
      brightness: 1,
    });
  });

  it("clamps ambilight payload fields to contract ranges with sensible defaults", () => {
    expect(normalizeAmbilightPayload({})).toEqual({
      brightness: 1,
      blackBorderDetection: false,
      smoothingAlpha: 0.35,
      saturation: 1,
    });

    expect(
      normalizeAmbilightPayload({
        brightness: 2,
        smoothingAlpha: 5,
        saturation: 9,
      }),
    ).toMatchObject({
      brightness: 1,
      smoothingAlpha: 1,
      saturation: 2,
    });

    expect(
      normalizeAmbilightPayload({
        brightness: -0.5,
        smoothingAlpha: 0,
        saturation: 0,
      }),
    ).toMatchObject({
      brightness: 0,
      smoothingAlpha: 0.05,
      saturation: 0.5,
    });

    // Non-finite inputs (NaN / ±Infinity) fall back to the per-field default
    // BEFORE clamping — they do not clamp to min/max. This matches the
    // toFiniteNumber + clampFloat pipeline in contracts.ts.
    expect(
      normalizeAmbilightPayload({
        brightness: Number.NaN,
        smoothingAlpha: Number.NEGATIVE_INFINITY,
        saturation: Number.POSITIVE_INFINITY,
      }),
    ).toMatchObject({
      brightness: 1,
      smoothingAlpha: 0.35,
      saturation: 1,
    });

    expect(normalizeAmbilightPayload({ blackBorderDetection: true }).blackBorderDetection).toBe(true);
  });
});

describe("normalizeLightingModeConfig room geometry", () => {
  // A persisted geometry would outlive the room map it was projected from.
  it("never round-trips roomGeometry, whatever the kind", () => {
    const roomGeometry = {
      dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 },
      tv: { x: 1.5, y: 0, width: 2, height: 0.3 },
      huePlacements: [],
    };
    for (const kind of [LIGHTING_MODE_KIND.AMBILIGHT, LIGHTING_MODE_KIND.SOLID, LIGHTING_MODE_KIND.OFF]) {
      expect(normalizeLightingModeConfig({ kind, roomGeometry })).not.toHaveProperty("roomGeometry");
    }
  });
});

describe("normalizeLightingModeConfig colour order", () => {
  // The function rebuilds the config field by field per kind, and the shell
  // verifier cannot see this file, so a branch that forgets the field silently
  // drops the order from every payload of that kind.
  it.each(Object.values(LIGHTING_MODE_KIND))("keeps colorOrder on the %s branch", (kind) => {
    expect(normalizeLightingModeConfig({ kind, colorOrder: "grb" }).colorOrder).toBe("grb");
  });

  it("keeps it on the fallback branch an unknown kind lands in", () => {
    const normalized = normalizeLightingModeConfig({
      kind: "rainbow" as never,
      colorOrder: "bgr",
    });
    expect(normalized.kind).toBe(LIGHTING_MODE_KIND.OFF);
    expect(normalized.colorOrder).toBe("bgr");
  });

  it("drops an unknown order instead of letting it fail the Rust payload", () => {
    expect(
      normalizeLightingModeConfig({ kind: "solid", colorOrder: "xyz" as never }).colorOrder,
    ).toBeUndefined();
  });
});

// Compact defaulted to a warm white the full window and the popup did not.
describe("DEFAULT_SOLID_COLOR", () => {
  it("is what a Solid config with no colour normalises to — the white Rust applies", () => {
    expect(normalizeSolidColorPayload()).toEqual(DEFAULT_SOLID_COLOR);
    expect(DEFAULT_SOLID_COLOR).toEqual({ r: 255, g: 255, b: 255, brightness: 1 });
  });
});

describe("the output delay", () => {
  // The same file is read by `an_output_delay_reads_as_the_frontend_reads_it` in config_tests.rs.
  it.each(outputDelay.cases)("reads as Rust reads it: $name", ({ ambilight, outputDelayMs }) => {
    const payload = normalizeAmbilightPayload(ambilight as Partial<AmbilightPayload>);
    expect(payload.outputDelayMs ?? null).toBe(outputDelayMs);
    // Absent stays absent: a 0 in its place would erase the delay the user set.
    expect("outputDelayMs" in payload).toBe(outputDelayMs !== null);
  });
});
