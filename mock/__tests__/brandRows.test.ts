import { beforeEach, describe, expect, it } from "vitest";

import fixture from "../../src/shared/contracts/__tests__/fixtures/lights.json";
import { LIGHTS_COMMANDS, type ForgetLightStatusCode, type LightCommandResult, type UpdateLightStatusCode } from "../../src/shared/contracts/lights";
import { LIGHTING_RUNTIME_COMMANDS, type ApplyOutputsResult } from "../../src/shared/contracts/lightingRuntime";
import { SHELL_COMMANDS } from "../../src/shared/contracts/shell";
import type { ShellState } from "../../src/shared/contracts/shell";
import { dispatch } from "../dispatch";
import { lightCounts, lightRows } from "../lights";
import { SCENARIOS } from "../scenarios";
import { getWorld, setWorld } from "../state";

interface Case {
  name: string;
  saved: unknown;
  listed: string[];
  change?: { id: string; name?: string; forget?: boolean };
  after?: unknown;
}

/** Rust reads the same cases (`src-tauri/src/lights/brand_rows_tests.rs`). */
describe("the lights of a later build", () => {
  beforeEach(() => setWorld(SCENARIOS.empty.build()));

  it.each(fixture.brandRows as Case[])("$name", async ({ saved, listed, change, after }) => {
    setWorld({ ...SCENARIOS.empty.build(), shellState: saved as Partial<ShellState> });
    expect(lightRows().map(({ id, brand, reason }) => `${id}: ${brand} ${reason}`)).toEqual(listed);
    expect(lightCounts()).toEqual({ lightsOn: 0, lightsLit: 0 });
    if (change === undefined) return;
    const { id, name, forget } = change;
    const { status } = forget
      ? await dispatch<LightCommandResult<ForgetLightStatusCode>>(LIGHTS_COMMANDS.FORGET_LIGHT, { id })
      : await dispatch<LightCommandResult<UpdateLightStatusCode>>(LIGHTS_COMMANDS.UPDATE_LIGHT, { id, change: { name } });
    expect(status.code).toBe(forget ? "LIGHT_FORGOTTEN" : "LIGHT_UPDATED");
    expect((getWorld().shellState as { lights?: unknown }).lights).toEqual(after);
  });

  // Rust refuses the whole choice (`a_choice_that_names_a_light_without_a_driver_changes_nothing`).
  it("refuses a choice that names one, with all of it", async () => {
    setWorld(SCENARIOS["later-lights"].build());
    const request = { origin: "user", lights: { "7c1f": true, desk: false } };
    const answer = await dispatch<ApplyOutputsResult>(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, { request });
    expect(answer.status).toMatchObject({ code: "OUTPUTS_INVALID_REQUEST", details: 'unknown light "7c1f"' });
    expect(lightRows().find(({ id }) => id === "desk")).toMatchObject({ on: true });
  });

  it("keeps every window from writing the list", async () => {
    setWorld({ ...SCENARIOS["later-lights"].build() });
    const { lights } = getWorld().shellState as { lights: unknown };
    for (const patch of [{ set: { lights: {} }, remove: [] }, { set: {}, remove: ["lights"] }]) {
      await expect(dispatch(SHELL_COMMANDS.PATCH_SHELL_STATE, { patch })).rejects.toThrow("SHELL_STATE_KEY_REFUSED");
    }
    const request = { state: { schemaVersion: 13 }, expectedRevision: 0 };
    expect(await dispatch(SHELL_COMMANDS.REPLACE_SHELL_STATE, { request })).toMatchObject({ applied: true });
    expect(getWorld().shellState).toEqual({ schemaVersion: 13, lights });
  });
});
