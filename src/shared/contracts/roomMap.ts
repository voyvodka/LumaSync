/**
 * Room Map Contracts
 *
 * Types for the 2D room map configuration, Hue channel spatial placements,
 * USB strip placements, furniture, TV anchor, and zone definitions.
 *
 * Hue channel positions use native Hue coordinate space: x/y/z in [-1.0, 1.0].
 * x: -1=left, +1=right
 * y: depth — +1 is the TV wall (drawn at the top of the canvas), -1 behind the viewer
 * z: -1=floor, +1=ceiling
 * See docs/architecture/hue.md for how the runtime maps these onto the screen.
 *
 * The TV anchor is in room metres instead; see `TvAnchorPlacement` for that
 * frame and `RoomGeometry` for how the two are sent together.
 *
 * Zones are Hue-only (docs/architecture/hue.md). `ScreenZone` / `LedZone`
 * will land later as separate types sharing no discriminator with `HueZone`.
 */

import type { HueChannelPlacementOverride } from "./hue";
import type { LightId } from "./lights";

// ---------------------------------------------------------------------------
// Room Map Commands
// ---------------------------------------------------------------------------

/** Room-map persistence is not on this surface — the config round-trips through
 * the shellStore (`roomWriter.ts`), so the only room-map command is the
 * background-image copy, which needs filesystem access the webview lacks. */
export const ROOM_MAP_COMMANDS = {
  COPY_BACKGROUND_IMAGE: "copy_background_image",
} as const;

/** Codes `copy_background_image` rejects with, as the `"CODE: context"` prefix
 *  of its `Err(String)`. Other failures reach the caller uncoded. */
export const ROOM_MAP_BACKGROUND_ERROR = {
  TOO_LARGE: "ROOM_MAP_BACKGROUND_TOO_LARGE",
} as const;

export type RoomMapBackgroundErrorCode =
  (typeof ROOM_MAP_BACKGROUND_ERROR)[keyof typeof ROOM_MAP_BACKGROUND_ERROR];

/** The import limit the UI quotes. A Rust test holds it equal to
 *  `MAX_BACKGROUND_IMAGE_BYTES` in `room_map/background.rs`. */
export const ROOM_MAP_BACKGROUND_MAX_MB = 20;

// ---------------------------------------------------------------------------
// Hue Channel Placement
// ---------------------------------------------------------------------------

/** Zone-relative coordinate in `[-1, 1]` per axis — mirrors Rust's `ZoneRelativePosition`. */
export interface ZoneRelativePosition {
  x: number;
  y: number;
  z: number;
}

/** Where a placement's `z` came from — mirrors Rust's `HueChannelHeightOrigin`.
 * See docs/architecture/room-map.md for why an unknown origin is not "0". */
export const HUE_CHANNEL_HEIGHT_ORIGIN = {
  BRIDGE: "bridge",
  USER: "user",
} as const;

export type HueChannelHeightOrigin =
  (typeof HUE_CHANNEL_HEIGHT_ORIGIN)[keyof typeof HUE_CHANNEL_HEIGHT_ORIGIN];

/** Persisted position of a Hue channel; when `zoneId` is set, `zoneRelativePosition`
 * is authoritative and absolute `x/y/z` are derived from the zone at runtime. */
export interface HueChannelPlacement {
  /** Channel index within the entertainment area (0-based), as of its last read: `hueLightNumbers.ts`
   *  renumbers every room when the bridge has. */
  channelIndex: number;
  /** Parent entertainment area — `channelIndex` is unique only *within* one, so
   *  without this two areas' channel 0 are a single record. Nullable like
   *  `zoneId`: the Rust mirror echoes an absent value back as `null`. Empty ⇒
   *  unscoped, which the 4 → 5 migration leaves only when no area was known. */
  entertainmentAreaId?: string | null;
  /** The bridge's identity; `channelIndex` is our ordinal and coincides with it
   * only on a contiguous area. Absent ⇒ unresolved, and the write-back refuses
   * rather than substituting the ordinal. Nullable: Rust echoes `None` as `null`. */
  channelId?: number | null;
  /** The light itself, as `HueAreaChannelInfo.lightKey` names it: both numbers above are handed out anew
   *  when a light leaves the area or joins it. Absent ⇒ not read since keys were kept, and matched by
   *  `channelId` until a clean read fills it. Empty ⇒ that read found no light for it, and none ever takes it. */
  lightKey?: string | null;
  /** Horizontal position: -1=left wall, +1=right wall */
  x: number;
  /** Vertical position (depth/front-back): -1=back wall, +1=front (TV wall) */
  y: number;
  /** Height: -1=floor, +1=ceiling */
  z: number;
  /** Absent ⇒ unknown: a record from before height was carried, whose `0` may
   * be a placeholder. Nullable: Rust echoes `None` as `null`. */
  zOrigin?: HueChannelHeightOrigin | null;
  /** Optional user-assigned label */
  label?: string | null;
  /** Nullable because the Rust mirror puts `None` on the wire as `null`. */
  locked?: boolean | null;
  /**
   * When present, this channel is logically grouped under the
   * referenced `HueZone`. Absent ⇒ legacy absolute placement.
   */
  zoneId?: string | null;
  /**
   * Zone-relative position in [-1, 1] × [-1, 1] × [-1, 1]
   * coordinates. Authoritative when `zoneId` is set; ignored otherwise.
   * The world-space `x/y/z` above are derived from this via
   * `HueZone.center + HueZone.scale * zoneRelativePosition`.
   */
  zoneRelativePosition?: ZoneRelativePosition | null;
  /** The plan direction a one-sided light throws its light, in degrees clockwise with 0 toward the
   *  plan's top (the TV wall, Hue `y=+1`) — `FurniturePlacement.rotation`'s frame. Absent ⇒ turned to
   *  its nearest wall. Drawing only: the stream and room-aware sampling never read it. Read through
   *  `resolveHueFacing`. */
  facing?: number | null;
  /** A light bar laid on its side in place of standing on its foot. Absent ⇒ standing. Drawing only, as `facing`. */
  lying?: boolean | null;
  /** The fixture the room draws in place of the one the bridge's archetype names — a plain bulb in
   *  a lamp the bridge cannot know about. Absent ⇒ from the bridge. Read through `resolveHueFixture`. */
  fixture?: HueFixture | null;
  /** Where on the picture the user has the light look. Absent or `null` ⇒ where its place in the room says.
   *  Any step that can be read is by hand, one of nothing too, and the light then shows that part alone:
   *  write `null` for none. Read through `resolveHueLookAt`; the stream reads `HueLookAt::read`. */
  lookAt?: HueLookAt | null;
}

/** A step from the light's own point on the picture, not from the light, so a light moved in the room takes
 *  it along. Every part of one lamp has the same. */
export interface HueLookAt {
  /** Shares of the picture's width and height, to the right and down, -1..1. The point is held to the
   *  picture when it is read. */
  dx: number;
  dy: number;
  /** How far round the point, as a share of the picture's width, {@link HUE_LOOK_REACH}. Absent ⇒ as far as
   *  a light of its kind looks. */
  reach?: number;
}

/** The narrowest and the widest a light can be set to look. */
export const HUE_LOOK_REACH = { MIN: 0.1, MAX: 1 } as const;

/** What a light is and looks like, a Hue lamp or another: the one word every list and the room draws it by. `deskDevice`
 *  claims least. */
export const HUE_FIXTURES = {
  PLAY_BAR: "playBar",
  LIGHTSTRIP: "lightstrip",
  FLOOR_LAMP: "floorLamp",
  SIGNE: "signe",
  TABLE_LAMP: "tableLamp",
  PENDANT: "pendant",
  CEILING: "ceiling",
  GO: "go",
  IRIS: "iris",
  BLOOM: "bloom",
  SPOT: "spot",
  WALL: "wall",
  TUBE: "tube",
  BULB: "bulb",
  HEX_PANELS: "hexPanels",
  SQUARE_PANELS: "squarePanels",
  TRIANGLE_PANELS: "trianglePanels",
  LIGHT_LINES: "lightLines",
  NEON_ROPE: "neonRope",
  GLOW_COLUMN: "glowColumn",
  CEILING_PANEL: "ceilingPanel",
  WALL_WASHER: "wallWasher",
  // What stands on a desk or beside it. An older build keeps a word it does not know, and draws what it would without it.
  HEADSET: "headset",
  HEADSET_STAND: "headsetStand",
  KEYBOARD: "keyboard",
  KEYBOARD_COMPACT: "keyboardCompact",
  KEYPAD: "keypad",
  MOUSE: "mouse",
  MOUSE_PAD: "mousePad",
  GAMEPAD: "gamepad",
  WHEEL: "wheel",
  SPEAKERS: "speakers",
  MICROPHONE: "microphone",
  LAPTOP: "laptop",
  PC_TOWER: "pcTower",
  PC_SHOWCASE: "pcShowcase",
  GAMING_CHAIR: "gamingChair",
  DESK_DEVICE: "deskDevice",
} as const;

