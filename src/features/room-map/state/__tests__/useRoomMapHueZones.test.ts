import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";
import type { HueChannelPlacement, HueZone, RoomMapConfig } from "@/shared/contracts/roomMap";

import { HUE_AREA_CHANNEL_LIMIT } from "../../model/hueZoneRules";
import type { RoomMapPatch } from "../roomMapReducer";
import { useRoomMapHueZones } from "../useRoomMapHueZones";
import { useRoomMapState, type ApplyOptions } from "../useRoomMapState";

// The real rules and the real reducer; only the file behind them is a double.

const HUE_AREA = "area-1";
const stored = vi.hoisted(() => ({ roomMap: null as unknown }));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: () => Promise.resolve({ roomMap: stored.roomMap }),
    onSaved: () => () => {},
    update: () => Promise.resolve({}),
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const ZONE_A: HueZone = {
  id: "zone-a",
  name: "Sofa",
  entertainmentAreaId: "area-1",
  centerX: 0,
  centerY: 0,
  centerZ: 0,
  // A 1.5 m cube in the 5 × 4 × 2.5 m default room.
  scaleX: 0.3,
  scaleY: 0.375,
  scaleZ: 0.6,
  channelIndices: [],
  borderColor: "#3b82f6",
};

const CHANNEL_0: HueChannelPlacement = { channelIndex: 0, x: 0, y: 0, z: 0 };

const FULL: HueZone = {
  ...ZONE_A,
  id: "zone-full",
  channelIndices: Array.from({ length: HUE_AREA_CHANNEL_LIMIT }, (_, i) => i + 20),
};

