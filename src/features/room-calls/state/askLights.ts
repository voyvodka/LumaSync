// Sets the lights for a program outside the editor. Who has them, and who is last, is Rust's to say (`outputs/outside.rs`).
import type { TFunction } from "i18next";

import { identifyHueLights } from "@/features/hue/hueOnboardingApi";
import { blinkLight } from "@/features/lights/lightsApi";
import { getScreenCapturePermission } from "@/features/mode/captureApi";
import { listenLightingRuntime } from "@/features/mode/lightingRuntimeEventsApi";
import { getLightingRuntime, setLightsFromOutside } from "@/features/mode/modeApi";
import { withEffect } from "@/features/mode/model/effectEdits";
import { isOutputsApplied, needsCalibration, startFailureNotice } from "@/features/mode/state/modeApplyOutcome";
import { readStoredScenes, sceneLevel, toModeConfig } from "@/features/scenes/model/sceneLibrary";
import { CAPTURE_FAILURE_BUCKET, isScreenCaptureBlocked } from "@/shared/contracts/capture";
import { EFFECT_ORDER } from "@/shared/contracts/effects";
import { HUE_IDENTIFY_STATUS } from "@/shared/contracts/hue";
import { type ApplyOutputsResult, LIGHTING_OUTPUTS_STATUS, LIGHTING_RUNTIME_PHASE, type LightingRuntimeSnapshot, type OutsideRequest } from "@/shared/contracts/lightingRuntime";
import { BLINK_LIGHT_STATUS } from "@/shared/contracts/lights";
import { LIGHTING_MODE_KIND, normalizeEffectPayload, resolveLitModeKind } from "@/shared/contracts/mode";
import type { ShellState } from "@/shared/contracts/shell";
import { parseHex } from "@/shared/lib/color";

import type { LightsAsked, Show } from "../model/lightsAsked";
import type { Turn } from "../model/pace";
import { type CalledLight, type CalledLights, type Refusal, refuse, Refused } from "../model/wire";
import { bridgeOf } from "./lightFacts";
import { lightsNow } from "./lightsNow";
import { type Now, roomsNow } from "./roomsNow";

/** Between the end of one change and the next: lights that flash can harm people. */
const REST_MS = 2000;
/** What is left of a call's time for the answer, once the lights are given up on. */
const ANSWER_MS = 2000;

let isAtIt = false;
let wasOver = Number.NEGATIVE_INFINITY;

/** Test seam: when the lights last changed is module state. */
export function __forgetLastChange(): void {
  isAtIt = false;
  wasOver = Number.NEGATIVE_INFINITY;
}

function take(): void {
  if (isAtIt) refuse("busy");
  const wait = Math.ceil(wasOver + REST_MS - Date.now());
  // Longer only where the clock was put back.
  if (wait > 0 && wait <= REST_MS) refuse("too_fast", { wait_ms: wait });
  isAtIt = true;
}

/** What `show` comes to over what runs. Nothing where it is what the lights do already. */
function modeFor(show: Show, runs: LightingRuntimeSnapshot, stored: ShellState): Pick<OutsideRequest, "mode" | "scene"> {
  switch (show.kind) {
    case "on":
      // As the button does it: the mode that was last lit, by its kind alone, which brings its look back.
      return runs.mode.kind === LIGHTING_MODE_KIND.OFF ? { mode: { kind: resolveLitModeKind(stored.lastLitKind) } } : {};
    case "off":
    case "ambilight":
      return { mode: { kind: show.kind } };
    case "colour": {
      const rgb = parseHex(show.colour) ?? refuse("not_understood", { about: "set.show.colour" });
      return { mode: { kind: LIGHTING_MODE_KIND.SOLID, solid: { ...rgb, brightness: 1, painted: {} } } };
    }
    case "effect": {
      const effect = EFFECT_ORDER.find((one) => one === show.effect) ?? refuse("not_found", { about: show.effect });
      const last = normalizeEffectPayload(runs.mode.effect ?? stored.lightingMode?.effect);
      return { mode: { kind: LIGHTING_MODE_KIND.EFFECT, effect: withEffect(last, effect) } };
    }
    case "scene": {
      const scene = readStoredScenes(stored.scenes).find(({ id }) => id === show.scene);
      const mode = scene && toModeConfig(scene);
      return mode ? { mode, scene: { level: sceneLevel(scene) } } : refuse("not_found", { about: show.scene });
    }
  }
}

