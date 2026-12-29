/**
 * The lighting transaction's fixtures: a small version of `outputs/` over
 * the mode apply and stop in `./device.ts` and the Hue fixtures in `./hue.ts`.
 * It keeps the rules a caller can see — Hue up before the mode, Off stops Hue
 * too, a `[usb, hue]` start the Hue gate refuses runs on USB, a choice is
 * saved — and announces every change on `lighting://runtime-changed`, which is what every
 * window renders from.
 */

import {
  HUE_COMMANDS,
  HUE_FORGET_STATUS,
  HUE_RUNTIME_STATUS,
  type HueRuntimeTarget,
} from "../../src/shared/contracts/hue";
import { HUE_LEFT_OUT_REASON, type HueLeftOutReason } from "../../src/shared/contracts/lighting";
import { LIGHTING_EVENTS } from "../../src/shared/contracts/lightingRuntime";
import {
  LIGHTING_ORIGIN,
  LIGHTING_RUNTIME_COMMANDS,
  USB_HELD_OUT_REASON,
  type ApplyOutputsOutcome,
  type ApplyOutputsResult,
  type LightingOrigin,
  type LightingOutcome,
  type LightingOutputsStatusCode,
  type LightingRuntimeSnapshot,
  type UsbHeldOutReason,
} from "../../src/shared/contracts/lightingRuntime";
import type { AmbilightPayload, LightingModeConfig, LightingModeKind, SolidColorPayload } from "../../src/shared/contracts/mode";
import { LED_TEST_COMMANDS, LED_TEST_STATUS } from "../../src/shared/contracts/ledTest";
import type { ShellState } from "../../src/shared/contracts/shell";
import type { AppLight } from "../../src/shared/contracts/appLight";
import { readStoredScenes, sceneLevel as levelOf, sceneSmoothing, toModeConfig } from "../../src/features/scenes/model/sceneLibrary";
import { appRows, appsWorld, sayOfApps } from "../apps";
import { switched } from "../brandLights";
import { emitMockEvent } from "../events";
import { kindOf } from "../../src/features/lights/model/lights";
import { isNotDriven } from "../../src/features/lights/model/lightState";
import { forgetWhatItSays, isReachable, lightCounts, lightRows } from "../lights";
import { getWorld, mutate, subscribe } from "../state";
import { connect, letGo } from "../stripLinks";
import { switchLights, type LightChoice } from "../switchLights";
import { applyLightingMode, stopLightingMode } from "./device";
import { activeStreamerHeld, restartHueStream, startHueStream, stopHueStream } from "./hue";
import { onResponseSaved, patchShellStateAsRust, removeShellStateKeys, writeShellStateKey } from "./shell";
import { stripsOf } from "../../src/features/strips/model/stripSelectors";
import { status } from "./status";
import type { TypedHandlers } from "./types";
import { endOnScreen, onScreenOpens } from "./onScreen";

/** The order Rust lists the outputs in. */
const OUTPUT_TARGETS: readonly HueRuntimeTarget[] = ["usb", "hue"];

let revision = 0;
let requestId = 0;
/** The session selection; `null` until a request or the saved targets set it. */
let selection: HueRuntimeTarget[] | null = null;
let heldOut: HueLeftOutReason | null = null;
let usbHeldOut: UsbHeldOutReason | null = null;
/** `LightingIntent::missing`: left the session through no choice of the user's. */
let missing: HueRuntimeTarget[] = [];
/** `OutputsState::unasked_output`: a local output came back by itself, with `usb` not chosen since. */
let unasked = false;
/** The newest choice's answer, which every later snapshot carries. */
let lastOutcome: LightingOutcome | null = null;
/** As Rust's `StoredTuning.brightness`: the user's, for every mode; `null` until a choice or retune sets it. */
let shared: number | null = null;
/** As Rust's `StoredTuning.level`: the running scene's own, which the user's brightness never becomes. */
let sceneLevel: number | null = null;
/** As Rust's `StoredTuning.rests_at`: the scene that was switched off or went out with its strip, which its mode
 *  turned on again is. */
let restsAt: { kind: LightingModeConfig["kind"]; level: number } | null = null;

/** Selects again what the session went on without and the user has on. */
function bringMissing(): void {
  const on = savedTargets(true);
  selection = OUTPUT_TARGETS.filter((target) => selection?.includes(target) || (missing.includes(target) && on.includes(target)));
  missing = missing.filter((target) => !selection?.includes(target));
}

function saveLightsOut(): void {
  const saved = (getWorld().shellState as ShellState).lightingMode;
  if (saved) patchShellStateAsRust({ lightingMode: { ...saved, kind: "off" } });
}

