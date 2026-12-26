// `channelIndex` is the index inside the entertainment area, not the array
// slot; room maps written by v1.4.0 and earlier are gapped. See
// docs/architecture/room-map.md.
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP, resolveRoomFootprint, type RoomMapConfig, stripPoints } from "@/shared/contracts/roomMap";
import { boxInside, runInside } from "../../model/insideWalls";
import { furnitureObjectId, hueChannelObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "../../model/objectId";
import { buildFootprint } from "../../model/roomFootprint";
import { boxAround } from "../../model/roomGroups";
import type { RoomMapPatch } from "../roomMapReducer";
import { useRoomMapObjects } from "../useRoomMapObjects";
import type { ApplyOptions } from "../useRoomMapState";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

/** Array order deliberately disagrees with `channelIndex` on every entry. */
function gappedConfig(): RoomMapConfig {
  return {
    ...DEFAULT_ROOM_MAP,
    hueChannels: [
      { channelIndex: 2, x: 0.2, y: 0.2, z: 0, locked: true },
      { channelIndex: 0, x: -0.5, y: -0.5, z: 0, locked: false },
    ],
  };
}

function renderObjects(
  config: RoomMapConfig,
  selectedId: string | null = null,
  hueAreaId: string | null = null,
) {
  const apply = vi.fn<(patch: RoomMapPatch, options?: ApplyOptions) => void>();
  const select = vi.fn<(objectId: string | null) => void>();
  const onNoWall = vi.fn<() => void>();
  const onNoMonitorPlace = vi.fn<() => void>();
  const onTookOver = vi.fn<() => void>();
  const hook = renderHook(() =>
    useRoomMapObjects({
      config,
      hueAreaId,
      hueBridgeConfigured: hueAreaId !== null,
      apply,
      selectedId,
      select,
      onNoWall,
      onNoMonitorPlace,
      onTookOver,
    }),
  );
  /** The config the `index`th apply produces, updater or plain partial alike. */
  const written = (index: number): RoomMapConfig => {
    const patch = apply.mock.calls[index]?.[0];
    if (patch === undefined) throw new Error(`no apply #${index}`);
    return { ...config, ...(typeof patch === "function" ? patch(config, config) : patch) };
  };
  return { ...hook, apply, select, onNoWall, onNoMonitorPlace, onTookOver, written };
}

function arrowEvent(key: string, repeat = false) {
  return { key, shiftKey: false, repeat, preventDefault: vi.fn() } as unknown as React.KeyboardEvent<HTMLDivElement>;
}

describe("useRoomMapObjects — a new strip", () => {
  // It ran from 1 m to 1 m short of the far wall: nothing at all in a room 2 m wide.
  it.each([
    [5, 1, 4],
    [3, 1, 2],
    [2, 2 / 3, 4 / 3],
    [1, 1 / 3, 2 / 3],
  ])("has a length to see and pick in a room %s m wide", (widthMeters, from, to) => {
    const cfg = { ...DEFAULT_ROOM_MAP, dimensions: { ...DEFAULT_ROOM_MAP.dimensions, widthMeters } };
    const { result, written } = renderObjects(cfg, null);
    act(() => result.current.handleAddUsb());
    const strip = written(0).usbStrips![0]!;
    expect(strip.startX).toBeCloseTo(from, 6);
    expect(strip.endX).toBeCloseTo(to, 6);
  });
});

describe("useRoomMapObjects — a new screen", () => {
  const desk = { id: "d", type: "table" as const, variant: "desk" as const, x: 1.8, y: 0, width: 1.4, height: 0.7 };

  it("is said to be a TV where it would be read as a monitor, and a monitor where as a TV", () => {
    const over = renderObjects({ ...DEFAULT_ROOM_MAP, furniture: [desk] });
    act(() => over.result.current.handleAddTv());
    expect(over.written(0).tvAnchor!.screenKind).toBe("tv");
    const bare = renderObjects(DEFAULT_ROOM_MAP);
    act(() => bare.result.current.handleAddTv());
    expect(bare.written(0).tvAnchor).not.toHaveProperty("screenKind");
    act(() => bare.result.current.handleAddTv({ x: 1, y: 1 }, "monitor"));
    expect(bare.written(1).tvAnchor).toMatchObject({ x: 1, y: 1, width: 0.598, screenKind: "monitor" });
  });

  it("faces out of what it is dropped at, a desk along a side wall or that wall", () => {
    const side = { id: "s", type: "table" as const, variant: "desk" as const, x: 3.85, y: 1.65, width: 1.6, height: 0.7, rotation: 90 };
    const over = renderObjects({ ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, furniture: [side] });
    act(() => over.result.current.handleAddTv({ x: 4.5, y: 1.975 }, "monitor"));
    expect(over.written(0).tvAnchor).toMatchObject({ rotation: 270, width: 0.598 });
    const bare = renderObjects({ ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 } });
    act(() => bare.result.current.handleAddTv({ x: 4.45, y: 1.95 }));
    expect(bare.written(0).tvAnchor).toMatchObject({ rotation: 270 });
  });

  it("comes with its desk in one step, the screen picked", () => {
    const { result, apply, select, written } = renderObjects(DEFAULT_ROOM_MAP);
    const screen = { x: 2.2, y: 0.1, width: 0.6, height: 0.05, screenKind: "monitor" as const };
    const { id: _, ...piece } = desk;
    act(() => result.current.handleAddScreen({ screen, desk: piece }));
    expect(apply).toHaveBeenCalledOnce();
    expect(written(0).tvAnchor).toEqual(screen);
    expect(written(0).furniture).toEqual([{ ...piece, id: expect.any(String) }]);
    expect(select).toHaveBeenLastCalledWith(TV_ANCHOR_OBJECT_ID);
  });
});

