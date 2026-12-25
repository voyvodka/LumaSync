import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { lightsStore } from "@/features/lights/state/lightsStore";
import type { RoomDropTarget, RoomView3DProps } from "@/features/room-view/ui/RoomView3D";
import { DEFAULT_ROOM_MAP, type DoorStructure, type RoomMapConfig, type RoomStructure, type WindowStructure } from "@/shared/contracts/roomMap";
import { lightsNow } from "@/test/lights";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key) }),
}));
vi.mock("../../state/useRoomMapHueArea", () => ({ useRoomMapHueArea: () => ({ hueAreaId: null, hueBridgeConfigured: false, hueBridgeIp: null }) }));
vi.mock("../../state/useHueLampFamilies", () => ({ useHueLampFamilies: () => new Map() }));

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
beforeEach(() => void lightsStore.ingest(lightsNow()));
afterEach(() => {
  cleanup();
  __resetEditStage();
  __resetRoomViewFailure();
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
