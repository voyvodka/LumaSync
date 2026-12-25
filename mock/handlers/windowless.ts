/**
 * Commands whose *effect* cannot exist in a browser tab, answered anyway.
 *
 * These address a second webview window or an OS surface — a tray menu, a
 * notification, a Finder window. None of that is reachable here, and that part
 * is a real limit rather than a gap to close.
 *
 * What was a gap: `INTENTIONALLY_UNMAPPED` claimed these were "answered, the
 * calling state machine advances and the buttons are exercisable". They were
 * not. The list feeds the compile-time coverage guard and nothing else, so
 * `handlerFor` returned `undefined` and `boot.ts` threw — which meant
 * `update_tray_labels` blew up during bootstrap on **every** browser launch,
 * and the eleven surfaces the comment described as exercisable all failed on
 * the first click.
 *
 * So they are answered here, honestly: a success-shaped result of the type the
 * caller declares, so the state machine really does advance. Nothing appears,
 * which is the documented and unavoidable half.
 *
 * The preview session is tracked rather than answered with a constant, so
 * open → picture → close reads back what the caller did.
 */

import { APP_LIGHT_COMMANDS } from "../../src/shared/contracts/appLight";
import { DISPLAY_OVERLAY_COMMANDS, DISPLAY_OVERLAY_STATUS } from "../../src/shared/contracts/display";
import type { HueRuntimeTarget } from "../../src/shared/contracts/hue";
import {
  NOTIFICATION_RESULT_CODES,
  PLATFORM_COMMANDS,
  type NotificationResult,
} from "../../src/shared/contracts/platform";
import { PREVIEW_COMMANDS, PREVIEW_EVENTS, PREVIEW_STATUS } from "../../src/shared/contracts/preview";
import type {
  PreviewBar,
  PreviewLight,
  PreviewLights,
  PreviewSession,
  PreviewSessionResult,
  PreviewSessionStatusCode,
} from "../../src/shared/contracts/preview";
import { SHELL_COMMANDS } from "../../src/shared/contracts/shell";
import { primaryStripOf } from "../../src/features/strips/model/stripSelectors";
import { displaySnapshot } from "../displays";
import { attachTwinChannel, emitMockEvent, mockTwinLayout } from "../events";
import { getWorld, mutate } from "../state";
import type { TypedHandlers } from "./types";

let session: PreviewSession = { state: "closed" };

/** A test has the lights until a picture starts; the lighting says how it ends. */
let makeWay = (): void => {};
export function onSceneStart(ends: () => void): void {
  makeWay = ends;
}

/** The lights hear of it too: a picture lights them over any mode. */
function announce(): void {
  void emitMockEvent(PREVIEW_EVENTS.SESSION, session);
  mutate(() => {});
}

const USUAL_BAR: PreviewBar = { open: true, opensUp: false, side: "center", narrow: false };
let bar = USUAL_BAR;

export function resetPreviewSession(): void {
  session = { state: "closed" };
  bar = USUAL_BAR;
}

/** What Rust makes of the window in front, the screen and a drag: there is none of them in a tab. */
export function setMockPreviewBar(next: Partial<PreviewBar>): void {
  bar = { ...bar, ...next };
  if (session.state === "closed") return;
  session = { ...session, bar: { ...bar, open: bar.open || session.state === "scene" } };
  void emitMockEvent(PREVIEW_EVENTS.SESSION, session);
}

export function getMockPreviewBar(): PreviewBar {
  return bar;
}

/** A stop, and whatever takes the lights from a picture: a mode, an output, a test. */
export function endScene(): void {
  if (session.state !== "scene") return;
  const { displayId, ledsHeldForCapture } = session;
  session = { state: "live", displayId, bar, ledsHeldForCapture, lights: previewLights(), sceneStarting: false };
  announce();
}

/** As `preview/lights.rs` tells them. */
function previewLights(): PreviewLights {
  const { hue, lighting, serial, shellState, wled } = getWorld();
  const runs = session.state === "scene" || lighting.mode.kind !== "off";
  const chosen = shellState.lastOutputTargets ?? [];
  const wanted = (target: "usb" | "hue") => chosen.length === 0 || chosen.includes(target);
  const strip = primaryStripOf(shellState);
  const connected = serial.connectedPort !== null || wled.connectedHost !== null;
  const lit = (): PreviewLight => (runs ? "lit" : "ready");
  return {
    strip: !strip ? "notSetUp" : !wanted("usb") ? "off" : !connected ? "notConnected" : !strip.layout ? "noLeds" : lit(),
    hue: !shellState.lastHueBridge ? "notSetUp" : !wanted("hue") ? "off" : !hue.reachable ? "notConnected" : lit(),
  };
}

