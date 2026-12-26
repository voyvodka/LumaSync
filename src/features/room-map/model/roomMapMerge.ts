import type { HueChannelPlacement, RoomMapConfig, RoomStructure, UsbStripPlacement } from "@/shared/contracts/roomMap";
import { lightsSetAside } from "@/shared/contracts/roomMap";

import { numberedAs } from "./hueLightNumbers";

const hueChannelKey = (channel: HueChannelPlacement) =>
  `${channel.entertainmentAreaId ?? ""}:${channel.channelIndex}`;
// A light set aside has no number of its own.
const asideKey = (light: HueChannelPlacement) => `${light.entertainmentAreaId ?? ""}:${light.lightKey ?? `#${light.channelIndex}`}`;
// One without an id, of a build to come or damaged, is itself.
const structureKey = (entry: RoomStructure) => (typeof (entry as RoomStructure | null)?.id === "string" ? `#${entry.id}` : JSON.stringify(entry));
const usbStripKey = (strip: UsbStripPlacement) => strip.stripId;

/** The fields of `from` → `to` that differ, removed ones as `undefined`. */
function changedFields<T extends object>(from: T, to: T): Partial<T> {
  const changed: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(from), ...Object.keys(to)]) as Set<keyof T & string>) {
    if (from[key] !== to[key]) changed[key] = to[key];
  }
  return changed as Partial<T>;
}

/** `stored` with the editor's own changes from `base` to `next` applied: a record it added goes in
 *  whole, one it changed takes only the fields it changed (another writer's `portName` or
 *  `ledCount` on the same strip stays), one it deleted goes, everything else stays as stored. */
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

/**
 * The room map the editor's save writes: the stored one with only what the editor changed since
 * its own last save (`base`) applied — the USB roster, LED Setup's count sync and the Devices
 * channel map write `usbStrips` and `hueChannels` too, and a lamp set on the screen writes its look into
 * `structures`, so those merge record by record rather than as whole arrays. Fields compare by reference, which the reducer keeps for anything an edit
 * did not touch. A read may have renumbered the lights on file since `next` was made, so both of the
 * editor's rooms are first put under the file's numbers (`numberedAs`). A field the editor removed is
 * written `undefined`, so it leaves the file. With no `base` (nothing loaded, or the last save failed)
 * `next` is written whole.
 */
export function mergeEditorSave(
  stored: RoomMapConfig,
  base: RoomMapConfig | null,
  next: RoomMapConfig,
): RoomMapConfig {
  if (base === null) return next;
  const [was, is] = [numberedAs(base, stored), numberedAs(next, stored)];
  const merged: Record<string, unknown> = { ...stored };
  const keys = new Set([...Object.keys(base), ...Object.keys(next)]) as Set<keyof RoomMapConfig>;
  for (const key of keys) {
    if (base[key] === next[key]) continue;
    if (key === "usbStrips") {
      merged.usbStrips = mergeRecords(stored.usbStrips ?? [], base.usbStrips ?? [], next.usbStrips ?? [], usbStripKey);
    } else if (key === "hueChannels") {
      merged.hueChannels = mergeRecords(
        stored.hueChannels ?? [],
        was.hueChannels ?? [],
        is.hueChannels ?? [],
        hueChannelKey,
      );
    } else if (key === "structures" && Array.isArray(stored.structures) && Array.isArray(base.structures) && Array.isArray(next.structures)) {
      const at = new Map(next.structures.map((entry, i) => [structureKey(entry), i]));
      const place = (entry: RoomStructure) => at.get(structureKey(entry)) ?? at.size;
      // In the editor's order: an undo puts one back where it stood.
      merged.structures = mergeRecords<RoomStructure>(stored.structures, base.structures, next.structures, structureKey).sort((a, b) => place(a) - place(b));
    } else if (key === "hueLightsAside") {
      const aside = mergeRecords(lightsSetAside(stored), lightsSetAside(was), lightsSetAside(is), asideKey);
      merged.hueLightsAside = aside.length > 0 ? aside : undefined;
    } else {
      merged[key] = is[key];
    }
  }
  return merged as unknown as RoomMapConfig;
}
