import type { TFunction } from "i18next";

import type { LocalSink } from "@/features/device/localSink";
import type { DeviceCategory } from "@/features/device/model/deviceCategories";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";
import { OUTPUT_TARGETS } from "@/shared/contracts/mode";

import {
  LIGHT_STATE,
  LIGHT_STATE_VIEW,
  hueLightState,
  stripLightState,
  type HueFacts,
  type LightState,
  type LightStateView,
  type StripFacts,
} from "./lightState";

export type LightKind = "usb" | "wled" | "hue";

/** One light the user has: a strip, a WLED device, a Hue area. Every reader takes a list of any length. */
export interface Light {
  id: string;
  kind: LightKind;
  /** The user's own name for it; without one it is named after its kind. */
  name: string | null;
  state: LightState;
  /** Among the chosen outputs. */
  on: boolean;
  /** The output its switch turns on and off. */
  target: HueRuntimeTarget;
  /** Its page on Devices. */
  page: DeviceCategory;
}

/** Everything the shell knows that says how a light is, a list per kind. */
export interface LightFacts {
  /** `transport` is what it is saved on, for a name while it is not connected. */
  strips: readonly (StripFacts & { id: string; name: string | null; transport: LocalSink["transport"] | null })[];
  hue: readonly (HueFacts & { id: string; name: string | null })[];
}

export function lightsOf({ strips, hue }: LightFacts): Light[] {
  return [
    ...strips.map((facts): Light => ({
      id: facts.id,
      kind: (facts.sink?.transport ?? facts.transport) === "wled" ? "wled" : "usb",
      name: facts.name,
      state: stripLightState(facts),
      on: facts.on,
      target: "usb",
      page: "strips",
    })),
    ...hue.map((facts): Light => ({
      id: facts.id,
      kind: "hue",
      name: facts.name,
      state: hueLightState(facts),
      on: facts.on,
      target: "hue",
      page: "hue",
    })),
  ];
}

const KIND_NAME = {
  usb: "lights:light.strip",
  wled: "lights:light.wled",
  hue: "lights:light.hue",
} as const satisfies Record<LightKind, string>;

export function lightName(light: Pick<Light, "name" | "kind">, t: TFunction): string {
  return light.name ?? t(KIND_NAME[light.kind]);
}

export function lightStateView(light: Pick<Light, "state">): LightStateView {
  return LIGHT_STATE_VIEW[light.state];
}

/** Something the user has, rather than a kind of light nobody added. */
export function isSetUp(light: Pick<Light, "state">): boolean {
  return light.state !== LIGHT_STATE.NOT_SET_UP;
}

/** It gets light now, or would if it were chosen. */
export function canLight(light: Pick<Light, "state">): boolean {
  const { tone } = lightStateView(light);
  return tone === "lit" || light.state === LIGHT_STATE.READY || light.state === LIGHT_STATE.OFF;
}

export interface LightSwitch {
  checked: boolean;
  disabled: boolean;
}

/**
 * The switch of one light among all of them. One that cannot light reads as off, whatever is
 * chosen, and the last one that can stays on: with the strip unplugged, turning Hue off would leave
 * nothing lit.
 */
export function lightSwitch(light: Light, lights: readonly Light[]): LightSwitch {
  const live = lights.filter((other) => other.on && canLight(other));
  // A strip with no layout holds every mode back while it is chosen: its switch lets go of it.
  if (light.state === LIGHT_STATE.NO_LEDS) return { checked: light.on, disabled: light.on && live.length === 0 };
  if (!canLight(light)) return { checked: false, disabled: true };
  return { checked: light.on, disabled: light.on && live.every((other) => other.target === light.target) };
}

/** The outputs after `light`'s switch is pressed, in the order the app lists them. */
export function targetsAfterToggle(light: Light, targets: readonly HueRuntimeTarget[]): HueRuntimeTarget[] {
  return OUTPUT_TARGETS.filter((target) => (target === light.target ? !light.on : targets.includes(target)));
}