const found = ({ lights }: CalledLights, light: string): CalledLight => lights.find(({ id }) => id === light) ?? refuse("not_found", { about: light });

/** What is asked can be done at all, as far as that is known before. */
function mayBlink(light: CalledLight, turned: LightsAsked["switch"]): void {
  if (light.can.includes("blink")) return;
  const comesOn = turned?.light === light.id && turned.on && light.kind === "strip" && light.state === "off";
  if (!comesOn) refuse(light.state === "away" ? "not_reached" : "does_not_fit", { about: light.id });
}

/** Why the lights did not follow, where nothing of them changed. A change that came to something else is no refusal: the
 *  answer shows how the lights are then. */
function refusalOf(result: ApplyOutputsResult, before: LightingRuntimeSnapshot, request: OutsideRequest, lights: CalledLights): Refusal | null {
  const { code, details } = result.status;
  if (code === LIGHTING_OUTPUTS_STATUS.OUTPUTS_HELD) return { code: "busy" };
  if (code === LIGHTING_OUTPUTS_STATUS.OUTPUTS_INVALID_REQUEST) return { code: "not_found", about: Object.keys(request.lights ?? {})[0] };
  // A newer choice of the user's, no light that is on, or nothing to do.
  const isSaidByTheLights = isOutputsApplied(result) || code === LIGHTING_OUTPUTS_STATUS.OUTPUTS_SUPERSEDED || code === LIGHTING_OUTPUTS_STATUS.OUTPUTS_NO_LIGHTS;
  if (isSaidByTheLights || request.lights || result.snapshot.mode.kind !== before.mode.kind) return null;
  console.warn(`[LumaSync] The lights did not do what a call asked: ${code} ${details ?? ""}`);
  if (needsCalibration(result)) return { code: "not_reached", about: lights.lights.find(({ kind, on }) => kind === "strip" && on)?.id };
  if (result.outcome.hueNotStarted !== null) return { code: "not_reached", about: lights.lights.find(({ kind }) => kind === "hue")?.id };
  switch (startFailureNotice(result)?.bucket) {
    case CAPTURE_FAILURE_BUCKET.PERMISSION:
      return { code: "needs_permission" };
    case CAPTURE_FAILURE_BUCKET.OUTPUT:
      return { code: "not_reached" };
    default:
      return { code: "failed" };
  }
}

async function blink({ id, kind }: CalledLight, now: Now): Promise<void> {
  if (kind === "strip") {
    const { status } = await blinkLight(id);
    if (status.code === BLINK_LIGHT_STATUS.BLINKED) return;
    return refuse(status.code === BLINK_LIGHT_STATUS.BUSY ? "busy" : status.code === BLINK_LIGHT_STATUS.NOT_FOUND ? "not_found" : "not_reached", { about: id });
  }
  const bridge = bridgeOf(now.stored);
  const channel = now.facts.lamps.find((lamp) => lamp.light === id)?.channel;
  const lamps = now.facts.read?.channels.find(({ index }) => index === channel?.channelIndex)?.lightIds ?? [];
  if (!bridge || lamps.length === 0) return refuse("not_reached", { about: id });
  const { code } = await identifyHueLights(bridge.ip, bridge.key, lamps);
  if (code === HUE_IDENTIFY_STATUS.OK || code === HUE_IDENTIFY_STATUS.PARTIAL) return;
  refuse(code === HUE_IDENTIFY_STATUS.BLOCKED_STREAMING ? "busy" : "not_reached", { about: id });
}