describe("useRoomMapObjects — a second monitor", () => {
  const desk = { id: "d", type: "table" as const, variant: "desk" as const, x: 2, y: 0, width: 1.4, height: 0.7 };
  const piece = { type: "other" as const, variant: "monitor" as const, x: 3, y: 0.14, width: 0.598, height: 0.2, rotation: 200 };
  const room: RoomMapConfig = { ...DEFAULT_ROOM_MAP, furniture: [desk], tvAnchor: { x: 2.4, y: 0.115, width: 0.598, height: 0.05 } };

  it("is added and picked in one step, with the desk it brings", () => {
    const { result, apply, select, written } = renderObjects(room);
    const { id: _, ...brought } = desk;
    act(() => result.current.handleAddMonitor({ piece, desk: brought }));
    expect(apply).toHaveBeenCalledOnce();
    expect(apply.mock.calls[0]![0]).not.toHaveProperty("tvAnchor");
    const added = written(0).furniture.slice(1);
    expect(added).toEqual([{ ...brought, id: expect.any(String) }, { ...piece, id: expect.any(String) }]);
    expect(select).toHaveBeenLastCalledWith(furnitureObjectId(added[1]!.id));
  });

  it("is said to have no place, added or copied, and changes nothing", () => {
    const { result, apply, onNoMonitorPlace, onNoWall } = renderObjects({ ...room, furniture: [desk, { ...piece, id: "m" }] });
    act(() => result.current.handleAddMonitor(null));
    act(() => result.current.handleDuplicate(furnitureObjectId("m")));
    expect(onNoMonitorPlace).toHaveBeenCalledTimes(2);
    expect([apply, onNoWall].some((spy) => spy.mock.calls.length > 0)).toBe(false);
  });
});

describe("useRoomMapObjects — the monitor the lights follow", () => {
  const second = { id: "m", type: "other" as const, variant: "monitor" as const, x: 3, y: 0.14, width: 0.5, height: 0.2, rotation: 200 };
  const room: RoomMapConfig = { ...DEFAULT_ROOM_MAP, furniture: [second], tvAnchor: { x: 2.4, y: 0.115, width: 0.6, height: 0.05, screenKind: "monitor" } };

  // Left on the piece, the selection named the other monitor, whose card offered the same button again.
  it("is another one in one step, and the one picked", () => {
    const { result, apply, select, written } = renderObjects(room, furnitureObjectId("m"));
    act(() => void result.current.handleFollowMonitor("m"));
    expect(apply).toHaveBeenCalledOnce();
    expect(written(0)).toMatchObject({ tvAnchor: { width: 0.5 }, furniture: [{ id: "m", width: 0.6 }] });
    expect(select).toHaveBeenLastCalledWith(TV_ANCHOR_OBJECT_ID);
  });

  it("is the one left once the followed one is deleted, and that is said", () => {
    const { result, onTookOver, written } = renderObjects(room, TV_ANCHOR_OBJECT_ID);
    act(() => result.current.handleDelete());
    expect(written(0)).toMatchObject({ tvAnchor: { width: 0.5 }, furniture: [] });
    expect(onTookOver).toHaveBeenCalledOnce();
    const other = renderObjects(room, furnitureObjectId("m"));
    act(() => other.result.current.handleDelete());
    expect(other.written(0).tvAnchor).toEqual(room.tvAnchor);
    expect(other.onTookOver).not.toHaveBeenCalled();
  });
});