function miss(target: HueRuntimeTarget): void {
  if (!missing.includes(target)) missing = OUTPUT_TARGETS.filter((each) => each === target || missing.includes(each));
}

/** The brightness `mode` chose: its own kind's payload, when it carries one. */
function chosenBrightness(mode: LightingModeConfig | null | undefined): number | undefined {
  if (mode?.kind === "solid") return mode.solid?.brightness;
  if (mode?.kind === "ambilight") return mode.ambilight?.brightness;
  if (mode?.kind === "effect") return mode.effect?.brightness;
  return undefined;
}

function sharedBrightness(): number {
  return shared ?? chosenBrightness(getWorld().lighting.mode) ?? 1;
}

function atShared<T extends { brightness: number }>(payload: T | null | undefined): T | undefined {
  return payload ? { ...payload, brightness: sceneLevel ?? sharedBrightness() } : undefined;
}

/** `PreviewRuntime::test_run`: the newest test's number, which a change to a running one keeps. */
let testRun = 0;
let runningTest: { usb: boolean } | null = null;

/** As every end in Rust: the next snapshot counts the run among the ended. `false` when none ran. */
function endTest(): boolean {
  const ended = runningTest !== null;
  runningTest = null;
  if (getWorld().testLights) {
    mutate((w) => {
      w.testLights = null;
    });
  }
  return ended;
}

// A picture was pressed last, so a running test ends, and its window hears of it.
onScreenOpens(() => {
  if (endTest()) publish();
});

/** A test pattern has the lights, whether or not it named any. */
export const isTesting = (): boolean => runningTest !== null;

/** One the app drives. */
const isLight = (id: string) => lightRows().some((row) => row.id === id && !isNotDriven(row));

/** `driven.any_on` in Rust: one of another brand is on, so a mode has something to run on without any target. */
const brandIsOn = () => lightRows().some((row) => kindOf(row) === "brand" && row.on && !isNotDriven(row));

const CHOICES: readonly LightingOrigin[] = [LIGHTING_ORIGIN.USER, LIGHTING_ORIGIN.TRAY, LIGHTING_ORIGIN.POPUP];

/** `exactly`: none saved is none, where the lights themselves are asked for. */
function savedTargets(exactly = false): HueRuntimeTarget[] {
  const saved = getWorld().shellState?.lastOutputTargets;
  return Array.isArray(saved) && (exactly || saved.length > 0) ? [...saved] : ["usb"];
}

function snapshot(): LightingRuntimeSnapshot {
  const { lighting, hue } = getWorld();
  const mode = lighting.mode;
  const targets: HueRuntimeTarget[] = mode.targets?.length || brandIsOn() ? (mode.targets ?? []) : ["usb"];
  revision += 1;
  return {
    revision,
    // Off has none to run at.
    mode: { ...mode, level: mode.kind === "off" ? null : sceneLevel },
    brightness: sharedBrightness(),
    active: mode.kind !== "off",
    activeTargets: mode.kind === "off" ? [] : targets.filter((t) => t !== "hue" || hue.streaming),
    selectedTargets: selection ?? savedTargets(),
    missingTargets: [...missing],
    ...lightCounts(),
    phase: "idle",
    requestId: requestId || null,
    hueHeldOutReason: heldOut,
    usbHeldOutReason: unasked && !(selection ?? savedTargets()).includes("usb") ? USB_HELD_OUT_REASON.DESELECTED : usbHeldOut,
    bootHueRetry: null,
    lastOutcome,
    forApp: appsWorld().on !== null,
    endedTestRun: runningTest === null ? testRun : testRun - 1,
  };
}

function publish(): LightingRuntimeSnapshot {
  const next = snapshot();
  void emitMockEvent(LIGHTING_EVENTS.RUNTIME_CHANGED, next);
  return next;
}

function emptyOutcome(): ApplyOutputsOutcome {
  return {
    hueStartCode: null,
    hueLeftOut: null,
    hueNotStarted: null,
    applyStatus: null,
    stopFailed: [],
    droppedTargets: [],
    modeEnded: false,
    wledAdvisory: null,
  };
}

function reply(
  code: LightingOutputsStatusCode,
  outcome: ApplyOutputsOutcome,
  details: string | null = null,
  choice: { origin: LightingOrigin; kind: LightingModeKind } | null = null,
): ApplyOutputsResult {
  requestId += 1;
  const answer = status(code, "Mock lighting transaction", details);
  if (choice !== null) {
    lastOutcome = { requestId, ...choice, status: answer, outcome };
  }
  return {
    status: answer,
    requestId,
    snapshot: publish(),
    outcome,
  };
}

function stopHueIfStreaming(): void {
  if (getWorld().hue.streaming) stopHueStream();
}

