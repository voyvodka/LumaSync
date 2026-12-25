import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { furnitureObjectId, hueChannelObjectId } from "../../model/objectId";
import { useGroupSelection } from "../useGroupSelection";

const piece = (id: string, x: number) => ({ id, type: "chair" as const, x, y: 2, width: 0.6, height: 0.6 });
const light = { channelIndex: 3, x: 0, y: 0, z: 0 };
const map: RoomMapConfig = { ...DEFAULT_ROOM_MAP, furniture: [piece("a", 1), piece("b", 2)], hueChannels: [light] };
const [a, b, lamp] = [furnitureObjectId("a"), furnitureObjectId("b"), hueChannelObjectId(3)];

function open(ids: readonly string[]) {
  type Props = { docConfig: RoomMapConfig; config: RoomMapConfig; docSelectedId: string | null; selectedId: string | null };
  const start: Props = { docConfig: map, config: map, docSelectedId: null, selectedId: null };
  const seen: string[][] = [];
  const hook = renderHook(
    (props: Props) => {
      const group = useGroupSelection({ ...props, visibleHueChannels: map.hueChannels, hueAreaId: null, apply: vi.fn(), select: vi.fn(), handleDelete: vi.fn(), rootRef: { current: null }, pxPerMeter: 100 });
      seen.push([...group.groupSet]);
      return group;
    },
    { initialProps: start },
  );
  let now = start;
  const show = (props: Partial<Props>) => {
    now = { ...now, ...props };
    hook.rerender(now);
  };
  for (const id of ids) {
    act(() => hook.result.current.pick(id, true));
    show({ docSelectedId: id, selectedId: id });
  }
  return { show, seen, group: () => [...hook.result.current.groupSet], grouped: () => hook.result.current.grouped };
}

describe("useGroupSelection — one that is gone", () => {
  it("leaves the group when the bridge drops a light, and is not shown by its id even once", () => {
    const { show, seen, group } = open([lamp, a, b]);
    expect(group()).toEqual([lamp, a, b]);
    seen.length = 0;
    const without = { ...map, hueChannels: [] };
    show({ docConfig: without, config: without });
    expect(group()).toEqual([a, b]);
    expect(seen.flat()).not.toContain(lamp);
  });

  it("is a group no more with one left, nor again when the other comes back", () => {
    const { show, group, grouped } = open([a, b]);
    const without = { ...map, furniture: [map.furniture[1]!] };
    show({ docConfig: without, config: without });
    expect([group(), grouped()]).toEqual([[], false]);
    show({ docConfig: map, config: map });
    expect(grouped()).toBe(false);
  });

  // A preview has none of the room's pieces, and the room comes back as it was.
  it("stays through a template's preview", () => {
    const { show, group } = open([a, b]);
    show({ config: DEFAULT_ROOM_MAP, selectedId: null });
    show({ config: map, selectedId: b });
    expect(group()).toEqual([a, b]);
  });
});
