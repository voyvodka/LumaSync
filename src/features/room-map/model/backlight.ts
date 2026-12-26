import {
  type RoomMapConfig,
  resolveBacklightBinding,
  resolveStripCorners,
  resolveStripMountHeight,
  resolveScreenRotation,
  resolveStripRises,
  resolveStripWrap,
  type RoomCorner,
  screenTurn,
  stripCentre,
  stripRunLength,
  translateStrip,
  type TvAnchorPlacement,
  type UsbStripPlacement,
  withReadableScreenAngle,
  withScreenRotation,
} from "@/shared/contracts/roomMap";
import { asItStands, facingFoot, turnedAbout } from "@/features/room-view/model/screenFrame";
import { isBound } from "@/features/strips/model/placementStrip";

import { pieceStopped } from "./innerStop";
import { keepPlacedInside, roomBoxOf, slidInside } from "./pieceGeometry";
import { withPoints } from "./stripPath";
import { NEAR_WALL_M, nearestWall } from "./stripWall";

/** How far a strip nobody has said anything about since its connect may lie from the screen's middle
 *  and still be its light, and how near one has to be for its card to offer it. */
export const BACKLIGHT_REACH_M = 1.0;
const BEHIND_M = 0.35;
/** Before the glass, for a strip drawn on the plan a little in front of the screen it is behind. */
const BEFORE_M = 0.1;
const MAX_TURN = Math.tan((10 * Math.PI) / 180);
/** Along a screen turned in toward who sits there, as a second monitor is put: a strip on the wall behind the two of
 *  them is the light of each. */
const MAX_TURN_IN = Math.tan((30 * Math.PI) / 180);
const SAME_MIDDLE_M = 0.01;

type BacklightSource = Pick<RoomMapConfig, "tvAnchor" | "usbStrips" | "dimensions" | "footprint">;

const middleOf = (tv: TvAnchorPlacement) => ({ x: tv.x + tv.width / 2, y: tv.y + tv.height / 2 });

export function nearScreen(strip: UsbStripPlacement, tv: TvAnchorPlacement): boolean {
  const { x, y } = stripCentre(strip);
  const screen = middleOf(tv);
  return Math.hypot(x - screen.x, y - screen.y) <= BACKLIGHT_REACH_M;
}

/** The strip as it lies to a screen that faces the plan's foot: what follows is said of that. */
const toScreen = (strip: UsbStripPlacement, tv: TvAnchorPlacement): UsbStripPlacement => (screenTurn(tv) === 0 ? strip : withPoints(strip, facingFoot(tv)));

/** Along the screen, whichever way that stands. */
function liesAlong(strip: UsbStripPlacement, tv: TvAnchorPlacement): boolean {
  const { startX, startY, endX, endY } = toScreen(strip, tv);
  return Math.abs(endY - startY) < Math.abs(endX - startX) * (screenTurn(tv) === 0 ? MAX_TURN : MAX_TURN_IN);
}

function liesBehind(stored: UsbStripPlacement, tv: TvAnchorPlacement): boolean {
  if (resolveStripWrap(stored)) return false;
  const strip = toScreen(stored, tv);
  const { y } = stripCentre(strip);
  if (y < tv.y - BEHIND_M || y > tv.y + tv.height + BEFORE_M) return false;
  const [from, to] = [Math.min(strip.startX, strip.endX), Math.max(strip.startX, strip.endX)];
  const shared = Math.min(to, tv.x + tv.width) - Math.max(from, tv.x);
  return shared >= Math.min(to - from, tv.width) / 2;
}

/** Read from the strip as it lies, not from a mark a connect leaves: a room from before this rule has
 *  had its strip carried along with the screen since, and keeps its light. Any density, `null` too, is
 *  the user's word on it (`placedByHand`), and so is a lock, which no connect sets. */
