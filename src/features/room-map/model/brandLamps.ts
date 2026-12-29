// A light of another brand that is one lamp, or panels: a `LampStructure` on file. The room shows it as it shows a Hue
// lamp, so that whatever is done to one is done to the other; `inLamps` and `withSegments` go through here.
// See docs/architecture/room-map.md, "A light of another brand stands as a Hue lamp does".
import type { LightId } from "@/shared/contracts/lights";
import { HUE_CHANNEL_HEIGHT_ORIGIN, type HueChannelPlacement, type HueFixture, type LampStructure, type RoomDimensions, type RoomMapConfig, STRUCTURE_LAMP, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { hueToMetres, hueToPlanMetres, metresToHue, planMetresToHue } from "./hueChannelPosition";

export interface BrandLamp {
  /** The structure it is on file. */
  structureId: string;
  /** Absent for one whose light was never said. */
  lightId?: LightId;
  /** The strip it carries (`carriedStrip.ts`). */
  strip?: UsbStripPlacement;
}

/** A symbol, so that no write to the file can carry it, while a light spread into its changed self keeps it. */
const OF = Symbol("brand");
type Shown = HueChannelPlacement & { [OF]?: BrandLamp };

/** Whose lamp it is; null for a Hue light. */
export const brandOf = (light: object): BrandLamp | null => (light as Shown)[OF] ?? null;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** An entry with no id or no place is kept on file and never shown. */
const isLamp = (entry: unknown): entry is LampStructure =>
  isRecord(entry) && entry.kind === STRUCTURE_LAMP && typeof entry.id === "string" && entry.id !== "" && finite(entry.x) && finite(entry.y) && finite(entry.mountHeightMeters);

/** The lamps of other brands in the stored room, each id once. */
export function brandLampsOf({ structures }: Pick<RoomMapConfig, "structures">): LampStructure[] {
  const stored: unknown = structures;
  if (!Array.isArray(stored)) return [];
  const seen = new Set<string>();
  return stored.filter(isLamp).filter(({ id }) => !seen.has(id) && seen.add(id));
}

const looking = new WeakMap<LampStructure, LampStructure>();

/** The room with each lamp as what its light is: that is said of the light, and the lamp on file has only what it was
 *  put there as. */
export function withLooks<T extends Pick<RoomMapConfig, "structures">>(config: T, lookOf: (light: LightId) => HueFixture | null): T {
  let isNew = false;
  const stored: readonly unknown[] = Array.isArray(config.structures) ? config.structures : [];
  const structures = stored.map((entry) => {
    if (!isLamp(entry)) return entry;
    const fixture = entry.lightId === undefined ? null : lookOf(entry.lightId);
    if (fixture === null || fixture === entry.fixture) return entry;
    isNew = true;
    const kept = looking.get(entry);
    if (kept?.fixture === fixture) return kept;
    const shown: LampStructure = { ...entry, fixture };
    looking.set(entry, shown);
    return shown;
  });
  return isNew ? { ...config, structures: structures as RoomMapConfig["structures"] } : config;
}

const FIRST_NUMBER = 1_000_000;

/** The number it is shown by, the same whatever else is in the room. No bridge numbers its channels that high. */
function numberOf(structureId: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < structureId.length; i++) hash = Math.imul(hash ^ structureId.charCodeAt(i), 0x01000193) >>> 0;
  return FIRST_NUMBER + (hash % 1_000_000_000);
}

const shownFor = new WeakMap<LampStructure, { dimensions: RoomDimensions; light: HueChannelPlacement }>();

function shownLamp(lamp: LampStructure, dimensions: RoomDimensions): HueChannelPlacement {
  const kept = shownFor.get(lamp);
  if (kept?.dimensions === dimensions) return kept.light;
  const { id, lightId, strip, label, locked, facing, lying, fixture, lookAt } = lamp;
  const { widthMeters, depthMeters, heightMeters } = dimensions;
  const within = (metres: number, side: number) => Math.min(Math.max(metres, 0), side);
  const light: Shown = {
    channelIndex: numberOf(id),
    ...planMetresToHue(within(lamp.x, widthMeters), within(lamp.y, depthMeters), widthMeters, depthMeters),
    z: metresToHue(within(lamp.mountHeightMeters, heightMeters), heightMeters),
    zOrigin: HUE_CHANNEL_HEIGHT_ORIGIN.USER,
    ...(label && { label }),
    ...(locked && { locked }),
    ...(facing != null && { facing }),
    ...(lying && { lying }),
    ...(fixture && { fixture }),
    ...(lookAt && { lookAt }),
    [OF]: { structureId: id, ...(lightId && { lightId }), ...(strip && { strip }) },
  };
  shownFor.set(lamp, { dimensions, light });
  return light;
}

export const shownLampIn = ({ dimensions }: Pick<RoomMapConfig, "dimensions">, lamp: LampStructure): HueChannelPlacement => shownLamp(lamp, dimensions);

export const shownBrandLamps = (config: Pick<RoomMapConfig, "structures" | "dimensions">): HueChannelPlacement[] =>
  brandLampsOf(config).map((lamp) => shownLamp(lamp, config.dimensions));

let lastBuild: RoomMapConfig["structures"] = [];

/** What the room is built with, without its lamps. The very array of before while that is the same, or a lamp that
 *  moves would have the room built anew. */
