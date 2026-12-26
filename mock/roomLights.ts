/**
 * The lights' own colours for the 3D room, played as Rust would send them: on the subscriber's channel, at
 * the pace it asked for, for every strip and lamp the running mode drives, and a frame that repeats the last one not
 * at all. A film that moves under Ambilight, the effect's own colours running along each strip, the colour
 * of Solid once.
 *
 * `?picture=still` in the address holds the film still, for a measurement of the room at rest.
 */
import { TWIN_FRAME } from "../src/shared/contracts/preview";
import type { PaintLook } from "../src/shared/contracts/painting";
import { LIGHT_BRAND, LIGHT_STATE } from "../src/shared/contracts/lights";
import type { EffectId } from "../src/shared/contracts/effects";
import { DEFAULT_EFFECT, LIGHTING_MODE_KIND } from "../src/shared/contracts/mode";
import { ROOM_LIGHTS_EVENTS, type RoomLightsChannel, type RoomLightsLayout } from "../src/shared/contracts/roomLights";
import { paletteOf, paletteStops } from "../src/features/mode/model/effectSwatch";
import { stripShape } from "../src/features/strips/model/stripShape";
import { kelvinToRgb } from "../src/shared/lib/color";
import { huePaintKey, paintedParts } from "../src/shared/lib/painting";
import { emitMockEvent } from "./events";
import { lightRows } from "./lights";
import { getWorld, subscribe } from "./state";

type Rgb = readonly [number, number, number];

/** As `EVERY_MS` and `SLOW_EVERY_MS` in `room_feed.rs`. */
export const ROOM_FRAME_MS = 66;
export const SLOW_ROOM_FRAME_MS = 200;

let feed: { subscription: number; channel: Pick<RoomLightsChannel, "onmessage">; timer: ReturnType<typeof setInterval>; stop: () => void } | null = null;
let subscriptions = 0;
let revision = 0;
let layout: RoomLightsLayout | null = null;
let seq = 0;
let lastSent = "";
let isStill = new URLSearchParams(globalThis.location?.search ?? "").get("picture") === "still";

const isOff = () => getWorld().lighting.mode.kind === LIGHTING_MODE_KIND.OFF;
const lit = () => lightRows().filter((row) => row.brand !== LIGHT_BRAND.HUE && row.state === LIGHT_STATE.LIT && row.layout);

function layoutNow(): RoomLightsLayout {
  const strips = lit().map((row) => ({ id: row.id, leds: row.layout!.totalLeds }));
  const lamps = lampsNow().map(({ channel }) => channel);
  if (!layout || JSON.stringify([layout.strips, layout.lamps]) !== JSON.stringify([strips, lamps])) {
    revision += 1;
    layout = { layoutRevision: revision, strips, lamps };
  }
  return layout;
}

/** The channels the bridge streams, each where the room has it: left to right and top to bottom, 0 to 1. */
function lampsNow(): { channel: number; x: number; y: number; lightKey: string | null }[] {
  if (!lightRows().some((row) => row.brand === LIGHT_BRAND.HUE && row.state === LIGHT_STATE.LIT)) return [];
  return (getWorld().shellState.roomMap?.hueChannels ?? []).flatMap(({ channelId, x, z, lightKey }) =>
    channelId == null ? [] : [{ channel: channelId, x: (x + 1) / 2, y: (1 - z) / 2, lightKey: lightKey ?? null }],
  );
}

const byte = (value: number) => Math.round(255 * Math.min(Math.max(value, 0), 1));

