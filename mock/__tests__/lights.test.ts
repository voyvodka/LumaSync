import { beforeEach, describe, expect, it } from "vitest";

import { LIGHT_REASON, LIGHT_STATE, LIGHTS_COMMANDS, type LightRow, type LightsSnapshot } from "../../src/shared/contracts/lights";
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

  it.each(["one-strip", "two-strips", "three-lights", "twelve-lights"] as const)("%s can have any of its lights say anything", (scenario) => {
    for (const { id } of open(scenario)) {
      for (const state of Object.values(LIGHT_STATE)) {
        for (const reason of [null, ...Object.values(LIGHT_REASON)]) {
          mutate((w) => {
            w.lightsSay = { [id]: { state, reason, detail: null } };
          });
          expect(lightRows().find((row) => row.id === id)).toMatchObject({ state, reason });
        }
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