/** `release_hue_with` in `outputs/away_tray.rs`: Hue leaves the running mode, with its bridge or its area. */
export function releaseHue(): ApplyOutputsResult {
  const outcome = emptyOutcome();
  mutate((w) => {
    w.hue.streaming = false;
    w.hue.stopped = true;
    const remaining = (w.lighting.mode.targets ?? []).filter((t) => t !== "hue");
    if (w.lighting.mode.kind !== "off" && remaining.length === 0) outcome.modeEnded = true;
    w.lighting.mode =
      remaining.length > 0
        ? { ...w.lighting.mode, targets: remaining }
        : { ...w.lighting.mode, kind: "off" };
  });
  return reply("OUTPUTS_APPLIED", outcome);
}

/** `hue_refusal_reason` in `outputs/transaction.rs`: what the start answered, as the reason Hue stays out. */
function hueRefusal(): HueLeftOutReason {
  const { hue } = getWorld();
  if (!hue.credentialValid) return HUE_LEFT_OUT_REASON.AUTH;
  if (!hue.reachable) return HUE_LEFT_OUT_REASON.UNREACHABLE;
  if (activeStreamerHeld(hue)) return HUE_LEFT_OUT_REASON.IN_USE;
  return HUE_LEFT_OUT_REASON.UNREACHABLE;
}

/** `restart_hue_with` in `outputs/away_tray.rs`: a fresh stream for a Hue that is switched on, in the mode that
 * runs. */
export function restartHue(): void {
  const running = getWorld().lighting.mode;
  if (running.kind === "off") return;
  const chosen = selection ?? savedTargets();
  selection = chosen.includes("hue") ? chosen : [...chosen, "hue"];
  missing = missing.filter((target) => target !== "hue");
  heldOut = null;
  if (!restartHueStream().active) {
    // On Hue alone the mode keeps running, for the next try to join.
    if (selection.includes("usb")) {
      heldOut = hueRefusal();
      selection = ["usb"];
      miss("hue");
    }
  }
  applyLightingMode({ ...running, targets: selection });
  publish();
}

/** The app of `row` came to the front: its light over what runs, which is held (`outputs/app_light.rs`). */
export function appOpens(row: string, light: AppLight): void {
  const { mode } = getWorld().lighting;
  const before = appsWorld().before ?? { mode, brightness: sharedBrightness(), level: sceneLevel };
  const scene = "sceneId" in light ? readStoredScenes(getWorld().shellState.scenes).find(({ id }) => id === light.sceneId) : undefined;
  const config = "sceneId" in light ? scene && toModeConfig(scene) : { kind: light.kind };
  if (!config) return;
  const response = scene ? sceneSmoothing(scene) : getWorld().shellState.lightingIntensityPreset;
  const refuse = (code: LightingOutputsStatusCode, reason: string | null, outcome: ApplyOutputsOutcome) => {
    const refusal = status(code, "Mock lighting transaction", reason);
    sayOfApps({ refused: { row, why: { requestId: 0, origin: LIGHTING_ORIGIN.BOOT, kind: config.kind, status: refusal, outcome } } });
  };
  if (config.kind === "off") stopLightingMode();
  else if ((selection ?? savedTargets(true)).length === 0) return refuse("OUTPUTS_NO_LIGHTS", null, emptyOutcome());
  else {
    const looks = { solid: withKeptPainting(config.solid, mode.solid) ?? mode.solid, ambilight: config.ambilight ?? mode.ambilight, effect: config.effect ?? mode.effect };
    const applied = applyLightingMode({ kind: config.kind, ...looks, targets: selection ?? savedTargets() });
    if (applied.mode.kind !== config.kind) {
      return refuse("OUTPUTS_REFUSED", applied.status.code, { ...emptyOutcome(), applyStatus: applied.status });
    }
    sceneLevel = scene ? levelOf(scene) : null;
    const { solid, ambilight, effect } = looks;
    mutate((w) => {
      w.lighting.mode = {
        ...w.lighting.mode,
        level: sceneLevel,
        solid: atShared(solid),
        ambilight: { ...atShared(ambilight ?? { brightness: 1 })!, ...(response ? { lightingSmoothingPreset: response } : {}) },
        effect: atShared(effect),
      };
    });
  }
  sayOfApps({ on: row, refused: null, before });
  publish();
}

/** The user's own looks again, with nothing of the run left. `null` where no app had the lights. */
function takeBeforeApp(): LightingModeConfig | null {
  const { before } = appsWorld();
  if (before === null) return null;
  shared = before.brightness;
  sceneLevel = before.level;
  sayOfApps({ on: null, before: null });
  return before.mode;
}

