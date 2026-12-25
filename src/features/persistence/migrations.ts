/**
 * Shell State Migrations
 *
 * Pure, testable upgrade functions that bring a previously persisted
 * `ShellState` snapshot up to the current `SHELL_STATE_SCHEMA_VERSION`. The
 * `loadShellState` path in `windowShellState.ts` runs these on every read,
 * idempotent by design — once a state is at the latest schema version the
 * helper short-circuits and returns the input unchanged.
 *
 * `1 → 2` folds `hueZones` into `zones` and drops stray `ZoneDefinition`
 * records (1.3.0 and 1.4.0 wrote them) — see docs/architecture/{hue,contracts-and-state}.md.
 *
 * `2 → 3` — the corner-anchored window geometry
 * (`windowX` / `windowY` / `windowWidth` / `windowHeight`) is replaced by
 * a mode-invariant center point (`windowCenterX` / `windowCenterY`). The
 * boot path always (re)opens the window at compact dimensions regardless
 * of the persisted `uiMode`, so persisting the top-left corner of a
 * 900×620 outer rect produces a visibly off-center 320×480 window after
 * restore. The 2 → 3 step derives the center from the legacy fields
 * (`centerX = windowX + round(windowWidth / 2)`) and strips the four
 * corner fields.
 */

import type { HueZone, LegacyHueZone, RoomMapConfig } from "@/shared/contracts/roomMap";
import {
  SHELL_STATE_SCHEMA_VERSION,
  type ShellState,
} from "@/shared/contracts/shell";
import { stripsFromLegacy } from "@/features/strips/model/legacyStrips";
import type { LegacyV7StripKeys } from "@/shared/contracts/strips";

import { cubeZonesV12 } from "./cubeZonesV12";
import { dropDamagedRecords } from "./damagedRecords";
import {
  HUE_REGION_PRESET_POSITIONS,
  ROOM_MAP_V6,
  migrateLegacyHueZone,
  moveHueChannelToWorld,
  type HueRegionPreset,
} from "./frozenHueSteps";
import { unplaceResizedLightsV12 } from "./resizedLightsV12";

// ---------------------------------------------------------------------------
// Legacy ShellState shape — used by the v2 → v3 migration step to read the
// retired corner fields off untyped persisted state without resurrecting
// them on the canonical `ShellState` interface.
// ---------------------------------------------------------------------------

/**
 * Legacy fields that lived on `ShellState` at schemaVersion ≤ 2. They are
 * read once by the 2 → 3 migration step to derive the new
 * `windowCenterX/Y` pair, then stripped from the migrated state.
 *
 * Declared inline here (not exported) so `ShellState` itself stays clean —
 * no consumer outside the migration module should ever read these fields.
 */
/** Retired at schemaVersion 7: stored, but read by nothing. Launch at login is
 *  the OS autostart entry's own state, never this flag. */
type RetiredUnreadKeys = {
  startupEnabled?: boolean;
  notificationsEnabled?: boolean;
  roomMapBackgroundOpacity?: number;
};

/** Retired at schemaVersion 6. Declared here so the fold can read it without
 *  putting it back on `ShellState`. */
type LegacyChannelRegions = {
  hueChannelRegionOverrides?: Record<string, Record<number, string>>;
};

/** Retired at schemaVersion 9 with the old LED preview: its popup's visibility,
 *  the twin's test switch, the last test pattern and the discovery hint. The
 *  rebuilt preview opens with nothing on and saves only where its popup sat. */
type RetiredPreviewKeys = {
  ledPreviewPopupVisible?: boolean;
  ledTwinEnabledTest?: boolean;
  lastLedTestPattern?: unknown;
  ledPreviewHintShown?: boolean;
};

/** Retired at schemaVersion 10: every room-map writer bumped it and nothing read it — the store's
 *  revision is what guards a write. */
type RetiredRoomMapKeys = {
  roomMapVersion?: number;
};

/** Retired at schemaVersion 13: where the preview's popup stood, one centre for all screens, and a
 *  step of the Hue setup nothing read. */