export type HueFixture = (typeof HUE_FIXTURES)[keyof typeof HUE_FIXTURES];

const HUE_FIXTURE_VALUES = new Set<string>(Object.values(HUE_FIXTURES));

/** The stored fixture when it is a known one, else none (from the bridge); a newer build's stays stored. */
export function resolveHueFixture(channel: HueChannelPlacement): HueFixture | undefined {
  const fixture: unknown = channel.fixture;
  return typeof fixture === "string" && HUE_FIXTURE_VALUES.has(fixture) ? (fixture as HueFixture) : undefined;
}

/** What is no step is none, and one too far is held, by the rule of `HueLookAt::read` in Rust: both are held to
 *  `channel_placements.json`. */
export function resolveHueLookAt(channel: Pick<HueChannelPlacement, "lookAt">): HueLookAt | undefined {
  const { dx, dy, reach } = (typeof channel.lookAt === "object" && channel.lookAt ? channel.lookAt : {}) as Partial<Record<keyof HueLookAt, unknown>>;
  if (!isFiniteNumber(dx) || !isFiniteNumber(dy)) return undefined;
  const within = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
  return {
    dx: within(dx, -1, 1),
    dy: within(dy, -1, 1),
    ...(isFiniteNumber(reach) && { reach: within(reach, HUE_LOOK_REACH.MIN, HUE_LOOK_REACH.MAX) }),
  };
}

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The stored facing in [0, 360) when it is a number, else none (turned to its nearest wall). */
export function resolveHueFacing(channel: HueChannelPlacement): number | undefined {
  const facing: unknown = channel.facing;
  return typeof facing === "number" && Number.isFinite(facing) ? ((facing % 360) + 360) % 360 : undefined;
}

/** Never index `hueChannels` by array position — `channelIndex` is bridge-assigned
 * and room maps written by v1.4.0 and earlier are gapped (docs/architecture/room-map.md). */
export function findHueChannel(
  channels: readonly HueChannelPlacement[],
  channelIndex: number,
): HueChannelPlacement | undefined {
  return channels.find((c) => c.channelIndex === channelIndex);
}

/** Swap one placement in place. Matching on `channelIndex` alone would hit the
 *  same-numbered channel in every other area; order is preserved because the
 *  object list is rendered from it and a drag must not reshuffle it. */
export function replaceHueChannel(
  channels: readonly HueChannelPlacement[],
  updated: HueChannelPlacement,
): HueChannelPlacement[] {
  return channels.map((channel) => (isSameHueChannel(channel, updated) ? updated : channel));
}

/** The lights set aside in a room; a list this build cannot read is none. */
export function lightsSetAside(room: Pick<RoomMapConfig, "hueLightsAside">): readonly HueChannelPlacement[] {
  const stored: unknown = room.hueLightsAside;
  return Array.isArray(stored) ? (stored as HueChannelPlacement[]).filter((light) => typeof light === "object" && light !== null) : [];
}

/** The one light, across areas: an index names another in each. */
export function isSameHueChannel(a: HueChannelPlacement, b: HueChannelPlacement): boolean {
  return a.channelIndex === b.channelIndex && areaKey(a) === areaKey(b);
}

/** `null` and `undefined` both mean unscoped — Rust echoes `None` as `null`. */
function areaKey(channel: HueChannelPlacement): string {
  return channel.entertainmentAreaId ?? "";
}

/** The placements belonging to one entertainment area. An unscoped record — one
 *  the 4 → 5 migration had no `lastHueAreaId` to backfill from — is adopted by
 *  the area currently being viewed rather than stranded where nothing can edit
 *  it. See docs/architecture/room-map.md. */
export function hueChannelsForArea(
  channels: readonly HueChannelPlacement[],
  entertainmentAreaId: string,
): HueChannelPlacement[] {
  return channels.filter((c) => !c.entertainmentAreaId || c.entertainmentAreaId === entertainmentAreaId);
}

/** Fold an edited subset back into the stored list. An editor only sees the
 *  channels one bridge is reporting, so assigning its output wholesale deletes
 *  every placement outside that view — see docs/architecture/room-map.md. */
export function mergeHueChannels(
  stored: readonly HueChannelPlacement[],
  edited: readonly HueChannelPlacement[],
): HueChannelPlacement[] {
  // Area *and* index — index alone is the collision this field exists to stop.
  // Unscoped also loses: `hueChannelsForArea` lent it out and it returns
  // stamped, so a strict match would keep the pre-adoption copy beside it.
  const displaces = (stored: HueChannelPlacement, edit: HueChannelPlacement) =>
    stored.channelIndex === edit.channelIndex &&
    (areaKey(stored) === areaKey(edit) || !stored.entertainmentAreaId);

  return [
    ...stored.filter((channel) => !edited.some((edit) => displaces(channel, edit))),
    ...edited,
  ];
}

// ---------------------------------------------------------------------------
// USB Strip Placement
// ---------------------------------------------------------------------------

/** The run of a strip and its heights are the drawing's alone, but for a light of another brand: what that takes of the
 *  picture goes by them (`light_places.rs`), wherever a field below says "drawing-only". */
export interface UsbStripPlacement {
  /** The placement's own key: unique on the map, the editor's object id and the save-merge key.
   *  Not a `LedStrip.id`, even when the two are equal: `lightId` says which strip it draws. */
  stripId: string;
  /** Starting corner position on room perimeter */
  startX: number;
  startY: number;
  /** Ending corner position on room perimeter */
  endX: number;
  endY: number;
  /** Number of LEDs on this strip segment */
  ledCount: number;
  locked?: boolean;
  /** The light it draws, by its id. Several placements of one strip are pieces of it. Absent in what an older build
   *  wrote; one that names no light falls back to `portName`, so read it through `placementStrip`. With neither the
   *  strip is a drawing of none. */
  lightId?: LightId;
  /** Its light was found to be a device while this was locked, so it stays laid out here. */
  laidAs?: "device";
  /** The port of that strip, for a strip on a cable. Always written beside `lightId`: an older build finds the strip
   *  by it alone. */
  portName?: string;
  /** The strip's height above the floor in metres; absent ⇒ at the skirting. Rust
   *  reads where a strip runs, corners and heights with it, for the light of one that is away from the screen
   *  (`RoomRun`). Read through `resolveStripMountHeight`. */
  mountHeightMeters?: number | null;
  /** The tape's LEDs per metre; set, a straight strip's drawn length follows `ledCount` (`fitStripLength`).
   *  Read through `resolveStripDensity`. `null` is none set, by the user's word: the
   *  strip was put where it lies (`placedByHand`). */
  ledsPerMeter?: number | null;
  /** Where the strip turns between its start and end, in room metres, at most `MAX_STRIP_CORNERS`:
   *  bent round a corner or a desk edge, or folded into a small space. Read through
   *  `resolveStripCorners`; a strip moves through `translateStrip`, which carries them. */
  corners?: RoomCorner[] | null;
  /** Each later point's height over the start's, in metres: every corner, then the end.
   *  Read through `resolveStripRises`. Beside `corners` and not in them, since a build that knows
   *  corners alone writes each back as `{x, y}`. */
  rises?: number[] | null;
  /** Wound round a pole whose middle is the start point. The end is written equal to it, so a build that
   *  does not know this finds no run to stretch. Read through `resolveStripWrap`. */
  wrap?: StripWrap | null;
}

export interface StripWrap {
  diameterMeters: number;
  turns: number;
  /** How long the tape is, where no density says. */
  lengthMeters?: number;
}

/** The pole a strip is wound round, else none: one whose size or turns cannot be read is no pole. */
export function resolveStripWrap(strip: Pick<UsbStripPlacement, "wrap">): StripWrap | null {
  const { diameterMeters, turns, lengthMeters } = (strip.wrap ?? {}) as Partial<Record<keyof StripWrap, unknown>>;
  const usable = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
  return usable(diameterMeters) && usable(turns) ? { diameterMeters, turns, ...(usable(lengthMeters) && { lengthMeters }) } : null;
}

export const MAX_STRIP_CORNERS = 8;

/** The stored corners when every one is a finite point and there are no more than the cap; any bad
 *  entry reads the strip as straight rather than half-bent. None round a pole. */
export function resolveStripCorners(strip: UsbStripPlacement): RoomCorner[] {
  if (resolveStripWrap(strip)) return [];
  const stored: unknown = strip.corners;
  if (!Array.isArray(stored) || stored.length === 0 || stored.length > MAX_STRIP_CORNERS) return [];
  const corners: RoomCorner[] = [];
  for (const corner of stored as unknown[]) {
    const { x, y } = (corner ?? {}) as { x?: unknown; y?: unknown };
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return [];
    corners.push({ x, y });
  }
  return corners;
}

/** The strip's run as points: its start, each corner, its end. Round a pole both are its middle, wherever
 *  an older build pulled the end to. */
