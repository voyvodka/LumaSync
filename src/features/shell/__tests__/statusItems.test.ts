import { describe, expect, it, vi } from "vitest";
import type { TFunction } from "i18next";

import { LIGHT_STATE, LIGHT_STATE_VIEW, type LightState } from "@/features/lights/model/lightState";
import type { Light } from "@/features/lights/model/lights";

import { buildStatusItems, type StatusItemsInput } from "../statusItems";

const t = ((key: string) => key) as unknown as TFunction;

const STRIP: Light = { id: "strip-1", kind: "usb", name: null, state: "lit", on: true, target: "usb", page: "strips" };
const HUE: Light = { id: "hue", kind: "hue", name: null, state: "lit", on: true, target: "hue", page: "hue" };

const healthy: StatusItemsInput = {
  ambilightActive: true,
  lights: [STRIP, HUE],
  onOpenLight: () => {},
};

const hue = (state: LightState, onOpenLight = healthy.onOpenLight) =>
  buildStatusItems({ ...healthy, lights: [{ ...HUE, state }], onOpenLight }, t)[1]!;

describe("buildStatusItems", () => {
  it("emits capture, then the lights in the order they are listed", () => {
    expect(buildStatusItems(healthy, t).map((i) => i.label)).toEqual([
      "shell:statusBar.capture",
      "lights:light.strip",
      "lights:light.hue",
    ]);
  });

  it("takes any number of lights, each with a key of its own", () => {
    const lights = [STRIP, { ...STRIP, id: "strip-2", name: "Desk" }, HUE];
    const items = buildStatusItems({ ...healthy, lights }, t).slice(1);
    expect(items.map((i) => i.label)).toEqual(["lights:light.strip", "Desk", "lights:light.hue"]);
    expect(new Set(items.map((i) => i.key)).size).toBe(3);
  });

  it("marks CAP ok only while ambilight is running", () => {
    expect(buildStatusItems(healthy, t)[0]).toMatchObject({ state: "shell:statusBar.captureReady", kind: "ok" });
    expect(buildStatusItems({ ...healthy, ambilightActive: false }, t)[0]).toMatchObject({ state: "—", kind: "idle" });
  });

  // The chip, the outputs column and the light's page each had a word of their own for one state.
  it("says the light's own word in every state, never colour alone", () => {
    for (const state of Object.values(LIGHT_STATE)) {
      const item = hue(state);
      expect(item.state).toBe(state === LIGHT_STATE.NOT_SET_UP ? "—" : LIGHT_STATE_VIEW[state].word);
      expect(item.kind.length).toBeGreaterThan(0);
    }
  });

  it.each([
    [LIGHT_STATE.LIT, "ok"],
    [LIGHT_STATE.READY, "idle"],
    [LIGHT_STATE.OFF, "off"],
    [LIGHT_STATE.CONNECTING, "active"],
    [LIGHT_STATE.UNREACHABLE, "active"],
  ] as const)("shows %s as %s", (state, kind) => {
    expect(hue(state).kind).toBe(kind);
  });

  it("offers the page exactly when there is something to deal with", () => {
    for (const state of Object.values(LIGHT_STATE)) {
      const needsUser = LIGHT_STATE_VIEW[state].tone === "fault" || state === LIGHT_STATE.NOT_SET_UP;
      expect(hue(state).attention !== undefined, state).toBe(needsUser);
    }
  });

  it("says what is wrong and opens that light", () => {
    const onOpenLight = vi.fn<StatusItemsInput["onOpenLight"]>();
    const item = hue(LIGHT_STATE.UNREACHABLE, onOpenLight);
    expect(item.attention).toMatchObject({
      hint: "shell:statusBar.hint.hueUnreachable",
      action: "settings:nav.sections.devices",
    });
    item.attention?.onAction();
    expect(onOpenLight).toHaveBeenCalledWith(expect.objectContaining({ page: "hue" }));
  });

  it("words the sentence for the kind of light", () => {
    const wled: Light = { ...STRIP, kind: "wled", state: "unreachable" };
    const [, item] = buildStatusItems({ ...healthy, lights: [wled] }, t);
    expect(item).toMatchObject({ id: "wled", label: "lights:light.wled", attention: { hint: "shell:statusBar.hint.wledSilent" } });
  });

  it("offers LED Setup for a strip whose LEDs are not set up", () => {
    const [, item] = buildStatusItems({ ...healthy, lights: [{ ...STRIP, state: "noLeds" }] }, t);
    expect(item?.attention?.action).toBe("shell:notices.actions.ledSetup");
  });
});
