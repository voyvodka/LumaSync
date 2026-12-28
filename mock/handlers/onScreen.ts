/**
 * What is set on the real screen. There is no second window in a tab, so the session is kept and told as Rust does,
 * and the windows themselves are looked at with `?window=on-screen-area-0`, where a film runs under the page
 * (`mock/film.ts`).
 */
import type { HueRuntimeTarget } from "../../src/shared/contracts/hue";
import {
  type FoundStrip,
  ON_SCREEN_COMMANDS,
  ON_SCREEN_EVENTS,
  ON_SCREEN_STATUS,
  type LampColoursChannel,
  type OnScreenEnd,
  type OnScreenResult,
  type OnScreenSession,
  type OnScreenStatusCode,
  type OpenOnScreenPayload,
  type TestScene,
} from "../../src/shared/contracts/onScreen";
import type { HueChannelPlacement, HueLookAt } from "../../src/shared/contracts/roomMap";
import { displaySnapshot } from "../displays";
import { emitMockEvent } from "../events";
import { filmColour } from "../film";
import { mockLightAreas } from "../lightAreas";
import { lightStrip } from "../stripOnScreen";
import { getWorld, mutate } from "../state";
import { patchShellStateAsRust } from "./shell";
import { status } from "./status";
import type { TypedHandlers } from "./types";

const WHOLE = { x: 0, y: 0, width: 1, height: 1 };
const CLOSED: OnScreenSession = { state: "closed", endedBy: null };
/** As the worker's, near enough to look at. */
const FRAME_MS = 50;

let session: OnScreenSession = CLOSED;
let testScene: TestScene = "edgeTour";
let feed: ReturnType<typeof setInterval> | null = null;

/** A test has the lights until something is set on the screen; the lighting says how it ends. */
let makeWay = (): void => {};
export function onScreenOpens(ends: () => void): void {
  makeWay = ends;
}

/** The lights hear of it too: they follow the screen over any mode. */
function announce(): void {
  void emitMockEvent(ON_SCREEN_EVENTS.SESSION, session);
  mutate(() => {});
}

function letGo(): void {
  if (feed !== null) clearInterval(feed);
  feed = null;
}

/** Done, and whatever takes the lights from it: a mode, an output, a test, LED Setup. */
export function endOnScreen(endedBy: OnScreenEnd = "modeChosen", found?: FoundStrip): void {
  if (session.state === "closed") return;
  letGo();
  lightStrip(0, 0);
  session = { state: "closed", endedBy, found };
  announce();
}

/** The app's own picture that is on the screen; `null` for what the user has there. */
export const sceneOnScreen = (): TestScene | null =>
  session.state === "open" && (session.show === "scenes" || (session.show === "area" && session.picture)) ? session.testScene : null;

export const isSetOnScreen = (): boolean => session.state === "open";

/** What it lights, whatever the mode under it does; `null` while nothing is set. */
export function onScreenTargets(): HueRuntimeTarget[] | null {
  if (session.state === "closed") return null;
  const { hue, serial, shellState, wled } = getWorld();
  const chosen = shellState.lastOutputTargets ?? [];
  const wanted = (target: HueRuntimeTarget) => chosen.length === 0 || chosen.includes(target);
  const strip = (shellState.ledStrips ?? []).some((one) => one.layout) && (serial.connectedPort !== null || wled.connectedHost !== null);
  const onHue = shellState.lastHueBridge && hue.reachable && hue.credentialValid && !hue.activeStreamerElsewhere;
  return [...(wanted("usb") && strip ? (["usb"] as const) : []), ...(wanted("hue") && onHue ? (["hue"] as const) : [])];
}

const answer = (code: OnScreenStatusCode, message: string): OnScreenResult => ({ session, status: { code, message, details: null } });

function tellDelay(heldBackMs: number): void {
  void emitMockEvent(ON_SCREEN_EVENTS.DELAY, { samplesMs: [21, 24, 23].map((ms) => ms + heldBackMs), medianMs: 23 + heldBackMs, dropped: 0 });
}

function open(payload: OpenOnScreenPayload): OnScreenResult {
  const isAnother = session.state === "open" && session.show !== payload.show;
  const was = session;
  makeWay();
  if (payload.show === "scenes") testScene = payload.scene ?? testScene;
  session = { state: "open", displayId: displaySnapshot().capture.displayId ?? "display-1", starting: false, content: WHOLE, testScene, ...(payload.show === "area" ? { ...payload, picture: false } : payload.show === "strip" ? payload : { show: payload.show }) };
  const targets = onScreenTargets() ?? [];
  const isOthers = payload.show === "area" && payload.lights.some((light) => light.channelId === payload.channelId && light.lightId !== undefined);
  const refused = isOthers || payload.show === "strip" ? null : targets.length === 0 ? ON_SCREEN_STATUS.NO_OUTPUT : payload.show === "area" && !targets.includes("hue") ? ON_SCREEN_STATUS.NO_LIGHT : null;
  if (refused) {
    session = CLOSED;
    announce();
    return answer(refused, "Nothing that this needs can be lit.");
  }
  if (was.state === "open" && was.show === "area" && session.show === "area") session = { ...session, picture: was.picture };
  announce();
  // No picture is captured in a tab: a plausible answer, a little after the page listens for it.
  if (payload.show === "delay") {
    setTimeout(() => tellDelay(getWorld().shellState.lightingMode?.ambilight?.outputDelayMs ?? 0), 600);
  }
  return was.state === "open" && !isAnother ? answer(ON_SCREEN_STATUS.UPDATED, "Another lamp is being set.") : answer(ON_SCREEN_STATUS.OPENED, "Set on the screen (no window in a browser tab).");
}