function leftByConnect(strip: UsbStripPlacement, tv: TvAnchorPlacement, room: BacklightSource): boolean {
  if (!isBound(strip) || strip.locked || strip.ledsPerMeter !== undefined || !nearScreen(strip, tv)) return false;
  const { x, y } = stripCentre(strip);
  const wall = nearestWall(room, x, y);
  return !wall || wall.distance > NEAR_WALL_M;
}

/** The strips that could be the screen's light with none named. One on a port is the tape there is, so
 *  those behind it come first, then the ones a connect left lying before it, and a drawn one last. */
export function backlightCandidates(room: BacklightSource): UsbStripPlacement[] {
  const tv = room.tvAnchor;
  if (!tv) return [];
  const plain = room.usbStrips.filter(
    (strip) =>
      resolveStripCorners(strip).length === 0 &&
      resolveStripMountHeight(strip) === undefined &&
      resolveStripRises(strip) === null &&
      stripRunLength(strip) >= 1e-6 &&
      liesAlong(strip, tv),
  );
  const behind = plain.filter((strip) => liesBehind(strip, tv));
  const linked = behind.filter(isBound);
  if (linked.length > 0) return linked;
  const left = plain.filter((strip) => leftByConnect(strip, tv, room));
  return left.length > 0 ? left : behind;
}

/**
 * The strip that lights the screen from behind, and whether the screen names it or it was guessed.
 * The one rule for it: the 3D room, what is drawn over it and the cards all ask here. An id naming no strip — an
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
 *  reads. One with an angle is cut to the room only by a size of its own: a long one passes angles where it does not
 *  fit. The strips are named though they stay: `seatBacklight` moves one after, and a drag that comes back has to put
 *  it back too. */
export function tvEdited(config: RoomMapConfig, edit: Partial<TvAnchorPlacement>): Partial<RoomMapConfig> {
  const { tvAnchor: tv } = withReadableScreenAngle(config);
  if (!tv) return {};
  const whole = { ...tv, x: tv.x - ((edit.width ?? tv.width) - tv.width) / 2, ...edit };
  const to = "rotation" in whole ? withScreenRotation(whole, whole.rotation) : whole;
  const turns = screenTurn(tv) !== 0 || screenTurn(to) !== 0;
  const edited = (turns && to.width === tv.width && to.height === tv.height ? slidInside : keepPlacedInside)(to, roomBoxOf(config));
  const tvAnchor = pieceStopped(tv, edited, config);
  return { tvAnchor, usbStrips: config.usbStrips };
}

const sameSize = (a: BacklightSource, b: BacklightSource) =>
  a.dimensions.widthMeters === b.dimensions.widthMeters && a.dimensions.depthMeters === b.dimensions.depthMeters;

/** Whether the screen, or the room round it, is another size, in another place or at another angle. */
function screenMoved(from: BacklightSource, to: BacklightSource): boolean {
  const [a, b] = [from.tvAnchor, to.tvAnchor];
  if (!a || !b) return false;
  if ((["x", "y", "width", "height"] as const).some((key) => a[key] !== b[key])) return true;
  if (resolveScreenRotation(a) !== resolveScreenRotation(b)) return true;
  return !sameSize(from, to);
}

/** A panel's middle as it is drawn, and its own height. */
type Hung = RoomCorner & { mount: number; height: number };
/** How far over and under its panel a strip with a height of its own is still the one behind a screen. */
const BEHIND_REACH = 0.15;

/** The anchors that took the role over from another screen (`handedTo`), until their next edit writes a new one. */
const tookRole = new WeakSet<TvAnchorPlacement>();

/** Whether the screen in `to` is another one than in `from`, not that one moved: nothing goes along to it. */
export const anotherScreen = (from: BacklightSource, to: BacklightSource): boolean => to.tvAnchor !== undefined && to.tvAnchor !== from.tvAnchor && tookRole.has(to.tvAnchor);

/**
 * `next` as the screen the lights follow in place of `room`'s, and the strips where they hang: a strip is stuck to
 * the back of one screen and goes to no other. What the screen named is let go of, since a named strip is put behind it,
 * and its light is the one that hangs there; "none" stays none. The screen's light is drawn behind the screen's middle
 * and has no height, any other strip where it is stored: the one let go of is written where it was `drawn`, and one
 * found behind `panel` by its height gives that up.
 */