/** A light chosen by hand ends the app's, and is chosen over the user's own look. */
function chooseOverApp(): void {
  const users = takeBeforeApp();
  if (users === null) return;
  mutate((w) => {
    const { solid, ambilight, effect } = users;
    w.lighting.mode = { ...w.lighting.mode, solid, ambilight, effect };
  });
}

/** Its last window is gone, and what was there before comes back. */
export function appCloses(): void {
  const before = takeBeforeApp();
  if (before === null) return;
  const saved = getWorld().shellState.lightingIntensityPreset;
  mutate((w) => {
    w.lighting.mode = before;
  });
  // The windows were shown the run's response as the setting.
  if (saved) patchShellStateAsRust({ lightingIntensityPreset: saved });
  else removeShellStateKeys(["lightingIntensityPreset"]);
  publish();
}

/** A change of the list reaches the light that is on, as in the rule: taken out it ends, and another light
 *  follows at once. */
export function installAppRules(): void {
  const lightOn = () => {
    const light = appRows().find(({ row }) => row === appsWorld().on)?.light;
    return light && JSON.stringify("sceneId" in light ? light.sceneId : light.kind);
  };
  let held = lightOn();
  subscribe(() => {
    const { on } = appsWorld();
    const now = lightOn();
    if (on === null || now === held) {
      held = now;
      return;
    }
    held = now;
    const row = appRows().find((entry) => entry.row === on);
    // Outside the write that told of it.
    queueMicrotask(() => (row ? appOpens(on, row.light) : appCloses()));
  });
}

onResponseSaved((preset) => {
  if (appsWorld().on === null || getWorld().lighting.mode.kind !== "ambilight") return false;
  mutate((w) => {
    const ambilight = w.lighting.mode.ambilight ?? { brightness: 1 };
    w.lighting.mode = { ...w.lighting.mode, ambilight: { ...ambilight, lightingSmoothingPreset: preset as AmbilightPayload["lightingSmoothingPreset"] } };
  });
  publish();
  return true;
});

/** `drop_local_output` in `outputs/transaction.rs`: the last local output is gone. */
export function dropLocalOutput(gone: "unplugged" | "released"): void {
  const run = selection ?? savedTargets();
  const running = getWorld().lighting.mode.kind !== "off";
  const rest = run.filter((target) => target !== "usb");
  if (runningTest?.usb && endTest()) publish();
  if (unasked) {
    unasked = false;
    publish();
  }
  if (!run.includes("usb") || (rest.length === 0 && !running)) return;
  if (rest.length === 0) {
    // The mode ends as Off does, and the selection is kept for when the strip is back.
    if (gone === "unplugged") {
      restsAt = sceneLevel === null ? null : { kind: getWorld().lighting.mode.kind, level: sceneLevel };
      usbHeldOut = USB_HELD_OUT_REASON.UNPLUGGED_LIGHTS_OFF;
    }
    stopLightingMode();
  } else {
    selection = rest;
    miss("usb");
    if (running) {
      mutate((w) => {
        w.lighting.mode = { ...w.lighting.mode, targets: rest };
      });
      if (gone === "unplugged") usbHeldOut = USB_HELD_OUT_REASON.UNPLUGGED;
    }
  }
  publish();
}

/** `refuse_local_output` in `outputs/boot.rs`: the saved port was refused at launch. */
export function refuseLocalOutput(): void {
  const run = selection ?? savedTargets();
  if (!run.includes("usb") && run.length > 0) return;
  miss("usb");
  usbHeldOut = USB_HELD_OUT_REASON.PORT_REFUSED;
  const rest = run.filter((target) => target !== "usb");
  selection = rest.length === 0 && getWorld().shellState?.lastHueAreaId ? ["hue"] : rest;
  publish();
}

/** `output_connected` in `outputs/boot.rs`, for one that came back by itself: a `usb` that was only
 * missing is selected again. */
export function localOutputConnected(): void {
  usbHeldOut = null;
  unasked = true;
  if (missing.includes("usb")) {
    missing = missing.filter((target) => target !== "usb");
    selection = OUTPUT_TARGETS.filter((target) => target === "usb" || selection?.includes(target));
    const run = selection;
    if (getWorld().lighting.mode.kind !== "off") {
      mutate((w) => {
        w.lighting.mode = { ...w.lighting.mode, targets: run };
      });
    }
  }
  if ((selection ?? savedTargets()).includes("usb")) unasked = false;
  publish();
}

/** `forget_strip` in `lights/switch.rs`: the last strip that was on is out of the list. */
export function turnStripsOff(): void {
  writeShellStateKey("lastOutputTargets", savedTargets(true).filter((target) => target !== "usb"));
  selection = (selection ?? []).filter((target) => target !== "usb");
  missing = missing.filter((target) => target !== "usb");
  if (selection.length === 0 && getWorld().lighting.mode.kind === "off") saveLightsOut();
  publish();
}