type RetiredPopupKeys = {
  ledPreviewPopupCenterX?: number | null;
  ledPreviewPopupCenterY?: number | null;
  hueOnboardingStep?: unknown;
};

type LegacyWindowGeometry = {
  windowX?: number | null;
  windowY?: number | null;
  windowWidth?: number | null;
  windowHeight?: number | null;
};

// ---------------------------------------------------------------------------
// Top-level dispatcher
// ---------------------------------------------------------------------------

/**
 * Apply every queued schema-version step to a single `ShellState`
 * snapshot. Pure function — does not touch the store, does not produce
 * side effects beyond `console.warn` calls inside the per-step helpers.
 *
 * Behaviour:
 * - `state.schemaVersion === undefined` is treated as `1` (legacy
 *   pre-v1.5 shape, which lacks the field but carries the same on-disk
 *   layout as v1.5 schema 1).
 * - `state.schemaVersion >= SHELL_STATE_SCHEMA_VERSION` returns the input
 *   unchanged (idempotent — safe to call on every load).
 * - Otherwise each step (`1 → 2`, `2 → 3`, …) runs in order; later steps
 *   only run when the running version is still below their target.
 * - `upTo` stops the chain at that version, so a step's test reads its own result.
 * - Damaged records are taken out first, so a step only ever sees whole ones.
 */
export function migrateShellState(state: ShellState, upTo: number = SHELL_STATE_SCHEMA_VERSION): ShellState {
  const currentVersion = state.schemaVersion ?? 1;
  if (currentVersion >= upTo) {
    return state;
  }

  let next = dropDamagedRecords(state);

  // 1 → 2: fold legacy hueZones into zones:HueZone[], drop logical leftovers
  if ((next.schemaVersion ?? 1) < 2 && 2 <= upTo) {
    next = runStep(next, 2, migrateV1ToV2);
  }

  // 2 → 3: replace corner+size geometry with mode-invariant center point
  if ((next.schemaVersion ?? 1) < 3 && 3 <= upTo) {
    next = runStep(next, 3, migrateV2ToV3);
  }

  // 3 → 4: re-fold hueZones the Lights dock stranded after 1 → 2 had run
  if ((next.schemaVersion ?? 1) < 4 && 4 <= upTo) {
    next = runStep(next, 4, migrateV3ToV4);
  }

  // 4 → 5: stamp each Hue channel placement with its entertainment area
  if ((next.schemaVersion ?? 1) < 5 && 5 <= upTo) {
    next = runStep(next, 5, migrateV4ToV5);
  }

  // 5 → 6: fold the retired region overrides into channel positions
  if ((next.schemaVersion ?? 1) < 6 && 6 <= upTo) {
    next = runStep(next, 6, migrateV5ToV6);
  }

  // 6 → 7: drop the keys nothing read
  if ((next.schemaVersion ?? 1) < 7 && 7 <= upTo) {
    next = runStep(next, 7, migrateV6ToV7);
  }

  // 7 → 8: store the local output as strips
  if ((next.schemaVersion ?? 1) < 8 && 8 <= upTo) {
    next = runStep(next, 8, migrateV7ToV8);
  }

  // 8 → 9: drop the old LED preview's keys
  if ((next.schemaVersion ?? 1) < 9 && 9 <= upTo) {
    next = runStep(next, 9, migrateV8ToV9);
  }

  // 9 → 10: drop the room map counter nothing read
  if ((next.schemaVersion ?? 1) < 10 && 10 <= upTo) {
    next = runStep(next, 10, migrateV9ToV10);
  }

  // 10 → 11: zones span floor to ceiling
  if ((next.schemaVersion ?? 1) < 11 && 11 <= upTo) {
    next = runStep(next, 11, migrateV10ToV11);
  }

  // 11 → 12: zones become cubes in metres
  if ((next.schemaVersion ?? 1) < 12 && 12 <= upTo) {
    next = runStep(next, 12, migrateV11ToV12);
  }

  // 12 → 13: drop where the preview's popup stood
  if ((next.schemaVersion ?? 1) < 13 && 13 <= upTo) {
    next = runStep(next, 13, migrateV12ToV13);
  }

  return next;
}