describe("useRoomMapObjects — in a room cut out at the TV wall", () => {
  const dims = { widthMeters: 5.6, depthMeters: 4.4, heightMeters: 2.6 };
  // No floor right of 3 m along the TV wall.
  const cut = { ...DEFAULT_ROOM_MAP, dimensions: dims, footprint: buildFootprint({ kind: "L", corner: "topRight", width: 2.6, depth: 1.8 }, dims) };
  const corners = resolveRoomFootprint(cut);

  it("adds a strip and a TV on its floor", () => {
    const { result, written } = renderObjects(cut);
    act(() => result.current.handleAddUsb());
    const strip = written(0).usbStrips[0]!;
    expect(runInside(stripPoints(strip), corners)).toBe(true);
    expect(strip.endX - strip.startX).toBeGreaterThan(0.5);
    act(() => result.current.handleAddTv());
    const tv = written(1).tvAnchor!;
    expect(boxInside(boxAround(tv), corners)).toBe(true);
    expect(tv.y).toBe(0.3);
  });
});

describe("useRoomMapObjects — isLocked resolves Hue channels by identity", () => {
  it("reports the lock state of the channel with the matching channelIndex", () => {
    const { result } = renderObjects(gappedConfig());

    expect(result.current.isLocked(hueChannelObjectId(2))).toBe(true);
    expect(result.current.isLocked(hueChannelObjectId(0))).toBe(false);
  });

  it("reports unlocked for a channelIndex that is not in the config", () => {
    const { result } = renderObjects(gappedConfig());

    expect(result.current.isLocked(hueChannelObjectId(1))).toBe(false);
  });
});

// `deleteById` has always checked `isLocked`; rotate and nudge did not, so a
// locked object was still keyboard-movable and rotatable.
describe("useRoomMapObjects — the lock covers every mutator, not just delete", () => {
  function lockedFurniture(locked: boolean): RoomMapConfig {
    return {
      ...DEFAULT_ROOM_MAP,
      furniture: [
        { id: "f1", type: "sofa", x: 1, y: 1, width: 2, height: 1, rotation: 0, locked },
      ],
    };
  }

  it("refuses to rotate a locked object", () => {
    const cfg = lockedFurniture(true);
    const { result, apply } = renderObjects(cfg, furnitureObjectId("f1"));
    act(() => result.current.handleRotate());
    expect(apply).not.toHaveBeenCalled();
  });

  it("still rotates an unlocked one", () => {
    const cfg = lockedFurniture(false);
    const { result, apply, written } = renderObjects(cfg, furnitureObjectId("f1"));
    act(() => result.current.handleRotate());
    expect(apply).toHaveBeenCalledTimes(1);
    expect(written(0).furniture[0].rotation).toBe(15);
  });

  it("refuses to nudge a locked object", () => {
    const cfg = lockedFurniture(true);
    const { result, apply } = renderObjects(cfg, furnitureObjectId("f1"));
    act(() => result.current.handleArrowNudge(arrowEvent("ArrowRight")));
    expect(apply).not.toHaveBeenCalled();
  });

  it("still nudges an unlocked one", () => {
    const cfg = lockedFurniture(false);
    const { result, apply, written } = renderObjects(cfg, furnitureObjectId("f1"));
    act(() => result.current.handleArrowNudge(arrowEvent("ArrowRight")));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(written(0).furniture[0].x).toBeCloseTo(1.1, 10);
  });

  describe("a desk with something on it", () => {
    const desk = { id: "d", type: "table" as const, variant: "desk" as const, x: 1, y: 0.5, width: 1.4, height: 0.7 };
    const speaker = { id: "sp", type: "other" as const, variant: "speaker" as const, x: 1.1, y: 0.6, width: 0.17, height: 0.2 };
    const onFloor = { ...speaker, id: "fl", x: 2.45 };
    const config: RoomMapConfig = {
      ...DEFAULT_ROOM_MAP,
      dimensions: { widthMeters: 4, depthMeters: 3, heightMeters: 2.5 },
      furniture: [desk, speaker, onFloor],
      tvAnchor: { x: 1.4, y: 0.6, width: 0.6, height: 0.06, screenKind: "monitor" },
    };
    const xs = (map: RoomMapConfig) => [map.tvAnchor?.x, ...map.furniture.map((f) => f.x)];

    // The monitor hung in the air where the desk had been, where a drag took it along.
    it("takes it along with the arrows, as a drag does", () => {
      const { result, written } = renderObjects(config, furnitureObjectId("d"));
      act(() => result.current.handleArrowNudge(arrowEvent("ArrowRight")));
      expect(xs(written(0))).toEqual([1.5, 1.1, 1.2, 2.45]);
    });

    it("takes along what stood on it as the key found it, and nothing it is held over", () => {
      const { result, apply } = renderObjects(config, furnitureObjectId("d"));
      let map = config;
      for (let i = 0; i < 20; i++) {
        act(() => result.current.handleArrowNudge(arrowEvent("ArrowRight", i > 0)));
        const patch = apply.mock.calls[i]![0];
        map = { ...map, ...(typeof patch === "function" ? patch(map, config) : patch) };
      }
      // As one at the wall, 1.6 m on.
      expect(xs(map)).toEqual([3, 2.6, 2.7, 2.45]);
    });

    it("leaves a locked monitor where it is, and the desk under a monitor stepped by itself", () => {
      const locked = renderObjects({ ...config, tvAnchor: { ...config.tvAnchor!, locked: true } }, furnitureObjectId("d"));
      act(() => locked.result.current.handleArrowNudge(arrowEvent("ArrowRight")));
      expect(xs(locked.written(0))).toEqual([1.4, 1.1, 1.2, 2.45]);
      const alone = renderObjects(config, TV_ANCHOR_OBJECT_ID);
      act(() => alone.result.current.handleArrowNudge(arrowEvent("ArrowRight")));
      expect(xs(alone.written(0))).toEqual([1.5, 1, 1.1, 2.45]);
    });
  });

  it("refuses to nudge a locked Hue channel", () => {
    const { result, apply } = renderObjects(gappedConfig(), hueChannelObjectId(2));
    act(() => result.current.handleArrowNudge(arrowEvent("ArrowRight")));
    expect(apply).not.toHaveBeenCalled();
  });
});

