import { expect, it } from "vitest";

import { lightsOf } from "@/features/lights/model/lights";
import { stripRow } from "@/test/lights";

import { outputAvailability, type OutputAvailability } from "../outputAvailability";

type Lights = Parameters<typeof outputAvailability>[0]["lights"];

const PANELS = { kind: "brand", on: true, tone: "rest", unfinished: null } as const;
const HUE_OFF = { kind: "hue", on: false, tone: "rest", unfinished: null } as const;

it("offers the modes to a light of another brand alone, and beside a Hue that is off", () => {
  const says = (...lights: Lights): OutputAvailability =>
    outputAvailability({ lights, localOutputConnected: false, hueConfigured: true, hueReachable: true, hueProbeVerdict: null, bootstrapDone: true });
  expect(says(PANELS, HUE_OFF)).toBe("ready");
  expect(says({ ...PANELS, tone: "lit" }, HUE_OFF)).toBe("ready");
  expect(says({ ...PANELS, tone: "wait" }, HUE_OFF)).toBe("checking");
  expect(says({ ...PANELS, tone: "fault" }, HUE_OFF)).toBe("none");
  expect(says({ ...PANELS, on: false }, HUE_OFF)).toBe("off");
  // A fresh install goes without `usb`, which is only its default, from the first mode on: Off left no way back.
  expect(says(...lightsOf([stripRow("ready", { brand: "nanoleaf" })], ["usb"]))).toBe("ready");
});