export const isScenePlaying = (): boolean => session.state === "scene";

/** What a playing picture lights, whatever the mode under it does; `null` with none. */
export function sceneTargets(): HueRuntimeTarget[] | null {
  if (session.state !== "scene") return null;
  const { activeStreamerElsewhere, credentialValid } = getWorld().hue;
  const { strip, hue } = previewLights();
  const onHue = hue === "lit" && credentialValid && !activeStreamerElsewhere;
  return [...(strip === "lit" ? (["usb"] as const) : []), ...(onHue ? (["hue"] as const) : [])];
}

const sessionResult = (code: PreviewSessionStatusCode, message: string): PreviewSessionResult => ({
  session,
  status: { code, message, details: null },
});

/** Where the twin would go: where the light comes from. */
function previewDisplayId(): string {
  return displaySnapshot().capture.displayId ?? "display-1";
}

/** `notifications.rs` folds a prompt into `denied`, as the real command does. */
function notificationResult(): NotificationResult {
  return getWorld().shell.notificationPermission === "granted"
    ? { status: "shown" }
    : {
        status: "denied",
        code: NOTIFICATION_RESULT_CODES.PERMISSION_DENIED,
        message: "Notification permission not yet granted",
      };
}

export const windowlessHandlers = {
  [PREVIEW_COMMANDS.OPEN_PREVIEW]: () => {
    if (session.state !== "closed") {
      return sessionResult(PREVIEW_STATUS.ALREADY_OPEN, "The preview is already open.");
    }
    session = {
      state: "live",
      displayId: previewDisplayId(),
      bar,
      ledsHeldForCapture: false,
      lights: previewLights(),
      sceneStarting: false,
    };
    void emitMockEvent(PREVIEW_EVENTS.SESSION, session);
    return sessionResult(PREVIEW_STATUS.OPENED, "Preview opened (no window in a browser tab)");
  },
  [PREVIEW_COMMANDS.CLOSE_PREVIEW]: () => {
    if (session.state === "closed") return sessionResult(PREVIEW_STATUS.NOT_OPEN, "No preview is open.");
    session = { state: "closed" };
    announce();
    return sessionResult(PREVIEW_STATUS.CLOSED, "Preview closed.");
  },
  /** Real, not plausible: the DevPanel's frame stream feeds this channel. */
  [PREVIEW_COMMANDS.SUBSCRIBE_TWIN_FRAMES]: ({ onFrame }) => {
    if (session.state === "closed") {
      return { layout: null, status: { code: PREVIEW_STATUS.NOT_OPEN, message: "No preview twin is open.", details: null } };
    }
    attachTwinChannel(onFrame);
    return {
      layout: mockTwinLayout(),
      status: { code: PREVIEW_STATUS.TWIN_SUBSCRIBED, message: "Twin frames subscribed.", details: null },
    };
  },
  [PREVIEW_COMMANDS.GET_SESSION]: () => session,
  /** The tab keeps its size. */
  [PREVIEW_COMMANDS.FIT_BAR]: () => null,
  [PREVIEW_COMMANDS.EXPAND_BAR]: () => {
    setMockPreviewBar({ open: true });
    return null;
  },
  [PREVIEW_COMMANDS.HOLD_PREVIEW]: ({ payload }) => {
    if (session.state === "closed") return sessionResult(PREVIEW_STATUS.NOT_OPEN, "No preview is open.");
    if (payload.held && session.state === "scene") endScene();
    return sessionResult(PREVIEW_STATUS.HOLD_UPDATED, "The preview steps aside for LED Setup, or is back.");
  },
  /** No scene window and no capture: the session says a scene plays, which is what the popup reads. */
  [PREVIEW_COMMANDS.START_SCENE]: ({ payload }) => {
    if (session.state === "closed") return sessionResult(PREVIEW_STATUS.NOT_OPEN, "No preview is open.");
    const { displayId, ledsHeldForCapture } = session;
    makeWay();
    session = {
      state: "scene",
      displayId,
      bar: { ...bar, open: true },
      ledsHeldForCapture,
      lights: previewLights(),
      scene: payload.kind,
      sceneBrightness: session.state === "scene" ? session.sceneBrightness : 0.8,
      // As Rust: the switch carries from one scene to the next, but not out of the latency
      // scene, which keeps it off; a tab has no saved Ambilight setting, so a first scene starts off.
      sceneBlackBorders:
        payload.kind !== "latency" && session.state === "scene" && session.scene !== "latency"
          ? session.sceneBlackBorders
          : false,
    };
    announce();
    // No capture to measure in a tab: a plausible answer, so the row can be seen. Later than the
    // session event, which is what makes the popup listen for it.
    if (payload.kind === "latency") {
      setTimeout(() => {
        void emitMockEvent(PREVIEW_EVENTS.LATENCY, { samplesMs: [21, 24, 23], medianMs: 23, dropped: 0 });
      }, 600);
    }
    return sessionResult(PREVIEW_STATUS.SCENE_STARTED, "Scene started (no window in a browser tab).");
  },
  [PREVIEW_COMMANDS.STOP_SCENE]: () => {
    if (session.state === "closed") return sessionResult(PREVIEW_STATUS.NOT_OPEN, "No preview is open.");
    if (session.state !== "scene") return sessionResult(PREVIEW_STATUS.SCENE_NOT_RUNNING, "No scene plays.");
    endScene();
    return sessionResult(PREVIEW_STATUS.SCENE_STOPPED, "Scene stopped.");
  },
  [PREVIEW_COMMANDS.SET_SCENE_BRIGHTNESS]: ({ payload }) => {
    if (session.state === "closed") return sessionResult(PREVIEW_STATUS.NOT_OPEN, "No preview is open.");
    if (session.state !== "scene") return sessionResult(PREVIEW_STATUS.SCENE_NOT_RUNNING, "No scene plays.");
    session = { ...session, sceneBrightness: Math.min(1, Math.max(0, payload.brightness)) };
    void emitMockEvent(PREVIEW_EVENTS.SESSION, session);
    return sessionResult(PREVIEW_STATUS.SCENE_UPDATED, "Scene brightness changed.");
  },
  [PREVIEW_COMMANDS.SET_SCENE_BLACK_BORDERS]: ({ payload }) => {
    if (session.state === "closed") return sessionResult(PREVIEW_STATUS.NOT_OPEN, "No preview is open.");
    if (session.state !== "scene") return sessionResult(PREVIEW_STATUS.SCENE_NOT_RUNNING, "No scene plays.");
    session = { ...session, sceneBlackBorders: session.scene !== "latency" && payload.enabled };
    void emitMockEvent(PREVIEW_EVENTS.SESSION, session);
    return sessionResult(PREVIEW_STATUS.SCENE_UPDATED, "Scene black bars changed.");
  },

  [DISPLAY_OVERLAY_COMMANDS.OPEN_DISPLAY_OVERLAY]: ({ displayId }) =>
    getWorld().displays.some((d) => d.id === displayId)
      ? {
          ok: true,
          code: DISPLAY_OVERLAY_STATUS.OPENED,
          message: "Overlay opened (no second window in a browser tab)",
          reason: null,
        }
      : {
          ok: false,
          code: DISPLAY_OVERLAY_STATUS.DISPLAY_NOT_FOUND,
          message: "The display is not connected.",
          reason: `asked for ${displayId}`,
        },
  [DISPLAY_OVERLAY_COMMANDS.CLOSE_DISPLAY_OVERLAY]: () => ({
    ok: true,
    code: DISPLAY_OVERLAY_STATUS.CLOSED,
    message: "Overlay closed",
    reason: null,
  }),
  [DISPLAY_OVERLAY_COMMANDS.UPDATE_DISPLAY_OVERLAY_PREVIEW]: () => ({
    ok: true,
    code: DISPLAY_OVERLAY_STATUS.PREVIEW_SYNCED,
    message: "Overlay preview synced",
    reason: null,
  }),

  // `plugin:notification|*` is answered separately and drives the permission
  // state; these are the Rust-side commands, answered in `NotificationResult`
  // terms read off the same permission. They used to return `null` and the
  // raw permission string, shapes `notifications.rs` never sends.
  [PLATFORM_COMMANDS.SHOW_NOTIFICATION]: () => notificationResult(),
  [PLATFORM_COMMANDS.REQUEST_NOTIFICATION_PERMISSION]: () => notificationResult(),
  [PLATFORM_COMMANDS.OPEN_LOG_DIR]: () => null,

  /** Fired during bootstrap on every launch, which is how this was found. */
  [SHELL_COMMANDS.UPDATE_TRAY_LABELS]: () => null,
  [SHELL_COMMANDS.UPDATE_TRAY_SCENES]: () => null,
  // A browser tab has no icon to stand beside, and shows the page all the same.
  [SHELL_COMMANDS.ANSWER_BESIDE]: () => true,
  [SHELL_COMMANDS.LEAVE_BESIDE]: () => true,
  // The mock knows no apps, so no light of one is to be held off.
  [APP_LIGHT_COMMANDS.HOLD_APP_LIGHTS]: () => null,
  [SHELL_COMMANDS.START_WINDOW_DRAG]: () => null,
} satisfies TypedHandlers;
