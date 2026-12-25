// `channelIndex` is the index inside the entertainment area, not the array
// slot; room maps written by v1.4.0 and earlier are gapped. See
// docs/architecture/room-map.md.
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";
import { furnitureObjectId, hueChannelObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "../../model/objectId";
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
  const hook = renderHook(() =>
    useRoomMapObjects({
      config,
      hueAreaId,
      apply,
      selectedId,
      select,
    }),
  );
  /** The config the `index`th apply produces, updater or plain partial alike. */
  const written = (index: number): RoomMapConfig => {
    const patch = apply.mock.calls[index]?.[0];
    if (patch === undefined) throw new Error(`no apply #${index}`);
    return { ...config, ...(typeof patch === "function" ? patch(config, config) : patch) };
  };
  return { ...hook, apply, select, written };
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

describe("useRoomMapObjects — what a press just added", () => {
  /** Every value `addedId` had, one per render. */
  function renderAdded(config: RoomMapConfig) {
    const seen: (string | null)[] = [];
    const hook = renderHook(() => {
      const objects = useRoomMapObjects({ config, hueAreaId: null, apply: () => {}, selectedId: null, select: () => {} });
      seen.push(objects.addedId);
      return objects;
    });
    return { ...hook, seen };
  }

  it("names it for one commit only, so nothing that draws it later finds it", () => {
    const { result, seen } = renderAdded(gappedConfig());
    act(() => result.current.handleAddFurniture("sofa"));
    expect(seen.filter((id) => id !== null)).toEqual([expect.stringMatching(/^furniture-/)]);
    expect(result.current.addedId).toBeNull();

    act(() => result.current.handleAddTv());
    act(() => result.current.handleAddUsb());
    expect(seen.filter((id) => id !== null).slice(1)).toEqual([TV_ANCHOR_OBJECT_ID, expect.stringMatching(/^usb-/)]);
  });

  it("does not name a dropped card: it was on the floor under the pointer already", () => {
    const { result, seen } = renderAdded(gappedConfig());
    act(() => result.current.handleAddFurniture("sofa", { x: 1, y: 1 }));
    act(() => result.current.handleAddTv({ x: 1, y: 0 }));
    expect(seen.every((id) => id === null)).toBe(true);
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