export function stripPoints(strip: UsbStripPlacement): RoomCorner[] {
  if (resolveStripWrap(strip)) return [{ x: strip.startX, y: strip.startY }, { x: strip.startX, y: strip.startY }];
  return [{ x: strip.startX, y: strip.startY }, ...resolveStripCorners(strip), { x: strip.endX, y: strip.endY }];
}

/** A point of a strip's run with its height, over the start's or over the floor. */
export interface StripPoint extends RoomCorner {
  z: number;
}

/** The stored heights when there is one finite number for each point after the start, else none: a build
 *  that knows corners alone leaves one too many when it takes a corner out. All of them 0 is none. */
export function resolveStripRises(strip: UsbStripPlacement): number[] | null {
  const stored: unknown = strip.rises;
  if (resolveStripWrap(strip) || !Array.isArray(stored) || stored.length !== resolveStripCorners(strip).length + 1) return null;
  if (!stored.every((rise): rise is number => typeof rise === "number" && Number.isFinite(rise))) return null;
  return stored.some((rise) => Math.abs(rise) > 1e-6) ? stored : null;
}

/** `stripPoints` with each point's height over the start. */
export function stripPath(strip: UsbStripPlacement): StripPoint[] {
  const rises = resolveStripRises(strip);
  return stripPoints(strip).map((p, i) => ({ ...p, z: i === 0 ? 0 : (rises?.[i - 1] ?? 0) }));
}

/** `rises` as a strip whose points changed stores them; one that is level and never had any gets no field. */
export function storedStripRises(strip: UsbStripPlacement, rises: readonly number[]): Pick<UsbStripPlacement, "rises"> {
  if (rises.some((rise) => Math.abs(rise) > 1e-6)) return { rises: rises.map((rise) => Math.round(rise * 1000) / 1000) };
  return strip.rises == null ? {} : { rises: null };
}

export const stripPointsApart = (a: StripPoint, b: StripPoint): number => Math.hypot(b.z - a.z, b.x - a.x, b.y - a.y);

/** Counted up and down as well as across the floor. */
export function stripRunLength(strip: UsbStripPlacement): number {
  const points = stripPath(strip);
  let length = 0;
  for (let i = 1; i < points.length; i++) length += stripPointsApart(points[i - 1]!, points[i]!);
  return length;
}

/** The middle of the box round the strip's run: where a straight strip's midpoint was. */
export function stripCentre(strip: UsbStripPlacement): RoomCorner {
  const points = stripPoints(strip);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
}

/** The strip moved whole, its corners with it, each point to the millimetre. */
export function translateStrip<T extends UsbStripPlacement>(strip: T, dx: number, dy: number): T {
  const mm = (v: number) => Math.round(v * 1000) / 1000;
  const corners = resolveStripCorners(strip);
  const [startX, startY] = [mm(strip.startX + dx), mm(strip.startY + dy)];
  if (resolveStripWrap(strip)) return { ...strip, startX, startY, endX: startX, endY: startY };
  return {
    ...strip,
    startX,
    startY,
    endX: mm(strip.endX + dx),
    endY: mm(strip.endY + dy),
    ...(corners.length > 0 ? { corners: corners.map((c) => ({ x: mm(c.x + dx), y: mm(c.y + dy) })) } : {}),
  };
}

const MAX_STRIP_DENSITY = 300;

/** The stored density when it is a usable one (finite, 1 to 300 LEDs per metre), else none. */
export function resolveStripDensity(strip: UsbStripPlacement): number | undefined {
  const density: unknown = strip.ledsPerMeter;
  return typeof density === "number" && Number.isFinite(density) && density >= 1 && density <= MAX_STRIP_DENSITY ? density : undefined;
}

/** The strip's length in metres from its LEDs and density, or none without a density. */
export function stripLengthFromDensity(strip: UsbStripPlacement): number | undefined {
  const density = resolveStripDensity(strip);
  return density === undefined ? undefined : strip.ledCount / density;
}

/** The strip with its end moved along its run so it is as long as its LEDs at its density: past its
 *  last corner the last leg grows, short of it the corners beyond the new end go. One with no
 *  density, or no run to follow, comes back as it was. `held` is how far over and under the start the
 *  end may go: a tape run down to the floor stops there. */
export function fitStripLength<T extends UsbStripPlacement>(strip: T, held: { from: number; to: number } = { from: -Infinity, to: Infinity }): T {
  const length = stripLengthFromDensity(strip);
  const points = stripPath(strip);
  if (length === undefined || stripRunLength(strip) < 1e-6) return strip;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const towards = (a: StripPoint, b: StripPoint, apart: number): StripPoint => ({ x: (b.x - a.x) / apart, y: (b.y - a.y) / apart, z: (b.z - a.z) / apart });
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const leg = stripPointsApart(a, b);
    const last = i === points.length - 1;
    if (leg < 1e-6 && !last) continue;
    if (walked + leg >= length || last) {
      // An end left on its last corner has no way of its own; it carries on the way the run came in.
      let from = a;
      for (let j = i - 1; leg < 1e-6 && j > 0; j--) {
        const p = points[j - 1]!;
        if (stripPointsApart(a, p) >= 1e-6) {
          from = p;
          break;
        }
      }
      const way = stripPointsApart(a, from);
      const dir = leg >= 1e-6 ? towards(a, b, leg) : way >= 1e-6 ? towards(from, a, way) : { x: 0, y: 0, z: 0 };
      const room = dir.z > 0 ? (held.to - a.z) / dir.z : dir.z < 0 ? (held.from - a.z) / dir.z : Infinity;
      const on = Math.min(length - walked, Math.max(0, room));
      const kept = points.slice(1, i);
      return {
        ...strip,
        endX: round(a.x + dir.x * on),
        endY: round(a.y + dir.y * on),
        ...(resolveStripCorners(strip).length > 0 ? { corners: kept.length > 0 ? kept.map(({ x, y }) => ({ x, y })) : null } : {}),
        ...storedStripRises(strip, [...kept.map(({ z }) => z), a.z + dir.z * on]),
      };
    }
    walked += leg;
  }
  return strip;
}

/** The stored height when it is a usable one (finite, not below the floor), else none. No cap: a
 *  room can be 8 m tall, so the 3D room holds it under its own ceiling. */
export function resolveStripMountHeight(strip: UsbStripPlacement): number | undefined {
  const height: unknown = strip.mountHeightMeters;
  return typeof height === "number" && Number.isFinite(height) && height >= 0 ? height : undefined;
}

// ---------------------------------------------------------------------------
// Furniture Placement
// ---------------------------------------------------------------------------

/** Every kind of piece the room map holds; `other` is a plain box. A value from a newer build reads
 *  as `other` (`resolveFurnitureType`) rather than failing a reader. */
export const FURNITURE_TYPES = {
  SOFA: "sofa",
  TABLE: "table",
  CHAIR: "chair",
  BED: "bed",
  STORAGE: "storage",
  PLANT: "plant",
  RUG: "rug",
  KITCHEN: "kitchen",
  OTHER: "other",
} as const;

export type FurnitureType = (typeof FURNITURE_TYPES)[keyof typeof FURNITURE_TYPES];

/** A model the user picked over the automatic reading of a piece's size and neighbours. Which
 *  types take which is `FURNITURE_CATALOGUE`. */
export const FURNITURE_VARIANTS = {
  STRAIGHT: "straight",
  CORNER_LEFT: "cornerLeft",
  CORNER_RIGHT: "cornerRight",
  DINING: "dining",
  OFFICE: "office",
  ARMCHAIR: "armchair",
  BENCH: "bench",
  DESK: "desk",
  COFFEE: "coffee",
  SIDE: "side",
  SIDEBOARD: "sideboard",
  BOOKSHELF: "bookshelf",
  WARDROBE: "wardrobe",
  NIGHTSTAND: "nightstand",
  TV_UNIT: "tvUnit",
  TOPIARY: "topiary",
  LEAFY: "leafy",
  PALM: "palm",
  RECTANGLE: "rectangle",
  ROUND: "round",
  STOOL: "stool",
  BEANBAG: "beanbag",
  DRESSER: "dresser",
  COUNTER: "counter",
  ISLAND: "island",
  FRIDGE: "fridge",
  COMPUTER: "computer",
  SPEAKER: "speaker",
  MONITOR: "monitor",
  LAPTOP: "laptop",
  MIRROR: "mirror",
  WALL_SHELF: "wallShelf",
  RADIATOR: "radiator",
} as const;

export type FurnitureVariant = (typeof FURNITURE_VARIANTS)[keyof typeof FURNITURE_VARIANTS];

/** One curated palette: fabrics for what is upholstered, woods for what is built. */
export const FURNITURE_TONES = {
  SLATE: "slate",
  CARAMEL: "caramel",
  SAGE: "sage",
  CHARCOAL: "charcoal",
  CREAM: "cream",
  BRICK: "brick",
  OAK: "oak",
  WALNUT: "walnut",
  WHITE: "white",
  BLACK: "black",
  BIRCH: "birch",
  GREY: "grey",
} as const;