export function handedTo(room: BacklightSource, next: TvAnchorPlacement, panel: Hung, drawn: Hung | null): Pick<RoomMapConfig, "tvAnchor" | "usbStrips"> {
  const none = resolveBacklightBinding(room.tvAnchor?.backlightStripId) === null;
  const tvAnchor = { ...next, backlightStripId: none ? null : undefined };
  tookRole.add(tvAnchor);
  if (none) return { tvAnchor, usbStrips: room.usbStrips };
  const own = backlightOf(room)?.strip;
  const off = room.tvAnchor && drawn ? { x: drawn.x - middleOf(room.tvAnchor).x, y: drawn.y - middleOf(room.tvAnchor).y } : { x: 0, y: 0 };
  const usbStrips = room.usbStrips.map((strip) => {
    // With no word on it one on a port is a connect's, and the screen near it would draw it behind itself.
    if (strip !== own || !drawn) return leftByConnect(strip, tvAnchor, room) ? heldInPlace(strip, tvAnchor) : strip;
    const hung = { ...(Math.hypot(off.x, off.y) > 1e-6 ? translateStrip(strip, Math.abs(off.x) > 1e-6 ? off.x : 0, off.y) : strip), mountHeightMeters: Math.round(drawn.mount * 1000) / 1000 };
    return isBound(strip) ? heldInPlace(hung, tvAnchor) : hung;
  });
  const after = { ...room, tvAnchor, usbStrips };
  if (backlightOf(after)) return { tvAnchor, usbStrips };
  const reach = panel.height / 2 + BEHIND_REACH;
  const asHigh = usbStrips.filter((strip) => Math.abs((resolveStripMountHeight(strip) ?? Number.POSITIVE_INFINITY) - panel.mount) <= reach);
  const lit = asHigh.map((strip) => ({ strip, plain: { ...strip, mountHeightMeters: undefined } })).filter(({ plain }) => liesBehind(plain, tvAnchor) && backlightCandidates({ ...after, usbStrips: [plain] }).length > 0);
  return { tvAnchor, usbStrips: lit.length === 1 ? usbStrips.map((strip) => (strip === lit[0]!.strip ? lit[0]!.plain : strip)) : usbStrips };
}

/** Whether the strip lies where it lay, to well under a pixel: a key's steps out and back add up to a hair off. */
function samePlace(a: UsbStripPlacement, b: UsbStripPlacement): boolean {
  if ((["startX", "startY", "endX", "endY"] as const).some((key) => Math.abs(a[key] - b[key]) > 1e-6)) return false;
  const shape = (strip: UsbStripPlacement) => JSON.stringify([resolveStripCorners(strip), resolveStripRises(strip), resolveStripWrap(strip)]);
  return shape(a) === shape(b);
}

/** The strip with the user's word on where it lies, a density of `null`: without it a strip on a port is
 *  taken for one its connect left there, now or once a screen stands near, and drawn behind the screen. */
export function heldInPlace(strip: UsbStripPlacement, tv: TvAnchorPlacement | undefined): UsbStripPlacement {
  return strip.ledsPerMeter !== undefined || (tv && liesBehind(strip, tv)) ? strip : { ...strip, ledsPerMeter: null };
}

/**
 * The strips with those on a port that an edit since `from` put down off the screen held in place, however
 * far off that is and with no screen too. One that is back where the edit began is as it was then; a room
 * of another size carried its strips along, which is nobody's word on them. Null when none changes.
 */