/** Once no change of the lights is under way: the user's own may have taken over, or a retune waits for one. */
async function atRest(): Promise<void> {
  let settle = () => {};
  const rested = new Promise<void>((resolve) => (settle = resolve));
  const look = ({ phase }: LightingRuntimeSnapshot) => phase === LIGHTING_RUNTIME_PHASE.IDLE && settle();
  const stop = await listenLightingRuntime(look);
  try {
    look(await getLightingRuntime());
    await rested;
  } finally {
    stop();
  }
}

/** Does what is asked, or refuses it with nothing done. Comes back once the lights have changed, or in time to say how
 *  far they are. */
export async function askLights(asked: LightsAsked, t: TFunction, turn: Turn): Promise<void> {
  take();
  let isLate = false;
  let isTouched = false;
  const work = async () => {
    const now = await roomsNow();
    const [lights, runs] = await Promise.all([lightsNow(now, now.facts, t), getLightingRuntime()]);
    const turned = asked.switch && found(lights, asked.switch.light);
    if (turned && !turned.can.includes("switch")) refuse("does_not_fit", { about: turned.id });
    const blinks = asked.blink === undefined ? undefined : found(lights, asked.blink);
    if (blinks) mayBlink(blinks, asked.switch);

    const request: OutsideRequest = {
      ...(asked.show && modeFor(asked.show, runs, now.stored)),
      ...(asked.brightness !== undefined && { brightness: asked.brightness / 100 }),
      ...(turned && turned.on !== asked.switch!.on && { lights: { [turned.id]: asked.switch!.on } }),
    };
    // Asked first, since a start raises the system's own question, which only the user may bring up. Also where Ambilight
    // seems to run: one whose capture died is started again.
    if (request.mode?.kind === LIGHTING_MODE_KIND.AMBILIGHT && isScreenCaptureBlocked((await getScreenCapturePermission()).code)) refuse("needs_permission");
    if (isLate || Date.now() > turn.until) refuse("busy");
    turn.begun = true;

    const isSet = Object.keys(request).length > 0;
    let isOvertaken = false;
    if (isSet) {
      isTouched = true;
      const result = await setLightsFromOutside(request);
      const refusal = refusalOf(result, runs, request, lights);
      if (refusal) {
        isTouched = false;
        throw new Refused(refusal.code, refusal.about === undefined ? {} : { about: refusal.about });
      }
      isOvertaken = result.status.code === LIGHTING_OUTPUTS_STATUS.OUTPUTS_SUPERSEDED;
    }
    // Whoever has taken over since, by an Off or a lock too, gets no blink over it.
    if (blinks && !isLate && !isOvertaken) {
      try {
        // A bridge blinks its lamps for whoever asks, so who has the lights is asked here.
        const { status } = await setLightsFromOutside({});
        if (status.code === LIGHTING_OUTPUTS_STATUS.OUTPUTS_HELD) refuse("busy");
        await blink(blinks, now);
        isTouched = true;
      } catch (error) {
        // The rest is done, and a refusal would say that nothing is.
        if (!isTouched) throw error;
        console.warn(`[LumaSync] A light did not blink for a call: ${error instanceof Refused ? error.refusal.code : String(error)}`);
      }
    }
    await atRest();
  };
  const done = work().finally(() => {
    isAtIt = false;
    if (isTouched) wasOver = Date.now();
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      isLate = true;
      resolve();
    }, turn.until - ANSWER_MS - Date.now());
  });
  // Later than that nobody hears how it ended.
  done.catch(() => {});
  try {
    await Promise.race([done, late]);
    // Whatever comes of the reading now, the lights are not asked any more.
    if (isLate && !turn.begun) refuse("busy");
  } finally {
    clearTimeout(timer);
  }
}
