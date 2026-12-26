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
import {
  LIGHTING_RUNTIME_COMMANDS,
  type ApplyOutputsRequest,
  type ApplyOutputsResult,
  type LightingRuntimeSnapshot,
} from "../../src/shared/contracts/lightingRuntime";
import type { LightingModeKind } from "../../src/shared/contracts/mode";
import { PREVIEW_COMMANDS, type LedTestPatternResult } from "../../src/shared/contracts/preview";
import { SHELL_COMMANDS } from "../../src/shared/contracts/shell";
import type { LedStrip } from "../../src/shared/contracts/strips";
import { dispatch } from "../dispatch";
import { lightsHandlers } from "../handlers/lights";
import { lightRows, lightsSnapshot } from "../lights";
import { SCENARIOS, type ScenarioId } from "../scenarios";
import { getWorld, mutate, setWorld, subscribe } from "../state";

const says = (rows: readonly LightRow[]) => rows.map(({ id, state, reason }) => (reason ? `${id}: ${state} ${reason}` : `${id}: ${state}`));

function open(scenario: ScenarioId): LightRow[] {
  setWorld(SCENARIOS[scenario].build());
  return lightRows();
}

const switches = () => Object.fromEntries(lightRows().map(({ id, on }) => [id, on]));

function choose(lights?: Record<string, boolean>, kind?: LightingModeKind): Promise<ApplyOutputsResult> {
  const request: ApplyOutputsRequest = { origin: "user", lights, mode: kind && { kind } };
  return dispatch<ApplyOutputsResult>(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, { request });
}