export type FurnitureTone = (typeof FURNITURE_TONES)[keyof typeof FURNITURE_TONES];

export interface FurnitureKindSpec {
  variants: readonly FurnitureVariant[];
  tones: readonly FurnitureTone[];
}

const V = FURNITURE_VARIANTS;
const FABRIC_TONES = [
  FURNITURE_TONES.SLATE,
  FURNITURE_TONES.CARAMEL,
  FURNITURE_TONES.SAGE,
  FURNITURE_TONES.CHARCOAL,
  FURNITURE_TONES.CREAM,
  FURNITURE_TONES.BRICK,
] as const;
const WOOD_TONES = [FURNITURE_TONES.OAK, FURNITURE_TONES.WALNUT, FURNITURE_TONES.WHITE, FURNITURE_TONES.BLACK] as const;

const TABLE_TONES = [
  FURNITURE_TONES.OAK,
  FURNITURE_TONES.BIRCH,
  FURNITURE_TONES.WALNUT,
  FURNITURE_TONES.WHITE,
  FURNITURE_TONES.GREY,
  FURNITURE_TONES.BLACK,
] as const;

/** What each type can be drawn as and coloured with. */
export const FURNITURE_CATALOGUE = {
  sofa: { variants: [V.STRAIGHT, V.CORNER_LEFT, V.CORNER_RIGHT], tones: FABRIC_TONES },
  table: { variants: [V.DESK, V.COFFEE, V.DINING, V.SIDE], tones: TABLE_TONES },
  chair: { variants: [V.DINING, V.OFFICE, V.ARMCHAIR, V.BENCH, V.STOOL, V.BEANBAG], tones: FABRIC_TONES },
  bed: { variants: [], tones: FABRIC_TONES },
  storage: { variants: [V.SIDEBOARD, V.BOOKSHELF, V.WARDROBE, V.NIGHTSTAND, V.TV_UNIT, V.DRESSER], tones: WOOD_TONES },
  plant: { variants: [V.TOPIARY, V.LEAFY, V.PALM], tones: [FURNITURE_TONES.CREAM, FURNITURE_TONES.BRICK, FURNITURE_TONES.CHARCOAL, FURNITURE_TONES.WHITE] },
  rug: { variants: [V.RECTANGLE, V.ROUND], tones: FABRIC_TONES },
  kitchen: { variants: [V.COUNTER, V.ISLAND, V.FRIDGE], tones: WOOD_TONES },
  // Kept as `other`: a build that does not know one draws its plain box, where a type it did not know broke the room.
  other: { variants: [V.COMPUTER, V.SPEAKER, V.MONITOR, V.LAPTOP, V.MIRROR, V.WALL_SHELF, V.RADIATOR], tones: WOOD_TONES },
} satisfies Record<FurnitureType, FurnitureKindSpec>;

/** A desk's top from above. Left and right are the sitter's: `cornerLeft` runs on toward the room on their left. */
export const DESK_SHAPES = {
  STRAIGHT: "straight",
  CURVED: "curved",
  CORNER_LEFT: "cornerLeft",
  CORNER_RIGHT: "cornerRight",
} as const;

export type DeskShape = (typeof DESK_SHAPES)[keyof typeof DESK_SHAPES];

/** What holds a desk up. */
export const DESK_LEGS = {
  FRAME: "frame",
  WOOD: "wood",
  LIFT: "lift",
  DRAWERS: "drawers",
  WALL: "wall",
} as const;

export type DeskLegs = (typeof DESK_LEGS)[keyof typeof DESK_LEGS];

export const DESK_LEG_TONES = [FURNITURE_TONES.WHITE, FURNITURE_TONES.BLACK] as const;

export type DeskLegTone = (typeof DESK_LEG_TONES)[number];

export interface FurniturePlacement {
  id: string;
  type: FurnitureType;
  /** Top-left corner of the unrotated footprint, in room metres; `rotation` turns it about its
   *  centre. */
  x: number;
  y: number;
  width: number;
  /** Footprint depth along y, in metres — not the piece's height (`topMeters`). */
  height: number;
  /** Rotation in degrees (0-360) */
  rotation?: number;
  label?: string;
  locked?: boolean;
  /** Absent ⇒ the model is read from the piece's size and neighbours. One the type does not take
   *  reads as absent and is kept as stored, so a newer build's choice survives an edit here. */
  variant?: FurnitureVariant;
  /** Absent ⇒ the model's own colour. Kept as stored when the type does not take it, as above. */
  tone?: FurnitureTone;
  /** The piece's own height in metres, from what it stands on: the floor, or for a computer, a speaker
   *  and a monitor the top under them. A wall shelf's is where its board is. Absent ⇒ the model's own. */
  topMeters?: number;
  /** A desk's own three; read through `resolveDeskStyle`. Absent, or a value this build does not know, which is
   *  kept as stored: a straight top, a steel frame, and legs in the colour of their kind. */
  deskShape?: DeskShape;
  deskLegs?: DeskLegs;
  deskLegTone?: DeskLegTone;
  /** A monitor's alone, which is one the lights do not follow: that is `tvAnchor`, always. `width` is its
   *  panel's and `height` its foot's depth. Read as the anchor's own four are, `resolveScreenAspect` and
   *  the three beside it; a value this build does not know is kept as stored. */
  screenAspect?: ScreenAspect;
  screenCurve?: ScreenCurve;
  screenTilt?: number;
  screenStyle?: ScreenStyle;
  /** A computer's alone: it stands on the desk or the table that it would fit under. Absent ⇒ under it. */
  onTop?: boolean;
}

export interface DeskStyle {
  shape: DeskShape;
  legs: DeskLegs;
  legTone?: DeskLegTone;
}

const FURNITURE_TYPE_VALUES = new Set<string>(Object.values(FURNITURE_TYPES));

/** The stored type as a known one; anything else (a newer build's kind) reads as `other`. */
export function resolveFurnitureType(stored: unknown): FurnitureType {
  return typeof stored === "string" && FURNITURE_TYPE_VALUES.has(stored)
    ? (stored as FurnitureType)
    : FURNITURE_TYPES.OTHER;
}

/** The stored variant when the piece's type takes it, else none. */
export function resolveFurnitureVariant(item: Pick<FurniturePlacement, "type" | "variant">): FurnitureVariant | undefined {
  const variants: readonly string[] = FURNITURE_CATALOGUE[resolveFurnitureType(item.type)].variants;
  return item.variant !== undefined && variants.includes(item.variant) ? item.variant : undefined;
}

/** The tallest piece the room map draws; a stored height past it is out of reach of any room. */
export const MAX_FURNITURE_TOP_METRES = 3;

/** The stored height when it is a usable one (finite, above the floor, under the cap), else none. */
export function resolveFurnitureTop(item: FurniturePlacement): number | undefined {
  const top: unknown = item.topMeters;
  return typeof top === "number" && Number.isFinite(top) && top > 0 && top <= MAX_FURNITURE_TOP_METRES ? top : undefined;
}

/** The stored tone when the piece's type takes it, else none. */
export function resolveFurnitureTone(item: FurniturePlacement): FurnitureTone | undefined {
  const tones: readonly string[] = FURNITURE_CATALOGUE[resolveFurnitureType(item.type)].tones;
  return item.tone !== undefined && tones.includes(item.tone) ? item.tone : undefined;
}

const known = <T extends string>(values: readonly T[], stored: unknown): T | undefined => values.find((value) => value === stored);

const DESK_SHAPE_VALUES = Object.values(DESK_SHAPES);
const DESK_LEGS_VALUES = Object.values(DESK_LEGS);

/** What a table is shaped and stood on as a desk, or null for one that names none of the three: a desk as it
 *  always was, or no desk. Under a model other than the desk they are not read. */
export function resolveDeskStyle(item: Pick<FurniturePlacement, "type" | "variant" | "deskShape" | "deskLegs" | "deskLegTone">): DeskStyle | null {
  if (resolveFurnitureType(item.type) !== FURNITURE_TYPES.TABLE) return null;
  if ((resolveFurnitureVariant(item) ?? FURNITURE_VARIANTS.DESK) !== FURNITURE_VARIANTS.DESK) return null;
  const shape = known(DESK_SHAPE_VALUES, item.deskShape) ?? DESK_SHAPES.STRAIGHT;
  const legs = known(DESK_LEGS_VALUES, item.deskLegs) ?? DESK_LEGS.FRAME;
  const legTone = known(DESK_LEG_TONES, item.deskLegTone);
  if (shape === DESK_SHAPES.STRAIGHT && legs === DESK_LEGS.FRAME && !legTone) return null;
  return { shape, legs, ...(legTone ? { legTone } : {}) };
}

// ---------------------------------------------------------------------------
// TV Anchor Placement
// ---------------------------------------------------------------------------

