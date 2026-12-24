import {
  type RoomMapConfig,
  resolveBacklightBinding,
  resolveStripCorners,
  resolveStripDensity,
  resolveStripMountHeight,
  stripCentre,
  stripRunLength,
  translateStrip,
  type TvAnchorPlacement,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import { keepPlacedInside, roomBoxOf } from "./pieceGeometry";
import { NEAR_WALL_M, nearestWall } from "./stripWall";

/** How far a strip nobody has said anything about since its connect may lie from the screen's middle
 *  and still be its light, and how near one has to be for its card to offer it. */
export const BACKLIGHT_REACH_M = 1.0;
const BEHIND_M = 0.35;
/** Before the glass, for a strip drawn on the plan a little in front of the screen it is behind. */
const BEFORE_M = 0.1;
const MAX_TURN = Math.tan((10 * Math.PI) / 180);
const SAME_MIDDLE_M = 0.01;

type BacklightSource = Pick<RoomMapConfig, "tvAnchor" | "usbStrips" | "dimensions" | "footprint">;

const middleOf = (tv: TvAnchorPlacement) => ({ x: tv.x + tv.width / 2, y: tv.y + tv.height / 2 });

export function nearScreen(strip: UsbStripPlacement, tv: TvAnchorPlacement): boolean {
  const { x, y } = stripCentre(strip);
  const screen = middleOf(tv);
  return Math.hypot(x - screen.x, y - screen.y) <= BACKLIGHT_REACH_M;
}

function liesBehind(strip: UsbStripPlacement, tv: TvAnchorPlacement): boolean {
  const { y } = stripCentre(strip);
  if (y < tv.y - BEHIND_M || y > tv.y + tv.height + BEFORE_M) return false;
  const [from, to] = [Math.min(strip.startX, strip.endX), Math.max(strip.startX, strip.endX)];
  const shared = Math.min(to, tv.x + tv.width) - Math.max(from, tv.x);
  return shared >= Math.min(to - from, tv.width) / 2;
}

/** Read from the strip as it lies, without a mark: a room from before this rule has had its strip
 *  carried along with the screen since, and keeps its light. */
function leftByConnect(strip: UsbStripPlacement, tv: TvAnchorPlacement, room: BacklightSource): boolean {
  if (!strip.portName || resolveStripDensity(strip) !== undefined || !nearScreen(strip, tv)) return false;
  const { x, y } = stripCentre(strip);
  const wall = nearestWall(room, x, y);
  return !wall || wall.distance > NEAR_WALL_M;
}

/** The strips that could be the screen's light with none named: those behind it, or with none there
 *  the ones a connect left lying before it. */
export function backlightCandidates(room: BacklightSource): UsbStripPlacement[] {
  const tv = room.tvAnchor;
  if (!tv) return [];
  const plain = room.usbStrips.filter(
    (strip) =>
      resolveStripCorners(strip).length === 0 &&
      resolveStripMountHeight(strip) === undefined &&
      stripRunLength(strip) >= 1e-6 &&
      Math.abs(strip.endY - strip.startY) < Math.abs(strip.endX - strip.startX) * MAX_TURN,
  );
  const behind = plain.filter((strip) => liesBehind(strip, tv));
  return behind.length > 0 ? behind : plain.filter((strip) => leftByConnect(strip, tv, room));
}

/**
 * The strip that lights the screen from behind, and whether the screen names it or it was guessed.
 * The one rule for it: the 3D room, the plan and the cards all ask here. An id naming no strip — an
 * undo or a deleted strip can leave one — reads as none named; between several nothing is guessed.
 */
export function backlightOf(room: BacklightSource): { strip: UsbStripPlacement; named: boolean } | null {
  const tv = room.tvAnchor;
  const bound = resolveBacklightBinding(tv?.backlightStripId);
  if (!tv || bound === null) return null;
  const named = bound === undefined ? undefined : room.usbStrips.find((s) => s.stripId === bound);
  if (named) return { strip: named, named: true };
  const found = backlightCandidates(room);
  const screen = middleOf(tv);
  const strip =
    found.length === 1
      ? found[0]
      : found.find((s) => {
          const { x, y } = stripCentre(s);
          return Math.hypot(x - screen.x, y - screen.y) <= SAME_MIDDLE_M;
        });
  return strip ? { strip, named: false } : null;
}

export function isBacklightStrip(strip: UsbStripPlacement, room: BacklightSource): boolean {
  return backlightOf(room)?.strip.stripId === strip.stripId;
}

/** The screen with `edit` on it, kept inside the room; resized, its middle stays, which Hue sampling
 *  reads. The strips are named though they stay: `seatBacklight` moves one after, and a drag that comes
 *  back has to put it back too. */
export function tvEdited(config: RoomMapConfig, edit: Partial<TvAnchorPlacement>): Partial<RoomMapConfig> {
  const tv = config.tvAnchor;
  if (!tv) return {};
  const tvAnchor = keepPlacedInside({ ...tv, x: tv.x - ((edit.width ?? tv.width) - tv.width) / 2, ...edit }, roomBoxOf(config));
  return { tvAnchor, usbStrips: config.usbStrips };
}

/** Whether the screen, or the room round it, is another size or in another place. */
function screenMoved(from: BacklightSource, to: BacklightSource): boolean {
  const [a, b] = [from.tvAnchor, to.tvAnchor];
  if (!a || !b) return false;
  if ((["x", "y", "width", "height"] as const).some((key) => a[key] !== b[key])) return true;
  return from.dimensions.widthMeters !== to.dimensions.widthMeters || from.dimensions.depthMeters !== to.dimensions.depthMeters;
}

/**
 * The screen saying it has no light, when the edit since `from` moved its guessed strip on its own and
 * put it down before the screen; else null. A strip on a port that near would still be taken for one a
 * connect left there, and jump back behind the screen it was just dragged off.
 */
export function letGoOfBacklight(config: BacklightSource, from: BacklightSource | null): TvAnchorPlacement | null {
  const tv = config.tvAnchor;
  const was = from && backlightOf(from);
  if (!tv || !was || was.named || resolveBacklightBinding(tv.backlightStripId) === null || screenMoved(from, config)) return null;
  const now = backlightOf(config);
  if (!now || now.named || now.strip.stripId !== was.strip.stripId || liesBehind(now.strip, tv)) return null;
  const [a, b] = [stripCentre(was.strip), stripCentre(now.strip)];
  return Math.hypot(a.x - b.x, a.y - b.y) > 1e-6 ? { ...tv, backlightStripId: null } : null;
}

/**
 * The strips with the screen's own put behind it, or null when it needs no move. A named one after
 * every edit; a guessed one only when the screen moved from under it since `from`, the room the edit
 * began in — null for another room altogether. A guess is not written down as the screen's choice, or
 * the user could no longer drag it away. No lock exemption: the 3D room would still light and pick a
 * locked strip left off the screen.
 */
export function seatBacklight(
  config: BacklightSource,
  from: BacklightSource | null,
  keepInside: (strip: UsbStripPlacement) => UsbStripPlacement,
): UsbStripPlacement[] | null {
  const tv = config.tvAnchor;
  const bound = resolveBacklightBinding(tv?.backlightStripId);
  if (!tv || bound === null) return null;
  let strip = config.usbStrips.find((s) => s.stripId === bound);
  if (!strip) {
    const guessed = from && screenMoved(from, config) ? backlightOf(from) : null;
    if (!guessed || guessed.named) return null;
    strip = config.usbStrips.find((s) => s.stripId === guessed.strip.stripId);
  }
  if (!strip) return null;
  const own = strip;
  const at = stripCentre(own);
  const screen = middleOf(tv);
  const seated = keepInside(translateStrip(own, screen.x - at.x, screen.y - at.y));
  const now = stripCentre(seated);
  if (Math.abs(now.x - at.x) < 1e-6 && Math.abs(now.y - at.y) < 1e-6) return null;
  return config.usbStrips.map((s) => (s === own ? seated : s));
}
