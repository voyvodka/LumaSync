import { describe, expect, it } from "vitest";

import { adoptOlderBuildWrites, migrateShellState } from "../migrations";
import { SHELL_STATE_SCHEMA_VERSION, makeBaseState } from "./support/migrationFixtures";
import type { ShellState } from "./support/migrationFixtures";

const RETIRED = ["ledPreviewPopupCenterX", "ledPreviewPopupCenterY", "hueOnboardingStep"];

describe("migrateV12ToV13 — the preview's popup is a bar", () => {
  function v12State(extra: Record<string, unknown>): ShellState {
    return { ...makeBaseState({ schemaVersion: 12 }), ...extra } as ShellState;
  }

  it("drops where the popup stood and keeps everything beside it", () => {
    const out = migrateShellState(
      v12State({ ledPreviewPopupCenterX: 640, ledPreviewPopupCenterY: null, hueOnboardingStep: "ready", uiZoom: 110 }),
    );

    for (const key of RETIRED) expect(out).not.toHaveProperty(key);
    expect(out.uiZoom).toBe(110);
    expect(out.schemaVersion).toBe(SHELL_STATE_SCHEMA_VERSION);
  });

  it("clears what an older build saved again, and leaves what is beside it", () => {
    const out = adoptOlderBuildWrites({ ...v12State({ ledPreviewPopupCenterX: 640 }), schemaVersion: SHELL_STATE_SCHEMA_VERSION, uiZoom: 110 });

    expect(out).not.toHaveProperty("ledPreviewPopupCenterX");
    expect(out.uiZoom).toBe(110);
  });
});
