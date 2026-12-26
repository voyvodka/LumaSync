import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { migrateShellState } from "../migrations";
import {
  SHELL_STATE_SCHEMA_VERSION,
  legacyField,
  makeBaseState,
} from "./support/migrationFixtures";

describe("migrateShellState — schemaVersion 2 → 3 (window center)", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("derives_center_from_legacy_corner_and_size_fields", () => {
    // Full mode: 900×620 inner, top-left at (100, 200) ⇒ center at (550, 510).
    const input = makeBaseState({
      schemaVersion: 2,
      windowX: 100,
      windowY: 200,
      windowWidth: 900,
      windowHeight: 620,
    });

    const out = migrateShellState(input);

    expect(out.schemaVersion).toBe(SHELL_STATE_SCHEMA_VERSION);
    expect(out.windowCenterX).toBe(550);
    expect(out.windowCenterY).toBe(510);

    // Legacy fields stripped from the migrated state.
    expect(legacyField(out, "windowX")).toBeUndefined();
    expect(legacyField(out, "windowY")).toBeUndefined();
    expect(legacyField(out, "windowWidth")).toBeUndefined();
    expect(legacyField(out, "windowHeight")).toBeUndefined();
  });

  it("nulls_center_when_all_legacy_corners_are_null", () => {
    // Fresh user that never moved the window — the legacy slot held all
    // four fields at `null`; the migration must NOT fabricate a center.
    const input = makeBaseState({
      schemaVersion: 2,
      windowX: null,
      windowY: null,
      windowWidth: null,
      windowHeight: null,
    });

    const out = migrateShellState(input);

    expect(out.schemaVersion).toBe(SHELL_STATE_SCHEMA_VERSION);
    expect(out.windowCenterX).toBeNull();
    expect(out.windowCenterY).toBeNull();
    expect(legacyField(out, "windowX")).toBeUndefined();
  });

  it("strips_legacy_corner_fields_even_when_center_is_derivable", () => {
    const input = makeBaseState({
      schemaVersion: 2,
      windowX: 10,
      windowY: 20,
      windowWidth: 320,
      windowHeight: 480,
    });

    const out = migrateShellState(input);

    expect(out.windowCenterX).toBe(170);
    expect(out.windowCenterY).toBe(260);
    // None of the four legacy keys may resurface on the migrated object.
    expect(legacyField(out, "windowX")).toBeUndefined();
    expect(legacyField(out, "windowY")).toBeUndefined();
    expect(legacyField(out, "windowWidth")).toBeUndefined();
    expect(legacyField(out, "windowHeight")).toBeUndefined();
  });

  it("preserves_unrelated_optional_fields_through_the_step", () => {
    // The 2 → 3 step must only touch geometry — every other persisted
    // setting (language, lastSuccessfulPort, hasCompletedOnboarding, …)
    // must round-trip untouched.
    const input = makeBaseState({
      schemaVersion: 2,
      windowX: 0,
      windowY: 0,
      windowWidth: 900,
      windowHeight: 620,
      language: "tr",
      showNerdStats: true,
      hasCompletedOnboarding: true,
      uiMode: "full",
      lastFullSize: { width: 1024, height: 720 },
    });

    const out = migrateShellState(input);

    expect(out.language).toBe("tr");
    expect(out.showNerdStats).toBe(true);
    expect(out.hasCompletedOnboarding).toBe(true);
    expect(out.uiMode).toBe("full");
    expect(out.lastFullSize).toEqual({ width: 1024, height: 720 });
  });
});

// ---------------------------------------------------------------------------
// 3 → 4 — recover hueZones stranded by the pre-fix Lights dock
// ---------------------------------------------------------------------------
