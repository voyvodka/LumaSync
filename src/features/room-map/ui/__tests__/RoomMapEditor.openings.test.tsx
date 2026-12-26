import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { lightsStore } from "@/features/lights/state/lightsStore";
import type { RoomDropTarget, RoomView3DProps } from "@/features/room-view/ui/RoomView3D";
import { DEFAULT_ROOM_MAP, type DoorStructure, type PictureStructure, type RoomMapConfig, type RoomStructure, type WindowStructure } from "@/shared/contracts/roomMap";
import { lightsNow } from "@/test/lights";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key) }),
}));
const NO_BRIDGE = { hueAreaId: null as string | null, hueBridgeConfigured: false, hueBridgeIp: null };
const hue = vi.hoisted(() => ({ area: {} as { hueAreaId: string | null; hueBridgeConfigured: boolean } }));
vi.mock("../../state/useRoomMapHueArea", () => ({ useRoomMapHueArea: () => hue.area }));
const live = vi.hoisted(() => ({ areaChannels: [], channelsStatus: null, isLoadingChannels: false, liveChannelIds: null, refreshChannels: () => {} }));
vi.mock("../../state/useRoomMapHueChannels", () => ({ useRoomMapHueChannels: () => live }));
const lamps = vi.hoisted(() => ({ families: new Map(), names: new Map() }));
vi.mock("../../state/useHueLampFamilies", () => ({ useHueLampFamilies: () => lamps }));

const store = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    onSaved: () => () => {},
    load: () => Promise.resolve(store.state),
    update: async (fn: (current: Record<string, unknown>) => Record<string, unknown> | null) => {
      store.state = { ...store.state, ...fn(store.state) };
      return store.state;
    },
  },
}));
const room = vi.hoisted(() => ({ props: null as RoomView3DProps | null }));
vi.mock("@/features/room-view/ui/RoomView3DHost", () => ({
  RoomView3DHost: (props: RoomView3DProps) => {
    room.props = props;
    if (props.dropRef) props.dropRef.current = { azimuth: () => 0 } as unknown as RoomDropTarget;
    return <div data-testid="room-view-3d" />;
  },
}));

import { landsBy } from "../../model/flatRoom";
import { wallItemOf, wallSpot } from "../../model/wallItems";
import { __resetEditStage } from "../RoomMapEditor";
import { __preloadFacesForTests, __resetRoomViewFailure, RoomMapSurface } from "../RoomMapSurface";

const WINDOW: WindowStructure = { id: "w", kind: "window", x: 1.5, y: 0, width: 1.2, sillMeters: 0.9, heightMeters: 1.2 };
const DOOR: DoorStructure = { id: "d", kind: "door", x: 1.5, y: 0, width: 0.9, heightMeters: 2, hinge: "left", swing: "in" };
const openings = [WINDOW, DOOR];

const open = async (map: Partial<RoomMapConfig>, face: "edit" | "view" = "edit") => {
  store.state = { roomMap: { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, laidOut: { template: "studio" }, ...map } };
  const view = render(<RoomMapSurface />);
  await act(async () => {});
  if (face === "edit") await act(async () => screen.getByRole("radio", { name: "roomMap:face.edit" }).click());
  return view.container.querySelector(".lm-room-editor") as HTMLElement;
};
const press = (root: HTMLElement, key: string, init: Partial<KeyboardEventInit> = {}) => act(async () => void fireEvent.keyDown(root, { key, ...init }));
const undo = (root: HTMLElement) => press(root, "z", { code: "KeyZ", ctrlKey: true });
const canUndo = () => screen.getByRole("button", { name: "roomMap:toolbar.undo" }).getAttribute("aria-disabled") !== "true";
const placed = () => room.props!.config.structures ?? [];
const select = (id: string) => act(async () => room.props!.onPick?.(id));

beforeAll(async () => {
  __preloadFacesForTests();
  await Promise.all([import("../dock/LibraryPopover"), import("../objects/HouseCards")]);
  await vi.dynamicImportSettled();
});
beforeEach(() => {
  hue.area = NO_BRIDGE;
  lightsStore.ingest(lightsNow());
});
afterEach(() => {
  cleanup();
  __resetEditStage();
  __resetRoomViewFailure();
});

const PICTURE: PictureStructure = { id: "p", kind: "picture", x: 2.5, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 };
const redo = (root: HTMLElement) => press(root, "z", { code: "KeyZ", ctrlKey: true, shiftKey: true });