describe("the lights of a world", () => {
  beforeEach(() => setWorld(SCENARIOS.empty.build()));

  it("has worlds of one, two, three and twelve lights", () => {
    expect(says(open("one-strip"))).toEqual(["strip-1: lit"]);
    expect(says(open("two-strips"))).toEqual(["desk: lit", "shelf: unplugged"]);
    expect(says(open("strip-did-not-start"))).toEqual(["desk: lit", "shelf: blocked fault"]);
    expect(says(open("three-lights"))).toEqual(["desk: lit", "panel: lit", "hue: lit"]);
    expect(says(open("light-off"))).toEqual(["desk: lit", "shelf: off", "hue: lit"]);
    expect(says(open("all-off"))).toEqual(["desk: off", "shelf: off", "hue: off"]);
    expect(says(open("usb-and-wled"))).toEqual(["desk: lit", "panel: lit"]);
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

  it("says that a picture lights them over Off, and that a test before it ended", async () => {
    open("furnished");
    mutate((w) => {
      w.shellState.lastOutputTargets = ["usb", "hue"];
      w.lighting.mode = { kind: "off" };
    });
    expect(says(lightRows())).toEqual(["strip-1: ready", "strip-2: off", "hue: ready"]);
    const pattern = { kind: "guide" };
    const test = await dispatch<LedTestPatternResult>(PREVIEW_COMMANDS.START_TEST_PATTERN, { payload: { pattern, brightness: 1 } });
    await dispatch(PREVIEW_COMMANDS.OPEN_PREVIEW);
    let heard: string[] = [];
    const stop = subscribe(() => {
      heard = says(lightRows());
    });

    await dispatch(PREVIEW_COMMANDS.START_SCENE, { payload: { kind: "spiral" } });

    stop();
    expect(heard).toEqual(["strip-1: lit", "strip-2: off", "hue: lit"]);
    const { endedTestRun } = await dispatch<LightingRuntimeSnapshot>(LIGHTING_RUNTIME_COMMANDS.GET_LIGHTING_RUNTIME, {});
    expect(endedTestRun).toBe(test.runId);
    await dispatch(PREVIEW_COMMANDS.STOP_SCENE);
    expect(says(lightRows())).toEqual(["strip-1: ready", "strip-2: off", "hue: ready"]);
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
    await update("shelf", { tape: { leds: 180, laps: 2 } });
    expect((await update("shelf", { tape: { laps: null } })).snapshot.lights[1]!.tape).toEqual({ leds: 180 });
    expect((await update("shelf", { tape: { leds: null } })).snapshot.lights[1]!.tape).toBeNull();
    expect((await update("shelf", { afterOff: "restore" })).status).toMatchObject({ code: "LIGHT_INVALID", details: "afterOff" });
    expect((await update("attic", {})).status.code).toBe("LIGHT_NOT_FOUND");
  });

  // A first layout, and a strip turned on by the user's own connect, are written by the window.
  it("follows what a window saves", async () => {
    const [strip, panel] = open("furnished");
    const saved = getWorld().shellState.ledStrips as LedStrip[];
    const ledStrips = saved.map((each) => ({ ...each, enabled: each.id === panel!.id }));
    await dispatch(SHELL_COMMANDS.PATCH_SHELL_STATE, { patch: { set: { ledStrips }, remove: [], writerId: "main" } });
    expect(lightRows().map(({ id, on }) => [id, on])).toEqual([[strip!.id, false], [panel!.id, true], ["hue", true]]);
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

  it("switches no other strip on for one it forgets", async () => {
    open("two-strips");
    await choose({ shelf: false });
    await dispatch(LIGHTS_COMMANDS.FORGET_LIGHT, { id: "desk" });
    expect(switches()).toEqual({ shelf: false });
    expect(getWorld().shellState.lastOutputTargets).toEqual([]);
  });

  it("switches the lights it is told to, each on its own", async () => {
    open("two-strips");
    mutate((w) => {
      w.lightsSay = undefined;
    });
    const both = await choose({ shelf: true });
    expect(says(lightRows())).toEqual(["desk: lit", "shelf: lit"]);
    expect(both.snapshot).toMatchObject({ activeTargets: ["usb"], lightsOn: 2, lightsLit: 2 });

    expect((await choose({ desk: false })).snapshot).toMatchObject({ lightsOn: 1, lightsLit: 1 });
    expect(says(lightRows())).toEqual(["desk: off", "shelf: lit"]);
    expect(getWorld().serial.connectedPort).toBe("COM11");

    const none = await choose({ shelf: false });
    expect(none.status.code).toBe("OUTPUTS_APPLIED");
    expect(none.snapshot).toMatchObject({ active: false, lightsOn: 0, lightsLit: 0 });
    expect(getWorld().shellState.lightingMode).toMatchObject({ kind: "off" });
    expect(getWorld().shellState.lastOutputTargets).toEqual([]);
    expect((await choose(undefined, "solid")).status.code).toBe("OUTPUTS_NO_LIGHTS");
    expect((await choose({ desk: true }, "solid")).snapshot).toMatchObject({ active: true, lightsLit: 1 });
  });

  it("runs cables, Hue and one WLED device beside each other, and another device in its place", async () => {
    open("three-lights");
    mutate((w) => {
      w.lightsSay = undefined;
      const panel = w.shellState.ledStrips!.find(({ id }) => id === "panel")!;
      const sink = { ip: "192.168.1.57", port: 4048, ledCount: 60, protocol: "ddp" as const };
      w.shellState.ledStrips!.push({ ...panel, id: "door", enabled: false, transport: { kind: "wled", sink } });
    });
    await choose({ desk: true });
    expect(switches()).toEqual({ desk: true, panel: true, door: false, hue: true });
    expect(getWorld().wled.connectedHost).toBe("192.168.1.42");
    await choose({ door: true });
    expect(switches()).toEqual({ desk: true, panel: false, door: true, hue: true });
    expect(getWorld()).toMatchObject({ serial: { connectedPort: "COM10" }, wled: { connectedHost: "192.168.1.57" } });
    expect(says(lightRows()).slice(0, 3)).toEqual(["desk: lit", "panel: off", "door: lit"]);
  });

  it("refuses a light it does not have, and lights beside outputs", async () => {
    open("three-lights");
    const before = switches();
    expect((await choose({ desk: false, attic: true })).status).toMatchObject({
      code: "OUTPUTS_INVALID_REQUEST",
      details: 'unknown light "attic"',
    });
    const both: ApplyOutputsRequest = { origin: "user", targets: ["usb"], lights: { hue: false } };
    const answer = await dispatch<ApplyOutputsResult>(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, { request: both });
    expect(answer.status.code).toBe("OUTPUTS_INVALID_REQUEST");
    expect(switches()).toEqual(before);
  });

  it("blinks what is connected, and nothing while a test or a scene has the lights", async () => {
    // Past the second and a half its answer is made to take.
    const blink = (id: string) => lightsHandlers[LIGHTS_COMMANDS.BLINK_LIGHT]({ id }).status.code;
    open("two-strips");
    expect(blink("desk")).toBe("LIGHT_BLINKED");
    expect(blink("shelf")).toBe("LIGHT_NOT_REACHED");
    mutate((w) => {
      w.shellState.lastOutputTargets = [];
    });
    expect(says(lightRows())[0]).toBe("desk: off");
    expect(blink("desk")).toBe("LIGHT_NOT_REACHED");
    mutate((w) => {
      w.shellState.lastOutputTargets = ["usb"];
      w.lightsSay = { desk: { state: "silent", reason: null, detail: null } };
    });
    expect(blink("desk")).toBe("LIGHT_NOT_REACHED");

    open("two-strips");
    const pattern = { kind: "solid", r: 255, g: 255, b: 255 };
    await dispatch(PREVIEW_COMMANDS.START_TEST_PATTERN, { payload: { pattern, brightness: 1 } });
    expect(blink("desk")).toBe("LIGHT_BUSY");
    await dispatch(PREVIEW_COMMANDS.STOP_TEST_PATTERN);
    await dispatch(PREVIEW_COMMANDS.OPEN_PREVIEW);
    await dispatch(PREVIEW_COMMANDS.START_SCENE, { payload: { kind: "colorFields" } });
    expect(blink("desk")).toBe("LIGHT_BUSY");
    await dispatch(PREVIEW_COMMANDS.CLOSE_PREVIEW);
    expect(blink("desk")).toBe("LIGHT_BLINKED");
  });

  it("takes from the health what a running mode cannot get to its lights", async () => {
    open("one-strip");
    mutate((w) => {
      w.telemetry.lastOutputErrorCode = "LED_OUTPUT_WRITE_FAILED";
      w.telemetry.lastOutputErrorAtSecs = 0;
    });
    expect(lightRows()[0]).toMatchObject({ state: "silent", reason: null, detail: "LED_OUTPUT_WRITE_FAILED" });

    open("three-lights");
    mutate((w) => {
      w.lightsSay = undefined;
      w.telemetry.workerStopped = true;
    });
    expect(says(lightRows())).toEqual(["desk: blocked fault", "panel: blocked fault", "hue: blocked fault"]);
    await dispatch(LIGHTS_COMMANDS.RETRY_LIGHT, { id: "hue" });
    expect(says(lightRows())).toEqual(["desk: lit", "panel: lit", "hue: lit"]);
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