export function placedByHand(config: BacklightSource, from: BacklightSource): UsbStripPlacement[] | null {
  const { tvAnchor: tv } = config;
  if (anotherScreen(from, config)) return null;
  let changed = false;
  const usbStrips = config.usbStrips.map((strip) => {
    const was = from.usbStrips.find((s) => s.stripId === strip.stripId);
    if (!was || was === strip) return strip;
    if (samePlace(strip, was)) {
      const { startX, startY, endX, endY } = was;
      const marked = strip.ledsPerMeter === null && was.ledsPerMeter === undefined;
      if (!marked && strip.startX === startX && strip.startY === startY && strip.endX === endX && strip.endY === endY) return strip;
      changed = true;
      return { ...strip, startX, startY, endX, endY, ...(marked && { ledsPerMeter: undefined }) };
    }
    if (!isBound(strip) || !sameSize(from, config)) return strip;
    const held = heldInPlace(strip, tv);
    changed ||= held !== strip;
    return held;
  });
  return changed ? usbStrips : null;
}

const heading = ({ startX, startY, endX, endY }: UsbStripPlacement) => (Math.atan2(endY - startY, endX - startX) * 180) / Math.PI;

/** How far the screen's own strip turns with it since `from`, from how it lay then: at each step of a gesture it has
 *  the steps before in it. One lying askew keeps that, and with the screen as it was nothing turns. It is laid along the
 *  screen, by the shorter way, where it is named only now and lies across a turned one, and where it is a guess that
 *  would be the screen's light no more. */
function turnTaken(own: UsbStripPlacement, { tvAnchor: tv }: BacklightSource, from: BacklightSource | null): number {
  const was = from?.tvAnchor;
  if (!from || !tv || !was) return 0;
  const by = resolveScreenRotation(tv) - resolveScreenRotation(was);
  const along = () => ((((screenTurn(tv) - heading(own)) % 180) + 270) % 180) - 90;
  if (by === 0) return was.backlightStripId === tv.backlightStripId || screenTurn(tv) === 0 || liesAlong(own, tv) ? 0 : along();
  const lay = from.usbStrips.find((s) => s.stripId === own.stripId) ?? own;
  const left = (((heading(lay) + by - heading(own)) % 360) + 540) % 360 - 180;
  const turns = tv.backlightStripId === own.stripId || liesAlong(withPoints(own, turnedAbout(stripCentre(own), left)), tv) ? left : along();
  return Math.abs(turns) < 0.01 ? 0 : turns;
}

/**
 * The strips with the screen's own put behind it, or null when it needs no move. A named one after
 * every edit; a guessed one when the screen moved from under it since `from`, the room the edit began
 * in, and with no `from` when a connect left it loose: it is drawn at the screen, and an edit of a strip
 * stored elsewhere sent it there. One named while it is round a pole comes off it, as wide as the screen:
 * the pole would stay in the file and be drawn nowhere. A guess is not written down as the screen's choice, or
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
    const guessed = from ? (screenMoved(from, config) && !anotherScreen(from, config) ? backlightOf(from) : null) : backlightOf(config);
    if (!guessed || guessed.named || (!from && liesBehind(guessed.strip, tv))) return null;
    strip = config.usbStrips.find((s) => s.stripId === guessed.strip.stripId);
  }
  if (!strip) return null;
  const own = strip;
  const screen = middleOf(tv);
  if (resolveStripWrap(own)) {
    const off = translateStrip({ ...own, corners: null, rises: null, wrap: null, startX: 0, startY: 0, endX: tv.width, endY: 0 }, tv.x, screen.y);
    return config.usbStrips.map((s) => (s === own ? keepInside(screenTurn(tv) === 0 ? off : withPoints(off, asItStands(tv))) : s));
  }
  const at = stripCentre(own);
  const by = turnTaken(own, config, from);
  const lies = by === 0 ? own : withPoints(own, turnedAbout(at, by));
  const seated = keepInside(translateStrip(lies, screen.x - at.x, screen.y - at.y));
  const now = stripCentre(seated);
  if (by === 0 && Math.abs(now.x - at.x) < 1e-6 && Math.abs(now.y - at.y) < 1e-6) return null;
  return config.usbStrips.map((s) => (s === own ? seated : s));
}
