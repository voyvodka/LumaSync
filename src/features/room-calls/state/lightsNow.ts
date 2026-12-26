// The lights as a program outside the editor reads them: which there are, how each is, and what plays.
import type { TFunction } from "i18next";

import { getLights } from "@/features/lights/lightsApi";
import { hasDevice, type Light, lightName, lightSwitch, lightsOf } from "@/features/lights/model/lights";
import { getLightingRuntime } from "@/features/mode/modeApi";
import { hueChannelName } from "@/features/room-map/model/hueChannelLabel";
import type { RoomsRead } from "@/features/room-map/state/roomWriter";
import { activeScene, isSceneAvailable, readStoredScenes, sceneName } from "@/features/scenes/model/sceneLibrary";
import { EFFECT_ORDER } from "@/shared/contracts/effects";
import { DEFAULT_LIGHTING_SMOOTHING_PRESET } from "@/shared/contracts/lighting";
import { LIGHT_STATE, type LightState } from "@/shared/contracts/lights";
import { LIGHTING_MODE_KIND, type LightingModeConfig, normalizeEffectPayload, normalizeSolidColorPayload } from "@/shared/contracts/mode";
import { kelvinToRgb, rgbToHex } from "@/shared/lib/color";
import { clamp } from "@/shared/lib/math";

import { describeRoom } from "../model/describe";
import { cleaned } from "../model/shape";
import type { LightFacts } from "../model/things";
import type { CalledLight, CalledLights } from "../model/wire";

/** Whatever keeps a light from being reached is one thing to who asks from outside. */
const STATE = {
  [LIGHT_STATE.OFF]: "off",
  [LIGHT_STATE.READY]: "ready",
  [LIGHT_STATE.OPENING]: "opening",
  [LIGHT_STATE.LIT]: "lit",
  [LIGHT_STATE.SILENT]: "away",
  [LIGHT_STATE.UNPLUGGED]: "away",
  [LIGHT_STATE.TAKEN]: "away",
  [LIGHT_STATE.BLOCKED]: "away",
} as const satisfies Record<LightState, CalledLight["state"]>;

function modeNow(mode: LightingModeConfig, scene: string | undefined): CalledLights["mode"] {
  const playing = scene === undefined ? {} : { scene };
  switch (mode.kind) {
    case LIGHTING_MODE_KIND.SOLID: {
      const solid = normalizeSolidColorPayload(mode.solid ?? undefined);
      return { kind: "colour", colour: rgbToHex(solid.kelvin != null ? kelvinToRgb(solid.kelvin) : solid), ...playing };
    }
    case LIGHTING_MODE_KIND.EFFECT:
      return { kind: "effect", effect: normalizeEffectPayload(mode.effect).id, ...playing };
    default:
      return { kind: mode.kind, ...playing };
  }
}

/** The lamps of the area under the Hue light they are parts of, by the room's own names where it has any. */
function lampsUnder(hue: Light, { rooms }: RoomsRead, facts: LightFacts, t: TFunction): CalledLight[] {
  const inRoom = new Map(describeRoom({ id: "open", name: "" }, rooms.open, facts).lamps.flatMap((lamp) => (lamp.light ? [[lamp.light, lamp.name] as const] : [])));
  return facts.lamps.map(({ light, name, channel }) => ({
    id: light,
    name: cleaned(inRoom.get(light) ?? name ?? hueChannelName({ channelId: channel.channelId }, t)),
    kind: "hue_lamp",
    on: hue.on,
    state: STATE[hue.state],
    can: name === null || STATE[hue.state] === "away" ? ["place"] : ["blink", "place"],
  }));
}

export async function lightsNow(read: RoomsRead, facts: LightFacts, t: TFunction): Promise<CalledLights> {
  const [{ lights: rows }, runtime] = await Promise.all([getLights(), getLightingRuntime()]);
  const lights = lightsOf(rows.filter(hasDevice), runtime.missingTargets);
  const scenes = readStoredScenes(read.stored.scenes).filter(isSceneAvailable);
  const { mode } = runtime;
  const scene = activeScene(scenes, mode, mode.ambilight?.lightingSmoothingPreset ?? read.stored.lightingIntensityPreset ?? DEFAULT_LIGHTING_SMOOTHING_PRESET);
  const serial = new Set(facts.strips.flatMap((strip) => (strip.transport?.kind === "serial" ? [strip.id] : [])));
  return {
    mode: modeNow(mode, mode.kind === LIGHTING_MODE_KIND.OFF ? undefined : scene?.id),
    // What the slider shows: a scene can play at a level of its own.
    brightness: clamp(Math.round((mode.level ?? runtime.brightness) * 100), 0, 100),
    lights: lights.flatMap((light): CalledLight[] => {
      const isHue = light.kind === "hue";
      const state = STATE[light.state];
      const own: CalledLight = {
        id: light.id,
        name: cleaned(lightName(light, t)),
        kind: isHue ? "hue" : "strip",
        on: light.on,
        state,
        can: [...(lightSwitch(light, lights) !== null ? (["switch"] as const) : []), ...(!isHue && (state === "lit" || state === "ready") ? (["blink"] as const) : []), ...(serial.has(light.id) ? (["place"] as const) : [])],
      };
      return isHue ? [own, ...lampsUnder(light, read, facts, t)] : [own];
    }),
    scenes: scenes.map((one) => ({ id: one.id, name: cleaned(sceneName(one, t)) })),
    effects: [...EFFECT_ORDER],
  };
}