/** `switch_saved` in `outputs/switch.rs`: written, the strips that came on connected, the others let go. */
function switchSaved(choice: LightChoice): void {
  const before = stripsOf(getWorld().shellState as ShellState);
  const lights = switched(choice);
  if (lights) patchShellStateAsRust({ lights });
  for (const id of Object.keys(choice)) if (!before.some((strip) => strip.id === id)) forgetWhatItSays(id);
  if (lights && !Object.keys(choice).some((id) => id === "hue" || before.some((strip) => strip.id === id))) return;
  const next = switchLights(before, savedTargets(true), choice);
  patchShellStateAsRust({ ledStrips: next.strips, lastOutputTargets: next.targets });
  for (const strip of next.strips) {
    if (strip.transport !== null && !strip.enabled) letGo(strip);
    if (choice[strip.id] !== undefined) forgetWhatItSays(strip.id);
  }
  for (const strip of next.strips) if (strip.enabled && choice[strip.id]) connect(strip);
  const strips = next.targets.includes("usb");
  const hue = choice.hue ?? (selection ?? savedTargets()).includes("hue");
  selection = [...(strips ? (["usb"] as const) : []), ...(hue ? (["hue"] as const) : [])];
  missing = missing.filter((target) => (target === "hue" ? choice.hue === undefined : next.targets.includes("usb")));
  if (strips) unasked = false;
}

/** `HUE_BRIDGE_STATE_KEYS` in `commands/hue/forget.rs`. */
const HUE_BRIDGE_STATE_KEYS = [
  "lastHueBridge",
  "lastHueAreaId",
  "hueBridgeSyncedPositions",
  "hueChangeableAreas",
  "hueAppKey",
  "hueClientKey",
  "hueCredentialStatus",
  "hueOnboardingStep",
  "credentialStorageBackend",
] as const;

/** As Rust's `inherit_delay`: a payload that names no output delay keeps the one that runs. */
function withKeptDelay(
  next: AmbilightPayload | null | undefined,
  current: AmbilightPayload | null | undefined,
): AmbilightPayload | null | undefined {
  return next && next.outputDelayMs == null && current?.outputDelayMs != null
    ? { ...next, outputDelayMs: current.outputDelayMs }
    : next;
}

/** As Rust's `inherit_painted`: one that names no painting keeps the one that runs, and `{}` is not told on. */
function withKeptPainting(next: SolidColorPayload | null | undefined, current: SolidColorPayload | null | undefined): SolidColorPayload | null | undefined {
  if (!next) return next;
  const { painted = current?.painted, ...solid } = next;
  return painted && Object.keys(painted).length > 0 ? { ...solid, painted } : solid;
}