// A zone-bound channel renders from `zoneRelativePosition`; nudging used to
// write the absolute pair the canvas ignores, so nothing moved.
describe("useRoomMapObjects — nudging a zone-bound Hue channel", () => {
  const config: RoomMapConfig = {
    ...DEFAULT_ROOM_MAP,
    zones: [
      {
        id: "z1",
        name: "Sofa",
        entertainmentAreaId: "area-1",
        centerX: 0,
        centerY: 0,
        centerZ: 0,
        scaleX: 0.5,
        scaleY: 0.5,
        scaleZ: 0.5,
        channelIndices: [0],
        borderColor: "#3b82f6",
      },
    ],
    hueChannels: [
      { channelIndex: 0, x: 0, y: 0, z: 0, zoneId: "z1", zoneRelativePosition: { x: 0, y: 0, z: 0 } },
    ],
  };

  it("moves the zone-relative coordinate the canvas reads", () => {
    const { result, written } = renderObjects(config, hueChannelObjectId(0));
    act(() => result.current.handleArrowNudge(arrowEvent("ArrowRight")));
    const ch = written(0).hueChannels[0];
    // 0.05 world / 0.5 zone scale = 0.1 relative
    expect(ch?.zoneRelativePosition?.x).toBeCloseTo(0.1, 10);
    expect(ch.x).toBeCloseTo(0.05, 10);
  });

  it("routes handleUpdatePosition through the zone too", () => {
    const { result, written } = renderObjects(config);
    act(() => result.current.handleUpdatePosition(hueChannelObjectId(0), 0.25, 0));
    const ch = written(0).hueChannels[0];
    expect(ch?.zoneRelativePosition?.x).toBeCloseTo(0.5, 10);
  });
});

// `hue-<index>` names no area. Two areas' channel 0 were both hit by a nudge
// and a typed position, and the lock check read whichever came first. See
// docs/architecture/room-map.md.
describe("useRoomMapObjects — Hue channels resolve inside the viewed area", () => {
  const twoAreas: RoomMapConfig = {
    ...DEFAULT_ROOM_MAP,
    hueChannels: [
      { channelIndex: 0, x: -0.5, y: 0, z: 0, entertainmentAreaId: "area-a", locked: true },
      { channelIndex: 0, x: 0.5, y: 0, z: 0, entertainmentAreaId: "area-b", locked: false },
    ],
  };

  it("nudges only the viewed area's channel", () => {
    const { result, written } = renderObjects(twoAreas, hueChannelObjectId(0), "area-b");
    act(() => result.current.handleArrowNudge(arrowEvent("ArrowRight")));
    const [a, b] = written(0).hueChannels;
    expect(a).toEqual(twoAreas.hueChannels[0]);
    expect(b?.x).toBeCloseTo(0.55, 10);
  });

  it("types a position into the viewed area's channel only", () => {
    const { result, written } = renderObjects(twoAreas, null, "area-b");
    act(() => result.current.handleUpdatePosition(hueChannelObjectId(0), 0.1, 0.2));
    const [a, b] = written(0).hueChannels;
    expect(a).toEqual(twoAreas.hueChannels[0]);
    expect(b).toMatchObject({ x: 0.1, y: 0.2 });
  });

  it("reads the lock of the viewed area's channel, not the first match", () => {
    const { result } = renderObjects(twoAreas, null, "area-b");
    expect(result.current.isLocked(hueChannelObjectId(0))).toBe(false);
  });
});