async function renderZones(config: Partial<RoomMapConfig> = {}) {
  stored.roomMap = { ...DEFAULT_ROOM_MAP, zones: [ZONE_A], hueChannels: [CHANNEL_0], ...config };
  const applied = vi.fn<(patch: RoomMapPatch, options?: ApplyOptions) => void>();
  const { result } = renderHook(() => {
    const store = useRoomMapState();
    const zones = useRoomMapHueZones({
      config: store.config,
      apply: (patch, options) => {
        applied(patch, options);
        store.apply(patch, options);
      },
      activeHueZoneId: store.activeHueZoneId,
      selectHueZone: store.selectHueZone,
      hueAreaId: HUE_AREA,
    });
    return { store, zones };
  });
  await waitFor(() => expect(result.current.store.loading).toBe(false));
  const zoneNamed = (id: string) => result.current.store.config.zones.find((z) => z.id === id)!;
  return { result, applied, zoneNamed };
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("useRoomMapHueZones — a light let out of its zone", () => {
  // The zone moved since the light joined it: its absolute pair is where the light stood back then.
  const moved = { ...ZONE_A, centerX: 0.5, centerY: -0.5, channelIndices: [0] };
  const bound: HueChannelPlacement = {
    ...CHANNEL_0,
    entertainmentAreaId: "area-1",
    x: -0.9,
    y: 0.9,
    zoneId: "zone-a",
    zoneRelativePosition: { x: 1, y: 0, z: 0 },
  };

  it.each(["the zone is deleted", "it is taken out"])("stays where the zone had it when %s", async (how) => {
    const { result } = await renderZones({ zones: [moved], hueChannels: [bound] });

    await act(async () => {
      if (how === "it is taken out") result.current.zones.handleAssignChannelToZone(0, null);
      else result.current.zones.handleDeleteHueZone("zone-a");
    });

    const light = result.current.store.config.hueChannels[0]!;
    expect(light.zoneId).toBeUndefined();
    expect(light.x).toBeCloseTo(0.8);
    expect(light.y).toBeCloseTo(-0.5);
  });
});

describe("useRoomMapHueZones — a zone centre stepped by key", () => {
  it("is one gesture for the run, and a drag's drop is its own step", async () => {
    const { result, applied } = await renderZones();
    await act(async () => result.current.zones.handleHueZoneCenterChange("zone-a", 0.1, 0, true));
    await act(async () => result.current.zones.handleHueZoneCenterChange("zone-a", 0.2, 0, true));
    await act(async () => result.current.zones.handleHueZoneCenterChange("zone-a", 0.4, 0));
    const [first, second, dropped] = applied.mock.calls.map((call) => call[1]);
    expect(first?.gesture).toBeTruthy();
    expect(second?.gesture).toBe(first?.gesture);
    expect(dropped).toBeUndefined();
  });
});

describe("useRoomMapHueZones — a light joining a zone", () => {
  it("from a card, joins it where it stands, without moving to the centre", async () => {
    const { result, zoneNamed } = await renderZones({ hueChannels: [{ ...CHANNEL_0, x: 0.15, y: -0.1875, z: 0.3 }] });

    await act(async () => result.current.zones.handleAssignChannelToZone(0, "zone-a"));

    expect(result.current.store.config.hueChannels[0]!.zoneRelativePosition).toEqual({ x: 0.5, y: -0.5, z: 0.5 });
    expect(zoneNamed("zone-a").channelIndices).toEqual([0]);
  });

  it("dropped in, joins it where it was put down, and keeps what the drop changed", async () => {
    const { result } = await renderZones();
    const channel = { ...CHANNEL_0, zOrigin: "user" as const };

    await act(async () => result.current.zones.handleAssignChannelToZone(0, "zone-a", { channel, at: { x: 0.5, y: -0.25, z: 0.1 } }));

    expect(result.current.store.config.hueChannels[0]).toMatchObject({
      zoneId: "zone-a",
      zOrigin: "user",
      zoneRelativePosition: { x: 0.5, y: -0.25, z: 0.1 },
    });
  });
});

// Channel 0 of another area is a different light; the index alone matched it.
describe("useRoomMapHueZones — assignment stays inside the viewed area", () => {
  const ownChannel: HueChannelPlacement = { ...CHANNEL_0, entertainmentAreaId: "area-1" };

  it("leaves the same index in another area bound", async () => {
    const otherZone: HueZone = { ...ZONE_A, id: "zone-b", entertainmentAreaId: "area-2", channelIndices: [0] };
    const otherChannel: HueChannelPlacement = {
      ...CHANNEL_0,
      x: 0.9,
      entertainmentAreaId: "area-2",
      zoneId: "zone-b",
      zoneRelativePosition: { x: 0.5, y: 0.5, z: 0 },
    };
    const { result, zoneNamed } = await renderZones({
      zones: [otherZone, ZONE_A],
      hueChannels: [otherChannel, ownChannel],
    });

    await act(async () => result.current.zones.handleAssignChannelToZone(0, "zone-a"));

    const { hueChannels } = result.current.store.config;
    expect(hueChannels[0]).toEqual(otherChannel);
    expect(hueChannels[1]).toMatchObject({ entertainmentAreaId: "area-1", zoneId: "zone-a" });
    expect(zoneNamed("zone-b").channelIndices).toEqual([0]);
    expect(zoneNamed("zone-a").channelIndices).toEqual([0]);
  });

  // It was ignored without a word.
  it("says why the viewed area's light cannot join another area's zone", async () => {
    const otherZone: HueZone = { ...ZONE_A, id: "zone-b", entertainmentAreaId: "area-2" };
    const { result } = await renderZones({ zones: [ZONE_A, otherZone], hueChannels: [ownChannel] });

    await act(async () => result.current.zones.handleAssignChannelToZone(0, "zone-b"));

    expect(result.current.zones.hueZoneRejection).toBe("HUE_ZONE_CHANNEL_NOT_IN_AREA");
    expect(result.current.store.config.hueChannels).toEqual([ownChannel]);
  });
});

describe("useRoomMapHueZones — a refused edit", () => {
  it("leaves the map, the selection and undo untouched", async () => {
    const { result, applied } = await renderZones({ zones: [ZONE_A, FULL] });
    await act(async () => result.current.zones.handleRenameHueZone("zone-a", "Desk"));
    await act(async () => result.current.store.selectHueZone("zone-a"));
    applied.mockClear();
    const before = result.current.store.config;

    await act(async () => result.current.zones.handleAssignChannelToZone(0, "zone-full"));

    expect(result.current.zones.hueZoneRejection).toBe("HUE_ZONE_LIMIT_REACHED");
    expect(applied).not.toHaveBeenCalled();
    expect(result.current.store.config).toBe(before);
    expect(result.current.store.activeHueZoneId).toBe("zone-a");

    // One undo goes back past the rename, not to a state the refusal left.
    await act(async () => result.current.store.undo());
    expect(result.current.store.config.zones[0]!.name).toBe("Sofa");
    expect(result.current.store.canUndo).toBe(false);
  });

  it("is said until dismissed", async () => {
    const { result } = await renderZones();
    await act(async () => result.current.zones.handleDeleteHueZone("gone"));
    expect(result.current.zones.hueZoneRejection).toBe("HUE_ZONE_NOT_FOUND");

    await act(async () => result.current.zones.dismissHueZoneRejection());
    expect(result.current.zones.hueZoneRejection).toBeNull();
  });

  // The map changed under the edit between the press and the write.
  it("is said, and writes nothing, when only the state it lands on refuses it", async () => {
    const { result } = await renderZones();
    await act(async () => {
      result.current.store.apply({ zones: [] });
      result.current.zones.handleRenameHueZone("zone-a", "Desk");
    });
    expect(result.current.store.config.zones).toEqual([]);
    expect(result.current.zones.hueZoneRejection).toBe("HUE_ZONE_NOT_FOUND");
  });
});

describe("useRoomMapHueZones — two edits in one tick", () => {
  // Each wrote the list it had been rendered with, so the second dropped the first.
  it("both land", async () => {
    const { result, zoneNamed } = await renderZones();
    await act(async () => {
      result.current.zones.handleRenameHueZone("zone-a", "Desk");
      result.current.zones.handleAssignChannelToZone(0, "zone-a");
      result.current.zones.handleAddHueZone();
    });
    expect(zoneNamed("zone-a")).toMatchObject({ name: "Desk", channelIndices: [0] });
    expect(result.current.store.config.zones).toHaveLength(2);
  });

  it("lands on an edit made elsewhere in the same tick", async () => {
    const { result, zoneNamed } = await renderZones();
    await act(async () => {
      result.current.store.apply((c) => ({ zones: c.zones.map((z) => ({ ...z, borderColor: "#fff" })) }));
      result.current.zones.handleRenameHueZone("zone-a", "Desk");
    });
    expect(zoneNamed("zone-a")).toMatchObject({ name: "Desk", borderColor: "#fff" });
  });

  it("refuses the second when the first took the last place", async () => {
    const almost = { ...FULL, channelIndices: FULL.channelIndices.slice(1) };
    const { result, zoneNamed } = await renderZones({
      zones: [almost],
      hueChannels: [CHANNEL_0, { ...CHANNEL_0, channelIndex: 1 }],
    });
    await act(async () => {
      result.current.zones.handleAssignChannelToZone(0, "zone-full");
      result.current.zones.handleAssignChannelToZone(1, "zone-full");
    });
    expect(zoneNamed("zone-full").channelIndices).toHaveLength(HUE_AREA_CHANNEL_LIMIT);
    expect(result.current.store.config.hueChannels[1]!.zoneId).toBeUndefined();
    expect(result.current.zones.hueZoneRejection).toBe("HUE_ZONE_LIMIT_REACHED");
  });
});

describe("useRoomMapHueZones — drawn and resized zones", () => {
  const added = (config: RoomMapConfig) => config.zones[config.zones.length - 1]!;

  it("makes a drawn zone a cube where it was drawn, at mid-height, and selects it", async () => {
    const { result } = await renderZones();

    await act(async () => result.current.zones.handleAddHueZone({ centerX: 0.4, centerY: -0.2, edge: 1.5 }));

    const zone = added(result.current.store.config);
    expect(zone).toMatchObject({ centerX: 0.4, centerY: -0.2, centerZ: 0, scaleX: 0.3, scaleY: 0.375, scaleZ: 0.6 });
    expect(result.current.store.config.zones).toHaveLength(2);
    // The plan runs more than once; the id must not.
    expect(result.current.store.activeHueZoneId).toBe(zone.id);
    expect(result.current.zones.activeHueZone).toEqual(zone);
  });

  it("adds half the tallest cube at the room's middle by default, and keeps a drawn one inside the room", async () => {
    const { result } = await renderZones();

    await act(async () => result.current.zones.handleAddHueZone());
    // 1.25 m, half the room's height.
    expect(added(result.current.store.config)).toMatchObject({ centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.25, scaleY: 0.3125, scaleZ: 0.5 });

    await act(async () => result.current.zones.handleAddHueZone({ centerX: 0.9, centerY: 0, edge: 1.5 }));
    expect(added(result.current.store.config).centerX).toBeCloseTo(0.7);
  });

  it("makes a size past the ceiling the largest cube the room holds", async () => {
    const { result, zoneNamed } = await renderZones();
    await act(async () => result.current.zones.handleHueZoneUpdate("zone-a", { scaleX: 2 }));
    expect(zoneNamed("zone-a")).toMatchObject({ scaleX: 0.5, scaleY: 0.625, scaleZ: 1 });
    expect(result.current.zones.hueZoneRejection).toBeNull();
  });

  it("moves a zone up and down, its cube kept under the ceiling", async () => {
    const { result, zoneNamed } = await renderZones();

    await act(async () => result.current.zones.handleHueZoneCenterChange("zone-a", ZONE_A.centerX, ZONE_A.centerY, false, 2));

    const zone = zoneNamed("zone-a");
    expect(zone.centerZ).toBeCloseTo(1 - zone.scaleZ);
  });

  it("resizes from the bottom, its top coming down to it", async () => {
    const { result, zoneNamed } = await renderZones({ zones: [{ ...ZONE_A, scaleX: 0.25, scaleY: 0.3125, scaleZ: 0.5 }] });

    // From 1.25 m to 0.75 m, its bottom kept at -0.5.
    await act(async () => result.current.zones.handleHueZoneResize("zone-a", { centerX: 0, centerY: 0, edge: 0.75 }));
    expect(zoneNamed("zone-a").centerZ).toBeCloseTo(-0.2);
  });

  it("writes each resize as its own undo step", async () => {
    const { result, zoneNamed } = await renderZones();

    await act(async () => result.current.zones.handleHueZoneResize("zone-a", { centerX: 0.1, centerY: 0, edge: 2 }));
    await act(async () => result.current.zones.handleHueZoneResize("zone-a", { centerX: 0.2, centerY: 0, edge: 2.5 }));
    expect(zoneNamed("zone-a")).toMatchObject({ scaleX: 0.5, scaleY: 0.625, scaleZ: 1 });

    await act(async () => result.current.store.undo());
    expect(zoneNamed("zone-a").scaleX).toBe(0.4);
  });
});