/** The TV's placement, used as the spatial anchor for channel/strip positions.
 * Room-metre frame, the one the editor draws in: origin at the corner where the
 * TV wall meets the left wall, +x toward the right wall, +y away from the TV
 * wall (canvas down), +z up from the floor. */
export interface TvAnchorPlacement {
  /** Top-left corner of the footprint rectangle, in metres — not its centre. */
  x: number;
  y: number;
  /** Footprint width along x, in metres. */
  width: number;
  /** Footprint depth along y, in metres. Not the screen's height. */
  height: number;
  /** Where it faces, in the plan's degrees as `FurniturePlacement.rotation`: clockwise about the footprint's
   * middle, 180 into the room from the TV wall. Absent ⇒ 180, not 0: read it with `resolveScreenRotation` and
   * write it with `withScreenRotation`. A stored 180 is no less: over a turned desk it tells a screen set to face the
   * room from one an older build left so (`facingSaid`). Rust sorts the Hue lights left and right by it. */
  rotation?: number;
  locked?: boolean;
  /** What the user calls this screen; absent ⇒ named by its kind. It is the thing's and not the role's: it goes
   * with it when the lights follow another monitor. Frontend-only like `screenKind`. */
  label?: string;
  /** Screen centre above the floor, in metres. Absent ⇒ 40% of the room height,
   * resolved at runtime rather than written, so it follows a room-height edit. */
  mountHeightMeters?: number;
  /** Absent ⇒ a monitor when a desk stands under it, else a TV. Frontend-only: never mirrored in
   * Rust, which reads the anchor's place and mount height alone. */
  screenKind?: ScreenKind;
  /** Absent ⇒ 16:9. Frontend-only like `screenKind`: the screen's height is drawn, never sampled. */
  screenAspect?: ScreenAspect;
  /** Read through `resolveScreenCurve`. Frontend-only like `screenKind`, as the tilt is. */
  screenCurve?: ScreenCurve;
  /** Degrees it leans back, on what holds a monitor; read through `resolveScreenTilt`. */
  screenTilt?: number;
  /** What holds the screen, or frames it. Absent, or one its kind does not take (kept as stored) ⇒ the
   * kind's first. Frontend-only like `screenKind`; read through `resolveScreenStyle`. */
  screenStyle?: ScreenStyle;
  /** Absent ⇒ strips near the screen; null ⇒ none; a string ⇒ that strip. Frontend-only like
   * `screenKind`; absent must keep meaning proximity, or stored files need a migration. */
  backlightStripId?: string | null;
}

/** Where a screen with no angle faces: into the room from the TV wall. */
const FACES_ROOM = 180;

/** Where the screen faces, 0 up to 360. A file may hold anything there: what is no finite number is none, as Rust
 *  reads it. */
export function resolveScreenRotation(tv: { rotation?: unknown }): number {
  const { rotation } = tv;
  if (typeof rotation !== "number" || !Number.isFinite(rotation)) return FACES_ROOM;
  const degrees = ((rotation % 360) + 360) % 360;
  // A turn summed in radians lands a hair off a whole degree as often as on it.
  const whole = Math.round(degrees);
  return (Math.abs(degrees - whole) < 1e-6 ? whole : degrees) % 360;
}

/** How far it is turned from there, -180 up to 180: 0 for a screen with no angle. */
export const screenTurn = (tv: { rotation?: unknown }): number => ((resolveScreenRotation(tv) + 360 - FACES_ROOM + 180) % 360) - 180;

/** The screen facing there. The one way an angle is written: facing the room it has none, and a room nobody turned
 *  a screen in stays as it was. */
export function withScreenRotation(tv: TvAnchorPlacement, degrees: unknown): TvAnchorPlacement {
  const { rotation: _was, ...rest } = tv;
  const rotation = resolveScreenRotation({ rotation: degrees });
  return rotation === FACES_ROOM ? rest : { ...rest, rotation };
}

/** The room with a stored angle that is no angle taken out: read raw, one put the screen nowhere with the next edit. */
export function withReadableScreenAngle<T extends { tvAnchor?: TvAnchorPlacement }>(room: T): T {
  const { tvAnchor: tv } = room;
  return !tv || tv.rotation === undefined || (typeof tv.rotation === "number" && Number.isFinite(tv.rotation)) ? room : { ...room, tvAnchor: withScreenRotation(tv, undefined) };
}

/** What the captured screen is drawn as. */
export const SCREEN_KINDS = {
  TV: "tv",
  MONITOR: "monitor",
} as const;

export type ScreenKind = (typeof SCREEN_KINDS)[keyof typeof SCREEN_KINDS];

const SCREEN_KIND_VALUES = new Set<string>(Object.values(SCREEN_KINDS));

/** Anything but a strip id or null reads as absent. */
export function resolveBacklightBinding(stored: unknown): string | null | undefined {
  if (stored === null) return null;
  return typeof stored === "string" && stored.length > 0 ? stored : undefined;
}

/** The stored screen kind when it is a known one, else none (Auto). */
export function resolveScreenKind(stored: unknown): ScreenKind | undefined {
  return typeof stored === "string" && SCREEN_KIND_VALUES.has(stored) ? (stored as ScreenKind) : undefined;
}

/** How a screen is held: a TV's feet, metal plate or wooden frame, a monitor's column, round foot or
 *  arm. One stored value serves both kinds, so a monitor carried off its desk reads as a TV on its feet
 *  and has its arm again when it is put back. */
export const SCREEN_STYLES = {
  FEET: "feet",
  PLATE: "plate",
  FRAME: "frame",
  COLUMN: "column",
  DISC: "disc",
  ARM: "arm",
  /** One pole with two arms, clamped to the desk or on a foot of its own. Two monitors that stand on one over the
   *  same desk share it (`sharedStand.ts`): nothing says with whom. */
  TWO_ARMS: "twoArms",
  TWO_ARMS_FOOT: "twoArmsFoot",
} as const;

export type ScreenStyle = (typeof SCREEN_STYLES)[keyof typeof SCREEN_STYLES];

/** The styles each kind takes, its own first. */
export const SCREEN_STYLES_OF = {
  tv: [SCREEN_STYLES.FEET, SCREEN_STYLES.PLATE, SCREEN_STYLES.FRAME],
  monitor: [SCREEN_STYLES.COLUMN, SCREEN_STYLES.DISC, SCREEN_STYLES.ARM, SCREEN_STYLES.TWO_ARMS, SCREEN_STYLES.TWO_ARMS_FOOT],
} as const satisfies Record<ScreenKind, readonly ScreenStyle[]>;

/** The stored style when the screen's kind takes it, else the kind's first. */
export function resolveScreenStyle(stored: unknown, kind: ScreenKind): ScreenStyle {
  const styles: readonly ScreenStyle[] = SCREEN_STYLES_OF[kind];
  return styles.find((style) => style === stored) ?? styles[0]!;
}

/** How a panel is bent. Absent, or a bend this build does not know (kept as stored) ⇒ a monitor from 21:9 up is
 *  `slight` and any other screen flat. */
export const SCREEN_CURVES = {
  FLAT: "flat",
  SLIGHT: "slight",
  STRONG: "strong",
} as const;
export type ScreenCurve = (typeof SCREEN_CURVES)[keyof typeof SCREEN_CURVES];
export const resolveScreenCurve = (stored: unknown): ScreenCurve | undefined => Object.values(SCREEN_CURVES).find((curve) => curve === stored);

/** Forward and back, as far as a monitor's stand lets it lean. */
export const SCREEN_TILT_RANGE = [-15, 25] as const;
export function resolveScreenTilt({ screenTilt }: { screenTilt?: unknown }): number {
  return typeof screenTilt === "number" && Number.isFinite(screenTilt) ? Math.min(Math.max(screenTilt, SCREEN_TILT_RANGE[0]), SCREEN_TILT_RANGE[1]) : 0;
}

export const SCREEN_ASPECTS = {
  R16_9: "16:9",
  R16_10: "16:10",
  R21_9: "21:9",
  R32_9: "32:9",
  R4_3: "4:3",
  R9_16: "9:16",
} as const;

export type ScreenAspect = (typeof SCREEN_ASPECTS)[keyof typeof SCREEN_ASPECTS];

const SCREEN_ASPECT_VALUES = new Set<string>(Object.values(SCREEN_ASPECTS));

export function resolveScreenAspect(stored: unknown): ScreenAspect {
  return typeof stored === "string" && SCREEN_ASPECT_VALUES.has(stored) ? (stored as ScreenAspect) : SCREEN_ASPECTS.R16_9;
}

/** Height over width — the inverse of how an aspect is written. */
export function screenHeightPerWidth(aspect: ScreenAspect): number {
  const [w, h] = aspect.split(":").map(Number) as [number, number];
  return h / w;
}

/** Mirrors `DEFAULT_TV_MOUNT_HEIGHT_FRACTION` in `commands/room_affinity.rs`;
 * `verify:shell-contracts` fails if the two drift. */