/**
 * A file at the current version that an older build has saved into since: it leaves the version as it
 * is and writes its own shapes behind it, so no step would ever run on them. These are the steps that
 * change nothing in what this version wrote. `10 → 11` is not one of them, since it would reset the
 * height of every zone, and `7 → 8` is not: a strip changed over there stays as it is here.
 */
export function adoptOlderBuildWrites(state: ShellState): ShellState {
  const steps: [to: number, step: (state: ShellState) => ShellState][] = [
    [4, migrateV3ToV4],
    [5, migrateV4ToV5],
    [6, migrateV5ToV6],
    [7, migrateV6ToV7],
    [9, migrateV8ToV9],
    [10, migrateV9ToV10],
    [12, migrateV11ToV12],
    [13, migrateV12ToV13],
  ];
  const next = steps.reduce((at, [to, step]) => runStep(at, to, step), dropDamagedRecords(state));
  // It stores a new pairing in the clear, for the bridge it names. The marker says the keychain has
  // the pair, which would leave the old one in use and the new one in the file for good.
  if (next.hueAppKey && next.hueClientKey) delete next.credentialStorageBackend;
  // It can furnish a room and knows nothing of this mark, so any save there counts as work on it; the
  // template stays, since it names the room.
  if (next.roomMap?.laidOut) next.roomMap = { ...next.roomMap, laidOut: { ...next.roomMap.laidOut, edited: true } };
  console.info("[LumaSync] migration: took over what an older build saved in this file");
  return { ...next, schemaVersion: state.schemaVersion };
}

/** The last resort behind `dropDamagedRecords`: a step that still throws is passed over with its
 *  data as it was, since stopping there would hold back every later step at every launch. */
function runStep(state: ShellState, to: number, step: (state: ShellState) => ShellState): ShellState {
  try {
    return step(state);
  } catch (error) {
    console.error(`[LumaSync] migration: step ${to - 1} → ${to} failed and was skipped; its data is kept as it was`, error);
    return { ...state, schemaVersion: to };
  }
}

// ---------------------------------------------------------------------------
// 12 → 13 — the preview's popup is a bar
// ---------------------------------------------------------------------------

/** Safe to drop: the bar has another shape and stands by the edges of each screen, so the centre of
 *  a popup says nothing about it. An older build reads both keys as absent and opens its popup in
 *  the middle of the screen. */
function migrateV12ToV13(state: ShellState): ShellState {
  const next = { ...state, schemaVersion: 13 } as ShellState & RetiredPopupKeys;
  delete next.ledPreviewPopupCenterX;
  delete next.ledPreviewPopupCenterY;
  delete next.hueOnboardingStep;
  return next;
}

// ---------------------------------------------------------------------------
// 11 → 12 — a zone is a cube in metres
// ---------------------------------------------------------------------------

/** One edge in metres on all three sides, each bound light kept where it resolved or, past what the
 *  ceiling-capped cube holds, out of the zone where it stood (`cubeZonesV12`). The kept rooms carry
 *  zones too, and a room switch copies them back into `roomMap`. Unbound lights an older build's room
 *  resize moved lose that position (`resizedLightsV12`). */
function migrateV11ToV12(state: ShellState): ShellState {
  const next = { ...state, schemaVersion: 12 } as ShellState;
  // Lights first: one the cube leaves out is stored at its zone's position, which is right.
  const upgradeRoom = (room: RoomMapConfig) => cubeZonesV12(unplaceResizedLightsV12(room));
  if (state.roomMap) next.roomMap = upgradeRoom(state.roomMap);
  if (state.roomLayouts) {
    next.roomLayouts = {
      ...state.roomLayouts,
      rooms: state.roomLayouts.rooms.map((room) => (room.config ? { ...room, config: upgradeRoom(room.config) } : room)),
    };
  }
  return next;
}

