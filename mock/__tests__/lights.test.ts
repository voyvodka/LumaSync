import { beforeEach, describe, expect, it } from "vitest";

import {
  LIGHT_REASON,
  LIGHT_STATE,
  LIGHTS_COMMANDS,
  type ForgetLightStatusCode,
  type LightChange,
  type LightCommandResult,
  type LightRow,
  type LightsSnapshot,
  type UpdateLightStatusCode,
} from "../../src/shared/contracts/lights";
import { PREVIEW_COMMANDS, type LedTestPatternResult } from "../../src/shared/contracts/preview";
import { dispatch } from "../dispatch";
import { lightRows, lightsSnapshot } from "../lights";
import { SCENARIOS, type ScenarioId } from "../scenarios";
import { getWorld, mutate, setWorld } from "../state";

const says = (rows: readonly LightRow[]) => rows.map(({ id, state, reason }) => (reason ? `${id}: ${state} ${reason}` : `${id}: ${state}`));

function open(scenario: ScenarioId): LightRow[] {
  setWorld(SCENARIOS[scenario].build());
  return lightRows();
}

describe("the lights of a world", () => {
  beforeEach(() => setWorld(SCENARIOS.empty.build()));

  it("has worlds of one, two, three and twelve lights", () => {
    expect(says(open("one-strip"))).toEqual(["strip-1: lit"]);
    expect(says(open("two-strips"))).toEqual(["desk: lit", "shelf: unplugged"]);
    expect(says(open("strip-did-not-start"))).toEqual(["desk: lit", "shelf: blocked fault"]);
    expect(says(open("three-lights"))).toEqual(["desk: lit", "panel: lit", "hue: lit"]);
    expect(open("twelve-lights")).toHaveLength(12);
  });

  it("shows every state among twelve", () => {
    expect(new Set(open("twelve-lights").map((row) => row.state))).toEqual(new Set(Object.values(LIGHT_STATE)));
  });

  it("has any light say any state and any reason", () => {
    const said = [
      ...Object.values(LIGHT_STATE).map((state) => ({ state, reason: null, detail: null })),
      ...Object.values(LIGHT_REASON).map((reason) => ({ state: LIGHT_STATE.BLOCKED, reason, detail: null })),
    ];
    for (const { id } of open("three-lights")) {
      for (const standing of said) {
        mutate((w) => {
          w.lightsSay = { [id]: standing };
        });
        expect(lightRows().find((row) => row.id === id)).toMatchObject(standing);
      }
    }
  });

  it("gives the older worlds a list of their own", () => {
    expect(says(open("furnished"))).toEqual(["strip-1: lit", "strip-2: off", "hue: ready"]);
    expect(says(open("hue-unreachable"))[2]).toBe("hue: silent noAnswer");
    expect(says(open("hue-key-expired"))[2]).toBe("hue: blocked needsPairing");
    expect(says(open("usb-only"))).toEqual(["strip-1: blocked setZoneCount"]);
    expect(open("empty")).toEqual([]);
  });

  it("follows a strip through an unplug", () => {
    open("one-strip");
    mutate((w) => {
      w.serial.idleEntry = { portName: w.serial.connectedPort!, code: "PORT_NOT_FOUND" };
      w.serial.connectedPort = null;
    });
    expect(says(lightRows())).toEqual(["strip-1: unplugged"]);
  });

  it("lights the strips a test names and no other", async () => {
    open("two-strips");
    mutate((w) => {
      w.lightsSay = undefined;
      w.serial.idleEntry = { portName: "COM11", code: "PORT_NOT_FOUND" };
    });
    const pattern = { kind: "solid", r: 255, g: 255, b: 255 };
    const start = (lights: string[]) =>
      dispatch<LedTestPatternResult>(PREVIEW_COMMANDS.START_TEST_PATTERN, { payload: { pattern, brightness: 1, lights } });
    expect(await start(["shelf"])).toMatchObject({ active: true, previewOnly: true });
    expect(says(lightRows())).toEqual(["desk: ready", "shelf: unplugged"]);
    expect(await start(["desk"])).toMatchObject({ active: true, previewOnly: false });
    expect(await start(["attic"])).toMatchObject({ active: false, status: { details: "attic" } });
    await dispatch(PREVIEW_COMMANDS.STOP_TEST_PATTERN);
    expect(says(lightRows())).toEqual(["desk: lit", "shelf: unplugged"]);
  });

  it("changes a strip by its id, leaves what is absent and clears what is null", async () => {
    open("two-strips");
    const update = (id: string, change: LightChange) =>
      dispatch<LightCommandResult<UpdateLightStatusCode>>(LIGHTS_COMMANDS.UPDATE_LIGHT, { id, change });
    const named = await update("shelf", { brand: "adalight", hardware: { colorOrder: "bgr", chipType: "sk6812-rgbw" } });
    expect(named.snapshot.lights[1]).toMatchObject({ name: "Shelf", brand: "adalight", hardware: { colorOrder: "bgr", chipType: "sk6812-rgbw" } });
    const cleared = await update("shelf", { name: null, layout: null, hardware: { colorOrder: null } });
    expect(cleared.snapshot.lights[1]).toMatchObject({ name: null, layout: null, brand: "adalight", hardware: { chipType: "sk6812-rgbw" } });
    expect(cleared.snapshot.lights[0]).toMatchObject({ name: "Desk" });
    expect((await update("shelf", { afterOff: "restore" })).status).toMatchObject({ code: "LIGHT_INVALID", details: "afterOff" });
    expect((await update("attic", {})).status.code).toBe("LIGHT_NOT_FOUND");
  });

  it("tries a strip that did not start again, and forgets one", async () => {
    open("strip-did-not-start");
    mutate((w) => {
      w.lightsSay = { desk: { state: "blocked", reason: "fault", detail: null } };
    });
    await dispatch(LIGHTS_COMMANDS.RETRY_LIGHT, { id: "desk" });
    expect(says(lightRows())[0]).toBe("desk: lit");

    const forgotten = await dispatch<LightCommandResult<ForgetLightStatusCode>>(LIGHTS_COMMANDS.FORGET_LIGHT, { id: "desk" });
    expect(forgotten.snapshot.lights.map((row) => row.id)).toEqual(["shelf"]);
    expect(getWorld().serial.connectedPort).toBeNull();
    expect(getWorld().lighting.mode.kind).toBe("off");
  });

  it("raises the revision with a change and not without one", async () => {
    open("two-strips");
    const first = lightsSnapshot().revision;
    mutate((w) => {
      w.extraLatencyMs = 0;
    });
    expect(lightsSnapshot().revision).toBe(first);
    mutate((w) => {
      w.lighting.mode = { kind: "off" };
    });
    const answer = await dispatch<LightsSnapshot>(LIGHTS_COMMANDS.GET_LIGHTS);
    expect(answer.revision).toBeGreaterThan(first);
    expect(says(answer.lights)).toEqual(["desk: ready", "shelf: unplugged"]);
    expect(getWorld().lighting.mode.kind).toBe("off");
  });
});