describe("useRoomMapObjects — a held arrow is one gesture per object", () => {
  const cfg: RoomMapConfig = {
    ...DEFAULT_ROOM_MAP,
    furniture: [{ id: "f1", type: "sofa", x: 1, y: 1, width: 2, height: 1 }],
  };

  it("keys the nudge on the selected object and marks auto-repeats as continued", () => {
    const { result, apply } = renderObjects(cfg, furnitureObjectId("f1"));
    act(() => result.current.handleArrowNudge(arrowEvent("ArrowRight")));
    act(() => result.current.handleArrowNudge(arrowEvent("ArrowRight", true)));
    expect(apply.mock.calls[0]?.[1]).toEqual({ gesture: "nudge:furniture-f1", continued: false });
    expect(apply.mock.calls[1]?.[1]).toEqual({ gesture: "nudge:furniture-f1", continued: true });
  });
});

describe("useRoomMapObjects — an added object comes selected", () => {
  it("selects the piece, the TV and the strip it adds, so the inspector opens on it", () => {
    const { result, select, written } = renderObjects(DEFAULT_ROOM_MAP);

    act(() => result.current.handleAddFurniture("sofa"));
    const piece = written(0).furniture[0];
    expect(select).toHaveBeenLastCalledWith(furnitureObjectId(piece!.id));

    act(() => result.current.handleAddTv());
    expect(select).toHaveBeenLastCalledWith(TV_ANCHOR_OBJECT_ID);

    act(() => result.current.handleAddUsb());
    const strip = written(2).usbStrips[0];
    expect(select).toHaveBeenLastCalledWith(usbStripObjectId(strip!.stripId));
  });
});

describe("useRoomMapObjects — a new piece lands where nothing stands", () => {
  const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

  // A new plant used to land on the coffee table, over the lights standing on it.
  it("puts a second piece beside the first instead of on it", () => {
    const { result, written } = renderObjects(DEFAULT_ROOM_MAP);
    act(() => result.current.handleAddFurniture("sofa"));
    const first = written(0).furniture[0]!;
    const { result: again, written: writtenAgain } = renderObjects({ ...DEFAULT_ROOM_MAP, furniture: [first] });
    act(() => again.current.handleAddFurniture("plant"));
    const second = writtenAgain(0).furniture[1]!;
    expect(overlaps(first, second)).toBe(false);
  });

  it("uses the open corner of a corner desk", () => {
    // All of the room but the desk and the corner in its arms is taken.
    const desk = { id: "d", type: "table" as const, variant: "desk" as const, x: 0, y: 0, width: 3, height: 2, deskShape: "cornerLeft" as const };
    const wall = { id: "w", type: "storage" as const, x: 0, y: 2, width: 3, height: 1 };
    const config = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 3, depthMeters: 3, heightMeters: 2.5 }, furniture: [desk, wall] };
    const { result, written } = renderObjects(config);
    act(() => result.current.handleAddFurniture("plant"));
    const plant = written(0).furniture[2]!;
    expect(plant.x).toBeGreaterThanOrEqual(0.6);
    expect(plant.y).toBeGreaterThanOrEqual(0.7);
    expect(plant.y + plant.height).toBeLessThanOrEqual(2);
  });

  it("lets a rug go under furniture, where it belongs", () => {
    const { result, written } = renderObjects(DEFAULT_ROOM_MAP);
    act(() => result.current.handleAddFurniture("sofa"));
    const sofa = written(0).furniture[0]!;
    const { result: again, written: writtenAgain } = renderObjects({ ...DEFAULT_ROOM_MAP, furniture: [sofa] });
    act(() => again.current.handleAddFurniture("rug"));
    expect(overlaps(sofa, writtenAgain(0).furniture[1]!)).toBe(true);
  });
});