// ---------------------------------------------------------------------------
// 10 → 11 — a zone spans the room's full height
// ---------------------------------------------------------------------------

/** Zones were made at `centerZ 0, scaleZ 0.5`, which held a bound light to the middle half of the
 *  room's height. Each bound light's relative z is rewritten to the world z it resolved to, then
 *  its zone becomes `(0, 1)`, so no light moves. Channel by channel, through the first zone with
 *  its id, as both resolvers find it. A zone with a non-finite z cannot come off disk; it is left
 *  as it is rather than binding lights that resolved unbound. Its own clamp: a step is frozen. */
function migrateV10ToV11(state: ShellState): ShellState {
  const next = { ...state, schemaVersion: 11 } as ShellState;
  const room = state.roomMap;
  if (!room?.zones?.length) return next;
  const unit = (v: number) => Math.max(-1, Math.min(1, v));
  const finite = (z: HueZone) => Number.isFinite(z.centerZ) && Number.isFinite(z.scaleZ);
  const hueChannels = (room.hueChannels ?? []).map((ch) => {
    const zone = ch.zoneId ? room.zones.find((z) => z.id === ch.zoneId) : undefined;
    const rel = ch.zoneRelativePosition;
    if (!zone || !rel || !Number.isFinite(rel.z) || !finite(zone) || (zone.centerZ === 0 && zone.scaleZ === 1)) return ch;
    return { ...ch, zoneRelativePosition: { ...rel, z: unit(zone.centerZ + zone.scaleZ * rel.z) } };
  });
  const zones = room.zones.map((z) => (finite(z) ? { ...z, centerZ: 0, scaleZ: 1 } : z));
  return { ...next, roomMap: { ...room, zones, hueChannels } };
}

// ---------------------------------------------------------------------------
// 9 → 10 — drop `roomMapVersion`
// ---------------------------------------------------------------------------

/** Safe to drop: no reader in either language. A v9 build reads it as absent and starts again
 *  from 0, which nothing compares against. */
function migrateV9ToV10(state: ShellState): ShellState {
  const next = { ...state, schemaVersion: 10 } as ShellState & RetiredRoomMapKeys;
  delete next.roomMapVersion;
  return next;
}

// ---------------------------------------------------------------------------
// 8 → 9 — drop the old LED preview's keys
// ---------------------------------------------------------------------------

/** Safe to drop: no reader in either language since the preview was rebuilt.
 *  A v8 build reads each as absent and falls back to its own default. */
function migrateV8ToV9(state: ShellState): ShellState {
  const next = { ...state, schemaVersion: 9 } as ShellState & RetiredPreviewKeys;
  delete next.ledPreviewPopupVisible;
  delete next.ledTwinEnabledTest;
  delete next.lastLedTestPattern;
  delete next.ledPreviewHintShown;
  return next;
}

// ---------------------------------------------------------------------------
// 7 → 8 — the local output becomes `ledStrips`
// ---------------------------------------------------------------------------

/** One strip derived from the six single-output keys, by the rule Rust reads an unmigrated file
 *  with. A list already there is kept: Rust writes one before any window migrates when a WLED
 *  device is forgotten, and deriving again from the frozen keys would bring that device back. The
 *  six keys stay on disk, never written again, so a v7 build still boots. */
function migrateV7ToV8(state: ShellState): ShellState {
  return {
    ...state,
    schemaVersion: 8,
    ledStrips: state.ledStrips ?? stripsFromLegacy(state as ShellState & LegacyV7StripKeys),
  };
}

// ---------------------------------------------------------------------------
// 6 → 7 — drop stored keys nothing reads
// ---------------------------------------------------------------------------

/** Safe to drop: no reader in either language, so nothing the user sees
 *  changes. `lightingMode.targets` was a copy of the selection; boot and the
 *  tray read `lastOutputTargets`, which every choice writes on arrival. */