function hsv(h: number, s: number, v: number): Rgb {
  const part = (n: number) => {
    const k = (n + (((h % 1) + 1) % 1) * 6) % 6;
    return byte(v - v * s * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return [part(5), part(3), part(1)];
}

/** A night by the sea with a sun that goes round: no two edges have one colour, and all of them move. */
function film(x: number, y: number, seconds: number): Rgb {
  const sun = Math.hypot(x - 0.5 - 0.45 * Math.cos(seconds * 0.5), y - 0.5 - 0.4 * Math.sin(seconds * 0.5));
  const near = Math.exp(-sun * sun * 9);
  return hsv(0.58 + 0.2 * Math.sin(x * 3 + seconds * 0.3) - 0.5 * near, 0.85, 0.28 + 0.2 * y + 0.7 * near);
}

const rgbOf = (hex: string): Rgb => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as unknown as Rgb;

function runsAlong(stops: readonly Rgb[], at: number): Rgb {
  const place = (((at % 1) + 1) % 1) * stops.length;
  const [from, to, k] = [stops[Math.floor(place)]!, stops[(Math.floor(place) + 1) % stops.length]!, place % 1];
  return [0, 1, 2].map((c) => Math.round(from[c]! + (to[c]! - from[c]!) * k)) as unknown as Rgb;
}

/** How lit an LED is `at` its place along the strip, for the effects whose one colour is all in that. */
const LEVELS: Partial<Record<EffectId, (at: number, seconds: number) => number>> = {
  breathe: (_, seconds) => 0.55 - 0.45 * Math.cos((seconds / 4) * 2 * Math.PI),
  candle: (at, seconds) => 0.7 + 0.3 * Math.sin(at * 90 + seconds * 6) * Math.sin(at * 37 - seconds * 4),
  scanner: (at, seconds) => Math.max(1 - Math.abs(at - 1 + Math.abs(((seconds / 4) % 1) * 2 - 1)) / 0.12, 0) ** 1.5,
};

/** What each strip and each lamp shows `seconds` in. A light's brightness reads on a screen as its root. */
export function roomColours(seconds: number): { leds: Rgb[]; lamps: Rgb[] } {
  const { mode } = getWorld().lighting;
  const payload = mode.kind === LIGHTING_MODE_KIND.SOLID ? mode.solid : mode.kind === LIGHTING_MODE_KIND.EFFECT ? mode.effect : mode.ambilight;
  const level = (payload?.brightness ?? 1) ** (1 / 2.2);
  const effect = mode.effect ?? DEFAULT_EFFECT;
  const stops = paletteStops(paletteOf(effect), effect).map(rgbOf);
  /** `at` along its light, and on the picture. */
  const shown = (at: number, x: number, y: number): Rgb => {
    const colour: Rgb =
      mode.kind === LIGHTING_MODE_KIND.SOLID
        ? [mode.solid?.r ?? 255, mode.solid?.g ?? 180, mode.solid?.b ?? 110]
        : mode.kind === LIGHTING_MODE_KIND.EFFECT && stops.length > 0
          ? (runsAlong(stops, at - seconds * 0.1).map((v) => v * (LEVELS[effect.id]?.(at, seconds) ?? 1) ** (1 / 2.2)) as unknown as Rgb)
          : film(x, y, seconds);
    return colour.map((v) => Math.round(v * level)) as unknown as Rgb;
  };
  const painted = mode.kind === LIGHTING_MODE_KIND.SOLID ? mode.solid?.painted : null;
  const own = (look: PaintLook): Rgb => {
    const { r, g, b } = look.kelvin == null ? look : kelvinToRgb(look.kelvin);
    return [r, g, b].map((v) => Math.round(v * level * ((look.share ?? 100) / 100) ** (1 / 2.2))) as unknown as Rgb;
  };
  const lamps = lampsNow();
  /** As `hue_colours` in `painting.rs`: a lamp's channels are its zones, in the order of their segments. */
  const lampLook = ({ channel, lightKey }: (typeof lamps)[number]): PaintLook | null => {
    const key = huePaintKey(lightKey);
    if (!key) return null;
    const segment = (of: string | null) => Number(of?.split(":")[1]);
    const zones = lamps.filter((lamp) => huePaintKey(lamp.lightKey) === key).sort((a, b) => segment(a.lightKey) - segment(b.lightKey));
    return paintedParts(painted, key, zones.length)[zones.findIndex((lamp) => lamp.channel === channel)] ?? null;
  };
  return {
    leds: lit().flatMap((row) => {
      const looks = paintedParts(painted, row.id, row.layout!.totalLeds);
      return stripShape(row.layout!, { width: 1.6, height: 0.9 }).leds.map(({ x, y }, i, all) => {
        const look = looks[i];
        return look ? own(look) : shown(i / all.length, x / 1.6 + 0.5, y / 0.9 + 0.5);
      });
    }),
    lamps: lamps.map((lamp) => {
      const look = lampLook(lamp);
      return look ? own(look) : shown(lamp.x, lamp.x, lamp.y);
    }),
  };
}

function send(): void {
  if (!feed || isOff()) return;
  const now = layoutNow();
  if (now.strips.length + now.lamps.length === 0) return;
  const { leds, lamps } = roomColours(isStill ? 0 : performance.now() / 1000);
  const key = `${now.layoutRevision}:${leds.join()}:${lamps.join()}`;
  if (key === lastSent) return;
  lastSent = key;
  seq += 1;
  const buffer = new ArrayBuffer(TWIN_FRAME.HEADER_BYTES + (leds.length + lamps.length) * 3);
  const view = new DataView(buffer);
  view.setUint32(TWIN_FRAME.SEQ_OFFSET, seq, true);
  view.setUint32(TWIN_FRAME.REVISION_OFFSET, now.layoutRevision, true);
  view.setUint32(TWIN_FRAME.LED_COUNT_OFFSET, leds.length, true);
  view.setUint32(TWIN_FRAME.LAMP_COUNT_OFFSET, lamps.length, true);
  new Uint8Array(buffer, TWIN_FRAME.HEADER_BYTES).set([...leds, ...lamps].flat());
  feed.channel.onmessage(buffer);
}

export function openRoomLights(channel: Pick<RoomLightsChannel, "onmessage">, slow: boolean): { subscription: number; layout: RoomLightsLayout } {
  closeRoomLights();
  subscriptions += 1;
  seq = 0;
  lastSent = "";
  let told = layoutNow().layoutRevision;
  feed = {
    subscription: subscriptions,
    channel,
    timer: setInterval(send, slow ? SLOW_ROOM_FRAME_MS : ROOM_FRAME_MS),
    stop: subscribe(() => {
      if (isOff()) return;
      const next = layoutNow();
      if (next.layoutRevision === told) return;
      told = next.layoutRevision;
      void emitMockEvent(ROOM_LIGHTS_EVENTS.LAYOUT, next);
    }),
  };
  return { subscription: subscriptions, layout: layoutNow() };
}

/** `subscription` names the feed that ends; none ends whichever there is, as a hidden window does. */
export function closeRoomLights(subscription?: number): void {
  if (!feed || (subscription !== undefined && feed.subscription !== subscription)) return;
  clearInterval(feed.timer);
  feed.stop();
  feed = null;
}

export const isRoomWatched = (): boolean => feed !== null;

export function holdRoomPicture(still: boolean): void {
  isStill = still;
}
export const isRoomPictureHeld = (): boolean => isStill;