export function buildOf(structures: RoomMapConfig["structures"]): RoomMapConfig["structures"] {
  if (!Array.isArray(structures) || !structures.some(isLamp)) return structures;
  const build = structures.filter((entry) => !isLamp(entry));
  if (lastBuild?.length !== build.length || !build.every((entry, i) => entry === lastBuild![i])) lastBuild = build;
  return lastBuild;
}

/** A lamp of `lightId` to put into the room, by its place on the plan and its height, in metres. */
export function newBrandLamp(structureId: string, lightId: LightId, at: { x: number; y: number; height: number }, dimensions: RoomDimensions, fixture?: LampStructure["fixture"]): HueChannelPlacement {
  return shownLamp({ id: structureId, kind: STRUCTURE_LAMP, lightId, x: at.x, y: at.y, mountHeightMeters: at.height, ...(fixture && { fixture }) }, dimensions);
}

/** With the strip it carries changed. */
export const carrying = (light: HueChannelPlacement, strip: UsbStripPlacement): HueChannelPlacement => ({ ...light, [OF]: { ...brandOf(light)!, strip } }) as Shown;

/** The same place for another light. */
export const givenTo = (light: HueChannelPlacement, lightId: LightId): HueChannelPlacement => {
  const own = brandOf(light);
  return own ? ({ ...light, [OF]: { ...own, lightId } } as Shown) : light;
};

const STILL = 1e-9;
const mm = (metres: number) => Math.round(metres * 1000) / 1000;
const SAID = ["label", "locked", "facing", "lying", "fixture", "lookAt"] as const;

/** `stored` with what was changed about it since it was shown as `was`, in a room of `dimensions`. */
function written(stored: LampStructure, was: HueChannelPlacement, now: HueChannelPlacement, { widthMeters, depthMeters, heightMeters }: RoomDimensions): LampStructure {
  if (was === now) return stored;
  const next: Record<string, unknown> = { ...stored };
  if (Math.abs(now.x - was.x) > STILL || Math.abs(now.y - was.y) > STILL) {
    const { x, y } = hueToPlanMetres(now, widthMeters, depthMeters);
    Object.assign(next, { x: mm(x), y: mm(y) });
  }
  if (Math.abs(now.z - was.z) > STILL) next.mountHeightMeters = mm(hueToMetres(now.z, heightMeters));
  const lightId = brandOf(now)?.lightId;
  // Shown is what its light is, which may be the user's pick or known since: written here it would outlive both.
  const isSameLight = lightId !== undefined && lightId === stored.lightId;
  for (const field of SAID) {
    if (field === "fixture" && isSameLight) continue;
    if ((was[field] ?? null) === (now[field] ?? null)) continue;
    if (now[field] == null || now[field] === false) delete next[field];
    else next[field] = now[field];
  }
  if (lightId !== undefined && lightId !== stored.lightId) next.lightId = lightId;
  const strip = brandOf(now)?.strip;
  if (strip && strip !== stored.strip) next.strip = strip;
  return next as unknown as LampStructure;
}

const FAR: HueChannelPlacement = { channelIndex: -1, x: Number.POSITIVE_INFINITY, y: Number.POSITIVE_INFINITY, z: Number.POSITIVE_INFINITY };

/** A change to the shown room as one to what is on file: `patch` with its lamps in `structures`, and the lights that are
 *  left. One the patch names no more is gone from the room. */
export function withBrandLamps(config: RoomMapConfig, patch: Partial<RoomMapConfig>): Partial<RoomMapConfig> {
  const stored = brandLampsOf(config);
  const isBrands = (light: HueChannelPlacement) => brandOf(light) !== null || (light.channelIndex >= FIRST_NUMBER && stored.some(({ id }) => numberOf(id) === light.channelIndex));
  const named = patch.hueChannels?.filter(isBrands);
  if (stored.length === 0 && !named?.length) return patch;
  const dimensions = patch.dimensions ?? config.dimensions;
  const all: RoomMapConfig["structures"] = patch.structures ?? config.structures;
  const entries: readonly unknown[] = Array.isArray(all) ? all : [];
  // The room was shown without its lamps, so a list of what it is built with names none.
  const inPatch = new Set(brandLampsOf({ structures: patch.structures }).map(({ id }) => id));
  let list = [...entries, ...(patch.structures ? stored.filter(({ id }) => !inPatch.has(id)) : [])];
  if (named) {
    const nowOf = new Map(named.map((light) => [light.channelIndex, light]));
    list = list.flatMap((entry) => {
      if (!isLamp(entry)) return [entry];
      const before = stored.find(({ id }) => id === entry.id) ?? entry;
      const now = nowOf.get(numberOf(entry.id));
      nowOf.delete(numberOf(entry.id));
      return now ? [written(entry, shownLamp(before, config.dimensions), now, dimensions)] : [];
    });
    for (const light of nowOf.values()) {
      const own = brandOf(light);
      if (own) list.push(written({ id: own.structureId, kind: STRUCTURE_LAMP } as LampStructure, FAR, light, dimensions));
    }
  }
  const before: readonly unknown[] = Array.isArray(config.structures) ? config.structures : [];
  const same = list.length === before.length && list.every((entry, i) => entry === before[i]);
  return {
    ...patch,
    ...(patch.hueChannels && { hueChannels: patch.hueChannels.filter((light) => !isBrands(light)) }),
    ...(same ? (patch.structures ? { structures: config.structures } : {}) : { structures: list as RoomMapConfig["structures"] }),
  };
}