export const lightingRuntimeHandlers = {
  [LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS]: (args) => {
    const { request } = args;
    const outcome = emptyOutcome();

    if (request.origin === LIGHTING_ORIGIN.LEASE_HUE) {
      if (request.targets?.includes("hue") && !getWorld().hue.streaming) {
        outcome.hueStartCode = startHueStream().status.code;
      }
      return reply("OUTPUTS_APPLIED", outcome);
    }

    // A step of an edit under an app's light is that run's: `change_the_run` in `outputs/app_light.rs`.
    const adjustsApp = request.scene?.adjusts === true && appsWorld().before !== null;
    const choice = CHOICES.includes(request.origin) && !adjustsApp;
    const lights = request.lights && Object.keys(request.lights).length > 0 ? request.lights : null;
    if (lights) {
      const stranger = Object.keys(lights).find((id) => !isLight(id));
      if (stranger !== undefined || request.targets || !choice) {
        const why = stranger === undefined ? "lights beside something that rules them out" : `unknown light "${stranger}"`;
        return reply("OUTPUTS_INVALID_REQUEST", outcome, why);
      }
    }
    if (request.mode || request.targets || lights) endOnScreen();
    if (lights) switchSaved(lights);
    if (choice && request.mode) chooseOverApp();
    if (request.targets) {
      const before = selection ?? savedTargets();
      const next = [...request.targets];
      selection = next;
      missing = missing.filter((target) => next.includes(target) === before.includes(target));
      if (next.includes("usb")) unasked = false;
      if (choice) {
        // Only what the request changes against the session is the user's (`SaveTargets::Changes`).
        const saved = savedTargets().filter((target) => next.includes(target) || !before.includes(target));
        const added = next.filter((target) => !before.includes(target) && !saved.includes(target));
        writeShellStateKey("lastOutputTargets", OUTPUT_TARGETS.filter((t) => saved.includes(t) || added.includes(t)));
      }
    }
    if (choice && request.mode && request.mode.kind !== "off" && (selection ?? savedTargets()).length === 0) bringMissing();
    if (choice && (request.mode || request.targets || lights)) {
      heldOut = null;
      usbHeldOut = null;
    }

    const current = getWorld().lighting.mode;
    const kind = request.mode?.kind ?? current.kind;
    const answers = choice ? { origin: request.origin, kind } : null;
    // A payload of the chosen kind chose the brightness too; the kind alone keeps the shared one.
    // A scene chose neither: it plays at the user's, or at a level that is this run's alone.
    shared = (request.scene ? undefined : chosenBrightness(request.mode)) ?? sharedBrightness();
    const startedAgain = kind === current.kind && chosenBrightness(request.mode) === undefined;
    if (kind === "off" && current.kind !== "off") {
      restsAt = sceneLevel === null ? null : { kind: current.kind, level: sceneLevel };
    }
    const turnedOn = current.kind === "off" && chosenBrightness(request.mode) === undefined;
    if (request.mode && !startedAgain) {
      sceneLevel = request.scene ? request.scene.level : turnedOn && restsAt?.kind === kind ? restsAt.level : null;
    }
    const solid = atShared(withKeptPainting(request.mode?.solid, current.solid) ?? current.solid);
    const ambilight = atShared(withKeptDelay(request.mode?.ambilight, current.ambilight) ?? current.ambilight);
    const effect = atShared(request.mode?.effect ?? current.effect);

    if (kind === "off") {
      endTest();
      if (current.kind !== "off") stopLightingMode();
      if (choice && request.mode) stopHueIfStreaming();
    } else {
      let run = selection ?? savedTargets();
      if (run.length === 0 && !brandIsOn()) {
        const ended = current.kind !== "off";
        endTest();
        if (ended) stopLightingMode();
        stopHueIfStreaming();
        outcome.modeEnded = ended;
        if (choice && (ended || !request.mode)) {
          // `save_lights_out`: the last light off is an Off for the next launch too. An app's light goes out with
          // it, and the user's own is what rests.
          const users = takeBeforeApp();
          if (users) {
            mutate((w) => {
              w.lighting.mode = { ...users, kind: "off" };
            });
          }
          const rests = users?.kind ?? kind;
          if (rests !== "off") restsAt = sceneLevel === null ? null : { kind: rests, level: sceneLevel };
          saveLightsOut();
        }
        return reply(request.mode ? "OUTPUTS_NO_LIGHTS" : "OUTPUTS_APPLIED", outcome, null, answers);
      }
      if (run.includes("hue") && !getWorld().hue.streaming) {
        outcome.hueStartCode = startHueStream().status.code;
      }
      const payload = (targets: HueRuntimeTarget[]): LightingModeConfig => ({
        kind,
        ...(sceneLevel === null ? {} : { level: sceneLevel }),
        solid,
        ambilight,
        effect,
        targets,
      });
      let applied = applyLightingMode(payload(run), brandIsOn());
      if (applied.status.code === "HUE_NOT_READY" && (run.length > 1 || brandIsOn())) {
        if (outcome.hueStartCode === HUE_RUNTIME_STATUS.TRANSIENT_RETRY_SCHEDULED) stopHueIfStreaming();
        run = run.filter((target) => target !== "hue");
        heldOut = hueRefusal();
        outcome.hueLeftOut = heldOut;
        outcome.droppedTargets = ["hue"];
        selection = run;
        miss("hue");
        applied = applyLightingMode(payload(run), brandIsOn());
      }
      // As Rust's device gate: the mode runs on the rest, and only a strip that was ever added is missing.
      if (applied.status.code === "DEVICE_NOT_CONNECTED" && (run.length > 1 || brandIsOn())) {
        run = run.filter((target) => target !== "usb");
        selection = run;
        miss("usb");
        if (stripsOf(getWorld().shellState as ShellState).some((strip) => strip.transport !== null)) {
          outcome.droppedTargets = ["usb"];
        }
        applied = applyLightingMode(payload(run), brandIsOn());
      }
      outcome.applyStatus = applied.status;
      if (applied.status.code === "HUE_NOT_READY" && choice && run.length === 1 && run[0] === "hue") {
        outcome.hueNotStarted = hueRefusal();
      }
      // A gate refuses before the test's worker is stopped; a start that fails is after it.
      if (applied.status.code === "AMBILIGHT_MODE_START_FAILED") endTest();
      if (applied.mode.kind !== kind) {
        if (!run.includes("hue") || applied.mode.kind === "off") stopHueIfStreaming();
        return reply(
          applied.mode.kind === "off" && current.kind !== "off" ? "OUTPUTS_START_FAILED" : "OUTPUTS_REFUSED",
          outcome,
          applied.status.details ?? applied.status.code,
          answers,
        );
      }
      endTest();
      restsAt = null;
      mutate((w) => {
        w.lighting.mode = { ...w.lighting.mode, solid, ambilight, effect, level: sceneLevel };
      });
    }

    if (choice && request.mode) {
      const level = kind === "off" ? restsAt : sceneLevel === null ? null : { kind, level: sceneLevel };
      const yours = <T extends { brightness: number }>(payload: T | undefined) =>
        payload && { ...payload, brightness: sharedBrightness() };
      writeShellStateKey("lightingMode", {
        kind,
        solid: yours(solid),
        ambilight: yours(ambilight),
        effect: yours(effect),
        targets: savedTargets(),
        ...(level === null || level.kind === "off"
          ? {}
          : { sceneLevel: { ...level, look: yours({ solid, ambilight, effect }[level.kind]) } }),
      });
      // As Rust's persist_mode: a lit choice is also the one the power button brings back.
      if (kind !== "off") patchShellStateAsRust({ lastLitKind: kind });
    }
    return reply(
      outcome.hueLeftOut || outcome.droppedTargets.length > 0 ? "OUTPUTS_APPLIED_PARTIAL" : "OUTPUTS_APPLIED",
      outcome,
      null,
      answers,
    );
  },

  [LIGHTING_RUNTIME_COMMANDS.RETUNE_LIGHTING]: (args) => {
    const mode = getWorld().lighting.mode;
    const kind = args.tuning.solid
      ? "solid"
      : args.tuning.ambilight
        ? "ambilight"
        : args.tuning.effect
          ? "effect"
          : null;
    // The shared correction alone reaches whatever runs.
    const correction = args.tuning.colorCorrection ?? null;
    if (kind === null ? correction === null || mode.kind === "off" : mode.kind !== kind) {
      return { status: status("RETUNE_NOT_RUNNING", "Nothing of that kind is running") };
    }
    // A scene that is picked, not a step of an edit: `choose_scene_over_app`. Its response is the user's then.
    const picks = args.tuning.scene && !args.tuning.scene.adjusts;
    if (picks && appsWorld().before !== null) {
      chooseOverApp();
      const response = args.tuning.ambilight?.lightingSmoothingPreset;
      if (response) patchShellStateAsRust({ lightingIntensityPreset: response });
    }
    const nudged = (args.tuning.solid ?? args.tuning.ambilight ?? args.tuning.effect)?.brightness;
    if (args.tuning.scene) {
      shared = sharedBrightness();
      sceneLevel = args.tuning.scene.level;
    } else if (sceneLevel !== null) sceneLevel = nudged ?? sceneLevel;
    else shared = nudged ?? shared;
    mutate((w) => {
      w.lighting.mode = {
        ...w.lighting.mode,
        level: sceneLevel,
        solid: atShared(withKeptPainting(args.tuning.solid, w.lighting.mode.solid)) ?? w.lighting.mode.solid,
        ambilight: atShared(withKeptDelay(args.tuning.ambilight, w.lighting.mode.ambilight)) ?? w.lighting.mode.ambilight,
        effect: atShared(args.tuning.effect) ?? w.lighting.mode.effect,
        colorCorrection: correction ?? w.lighting.mode.colorCorrection,
      };
    });
    publish();
    return { status: status("RETUNE_APPLIED", "Retuned") };
  },

  // `previewOnly` derivation mirrors `start_led_test_pattern`'s target
  // resolution (`src-tauri/src/commands/lighting_mode/led_test_pattern.rs`):
  // empty/absent `targets` defaults to wanting USB, "hue" opts a target in.
  // A registered WLED sink satisfies the USB channel exactly like a
  // connected serial port does (`UsbOutputPlan::Wled`), and Hue only counts
  // once a stream is actually running with mapped channels —
  // `snapshot_hue_output_context` (`commands/hue/state_store.rs`) reads
  // `owner.active_stream`, which is `Some` only while genuinely `Running`.
  // `w.hue.streaming` is the mock's proxy for that same fact — see
  // `hueRuntimeFault` in `./hue.ts` and the identical reasoning in
  // `device.ts`'s `SET_LIGHTING_MODE` handler.
  [LED_TEST_COMMANDS.START]: (args) => {
    const w = getWorld();
    const named = args.payload.lights;
    const stranger = named?.find((id) => id !== "hue" && !isLight(id));
    if (stranger !== undefined || named?.length === 0) {
      return {
        active: false,
        previewOnly: false,
        runId: null,
        status: status(LED_TEST_STATUS.PATTERN_INVALID_PARAMS, "The test names no light, or one that is not there.", stranger),
      };
    }
    const requested = args.payload.targets ?? [];
    const wantUsb = requested.length === 0 || requested.includes("usb");
    const wantHue = (named ?? requested).includes("hue");
    const useUsb = named
      ? named.some((id) => id !== "hue" && isReachable(id))
      : (w.serial.connectedPort !== null || w.wled.connectedHost !== null) && wantUsb;
    const useHue = w.hue.streaming && w.hue.channels.length > 0 && wantHue;
    const previewOnly = !useUsb && !useHue;
    endOnScreen();
    if (runningTest === null) testRun += 1;
    runningTest = { usb: useUsb };
    mutate((draft) => {
      draft.testLights = named ?? null;
    });
    return {
      active: true,
      previewOnly,
      runId: testRun,
      status: previewOnly
        ? status(LED_TEST_STATUS.PATTERN_PREVIEW_ONLY, "Preview only — no connected output sink")
        : status(LED_TEST_STATUS.PATTERN_STARTED, "Started"),
    };
  },
  // `stop_led_test_pattern` re-applies the mode that ran before the test and
  // answers with *that* mode's `active`; a restore the USB or Hue gate refuses
  // is forced to Off. The mock's pattern never replaces `lighting.mode`, so that
  // is the prior mode. A seeded mode carries no `targets`, and every scenario
  // seeds one it can run, so only recorded targets are gated.
  [LED_TEST_COMMANDS.STOP]: () => {
    const w = getWorld();
    const prior = w.lighting.mode;
    const targets = prior.targets;
    const usbAvailable = w.serial.connectedPort !== null || w.wled.connectedHost !== null;
    const gated =
      prior.kind !== "off" &&
      targets !== undefined &&
      targets !== null &&
      (((targets.length === 0 || targets.includes("usb")) && !usbAvailable) ||
        (targets.includes("hue") && !w.hue.streaming));
    if (gated) {
      mutate((draft) => {
        draft.lighting.mode = { ...draft.lighting.mode, kind: "off" };
      });
    }
    if (endTest()) publish();
    const captureRefused = prior.kind === "ambilight" && !w.capture.permissionGranted;
    return {
      active: prior.kind !== "off" && !gated && !captureRefused,
      // Rust hardcodes `preview_only: false` on stop regardless of sink state
      // — the field describes the test that just ended, not whatever mode gets
      // restored in its place.
      previewOnly: false,
      runId: null,
      status: status(LED_TEST_STATUS.PATTERN_STOPPED, "Stopped"),
    };
  },

  // Hue out of the lighting, the saved outputs and the saved pairing, as
  // `forget_hue_bridge` does it.
  [HUE_COMMANDS.FORGET_BRIDGE]: () => {
    releaseHue();
    const saved = savedTargets();
    if (saved.includes("hue")) {
      selection = saved.filter((t) => t !== "hue");
      writeShellStateKey("lastOutputTargets", selection);
    }
    removeShellStateKeys(HUE_BRIDGE_STATE_KEYS);
    mutate((w) => {
      w.hue.appKey = null;
      w.hue.selectedBridgeId = null;
      w.hue.selectedAreaId = null;
      w.hue.areaUndo = null;
    });
    publish();
    return status(HUE_FORGET_STATUS.OK, "The Hue bridge was forgotten.");
  },

  [LIGHTING_RUNTIME_COMMANDS.GET_LIGHTING_RUNTIME]: () => snapshot(),
  // `outputs/outside.rs`, without its waits and its tickets.
  [LIGHTING_RUNTIME_COMMANDS.SET_FROM_OUTSIDE]: ({ request }): ApplyOutputsResult => {
    const held = appsWorld().before !== null && request.mode ? "app" : isTesting() ? "hand" : null;
    if (held) return reply("OUTPUTS_HELD", emptyOutcome(), held);
    const runs = getWorld().lighting.mode;
    const { kind, ...look } = request.mode ?? runs;
    const own = request.mode ? (request.scene?.level ?? null) : sceneLevel;
    const at = request.brightness ?? own ?? sharedBrightness();
    const lit = <T extends { brightness: number }>(payload: T | null | undefined) => (payload ? { ...payload, brightness: at } : undefined);
    const mode = { kind, solid: lit(look.solid ?? runs.solid), ambilight: lit(look.ambilight ?? runs.ambilight), effect: lit(look.effect ?? runs.effect) };
    const response = request.scene ? look.ambilight?.lightingSmoothingPreset : undefined;
    if (response) patchShellStateAsRust({ lightingIntensityPreset: response });
    return lightingRuntimeHandlers[LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS]({
      request: { mode: request.mode || kind !== "off" ? mode : null, scene: own === null ? null : { level: at }, lights: request.lights, origin: LIGHTING_ORIGIN.USER },
    });
  },
} satisfies TypedHandlers;