export const DEFAULT_TV_MOUNT_HEIGHT_FRACTION = 0.4;

// ---------------------------------------------------------------------------
// Room Dimensions
// ---------------------------------------------------------------------------

/** Physical room dimensions in meters, used to scale the room-map editor. */
export interface RoomDimensions {
  /** Width in meters */
  widthMeters: number;
  /** Depth in meters */
  depthMeters: number;
  /** Height in meters (ceiling) */
  heightMeters: number;
}

/** A corner of the room's outline on the plan, in metres from the top-left (y down from the TV wall). */
export interface RoomCorner {
  x: number;
  y: number;
}

/** How far a stored corner may sit off the room's edge, or off its wall's line, and still be read. */
const ROOM_FOOTPRINT_TOLERANCE_M = 0.001;
/** The shortest wall an outline may have. */
export const ROOM_FOOTPRINT_MIN_WALL_M = 0.1;

const rectangleOf = ({ widthMeters: w, depthMeters: d }: RoomDimensions): RoomCorner[] => [
  { x: 0, y: 0 },
  { x: w, y: 0 },
  { x: w, y: d },
  { x: 0, y: d },
];

/** Whether two axis-aligned walls share any point, ends included. */
function wallsMeet(a: RoomCorner, b: RoomCorner, c: RoomCorner, d: RoomCorner): boolean {
  const overlap = (p1: number, p2: number, q1: number, q2: number) =>
    Math.max(Math.min(p1, p2), Math.min(q1, q2)) <= Math.min(Math.max(p1, p2), Math.max(q1, q2));
  return overlap(a.x, b.x, c.x, d.x) && overlap(a.y, b.y, c.y, d.y);
}

/**
 * The room's outline: a stored footprint when it is a usable orthogonal polygon — 4, 6 or 8
 * corners, walls that turn at every corner and are at least 10 cm long, no wall touching another
 * but its neighbours, and a bounding box that is exactly the room's dimensions — else the plain
 * rectangle. Never scaled to fit and never written back: a footprint that disagrees with the
 * dimensions is ignored rather than trusted, since `dimensions` is what Rust samples the room by.
 * The answer is snapped onto its walls and the room's edges, walks with the room on its right and
 * starts at the top-left-most corner, so every reading of one shape is the same list.
 */
export function resolveRoomFootprint(config: Pick<RoomMapConfig, "footprint" | "dimensions">): RoomCorner[] {
  const rectangle = rectangleOf(config.dimensions);
  const stored: unknown = config.footprint;
  if (!Array.isArray(stored) || ![4, 6, 8].includes(stored.length)) return rectangle;
  const raw: RoomCorner[] = [];
  for (const corner of stored as unknown[]) {
    const { x, y } = (corner ?? {}) as { x?: unknown; y?: unknown };
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return rectangle;
    raw.push({ x, y });
  }
  const n = raw.length;
  const tol = ROOM_FOOTPRINT_TOLERANCE_M;
  const at = (i: number) => raw[((i % n) + n) % n]!;

  // Each wall is level or plumb and turns at its end; its length is judged once it is snapped.
  const level: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const a = at(i);
    const b = at(i + 1);
    const flat = Math.abs(a.y - b.y) <= tol;
    const upright = Math.abs(a.x - b.x) <= tol;
    if (flat === upright) return rectangle;
    level.push(flat);
  }
  for (let i = 0; i < n; i++) if (level[i] === level[(i + 1) % n]) return rectangle;

  // Onto the walls' lines: a corner takes its level wall's y and its plumb wall's x — onto the
  // room's edge when within the tolerance, else to the millimetre — so reading the answer again
  // gives the same numbers.
  const place = (value: number, edge: number) =>
    Math.abs(value) <= tol ? 0 : Math.abs(value - edge) <= tol ? edge : Math.round(value * 1000) / 1000;
  const { widthMeters: w, depthMeters: d } = config.dimensions;
  const corners = raw.map((_, i) => {
    const incoming = i - 1;
    const levelIn = level[(incoming + n) % n];
    const flatWall = levelIn ? [at(incoming), at(i)] : [at(i), at(i + 1)];
    const plumbWall = levelIn ? [at(i), at(i + 1)] : [at(incoming), at(i)];
    const y = (flatWall[0]!.y + flatWall[1]!.y) / 2;
    const x = (plumbWall[0]!.x + plumbWall[1]!.x) / 2;
    return { x: place(x, w), y: place(y, d) };
  });

  // On the snapped corners, so an answer read again is judged by the same lengths.
  for (let i = 0; i < n; i++) {
    const a = corners[i]!;
    const b = corners[(i + 1) % n]!;
    if (Math.abs(a.x - b.x) + Math.abs(a.y - b.y) < ROOM_FOOTPRINT_MIN_WALL_M - 1e-9) return rectangle;
  }

  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  if (Math.min(...xs) !== 0 || Math.max(...xs) !== w || Math.min(...ys) !== 0 || Math.max(...ys) !== d) return rectangle;

  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (wallsMeet(corners[i]!, corners[(i + 1) % n]!, corners[j]!, corners[(j + 1) % n]!)) return rectangle;
    }
  }

  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = corners[i]!;
    const b = corners[(i + 1) % n]!;
    area2 += a.x * b.y - b.x * a.y;
  }
  const walk = area2 > 0 ? corners : [...corners].reverse();
  let start = 0;
  for (let i = 1; i < n; i++) {
    const c = walk[i]!;
    const s = walk[start]!;
    if (c.y < s.y || (c.y === s.y && c.x < s.x)) start = i;
  }
  return [...walk.slice(start), ...walk.slice(0, start)];
}

// ---------------------------------------------------------------------------
// Room Geometry (ambilight worker input)
// ---------------------------------------------------------------------------

/** What the ambilight worker needs to sample by room position. A wire projection
 * derived from `RoomMapConfig` at dispatch time and never persisted; present only
 * while a TV anchor exists. Without one Rust takes the screen to stand at the middle
 * of the front wall (`RoomSampling::without_tv`) and says nothing here. `dimensions` and `tv`
 * are in the room-metre frame documented on `TvAnchorPlacement`. */
export interface RoomGeometry {
  dimensions: RoomDimensions;
  tv: TvAnchorPlacement;
  /** The same projection the stream start carries (`to_channel_placements` in `hue_config.rs`), sent
   * again because the stream's copy is fixed at stream start and a drag must
   * reach the running worker without restarting the stream. */
  huePlacements: HueChannelPlacementOverride[];
}

// ---------------------------------------------------------------------------
// Hue Zone (the sole surviving zone kind, a Hue Entertainment Area
// spatial 3D subset). Logical / screen / LED zones intentionally NOT wired
// into this contract; they ship later as explicit-prefix types in their own
// modules.
// ---------------------------------------------------------------------------

/**
 * Hue Entertainment Area zone descriptor. A `HueZone` represents a named
 * 3D-positioned subset of an entertainment area's channels, and channels
 * reference the zone via `HueChannelPlacement.zoneId`. The runtime sampler
 * resolves world-space coordinates as `world = center + scale * zoneRelativePosition`,
 * so a bound light moves and grows with its zone.
 *
 * Coordinate system: same Hue native space as `HueChannelPlacement` —
 * `centerX/Y/Z` in `[-1, 1]`, each scale in `[0.05, 1]` and `|center| + scale
 * <= 1` on every axis. Only the room map's edits are held to that
 * (`hueZoneRules.ts`): Rust resolves whatever is stored. The room map keeps a
 * zone a cube in metres: each axis's scale is one edge over that axis's side of
 * the room, so the scales differ and the ceiling caps the edge. The bridge
 * stores no zone; only the resolved channel positions reach it. The bridge
 * per-area channel cap (10) applies to `channelIndices`.
 *
 * `borderColor` is a UI hint for the dashed bounds box and channel ring
 * tint; the runtime sampler never reads it.
 */
export interface HueZone {
  /** Stable id used by `HueChannelPlacement.zoneId`. */
  id: string;
  /** Human-readable label shown in the zone editor. */
  name: string;
  /**
   * Parent entertainment area id (one Hue zone never spans two areas).
   */
  entertainmentAreaId: string;
  /** Zone center X in Hue native space ([-1, 1]). */
  centerX: number;
  /** Zone center Y in Hue native space ([-1, 1]). */
  centerY: number;
  /** Zone center Z in Hue native space ([-1, 1]). */
  centerZ: number;
  /** Zone-to-world scale along X. `1.0` ⇒ the zone spans the room's width. */
  scaleX: number;
  /** Along Y: the same edge in metres as `scaleX`, over the room's depth. */
  scaleY: number;
  /** Along Z: the same edge in metres as `scaleX`, over the room's height. */
  scaleZ: number;
  /**
   * Entertainment-area channel indices (0-based, bounded by the bridge's
   * per-area cap of 10).
   */
  channelIndices: number[];
  /**
   * Optional UI hint for the zone outline color. Drives the zone's
   * box and the ring round its lights. Falls back
   * to the amber Rev 07 token when absent. The runtime sampler ignores
   * this field.
   */
  borderColor?: string | null;
}

