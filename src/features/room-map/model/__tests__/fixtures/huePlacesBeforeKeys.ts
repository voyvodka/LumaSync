// How the last build before `lightKey` read a Hue area, saved the room and changed rooms: its functions as they
// were at 2d910a01, so a test can say what it does to a file that has keys and lights set aside. Not to be
// brought up to date.
import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import type { HueChannelPlacement, HueZone, RoomMapConfig, UsbStripPlacement } from "@/shared/contracts/roomMap";
import { HUE_CHANNEL_HEIGHT_ORIGIN } from "@/shared/contracts/roomMap";

import { detachHueChannel, isOutsideRoom, resolveHueChannelWorld, resolveHueChannelWorldZ } from "../../hueChannelPosition";

// shared/contracts/roomMap.ts
export function findHueChannel(
  channels: readonly HueChannelPlacement[],
  channelIndex: number,
): HueChannelPlacement | undefined {
  return channels.find((c) => c.channelIndex === channelIndex);
}

function areaKey(channel: HueChannelPlacement): string {
  return channel.entertainmentAreaId ?? "";
}

export function hueChannelsForArea(
  channels: readonly HueChannelPlacement[],
  entertainmentAreaId: string,
): HueChannelPlacement[] {
  return channels.filter((c) => !c.entertainmentAreaId || c.entertainmentAreaId === entertainmentAreaId);
}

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

// model/hueChannelSeeding.ts
export function resolveChannelPlacement(
  ch: HueAreaChannelInfo,
  placements: readonly HueChannelPlacement[],
  zones: readonly HueZone[],
): HueChannelPlacement {
  const saved = findHueChannel(placements, ch.index);
  // Stamped on both branches: this is the only place a placement meets the live
  // channel it belongs to, so it is the only place the bridge's own id can be
  // learned. Without it the write-back has nothing to address and refuses.
  if (!saved) {
    return {
      channelIndex: ch.index,
      channelId: ch.channelId,
      x: ch.positionX,
      y: ch.positionY,
      ...(ch.positionZ !== null
        ? { z: ch.positionZ, zOrigin: HUE_CHANNEL_HEIGHT_ORIGIN.BRIDGE }
        : { z: 0, zOrigin: null }),
    };
  }
  // Editors work in world coordinates, so a bound channel's absolute pair is
  // refreshed from its zone before it is shown.
  return {
    ...saved,
    channelId: ch.channelId,
    ...(isOutsideRoom(saved, zones) ? { x: ch.positionX, y: ch.positionY } : resolveHueChannelWorld(saved, zones)),
    z: resolveHueChannelWorldZ(saved, zones),
    ...legacyHeight(saved, ch),
  };
}

function legacyHeight(
  saved: HueChannelPlacement,
  ch: HueAreaChannelInfo,
): Pick<HueChannelPlacement, "z" | "zOrigin"> | null {
  if (saved.zOrigin || saved.zoneId) return null;
  if (saved.z !== 0) return { z: saved.z, zOrigin: HUE_CHANNEL_HEIGHT_ORIGIN.USER };
  if (ch.positionZ === null) return null;
  return { z: ch.positionZ, zOrigin: HUE_CHANNEL_HEIGHT_ORIGIN.BRIDGE };
}

export function seedChannelPlacements(
  channels: readonly HueAreaChannelInfo[],
  placements: readonly HueChannelPlacement[],
  zones: readonly HueZone[],
): { resolved: HueChannelPlacement[]; needsWrite: boolean } {
  const resolved = channels.map((ch) => resolveChannelPlacement(ch, placements, zones));
  const needsWrite = resolved.some((p) => {
    const stored = findHueChannel(placements, p.channelIndex);
    return (
      !stored ||
      stored.channelId !== p.channelId ||
      isOutsideRoom(stored, zones) ||
      (stored.zOrigin ?? null) !== (p.zOrigin ?? null)
    );
  });
  return { resolved, needsWrite };
}

// model/roomMapMerge.ts
const hueChannelKey = (channel: HueChannelPlacement) =>
  `${channel.entertainmentAreaId ?? ""}:${channel.channelIndex}`;
const usbStripKey = (strip: UsbStripPlacement) => strip.stripId;

function changedFields<T extends object>(from: T, to: T): Partial<T> {
  const changed: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(from), ...Object.keys(to)]) as Set<keyof T & string>) {
    if (from[key] !== to[key]) changed[key] = to[key];
  }
  return changed as Partial<T>;
}

