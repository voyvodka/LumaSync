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
  /** A strip's is its saved strip's; see `savedStripId`. */
  id: string;
  kind: LightKind;
  /** The user's own name for it; without one it is named after its kind. */
  name: string | null;
  state: LightState;
  /** Its switch: among the chosen outputs, or about to join them by itself. */
  on: boolean;
  /** The output its switch turns on and off. */
  target: HueRuntimeTarget;
  /** Its page on Devices. */
  page: DeviceCategory;
  /** What it is connected on; `null` while it is not, and for a light with no local output. */
  sink: LocalSink | null;
  /** How many LEDs its layout has, where it has one. */
  leds: number | null;
}

/** Everything the shell knows that says how a light is, a list per kind. */
export interface LightFacts {
  /** `transport` is what it is saved on, for a name while it is not connected. */
  strips: readonly (StripFacts & { id: string; name: string | null; transport: LocalSink["transport"] | null; leds: number | null })[];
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
      sink: facts.sink,
      leds: facts.leds,
    })),
    ...hue.map((facts): Light => {
      const state = hueLightState(facts);
      return {
        id: facts.id,
        kind: "hue",
        name: facts.name,
        state,
        // The session goes on without a Hue whose area is waited for, and takes it once it is free.
        on: facts.on || state === LIGHT_STATE.WAITING,
        target: "hue",
        page: "hue",
        sink: null,
        leds: null,
      };
    }),
  ];
}

/** A connected strip nobody saved yet: its first layout saves it, and gives it an id. */
export const UNSAVED_STRIP_ID = "strip";

/** The saved strip this light is, which Devices and LED Setup open it by; `null` for one without, and for Hue. */
export function savedStripId(light: Pick<Light, "id" | "kind">): string | null {
  return light.kind === "hue" || light.id === UNSAVED_STRIP_ID ? null : light.id;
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

/** A mode left on this light alone goes on: a Hue session being got back is still the mode's. */
function carriesTheMode(light: Light): boolean {
  return canLight(light) || (light.kind === "hue" && light.state === LIGHT_STATE.CONNECTING);
}

export interface LightSwitch {
  checked: boolean;
  disabled: boolean;
}

/**
 * The switch of one light among all of them; `null` for one whose way on is its page. It says what the
 * user chose, also while the light is on its way, and the last one to carry a mode stays on: with the
 * strip unplugged, turning Hue off would leave nothing lit.
 */
export function lightSwitch(light: Light, lights: readonly Light[]): LightSwitch | null {
  const last = light.on && !lights.some((other) => other.on && other.target !== light.target && carriesTheMode(other));
  // A strip with no layout holds every mode back while it is chosen: its switch lets go of it.
  if (light.state === LIGHT_STATE.NO_LEDS) return last ? null : { checked: light.on, disabled: false };
  if (lightStateView(light).tone === "fault") return null;
  const unknown = light.state === LIGHT_STATE.NOT_SET_UP || light.state === LIGHT_STATE.CHECKING;
  return { checked: light.on && isSetUp(light), disabled: unknown || last };
}

/** The outputs after `light`'s switch is pressed, in the order the app lists them. */
export function targetsAfterToggle(light: Light, lights: readonly Light[], targets: readonly HueRuntimeTarget[]): HueRuntimeTarget[] {
  // One about to join is on and not among the outputs yet.
  const on = (target: HueRuntimeTarget) => targets.includes(target) || lights.some((other) => other.on && other.target === target);
  return OUTPUT_TARGETS.filter((target) => (target === light.target ? !light.on : on(target)));
}

/** With nothing to light, the one of the user's own lights to put right. */
export function lightToFix(lights: readonly Light[]): Light | null {
  const broken = lights.filter((light) => lightStateView(light).tone === "fault");
  return broken.find(({ on }) => on) ?? broken[0] ?? null;
}