// ---------------------------------------------------------------------------
// Legacy zone shapes (migration shim — read-only fallbacks)
// ---------------------------------------------------------------------------

/**
 * @deprecated Read-only legacy migration shape. The original `HueZone`
 * interface (before the short-lived zone unification) had the same
 * structural shape as the canonical `HueZone` above. Kept under the
 * `LegacyHueZone` name for the persisted records the migration reads
 * (`features/persistence/frozenHueSteps.ts`).
 */
export interface LegacyHueZone {
  id: string;
  name: string;
  entertainmentAreaId: string;
  centerX: number;
  centerY: number;
  centerZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  channelIndices: number[];
  borderColor?: string;
  /**
   * @deprecated v1.5 — collapsed onto `borderColor` after manual
   * testing showed the dual-color affordance was confusing.
   */
  centerColor?: string;
}

/**
 * @deprecated Read-only legacy migration shape. The older USB-side
 * region grouping. A short-lived zone unification tried to
 * promote this into a generic `Zone & { zoneType: "logical" }`; the
 * reversal dropped the concept entirely. The interface survives only so
 * the migration shim can detect previously persisted records and DROP
 * them with a `console.warn`. New code paths MUST NOT consume this type.
 */
export interface ZoneDefinition {
  id: string;
  name: string;
  /** Channel indices assigned to this zone */
  channelIndices: number[];
  /** Zone region hint (maps to region assignment system) */
  region?: string;
}

/** Channel-position write-back to the bridge (`room_map/save_load.rs`). i18n keys
 * live under `hue:runtime.writeback.codes.*` in both locales. */
export const CHANNEL_WRITEBACK_STATUS = {
  SCHEMA_REJECTED: "CHAN_WB_SCHEMA_REJECTED",
  NETWORK_ERROR: "CHAN_WB_NETWORK_ERROR",
  /** Area id failed the path-traversal guard before any request was built. */
  AREA_INVALID: "HUE_AREA_INVALID",
  /** The bridge answered 404 for the area: deleted in the Hue app, or an id
   * from another bridge. Nothing was written; re-selecting an area fixes it,
   * retrying does not. */
  AREA_NOT_FOUND: "CHAN_WB_AREA_NOT_FOUND",
  /** Nothing could be written: no placement had a `channelId`, or none mapped
   * onto a single bridge position (a gradient segment, a grouped channel). A
   * skipped placement is never addressed by its ordinal or approximated. When
   * some can be written they are, and the response is
   * `HUE_CHANNEL_POSITIONS_UPDATED` with the skipped ones named in `details` —
   * one unwritable marker must not block syncing the rest. */
  UNRESOLVED_CHANNEL: "CHAN_WB_UNRESOLVED_CHANNEL",
} as const;

// ---------------------------------------------------------------------------
// Image Layer
// ---------------------------------------------------------------------------

export interface ImageLayer {
  id: string;
  /** Absolute path to the image file */
  path: string;
  /** Display label (filename without extension) */
  label: string;
  /** Offset X in object-layer pixels */
  offsetX: number;
  /** Offset Y in object-layer pixels */
  offsetY: number;
  /** Scale factor (1 = original size) */
  scale: number;
  /** Separate X scale factor — used when aspect ratio is unlocked */
  scaleX?: number;
  /** Separate Y scale factor — used when aspect ratio is unlocked */
  scaleY?: number;
  /** Opacity 0-100 (default 100) */
  opacity?: number;
  /** Whether this layer is locked (cannot be moved/deleted) */
  locked?: boolean;
  /** Aspect ratio lock (default true) */
  aspectLocked?: boolean;
}

// ---------------------------------------------------------------------------
// Room Map Config
// ---------------------------------------------------------------------------

/**
 * Full room map configuration persisted via shellStore.
 * Optional fields allow partial configurations during initial setup.
 *
 * `zones: HueZone[]` is the single Hue-only zone array (a unified
 * discriminator was rolled back — docs/architecture/hue.md). The legacy
 * `hueZones?: LegacyHueZone[]` field stays on the contract as a
 * `@deprecated` read-only fallback so the `1 → 2` migration can fold
 * leftover on-disk states from in-development builds. New code paths MUST
 * NOT write `hueZones` — write into `zones[]` instead.
 */
export interface RoomMapConfig {
  dimensions: RoomDimensions;
  hueChannels: HueChannelPlacement[];
  usbStrips: UsbStripPlacement[];
  furniture: FurniturePlacement[];
  tvAnchor?: TvAnchorPlacement;
  /**
   * Hue zone list (Hue-only after the direction reversal).
   * Each entry is a `HueZone`; logical / screen / LED zones are NOT
   * stored here and will land later in their own arrays.
   */
  zones: HueZone[];
  /** Lights that left their area, each as it stood here, so one added again goes back to its place. The
   *  numbers in them are the ones they had and name no light now; `lightKey` does. Read through
   *  `lightsSetAside`. */
  hueLightsAside?: HueChannelPlacement[];
  /**
   * @deprecated Read-only fallback during the migration shim window. The
   * `1 → 2` migration converts these into `zones[]: HueZone[]`
   * entries and strips the field on next save. New code paths MUST NOT
   * write here.
   */
  hueZones?: LegacyHueZone[];
  /** Image layers (floor plans, reference images, etc.) */
  imageLayers: ImageLayer[];
  /** @deprecated Use imageLayers instead — kept for migration */
  backgroundImagePath?: string;
  /** @deprecated */
  backgroundOffsetX?: number;
  /** @deprecated */
  backgroundOffsetY?: number;
  /** @deprecated */
  backgroundScale?: number;
  /** The room's outline when it is not the plain rectangle of `dimensions` (an L, U or T); read
   *  through `resolveRoomFootprint`. The editor's alone: Rust samples the room by `dimensions`. A
   *  writer deletes the key for the plain rectangle, and changes it and `dimensions` in one apply. */
  footprint?: RoomCorner[];
  /** What the room is finished in — its floor and walls — for the 3D view alone; absent ⇒ oak and
   *  warm white. Read through `resolveRoomSurfaces`; a writer spreads the stored value, so a newer
   *  build's choice survives an edit of the other. */
  surfaces?: RoomSurfaces;
  /** The room's own build — columns, beams, windows, doors, niches and the ceiling's own lights — for
   *  the drawn room alone, and the lamps of other brands ({@link LampStructure}), which Rust reads.
   *  Read through `resolveRoomStructures`, which skips a kind or an entry this build cannot draw and
   *  never writes back; an edit goes by id on the stored array, so those survive it. A
   *  resize moves every entry's `x`/`y` and `x1`…`y2` by name, an unknown kind's too: a kind keeps
   *  its plan points under those names and gives them no other meaning. */
  structures?: RoomStructure[];
  /** Laid out from a template, by its id; `edited` once the user changed anything but the room's size
   *  and finish. It names an unnamed room and says whether the next template may take its place. Absent
   *  ⇒ made by hand, or before this was kept: worked on. The editor's alone, read through
   *  `resolveLaidOut`; Rust carries it untouched. */
  laidOut?: RoomLaidOut;
}

export interface RoomLaidOut {
  template: string;
  edited?: true;
}

/** The stored mark, or none for one this build cannot read. */
export function resolveLaidOut(config: { laidOut?: unknown }): RoomLaidOut | undefined {
  const stored = config.laidOut;
  if (typeof stored !== "object" || stored === null) return undefined;
  const { template, edited } = stored as { template?: unknown; edited?: unknown };
  if (typeof template !== "string" || template.length === 0) return undefined;
  return edited ? { template, edited: true } : { template };
}

/** The floor's finish, as one choice: a wood or parquet, carpet, a tile or concrete. The keys' order
 *  is Room settings' order, light to dark with the woods first; nothing stores an index. */
export const FLOOR_FINISHES = {
  OAK: "oak",
  WALNUT: "walnut",
  ASH: "ash",
  HERRINGBONE: "herringbone",
  CARPET: "carpet",
  TILE_LIGHT: "tileLight",
  TILE_DARK: "tileDark",
  CHECKER: "checker",
  TERRACOTTA: "terracotta",
  CONCRETE: "concrete",
} as const;
export type FloorFinish = (typeof FLOOR_FINISHES)[keyof typeof FLOOR_FINISHES];

/** The walls' paint, from a named palette the lights read against. The keys' order is Room
 *  settings' order, light to dark. */
export const WALL_COLORS = {
  WARM_WHITE: "warmWhite",
  COOL_WHITE: "coolWhite",
  GREIGE: "greige",
  BLUSH: "blush",
  SAGE: "sage",
  CLAY: "clay",
  OCHRE: "ochre",
  FOREST: "forest",
  NAVY: "navy",
  CHARCOAL: "charcoal",
} as const;
export type WallColor = (typeof WALL_COLORS)[keyof typeof WALL_COLORS];