/** Where each lamp looks while it is dragged, ahead of the file. */
const live = new Map<number, HueLookAt | null>();

function sendColours(channel: Pick<LampColoursChannel, "onmessage">): void {
  if (session.state !== "open" || session.show !== "area") return;
  const { areaId, lights } = session;
  const seconds = performance.now() / 1000;
  const bytes = mockLightAreas(areaId, lights).flatMap(({ channelId, now, own }) => {
    const look = live.get(channelId);
    const at = look === undefined ? now : look === null ? own : { x: own.x + look.dx, y: own.y + look.dy };
    return [channelId, ...filmColour(at.x, at.y, seconds)];
  });
  channel.onmessage(new Uint8Array(bytes).buffer);
}

export const onScreenHandlers = {
  [ON_SCREEN_COMMANDS.OPEN]: ({ payload }) => open(payload),
  [ON_SCREEN_COMMANDS.CLOSE]: ({ found }) => {
    if (session.state === "closed") return answer(ON_SCREEN_STATUS.CLOSED, "Nothing was open.");
    endOnScreen("done", found);
    return answer(ON_SCREEN_STATUS.CLOSED, "The screen is free again.");
  },
  [ON_SCREEN_COMMANDS.GET]: () => session,
  [ON_SCREEN_COMMANDS.TOUCH]: () => null,
  [ON_SCREEN_COMMANDS.LIGHT_STRIP]: ({ from, to }) => {
    if (session.state !== "open" || session.show !== "strip") return status(ON_SCREEN_STATUS.NOT_OPEN, "No strip is being set up.");
    const { serial, wled, shellState } = getWorld();
    const { stripId } = session;
    if ((shellState.ledStrips ?? []).some(({ id, enabled }) => id === stripId && !enabled)) return status(ON_SCREEN_STATUS.STRIP_OFF, "The strip is switched off.");
    lightStrip(from, to);
    return serial.connectedPort !== null || wled.connectedHost !== null ? status(ON_SCREEN_STATUS.UPDATED, "They are lit.") : status(ON_SCREEN_STATUS.STRIP_DARK, "No strip takes the light.");
  },
  [ON_SCREEN_COMMANDS.SET_PICTURE]: ({ scene }) => {
    if (session.state !== "open" || session.show !== "area") return answer(ON_SCREEN_STATUS.NOT_OPEN, "No area is being set.");
    testScene = scene ?? testScene;
    session = { ...session, testScene, picture: scene !== null };
    announce();
    return answer(ON_SCREEN_STATUS.UPDATED, "The picture is there, or gone.");
  },
  [ON_SCREEN_COMMANDS.SET_LOOK]: ({ payload: { channelIds, lookAt, keep } }) => {
    if (session.state !== "open") return status(ON_SCREEN_STATUS.NOT_OPEN, "Nothing is being set on the screen.");
    for (const id of channelIds) live.set(id, lookAt);
    if (!keep) return status(ON_SCREEN_STATUS.UPDATED, "The lamp looks there.");
    const { roomMap } = getWorld().shellState;
    const isOne = (one: HueChannelPlacement) => one.channelId != null && channelIds.includes(one.channelId);
    const others = session.show === "area" ? session.lights.flatMap(({ channelId, lightId }) => (lightId !== undefined && channelIds.includes(channelId) ? [lightId] : [])) : [];
    const structures = roomMap?.structures as readonly { lightId?: string }[] | undefined;
    const isOther = (one: { lightId?: string }) => one.lightId !== undefined && others.includes(one.lightId);
    if (roomMap && structures?.some(isOther)) {
      patchShellStateAsRust({ roomMap: { ...roomMap, structures: structures.map((one) => (isOther(one) ? { ...one, lookAt } : one)) as typeof roomMap.structures } });
      return status(ON_SCREEN_STATUS.UPDATED, "The lamp looks there.");
    }
    if (!roomMap?.hueChannels.some(isOne)) return status(ON_SCREEN_STATUS.SAVE_FAILED, "The room has no record of the light.");
    patchShellStateAsRust({ roomMap: { ...roomMap, hueChannels: roomMap.hueChannels.map((one) => (isOne(one) ? { ...one, lookAt } : one)) } });
    return status(ON_SCREEN_STATUS.UPDATED, "The lamp looks there.");
  },
  [ON_SCREEN_COMMANDS.SET_DELAY]: ({ payload: { delayMs, keep } }) => {
    if (session.state !== "open" || session.show !== "delay") return status(ON_SCREEN_STATUS.NOT_OPEN, "No delay is being tried on the screen.");
    tellDelay(delayMs);
    if (keep) {
      const { lightingMode } = getWorld().shellState;
      patchShellStateAsRust({ lightingMode: { kind: "off", ...lightingMode, ambilight: { brightness: 1, ...lightingMode?.ambilight, outputDelayMs: delayMs } } });
    }
    return status(ON_SCREEN_STATUS.UPDATED, "The lights are held back for so long.");
  },
  [ON_SCREEN_COMMANDS.SUBSCRIBE_COLORS]: ({ onFrame }) => {
    if (session.state !== "open") return status(ON_SCREEN_STATUS.NOT_OPEN, "Nothing is being set on the screen.");
    letGo();
    feed = setInterval(() => sendColours(onFrame), FRAME_MS);
    return status(ON_SCREEN_STATUS.SUBSCRIBED, "The overlay gets the lamps' colours.");
  },
} satisfies TypedHandlers;
