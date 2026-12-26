import { boundAs, isBound } from "@/features/strips/model/placementStrip";
import { DEFAULT_ROOM_DIMENSIONS, resolveLaidOut, resolveRoomFootprint, type RoomMapConfig, type RoomStructure, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { backlightOf } from "./backlight";
import { brandLampsOf } from "./brandLamps";
import { liesAsConnected, liesAsHeld, newStripPlace } from "./newStripPlace";
import { keepStripInside, roomBoxOf } from "./pieceGeometry";
import { BLANK_TEMPLATE_ID } from "./roomNames";
import { cubeZones } from "./zoneCube";

const SIDES = ["widthMeters", "depthMeters", "heightMeters"] as const;

/** Whether there is nothing to look at but the walls, connected strips and the bridge's lights aside. */
export function isBare(config: RoomMapConfig): boolean {
  return (
    // A room drawn into an L is a choice already made, even with nothing in it yet.
    resolveRoomFootprint(config).length === 4 &&
    config.imageLayers.length === 0 &&
    !config.tvAnchor &&
    config.furniture.length === 0 &&
    !(Array.isArray(config.structures) && config.structures.length > 0) &&
    config.usbStrips.every(isBound)
  );
}

/**
 * Whether nothing the user placed would be lost with this room. A strip that is of a light does not count
 * while it lies as its connect left it — connecting a controller on Devices → USB writes one, and that
 * must not take the templates away from a first-time USB user. One bent, raised, locked or moved does:
 * a template keeps the strip but lays it out anew. Hue channels do not count: the bridge sync seeds them
 * a moment after the map opens, so counting them took the picker away under a first-time Hue user's
 * pointer. A template keeps them, the Hue zones and the room's finish. A strip drawn without a port does
 * count.
 */
export function holdsNothing(config: RoomMapConfig): boolean {
  return isBare(config) && config.usbStrips.every((strip) => liesAsConnected(strip, config));
}

/** Whether the room map opens on the template picker: nothing in the room, and its size not set. */
export function isRoomMapEmpty(config: RoomMapConfig): boolean {
  return holdsNothing(config) && SIDES.every((side) => config.dimensions[side] === DEFAULT_ROOM_DIMENSIONS[side]);
}

/** As its template left it, but for its size and finish. */
export function isUntouched(config: RoomMapConfig): boolean {
  const laidOut = resolveLaidOut(config);
  return laidOut !== undefined && !laidOut.edited;
}

/**
 * Whether a template must open beside this room instead of in its place. A name the user typed always
 * says so. A room that holds nothing never does, since a template keeps the rest of it; and one laid out
 * from a template only once it was changed, or trying three templates would leave three rooms. A blank one
 * takes its strips as they lay in the room before it, so it also does once no room in `others`, the rest
 * the user keeps, holds one of them that way: with that room deleted, its strip's place is here alone.
 */
export function isRoomWorkedOn(config: RoomMapConfig, name: string | undefined, others: readonly RoomMapConfig[]): boolean {
  if (name !== undefined) return true;
  if (holdsNothing(config)) return false;
  if (!isUntouched(config)) return true;
  if (config.laidOut?.template !== BLANK_TEMPLATE_ID) return false;
  const held = others.flatMap((room) => room.usbStrips ?? []);
  return !config.usbStrips.every((strip) => liesAsConnected(strip, config) || held.some((other) => liesAsHeld(strip, other, config)));
}

/** Connected strips brought into another room, after the ones `placed` there: each as it lies, held inside.
 *  One that nobody placed is laid as a connect lays it there: it lies as its connect left it, or behind the
 *  screen of a template nobody has changed, and that place goes with the template. */
function bringStrips(strips: readonly UsbStripPlacement[], current: RoomMapConfig, room: RoomMapConfig, placed: UsbStripPlacement[]): UsbStripPlacement[] {
  const light = isUntouched(current) ? backlightOf(current)?.strip : undefined;
  return strips.reduce(
    (laid, strip) => [
      ...laid,
      strip === light || liesAsConnected(strip, current) ? { ...strip, ...newStripPlace({ ...room, usbStrips: laid }) } : keepStripInside(strip, roomBoxOf(room)),
    ],
    placed,
  );
}

/**
 * A template applied over the current map. The layout is the template's, but
 * what the user connected and what the bridge sync owns stay: every
 * strip that is of a light is kept — the first one takes the template's strip
 * placement, keeping its id, light, port and LED count — and the Hue channels and
 * zones (other areas' included) are carried over untouched, the lights set aside with them.
 */
export function applyRoomTemplate(current: RoomMapConfig, template: RoomMapConfig): RoomMapConfig {
  const [first, ...others] = current.usbStrips.filter(isBound);
  const [placement, ...otherTemplateStrips] = template.usbStrips;

  let usbStrips: UsbStripPlacement[];
  let tvAnchor = template.tvAnchor;
  if (!first) {
    usbStrips = template.usbStrips;
  } else if (!placement) {
    usbStrips = bringStrips([first, ...others], current, template, []);
  } else {
    // The template's screen names its strip by the id the connected one replaces.
    if (tvAnchor?.backlightStripId === placement.stripId) tvAnchor = { ...tvAnchor, backlightStripId: first.stripId };
    const own = {
      ...boundAs(placement, first),
      stripId: first.stripId,
      ledCount: first.ledCount,
      // The density is the tape's, like its LED count; the template's run is still drawn as is. A `null`
      // is the word on the place it had (`placedByHand`), and stays there.
      ...(typeof first.ledsPerMeter === "number" ? { ledsPerMeter: first.ledsPerMeter } : {}),
    };
    usbStrips = bringStrips(others, current, { ...template, tvAnchor }, [own, ...otherTemplateStrips]);
  }

  // A template lays out the furniture and the room's build; the room's finish is the user's and stays.
  // Hue zones keep their place in the Hue cube and are made cubes again in the template's metres.
  // A lamp of another brand is a light the user put there, held inside the walls there are now.
  const { widthMeters, depthMeters, heightMeters } = template.dimensions;
  const lamps = brandLampsOf(current).map((lamp) => ({ ...lamp, x: Math.min(lamp.x, widthMeters), y: Math.min(lamp.y, depthMeters), mountHeightMeters: Math.min(lamp.mountHeightMeters, heightMeters) }) as unknown as RoomStructure);
  const structures = lamps.length > 0 ? { structures: [...(template.structures ?? []), ...lamps] } : {};
  return cubeZones({ ...template, ...structures, tvAnchor, usbStrips, hueChannels: current.hueChannels, ...(current.hueLightsAside && { hueLightsAside: current.hueLightsAside }), zones: current.zones, surfaces: current.surfaces }, current.dimensions);
}