function migrateV6ToV7(state: ShellState): ShellState {
  const next = { ...state, schemaVersion: 7 } as ShellState & RetiredUnreadKeys;
  delete next.startupEnabled;
  delete next.notificationsEnabled;
  delete next.roomMapBackgroundOpacity;
  if (next.lightingMode && "targets" in next.lightingMode) {
    const { targets: _targets, ...mode } = next.lightingMode;
    next.lightingMode = mode;
  }
  return next;
}

// ---------------------------------------------------------------------------
// 5 → 6 — retire `hueChannelRegionOverrides` into channel positions
// ---------------------------------------------------------------------------

/** The override wrote a region string the frame loop never read. Folding it into
 *  the position it always meant keeps a choice the UI showed as active for
 *  releases — so those lights move on the first launch after this. */
function migrateV5ToV6(state: ShellState): ShellState {
  const legacy = (state as ShellState & LegacyChannelRegions).hueChannelRegionOverrides;
  const next = { ...state, schemaVersion: 6 } as ShellState & LegacyChannelRegions;
  delete next.hueChannelRegionOverrides;
  if (!legacy || Object.keys(legacy).length === 0) return next;

  const room = next.roomMap ?? ROOM_MAP_V6;
  const zones = room.zones ?? [];
  const channels = [...(room.hueChannels ?? [])];
  let folded = 0;

  for (const [areaId, perChannel] of Object.entries(legacy)) {
    for (const [rawIndex, region] of Object.entries(perChannel ?? {})) {
      const channelIndex = Number(rawIndex);
      const target = HUE_REGION_PRESET_POSITIONS[region as HueRegionPreset] as
        | { x: number; y: number }
        | undefined;
      if (!Number.isInteger(channelIndex) || !target) continue;
      const at = channels.findIndex(
        (c) => c.channelIndex === channelIndex && (c.entertainmentAreaId ?? null) === areaId,
      );
      if (at === -1) {
        channels.push({
          channelIndex,
          entertainmentAreaId: areaId,
          x: target.x,
          y: target.y,
          z: 0,
        });
      } else {
        // Through the helper, because a zone-bound channel's live field is its
        // zone-relative pair and writing the absolute one would be ignored.
        channels[at] = moveHueChannelToWorld(channels[at]!, zones, target.x, target.y);
      }
      folded += 1;
    }
  }

  if (folded === 0) return next;
  console.warn(`[LumaSync] Migrated ${folded} Hue region override(s) into channel positions.`);
  return { ...next, roomMap: { ...room, hueChannels: channels } };
}

// ---------------------------------------------------------------------------
// 4 → 5 — attribute `roomMap.hueChannels` to an entertainment area
// ---------------------------------------------------------------------------

/** `lastHueAreaId` is a sound backfill: one bridge is paired at a time, and until
 *  now a second area's placements overwrote the first's rather than joining them.
 *  No `lastHueAreaId` ⇒ left unscoped rather than bound to an invented area. */
function migrateV4ToV5(state: ShellState): ShellState {
  const room = state.roomMap;
  if (!room) {
    return { ...state, schemaVersion: 5 };
  }

  const areaId = state.lastHueAreaId;
  const channels = room.hueChannels ?? [];
  if (!areaId || channels.length === 0) {
    return { ...state, schemaVersion: 5 };
  }

  return {
    ...state,
    schemaVersion: 5,
    roomMap: {
      ...room,
      hueChannels: channels.map((channel) =>
        channel.entertainmentAreaId ? channel : { ...channel, entertainmentAreaId: areaId },
      ),
    },
  };
}

// ---------------------------------------------------------------------------
// 1 → 2 — fold legacy `hueZones` into `zones: HueZone[]`, drop logical leftovers
// ---------------------------------------------------------------------------

/**
 * Internal — fold legacy `roomMap.hueZones` (`LegacyHueZone[]`) into
 * `roomMap.zones: HueZone[]` and drop any pre-existing `ZoneDefinition`
 * entries (a brief dev-branch unification shape) with a single
 * aggregate warn.
 *
 * The idempotent re-run guard inspects each entry of the legacy `zones[]`
 * slot: a record that already carries a Hue shape (entertainmentAreaId +
 * finite center/scale) is preserved as-is; a record matching the legacy
 * `ZoneDefinition` shape (no entertainmentAreaId, optional `region`,
 * optional `zoneType: "logical"`) is counted and dropped.
 */