export interface RoomSurfaces {
  /** Absent, or a finish this build does not know (kept as stored) ⇒ oak. */
  floor?: FloorFinish;
  /** Absent, or a colour this build does not know (kept as stored) ⇒ warm white. */
  walls?: WallColor;
  /** The walls that have a colour of their own, by their place in the room's outline (`outlineCorners`). Read through
   *  `resolveWallColors`; a build that does not know it paints them all as `walls`. */
  wallsOwn?: Record<string, WallColor>;
}

const FLOOR_FINISH_VALUES = new Set<string>(Object.values(FLOOR_FINISHES));
const WALL_COLOR_VALUES = new Set<string>(Object.values(WALL_COLORS));

/** The room's surfaces as this build draws them: every field filled, anything unknown read as the
 *  default. Read-only — it never writes back what it does not know. */
export function resolveRoomSurfaces(config: Pick<RoomMapConfig, "surfaces">): Required<Pick<RoomSurfaces, "floor" | "walls">> {
  const stored: { floor?: unknown; walls?: unknown } = config.surfaces ?? {};
  return {
    floor: typeof stored.floor === "string" && FLOOR_FINISH_VALUES.has(stored.floor) ? (stored.floor as FloorFinish) : FLOOR_FINISHES.OAK,
    walls: typeof stored.walls === "string" && WALL_COLOR_VALUES.has(stored.walls) ? (stored.walls as WallColor) : WALL_COLORS.WARM_WHITE,
  };
}

/** Each wall's colour by its edge, its own or the room's. */
export function resolveWallColors(config: Pick<RoomMapConfig, "surfaces">): (edge: number) => WallColor {
  const { walls } = resolveRoomSurfaces(config);
  const own: unknown = config.surfaces?.wallsOwn;
  if (typeof own !== "object" || own === null) return () => walls;
  return (edge) => {
    const stored = (own as Record<string, unknown>)[edge];
    return typeof stored === "string" && WALL_COLOR_VALUES.has(stored) ? (stored as WallColor) : walls;
  };
}

// ---------------------------------------------------------------------------
// Room structures
// ---------------------------------------------------------------------------

export const STRUCTURE_KINDS = {
  COLUMN: "column",
  BEAM: "beam",
  WINDOW: "window",
  DOOR: "door",
  NICHE: "niche",
  LIGHT: "light",
  PICTURE: "picture",
} as const;

export interface StructureBase {
  id: string;
  label?: string;
  locked?: boolean;
}

/** Standing on the floor up to the ceiling; `x`/`y` its centre, `width` × `depth` its footprint. */
export interface ColumnStructure extends StructureBase {
  kind: typeof STRUCTURE_KINDS.COLUMN;
  x: number;
  y: number;
  width: number;
  depth: number;
  /** Degrees clockwise on the plan, as a piece of furniture turns. */
  rotation?: number;
  /** Absent ⇒ square. */
  shape?: "square" | "round";
}

/** Under the ceiling from one end to the other, `dropMeters` deep. */
export interface BeamStructure extends StructureBase {
  kind: typeof STRUCTURE_KINDS.BEAM;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  dropMeters: number;
}

/** Set in a wall: `x`/`y` its middle, read onto the nearest wall, and `width` along it. */
interface WallItemBase extends StructureBase {
  x: number;
  y: number;
  width: number;
}

export const CURTAIN_STYLES = {
  /** Gathered at both sides of the glass. */
  OPEN: "open",
  CLOSED: "closed",
} as const;
export type CurtainStyle = (typeof CURTAIN_STYLES)[keyof typeof CURTAIN_STYLES];

/** What curtains come in. */
export const CURTAIN_TONES: readonly FurnitureTone[] = FABRIC_TONES;

export interface WindowStructure extends WallItemBase {
  kind: typeof STRUCTURE_KINDS.WINDOW;
  sillMeters: number;
  heightMeters: number;
  /** Absent, or a style this build does not know (kept as stored) ⇒ none. */
  curtains?: CurtainStyle;
  /** Absent, or a tone curtains do not come in ⇒ cream. */
  curtainTone?: FurnitureTone;
}

/** What a door comes in. */
export const DOOR_TONES: readonly FurnitureTone[] = TABLE_TONES;

export interface DoorStructure extends WallItemBase {
  kind: typeof STRUCTURE_KINDS.DOOR;
  heightMeters: number;
  /** As seen from inside the room. */
  hinge: "left" | "right";
  swing: "in" | "out";
  /** Absent, or a tone doors do not come in ⇒ dark oak. */
  tone?: FurnitureTone;
}

export interface NicheStructure extends WallItemBase {
  kind: typeof STRUCTURE_KINDS.NICHE;
  bottomMeters: number;
  heightMeters: number;
  /** Into the wall, behind its face. */
  depth: number;
}

/** What a picture's frames come in. */
export const PICTURE_TONES: readonly FurnitureTone[] = WOOD_TONES;

/** Three framed pictures hung as one, `width` × `heightMeters` over all. A build that does not know the
 *  kind draws nothing and keeps it stored. */
export interface PictureStructure extends WallItemBase {
  kind: typeof STRUCTURE_KINDS.PICTURE;
  /** Their lowest edge over the floor. */
  bottomMeters: number;
  heightMeters: number;
  /** Absent, or a tone frames do not come in ⇒ walnut. */
  tone?: FurnitureTone;
}

/** The fixtures a light of the house can be: its own set, so a fixture added for Hue lights
 *  does not widen it unseen. */
export const DECOR_LIGHT_FIXTURES = {
  PENDANT: HUE_FIXTURES.PENDANT,
  CEILING: HUE_FIXTURES.CEILING,
  SPOT: HUE_FIXTURES.SPOT,
  BULB: HUE_FIXTURES.BULB,
  FLOOR_LAMP: HUE_FIXTURES.FLOOR_LAMP,
} as const satisfies Record<string, HueFixture>;
export type DecorLightFixture = (typeof DECOR_LIGHT_FIXTURES)[keyof typeof DECOR_LIGHT_FIXTURES];

/** A light the house has and LumaSync does not drive: drawn lit in the 3D room, never streamed. */
export interface LightStructure extends StructureBase {
  kind: typeof STRUCTURE_KINDS.LIGHT;
  x: number;
  y: number;
  fixture: DecorLightFixture;
  /** Below the ceiling; absent ⇒ where the fixture hangs. */
  dropMeters?: number;
  /** Absent ⇒ 2700; read within `SOLID_KELVIN_RANGE`. */
  kelvin?: number;
}

export const DECOR_LIGHT_KELVIN = 2700;

/** A light of another brand that is one lamp or panels, where the user put it: the room shows and moves it as a Hue lamp,
 *  and the picture's part it takes goes by this place (`light_places.rs`). Read through `brandLamps.ts` alone, so it is no
 *  `RoomStructure`; it lies among them because a resize moves every entry's `x` and `y`, and an older build keeps what it
 *  does not know. The first one that names a light is that light's place. */
export const STRUCTURE_LAMP = "lamp" as const;

export interface LampStructure extends StructureBase {
  kind: typeof STRUCTURE_LAMP;
  /** Absent, or a light that is gone ⇒ a place that waits for one. */
  lightId?: LightId;
  /** Its middle on the plan, and over the floor, in metres. */
  x: number;
  y: number;
  mountHeightMeters: number;
  /** These as on {@link HueChannelPlacement}. */
  facing?: number;
  lying?: boolean;
  fixture?: HueFixture;
  lookAt?: HueLookAt | null;
  /** What its place was last found for: something hung or stood as a lamp, or a device lying where one does. Absent ⇒
   *  by `fixture`. Once its light is the other, it moves, unless it is locked. A word of a later build moves nothing. */
  laidAs?: "lamp" | "device";
  /** How its light was laid out as a strip before it was a device, to be put back once it is none. */
  strip?: UsbStripPlacement;
  /** That strip was the one behind the screen. */
  isStripBacklight?: boolean;
}

export type RoomStructure = ColumnStructure | BeamStructure | WindowStructure | DoorStructure | NicheStructure | LightStructure | PictureStructure;
export type WallStructure = WindowStructure | DoorStructure | NicheStructure | PictureStructure;

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

/** Fallback room dimensions used before the user customises them. Rust samples Hue by the same ones
 * (`DEFAULT_ROOM_*_METERS` in `models/room_map.rs`); `verify:shell-contracts` compares them. */
export const DEFAULT_ROOM_DIMENSIONS: RoomDimensions = {
  widthMeters: 5,
  depthMeters: 4,
  heightMeters: 2.5,
};

/** Empty room map config used to seed a fresh install. */
export const DEFAULT_ROOM_MAP: RoomMapConfig = {
  dimensions: DEFAULT_ROOM_DIMENSIONS,
  hueChannels: [],
  usbStrips: [],
  furniture: [],
  zones: [],
  imageLayers: [],
};