function mergeRecords<T extends object>(
  stored: readonly T[],
  base: readonly T[],
  next: readonly T[],
  keyOf: (record: T) => string,
): T[] {
  const baseByKey = new Map(base.map((record) => [keyOf(record), record]));
  const nextKeys = new Set(next.map(keyOf));
  const deleted = new Set([...baseByKey.keys()].filter((key) => !nextKeys.has(key)));
  const changed = new Map(
    next
      .filter((record) => baseByKey.get(keyOf(record)) !== record)
      .map((record) => [keyOf(record), record]),
  );
  const merged = stored
    .filter((record) => !deleted.has(keyOf(record)))
    .map((record) => {
      const key = keyOf(record);
      const edit = changed.get(key);
      const before = baseByKey.get(key);
      if (edit === undefined) return record;
      return before === undefined ? edit : { ...record, ...changedFields(before, edit) };
    });
  const present = new Set(merged.map(keyOf));
  return [...merged, ...[...changed.values()].filter((record) => !present.has(keyOf(record)))];
}

export function mergeEditorSave(
  stored: RoomMapConfig,
  base: RoomMapConfig | null,
  next: RoomMapConfig,
): RoomMapConfig {
  if (base === null) return next;
  const merged: Record<string, unknown> = { ...stored };
  const keys = new Set([...Object.keys(base), ...Object.keys(next)]) as Set<keyof RoomMapConfig>;
  for (const key of keys) {
    if (base[key] === next[key]) continue;
    if (key === "usbStrips") {
      merged.usbStrips = mergeRecords(stored.usbStrips ?? [], base.usbStrips ?? [], next.usbStrips ?? [], usbStripKey);
    } else if (key === "hueChannels") {
      merged.hueChannels = mergeRecords(
        stored.hueChannels ?? [],
        base.hueChannels ?? [],
        next.hueChannels ?? [],
        hueChannelKey,
      );
    } else {
      merged[key] = next[key];
    }
  }
  return merged as unknown as RoomMapConfig;
}

// model/roomLayouts.ts
function matchHueChannel(channel: HueChannelPlacement, candidates: readonly HueChannelPlacement[]): HueChannelPlacement | undefined {
  const area = channel.entertainmentAreaId ?? "";
  const pick = (pool: readonly HueChannelPlacement[]) =>
    (channel.channelId != null ? pool.find((other) => other.channelId === channel.channelId) : undefined) ??
    pool.find((other) => other.channelIndex === channel.channelIndex && (other.channelId == null || channel.channelId == null));
  return (
    pick(candidates.filter((other) => (other.entertainmentAreaId ?? "") === area)) ??
    pick(candidates.filter((other) => !other.entertainmentAreaId || area === ""))
  );
}

function placedAs(channel: HueChannelPlacement, placed: HueChannelPlacement): HueChannelPlacement {
  const next: HueChannelPlacement = {
    ...channel,
    x: placed.x,
    y: placed.y,
    z: placed.z,
    ...(channel.entertainmentAreaId ? {} : { entertainmentAreaId: placed.entertainmentAreaId }),
    ...(channel.channelId != null ? {} : { channelId: placed.channelId }),
  };
  for (const key of ["zOrigin", "label", "locked", "zoneId", "zoneRelativePosition", "facing", "fixture"] as const) {
    if (placed[key] === undefined) delete next[key];
    else (next as unknown as Record<string, unknown>)[key] = placed[key];
  }
  return next;
}

export function reconcileLights(current: RoomMapConfig, target: RoomMapConfig): Pick<RoomMapConfig, "hueChannels" | "zones"> {
  const unmatched = new Set(target.hueChannels ?? []);
  const indexInCurrent = new Map<string, number>();
  const keyOf = (area: string | null | undefined, index: number) => `${area ?? ""}:${index}`;
  const lights = (current.hueChannels ?? []).map((channel) => {
    const placed = matchHueChannel(channel, [...unmatched]);
    if (!placed) return detachHueChannel(channel, current.zones ?? []);
    unmatched.delete(placed);
    indexInCurrent.set(keyOf(placed.entertainmentAreaId, placed.channelIndex), channel.channelIndex);
    return placedAs(channel, placed);
  });
  const unread = [...unmatched].filter(
    (light) =>
      !lights.some(
        (now) =>
          now.channelIndex === light.channelIndex &&
          (!now.entertainmentAreaId || !light.entertainmentAreaId || now.entertainmentAreaId === light.entertainmentAreaId),
      ),
  );
  for (const light of unread) indexInCurrent.set(keyOf(light.entertainmentAreaId, light.channelIndex), light.channelIndex);
  const zones = (target.zones ?? []).map((zone) => ({
    ...zone,
    channelIndices: zone.channelIndices.flatMap((index) => {
      const mapped = indexInCurrent.get(keyOf(zone.entertainmentAreaId, index)) ?? indexInCurrent.get(keyOf(null, index));
      return mapped === undefined ? [] : [mapped];
    }),
  }));
  return { hueChannels: [...lights, ...unread], zones };
}