function migrateV1ToV2(state: ShellState): ShellState {
  const room = state.roomMap;

  if (!room) {
    // Fresh user without a persisted room map — only bump the schema.
    return { ...state, schemaVersion: 2 };
  }

  const existingZonesRaw = (room.zones ?? []) as unknown as Array<
    Record<string, unknown>
  >;
  const legacyHueZonesRaw = (room.hueZones ?? []) as LegacyHueZone[];

  const preservedHueZones: HueZone[] = [];
  let droppedLogicalCount = 0;

  for (const candidate of existingZonesRaw) {
    if (isHueShapedRecord(candidate)) {
      // Already-canonical (or already-migrated) Hue zone — strip any
      // `zoneType` field left over from the brief zone unification.
      const { zoneType: _drop, region: _drop2, ...cleaned } = candidate as Record<
        string,
        unknown
      > & { zoneType?: unknown; region?: unknown };
      void _drop;
      void _drop2;
      preservedHueZones.push(cleaned as unknown as HueZone);
      continue;
    }
    // Anything else (legacy `ZoneDefinition`, half-baked dev-branch record)
    // is dropped from the migrated state.
    droppedLogicalCount += 1;
  }

  if (droppedLogicalCount > 0) {
    console.warn(
      `[LumaSync] migration: dropping unsupported logical zones (count: ${droppedLogicalCount})`,
      "— logical zone concept removed in v1.5 W4-F2 (see docs/architecture/hue.md)",
    );
  }

  const convertedHueZones: HueZone[] = [];
  for (const legacy of legacyHueZonesRaw) {
    const converted = migrateLegacyHueZone(legacy);
    if (converted) convertedHueZones.push(converted);
  }

  const mergedZones: HueZone[] = [...preservedHueZones, ...convertedHueZones];

  // Drop the deprecated `hueZones` field on the migrated room map. We
  // structurally rebuild rather than `delete next.roomMap.hueZones` so
  // the migration is observable through deep equality.
  const { hueZones: _drop, ...roomWithoutHueZones } = room;
  void _drop;

  return {
    ...state,
    schemaVersion: 2,
    roomMap: {
      ...roomWithoutHueZones,
      zones: mergedZones,
    },
  };
}

/**
 * Internal — true when a persisted record on `roomMap.zones` carries a
 * Hue zone shape (string `entertainmentAreaId`, finite center/scale).
 * Used by the idempotent re-run guard so a v2-on-disk state survives a
 * second migration call without losing valid Hue zones, and so a brief
 * dev-branch record carrying `zoneType: "hue"` is treated as Hue-shaped
 * after the discriminator is stripped.
 */
function isHueShapedRecord(record: Record<string, unknown>): boolean {
  if (typeof record !== "object" || record === null) return false;

  const ea = record["entertainmentAreaId"];
  if (typeof ea !== "string" || ea.length === 0) return false;

  for (const key of ["centerX", "centerY", "centerZ", "scaleX", "scaleY", "scaleZ"]) {
    const value = record[key];
    if (typeof value !== "number" || !Number.isFinite(value)) return false;
  }

  if (!Array.isArray(record["channelIndices"])) return false;
  if (typeof record["id"] !== "string" || (record["id"] as string).length === 0)
    return false;
  if (typeof record["name"] !== "string" || (record["name"] as string).length === 0)
    return false;

  return true;
}

// ---------------------------------------------------------------------------
// 3 → 4 — re-fold `hueZones` stranded by the Lights dock after 1 → 2 ran
// ---------------------------------------------------------------------------

/** Recovering (not dropping) is safe: no released build rendered `hueZones`, so a
 * stranded zone cannot be one the user deleted. See docs/architecture/hue.md. */
