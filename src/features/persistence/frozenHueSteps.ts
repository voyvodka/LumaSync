import type { HueChannelPlacement, HueZone, LegacyHueZone, RoomMapConfig } from "@/shared/contracts/roomMap";

// Frozen for the released steps up to 5 → 6: copies of the helpers they ran when they shipped.
// The live ones may change; a released step must not.

/** The room the `5 → 6` step folds into when a file holds region overrides and no room. */
export const ROOM_MAP_V6: RoomMapConfig = {
  dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 },
  hueChannels: [],
  usbStrips: [],
  furniture: [],
  zones: [],
  imageLayers: [],
};

// The coarse placements the retired Devices region overrides mapped onto: each stored region
// string is folded into the position it always meant.

export type HueRegionPreset = "left" | "right" | "top" | "bottom" | "center";

/** Full-magnitude on purpose: `left` should mean the far left, not the nearest
 *  point Rust would still classify as left. `y` is depth, +1 being the TV wall,
 *  which is why `top`/`bottom` are labelled Near/Far in the UI. */
export const HUE_REGION_PRESET_POSITIONS: Record<
  HueRegionPreset,
  { readonly x: number; readonly y: number }
> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: 1 },
  bottom: { x: 0, y: -1 },
  center: { x: 0, y: 0 },
};

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-1, Math.min(1, value));
}

/** The zone a channel is bound to, or `null` when it uses absolute placement. */
function findBoundZone(
  channel: HueChannelPlacement,
  zones: readonly HueZone[],
): HueZone | null {
  if (!channel.zoneId) return null;
  return zones.find((z) => z.id === channel.zoneId) ?? null;
}

/** Move a channel to a world position, writing whichever field is live. A zero
 *  zone scale falls through to absolute rather than dividing into `Infinity`. */
export function moveHueChannelToWorld(
  channel: HueChannelPlacement,
  zones: readonly HueZone[],
  worldX: number,
  worldY: number,
): HueChannelPlacement {
  const x = clampUnit(worldX);
  const y = clampUnit(worldY);
  const zone = findBoundZone(channel, zones);
  if (!zone || !channel.zoneRelativePosition || zone.scaleX === 0 || zone.scaleY === 0) {
    return { ...channel, x, y };
  }
  return {
    ...channel,
    // Keep the absolute pair in step so a later detach lands where the dot is.
    x,
    y,
    zoneRelativePosition: {
      ...channel.zoneRelativePosition,
      x: clampUnit((x - zone.centerX) / zone.scaleX),
      y: clampUnit((y - zone.centerY) / zone.scaleY),
    },
  };
}

/**
 * Internal helper — guards a legacy persisted record against the most common
 * corruption shapes seen in plaintext on-disk JSON: `null`, non-object,
 * `Array.isArray`, missing fields. Centralised so the migration helper
 * reuses a single gate.
 */
function isPlainLegacyRecord(legacy: unknown): legacy is Record<string, unknown> {
  return (
    typeof legacy === "object" &&
    legacy !== null &&
    !Array.isArray(legacy)
  );
}

/** True when `value` is a finite, non-NaN number. */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Convert a `LegacyHueZone` (the older persisted shape, structurally
 * identical to the canonical `HueZone` but typed separately so the
 * migration is anchored at compile time) into a canonical `HueZone`.
 * Pure function — safe to call in any context.
 *
 * Used by the `1 → 2` and `3 → 4` steps.
 *
 * Returns `null` and emits `console.warn` when the input fails the Hue
 * shape gate (non-object, missing/empty `id` / `name` /
 * `entertainmentAreaId`, non-finite `centerX/Y/Z` or `scaleX/Y/Z`,
 * non-array `channelIndices`). Migration callers MUST filter `null`
 * results so corrupt records are dropped instead of corrupting the
 * `zones[]` array.
 */
export function migrateLegacyHueZone(legacy: LegacyHueZone): HueZone | null {
  if (!isPlainLegacyRecord(legacy)) {
    console.warn(
      "[LumaSync] migration: dropping corrupt LegacyHueZone (not a plain object)",
      legacy,
    );
    return null;
  }

  const id = legacy.id;
  const name = legacy.name;
  const entertainmentAreaId = legacy.entertainmentAreaId;
  const channelIndices = legacy.channelIndices;

  if (typeof id !== "string" || id.length === 0) {
    console.warn(
      "[LumaSync] migration: dropping corrupt LegacyHueZone (missing id)",
      legacy,
    );
    return null;
  }
  if (typeof name !== "string" || name.length === 0) {
    console.warn(
      "[LumaSync] migration: dropping corrupt LegacyHueZone (missing name)",
      legacy,
    );
    return null;
  }
  if (typeof entertainmentAreaId !== "string" || entertainmentAreaId.length === 0) {
    console.warn(
      "[LumaSync] migration: dropping corrupt LegacyHueZone (missing entertainmentAreaId)",
      legacy,
    );
    return null;
  }
  if (
    !isFiniteNumber(legacy.centerX) ||
    !isFiniteNumber(legacy.centerY) ||
    !isFiniteNumber(legacy.centerZ)
  ) {
    console.warn(
      "[LumaSync] migration: dropping corrupt LegacyHueZone (non-finite center coordinates)",
      legacy,
    );
    return null;
  }
  if (
    !isFiniteNumber(legacy.scaleX) ||
    !isFiniteNumber(legacy.scaleY) ||
    !isFiniteNumber(legacy.scaleZ)
  ) {
    console.warn(
      "[LumaSync] migration: dropping corrupt LegacyHueZone (non-finite scale)",
      legacy,
    );
    return null;
  }
  if (!Array.isArray(channelIndices)) {
    console.warn(
      "[LumaSync] migration: dropping corrupt LegacyHueZone (channelIndices not an array)",
      legacy,
    );
    return null;
  }

  return {
    id,
    name,
    entertainmentAreaId,
    centerX: legacy.centerX,
    centerY: legacy.centerY,
    centerZ: legacy.centerZ,
    scaleX: legacy.scaleX,
    scaleY: legacy.scaleY,
    scaleZ: legacy.scaleZ,
    channelIndices,
    borderColor: legacy.borderColor,
  };
}