describe("RoomMapEditor — a door put where a picture hangs", () => {
  const spots = () => placed().map((s) => [(s as DoorStructure).x, (s as DoorStructure).y]);

  it("sends the picture aside in the same step: one undo brings both back, a redo does both again", async () => {
    const root = await open({ structures: [{ ...DOOR, y: 4 }, PICTURE] });
    await select("door-d");
    act(() => void room.props!.onMovePiece!("door-d", -0.2, -2, 180, []));
    expect(spots()).toEqual([[2.3, 0], [3.23, 0]]);
    await waitFor(() => expect(store.state.roomMap).toMatchObject({ structures: [{ x: 2.3 }, { x: 3.23 }] }));
    await undo(root);
    expect(placed()).toEqual([{ ...DOOR, y: 4 }, PICTURE]);
    expect(canUndo()).toBe(false);
    await redo(root);
    expect(spots()).toEqual([[2.3, 0], [3.23, 0]]);
  });

  it("lands where the picture was shown, on the side the carry had chosen", async () => {
    await open({ structures: [{ ...DOOR, y: 4 }, PICTURE] });
    await select("door-d");
    act(() => void room.props!.onMovePiece!("door-d", 0.05, -2, 180, [], undefined, new Map([["p", { x: 3.45, y: 0 }]])));
    expect(spots()).toEqual([[2.55, 0], [3.48, 0]]);
  });

  it("held by an arrow goes over it as one step, and leaves the picture where it hung once it is past", async () => {
    const root = await open({ structures: [{ ...DOOR, x: 1.5 }, PICTURE] });
    await select("door-d");
    for (let i = 0; i < 20; i++) await press(root, "ArrowRight", { repeat: i > 0 });
    expect(spots()).toEqual([[3.5, 0], [2.5, 0]]);
    // Back onto it while the key is still held.
    await press(root, "ArrowLeft", { repeat: true });
    await press(root, "ArrowLeft", { repeat: true });
    expect(spots()).toEqual([[3.3, 0], [2.37, 0]]);
    await undo(root);
    expect(spots()).toEqual([[1.5, 0], [2.5, 0]]);
    expect(canUndo()).toBe(false);
  });

  it("does so for a width typed", async () => {
    const root = await open({ structures: [DOOR, PICTURE] });
    await select("door-d");
    const field = await screen.findByRole("spinbutton", { name: "roomMap:inspector.widthLabel" });
    await act(async () => {
      fireEvent.change(field, { target: { value: "2" } });
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(placed()[0]).toMatchObject({ x: 1.5, width: 2 });
    expect(spots()[1]).toEqual([2.98, 0]);
    await undo(root);
    expect(placed()).toEqual([DOOR, PICTURE]);
  });
});

describe.each([
  ["of another area", { ...NO_BRIDGE, hueAreaId: "a", hueBridgeConfigured: true }],
  ["with no area chosen", { ...NO_BRIDGE, hueBridgeConfigured: true }],
])("RoomMapEditor — a Hue light on the wall that is not shown, %s", (_name, area) => {
  // On the TV wall at 3.25 m, as high as the picture.
  const hidden = { channelIndex: 0, entertainmentAreaId: "b", x: 0.3, y: 1, z: 0, zOrigin: "bridge" as const };
  const spots = () => placed().map((s) => [s.kind, (s as DoorStructure).x, (s as DoorStructure).y, (s as DoorStructure).width]);
  const openBeside = (structures: RoomStructure[], lit: boolean) => {
    hue.area = area;
    return open({ structures, hueChannels: lit ? [hidden] : [] });
  };

  it("is no reason to land a door or its picture elsewhere than they were shown", async () => {
    await openBeside([{ ...DOOR, y: 4 }, PICTURE], true);
    await select("door-d");
    const map = room.props!.config;
    expect(map.hueChannels).toEqual([]);
    const shown = wallSpot(map, wallItemOf(map, "door-d")!, 2.3, 0.05)!;
    expect(shown.aside.get("p")).toEqual({ x: 3.23, y: 0 });
    expect(landsBy(map, "door-d", { dx: 0.8, dy: -3.95 }, [], { x: 1.5, y: 4 }).aside).toEqual(shown.aside);
    act(() => void room.props!.onMovePiece!("door-d", -0.2, -2, 180, [], undefined, shown.aside));
    expect(spots()).toEqual([["door", 2.3, 0, 0.9], ["picture", 3.23, 0, 0.8]]);
    await waitFor(() => expect(store.state.roomMap).toMatchObject({ structures: [{ x: 2.3 }, { x: 3.23 }], hueChannels: [hidden] }));
  });

  it("changes nothing for one stepped, made wider, copied or added either", async () => {
    const steps: [string, (root: HTMLElement) => Promise<void>][] = [
      ["stepped", async (root) => {
        for (let i = 0; i < 8; i++) await press(root, "ArrowRight", { repeat: i > 0 });
      }],
      ["wider", async () => {
        const field = await screen.findByRole("spinbutton", { name: "roomMap:inspector.widthLabel" });
        await act(async () => {
          fireEvent.change(field, { target: { value: "2" } });
          fireEvent.keyDown(field, { key: "Enter" });
        });
      }],
      ["copied", (root) => press(root, "d", { ctrlKey: true })],
      ["added", async () => {
        await act(async () => screen.getByTestId("palette-add").click());
        const card = await screen.findByTestId("palette-picture");
        await act(async () => card.click());
      }],
    ];
    for (const [name, step] of steps) {
      const after = async (lit: boolean) => {
        const root = await openBeside([DOOR, PICTURE], lit);
        await select("door-d");
        await step(root);
        const at = spots();
        cleanup();
        return at;
      };
      const free = await after(false);
      expect(free, name).not.toEqual([DOOR, PICTURE].map((s) => [s.kind, s.x, s.y, s.width]));
      expect(await after(true), name).toEqual(free);
    }
  });
});

describe.each(openings.map((item) => [item.kind, item] as const))("RoomMapEditor — a %s", (kind, item) => {
  const id = `${kind}-${item.id}`;
  const add = async () => {
    await act(async () => screen.getByTestId("palette-add").click());
    const card = await screen.findByTestId(`palette-${kind}`);
    await act(async () => card.click());
  };

  it("comes from the library onto a wall, picked, in one step to undo, and says the room was worked on", async () => {
    const root = await open({ structures: [] });
    await add();
    expect(placed()).toEqual([expect.objectContaining({ kind })]);
    expect(room.props!.selectedId).toBe(`${kind}-${placed()[0]!.id}`);
    expect(await screen.findByTestId("dock-card")).toBeInTheDocument();
    await waitFor(() => expect(store.state.roomMap).toMatchObject({ laidOut: { template: "studio", edited: true } }));
    await undo(root);
    expect(placed()).toEqual([]);
    expect(canUndo()).toBe(false);
  });

  it("says so where no wall has room for one more, copied or new", async () => {
    const wall = (id: string, x: number, y: number, width: number): WindowStructure => ({ ...WINDOW, id, x, y, width });
    const root = await open({ structures: [{ ...item, x: 2.5, width: 5 } as RoomStructure, wall("back", 2.5, 4, 5), wall("left", 0, 2, 4), wall("right", 5, 2, 4)] });
    await add();
    expect(placed()).toHaveLength(4);
    expect(screen.getByTestId("room-notice")).toHaveTextContent("roomMap:notice.noRoomOnWall");
    await select(id);
    await press(root, "d", { ctrlKey: true });
    expect(placed()).toHaveLength(4);
    expect(screen.getByTestId("room-notice")).toHaveTextContent("roomMap:notice.noRoomOnWall");
    expect(canUndo()).toBe(false);
  });

  it("is put down on the wall it was carried to, moved, copied and taken away, each one step to undo", async () => {
    const root = await open({ structures: [item] });
    await select(id);
    expect(screen.getByTestId("carry-hint").dataset.hint).toBe("move");
    // The scene's middle is the room's.
    act(() => void room.props!.onMovePiece!(id, -2.4, 0.2, 90, []));
    expect(placed()[0]).toMatchObject({ x: 0, y: 2.2 });
    await undo(root);
    expect(placed()).toEqual([item]);
    await press(root, "ArrowRight");
    expect(placed()[0]).toMatchObject({ x: 1.6, y: 0 });
    await undo(root);
    await press(root, "d", { ctrlKey: true });
    expect(placed()).toHaveLength(2);
    expect(room.props!.selectedId).toBe(`${kind}-${placed()[1]!.id}`);
    await undo(root);
    await select(id);
    await press(root, "Delete");
    expect(placed()).toEqual([]);
    await undo(root);
    expect(placed()).toEqual([item]);
    expect(canUndo()).toBe(false);
  });

  it("stays where it is while it is locked: by the hand, the arrows and Delete", async () => {
    const locked = { ...item, locked: true };
    const root = await open({ structures: [locked] });
    await select(id);
    expect(room.props!.selectedLocked).toBe(true);
    expect(room.props!.canCarry!(id)).toBe(false);
    expect(room.props!.onMovePiece!(id, -2.4, 0.2, 90, [])).toBe(false);
    await press(root, "ArrowRight");
    await press(root, "Delete");
    expect(placed()).toEqual([locked]);
    expect(canUndo()).toBe(false);
  });

  it("is a press on nothing in View", async () => {
    await open({ structures: [item] }, "view");
    act(() => room.props!.onPick?.(id));
    expect(room.props!.selectedId).toBeNull();
    expect(room.props!.onMovePiece).toBeUndefined();
  });

  it("leaves what a newer build stored beside it alone", async () => {
    const skylight = { id: "s", kind: "skylight", x: 1, y: 1 } as unknown as RoomStructure;
    const root = await open({ structures: [skylight, item] });
    await select(id);
    await press(root, "ArrowRight");
    await press(root, "Delete");
    expect(placed()).toEqual([skylight]);
  });
});