function migrateV3ToV4(state: ShellState): ShellState {
  const room = state.roomMap;

  if (!room) {
    return { ...state, schemaVersion: 4 };
  }

  const strandedRaw = (room.hueZones ?? []) as LegacyHueZone[];
  const existingZones = (room.zones ?? []) as HueZone[];

  const { hueZones: _drop, ...roomWithoutHueZones } = room;
  void _drop;

  if (strandedRaw.length === 0) {
    return {
      ...state,
      schemaVersion: 4,
      roomMap: { ...roomWithoutHueZones, zones: existingZones },
    };
  }

  const seenIds = new Set(existingZones.map((zone) => zone.id));
  const recovered: HueZone[] = [];

  for (const stranded of strandedRaw) {
    const converted = migrateLegacyHueZone(stranded);
    if (!converted) continue;
    if (seenIds.has(converted.id)) continue;
    seenIds.add(converted.id);
    recovered.push(converted);
  }

  if (recovered.length > 0) {
    console.warn(
      `[LumaSync] migration: recovering Hue zones stranded on roomMap.hueZones (count: ${recovered.length})`,
      "— written by the pre-fix Lights dock; see docs/architecture/hue.md",
    );
  }

  return {
    ...state,
    schemaVersion: 4,
    roomMap: {
      ...roomWithoutHueZones,
      zones: [...existingZones, ...recovered],
    },
  };
}

// ---------------------------------------------------------------------------
// 2 → 3 — replace corner+size window geometry with a mode-invariant center
// ---------------------------------------------------------------------------

/**
 * Internal — convert the retired corner-anchored geometry
 * (`windowX` / `windowY` / `windowWidth` / `windowHeight`) into the new
 * mode-invariant center pair (`windowCenterX` / `windowCenterY`) and
 * strip the four legacy fields from the migrated state.
 *
 * Conversion rule (legacy width/height was the inner content size, since
 * `getInnerSize()` produced the persisted dimensions in the corner-era
 * code path):
 *
 *     centerX = windowX + round(windowWidth / 2)
 *     centerY = windowY + round(windowHeight / 2)
 *
 * Bias caveat — this one-shot migration sits ~14px high on macOS and
 * self-corrects on the next move/resize. See docs/architecture/contracts-and-state.md.
 *
 * Defensive cases:
 * - All four legacy fields `null`/absent ⇒ both center fields are `null`
 *   (the user never moved the window away from OS default placement).
 * - Any of the four legacy fields `null` ⇒ both center fields are `null`
 *   (we do not silently substitute defaults; an incomplete corner record
 *   means the on-disk state is untrustworthy for derivation).
 * - Non-finite (`NaN` / `Infinity`) values ⇒ both center fields are
 *   `null` (same reasoning — corrupt input degrades to "no opinion").
 */
function migrateV2ToV3(state: ShellState): ShellState {
  const legacy = state as unknown as ShellState & LegacyWindowGeometry;

  const x = legacy.windowX;
  const y = legacy.windowY;
  const w = legacy.windowWidth;
  const h = legacy.windowHeight;

  const allFinite =
    typeof x === "number" &&
    Number.isFinite(x) &&
    typeof y === "number" &&
    Number.isFinite(y) &&
    typeof w === "number" &&
    Number.isFinite(w) &&
    typeof h === "number" &&
    Number.isFinite(h);

  let centerX: number | null = null;
  let centerY: number | null = null;
  if (allFinite) {
    centerX = x + Math.round(w / 2);
    centerY = y + Math.round(h / 2);
  }

  // Structurally drop the four legacy fields from the migrated state so a
  // round-tripped JSON snapshot does not carry stale geometry.
  const {
    windowX: _drop1,
    windowY: _drop2,
    windowWidth: _drop3,
    windowHeight: _drop4,
    ...rest
  } = legacy;
  void _drop1;
  void _drop2;
  void _drop3;
  void _drop4;

  return {
    ...rest,
    schemaVersion: 3,
    windowCenterX: centerX,
    windowCenterY: centerY,
  };
}
