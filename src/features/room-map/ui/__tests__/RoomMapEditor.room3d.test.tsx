/** Edit's 3D stage on the editor's real state path: the room stands in as the props it is given. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { RoomDropTarget, RoomView3DProps } from "@/features/room-view/ui/RoomView3D";
import { DEFAULT_ROOM_MAP, type HueZone, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { furnitureObjectId, hueChannelObjectId, usbStripObjectId } from "../../model/objectId";
import { __resetEditStage } from "../RoomMapEditor";
import { __preloadFacesForTests, __resetRoomViewFailure, RoomMapSurface } from "../RoomMapSurface";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn<() => Promise<null>>().mockResolvedValue(null) }));
vi.mock("@/features/device/state/localOutputsStore", () => ({
  useLocalOutputs: <S,>(select: (state: { snapshot: null; lastLoss: null }) => S) => select({ snapshot: null, lastLoss: null }),
}));
vi.mock("../../state/useRoomMapHueArea", () => ({
  useRoomMapHueArea: () => ({ hueAreaId: "area", hueBridgeConfigured: true, hueBridgeIp: "192.0.2.1" }),
}));
vi.mock("../../state/useHueLampFamilies", () => ({ useHueLampFamilies: () => new Map() }));
const live = vi.hoisted(() => ({ areaChannels: [], channelsStatus: null, isLoadingChannels: false, liveChannelIds: null, refreshChannels: () => {} }));
vi.mock("../../state/useRoomMapHueChannels", () => ({ useRoomMapHueChannels: () => live }));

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

const room = vi.hoisted(() => ({ props: null as RoomView3DProps | null, azimuth: Math.PI / 4, holdZone: vi.fn<RoomDropTarget["holdZone"]>() }));
vi.mock("@/features/room-view/ui/RoomView3DHost", () => ({
  RoomView3DHost: (props: RoomView3DProps) => {
    room.props = props;
    if (props.dropRef) props.dropRef.current = { azimuth: () => room.azimuth, holdZone: room.holdZone } as unknown as RoomDropTarget;
    return <div data-testid="room-view-3d" />;
  },
}));

const SOFA = { id: "sofa", type: "sofa" as const, x: 2, y: 2, width: 1, height: 1 };
const zone = (id: string, channelIndices: number[] = []): HueZone => ({
  id,
  name: id,
  entertainmentAreaId: "area",
  centerX: 0,
  centerY: 0,
  centerZ: 0,
  scaleX: 0.2,
  scaleY: 0.25,
  scaleZ: 0.4,
  channelIndices,
  borderColor: "amber",
});

const openEdit = async (roomMap: Partial<RoomMapConfig>) => {
  store.state = { roomMap: { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, ...roomMap }, roomMapShowHueZones: true };
  const view = render(<RoomMapSurface />);
  await act(async () => {});
  await act(async () => screen.getByRole("radio", { name: "roomMap:face.edit" }).click());
  return view.container.querySelector(".lm-room-editor") as HTMLElement;
};
const press = (root: HTMLElement, key: string, init: Partial<KeyboardEventInit> = {}) => act(async () => void fireEvent.keyDown(root, { key, ...init }));
const furniture = () => room.props!.config.furniture[0]!;

beforeAll(async () => {
  __preloadFacesForTests();
  await vi.dynamicImportSettled();
});

beforeEach(() => {
  room.azimuth = Math.PI / 4;
});

afterEach(() => {
  __resetEditStage();
  __resetRoomViewFailure();
  vi.restoreAllMocks();
});

describe("RoomMapEditor in 3D — keys", () => {
  // The plan's directions, whatever the camera: with the room turned round, → moved a piece left.
  it.each([
    ["the opening corner", Math.PI / 4, { x: 2.1, y: 2 }],
    ["a quarter turn on", (3 * Math.PI) / 4, { x: 2, y: 1.9 }],
    ["the far side", -(3 * Math.PI) / 4, { x: 1.9, y: 2 }],
    ["the other quarter", -Math.PI / 4, { x: 2, y: 2.1 }],
  ])("nudges a piece to the right as it is seen from %s", async (_, azimuth, at) => {
    const root = await openEdit({ furniture: [SOFA] });
    act(() => room.props!.onPick?.(furnitureObjectId("sofa")));
    room.azimuth = azimuth;
    await press(root, "ArrowRight");
    expect(furniture().x).toBeCloseTo(at.x);
    expect(furniture().y).toBeCloseTo(at.y);
  });

  // The plan's own marker takes the arrows there; in 3D nothing did, and a zone has no X or Y field.
  it("moves the zone being edited, as the camera sees it", async () => {
    const root = await openEdit({ furniture: [SOFA], zones: [zone("a")] });
    act(() => room.props!.onPickZone?.("a"));
    await press(root, "ArrowRight");
    expect(room.props!.config.zones[0]!.centerX).toBeCloseTo(0.05);
    room.azimuth = (3 * Math.PI) / 4;
    await press(root, "ArrowRight", { shiftKey: true });
    expect(room.props!.config.zones[0]!.centerX).toBeCloseTo(0.05);
    // Away from the wall the plan calls "down", which is up in the bridge's cube.
    expect(room.props!.config.zones[0]!.centerY).toBeCloseTo(0.2);
  });

  // The room is built again only once a run of steps rests, so the box stood still until the key was let go.
  it("shows the zone at each step of a held arrow, and nothing for a step that goes nowhere", async () => {
    const root = await openEdit({ furniture: [SOFA], zones: [{ ...zone("a"), centerX: 0.7 }] });
    act(() => room.props!.onPickZone?.("a"));
    room.holdZone.mockClear();
    await press(root, "ArrowRight");
    await press(root, "ArrowRight", { repeat: true });
    // The wall: a cube 0.2 of the room wide can stand no further than 0.8.
    await press(root, "ArrowRight", { repeat: true });
    expect(room.holdZone.mock.calls.map(([id, at]) => [id, at?.centerX.toFixed(2)])).toEqual([["a", "0.75"], ["a", "0.80"]]);
    expect(room.props!.config.zones[0]!.centerX).toBeCloseTo(0.8);
  });

  it("turns the room with nothing selected, where the plan pans", async () => {
    const root = await openEdit({ furniture: [SOFA] });
    await press(root, "ArrowRight");
    expect(room.props!.cameraCommand).toMatchObject({ kind: "right" });
  });
});

describe("RoomMapEditor in 3D — what may not move", () => {
  it("tells the room when the selection is locked", async () => {
    await openEdit({ furniture: [{ ...SOFA, locked: true }, { ...SOFA, id: "bed", x: 0 }] });
    act(() => room.props!.onPick?.(furnitureObjectId("sofa")));
    expect(room.props!.selectedLocked).toBe(true);
    act(() => room.props!.onPick?.(furnitureObjectId("bed")));
    expect(room.props!.selectedLocked).toBe(false);
  });

  // Told it had landed, the room left the lamp where it was let go while the map kept the old place.
  it("puts a light back when the zone it was let go in is full", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const bound = Array.from({ length: 10 }, (_, i) => ({ channelIndex: i, entertainmentAreaId: "area", x: 0, y: 0, z: 0, zoneId: "a", zoneRelativePosition: { x: 0, y: 0, z: 0 } }));
    await openEdit({
      furniture: [SOFA],
      zones: [zone("a", bound.map((ch) => ch.channelIndex))],
      hueChannels: [...bound, { channelIndex: 10, entertainmentAreaId: "area", x: 0.8, y: 0.8, z: 0 }],
    });
    let landed: boolean | undefined;
    act(() => {
      landed = room.props!.onMovePiece?.(hueChannelObjectId(10), 0, 0, 0, []);
    });
    expect(landed).toBe(false);
  });
});

describe("RoomMapEditor in 3D — the right-click menu", () => {
  it("opens on the piece under a right-click and acts on that piece", async () => {
    await openEdit({ furniture: [SOFA] });
    act(() => room.props!.onMenu?.(furnitureObjectId("sofa"), 200, 200));
    await act(async () => screen.getByRole("menuitem", { name: "roomMap:contextMenu.rotate" }).click());
    expect(furniture().rotation).toBe(15);
  });
});

describe("RoomMapEditor in 3D — a strip's corners", () => {
  const bent = { stripId: "s1", startX: 1, startY: 1, corners: [{ x: 2, y: 1 }], endX: 2, endY: 2, ledCount: 60, mountHeightMeters: 0.5 };
  const strip = () => room.props!.config.usbStrips[0]!;
  const open = async (over = {}, map: Partial<RoomMapConfig> = {}) => {
    const root = await openEdit({ usbStrips: [{ ...bent, ...over }], ...map });
    act(() => room.props!.onPick?.(usbStripObjectId("s1")));
    return root;
  };

  it("brings out the squares of the picked strip, and none on a locked one or the one behind the screen", async () => {
    await open();
    expect(room.props!.shaped).toEqual({ stripId: "s1", point: null });
    act(() => room.props!.onPick?.(null));
    expect(room.props!.shaped).toBeNull();
  });

  it.each([
    ["locked", { locked: true }, {}],
    ["behind the screen", {}, { tvAnchor: { x: 1, y: 1, width: 1, height: 0.1, backlightStripId: "s1" } }],
  ])("brings out none on one that is %s", async (_, over, map) => {
    await open(over, map);
    expect(room.props!.selectedId).toBe("usb-s1");
    expect(room.props!.shaped).toBeNull();
  });

  it("takes the next corner from the main button, picked and marked", async () => {
    await open();
    await act(async () => screen.getByRole("button", { name: "roomMap:inspector.usbAddCorner" }).click());
    expect(strip().corners).toHaveLength(2);
    expect(room.props!.shaped?.point).not.toBeNull();
  });

  it("stores a strip let go in another shape as one step, its point picked", async () => {
    const root = await open();
    act(() => {
      room.props!.onChangeStrip?.({ ...strip(), corners: [{ x: 3, y: 1 }], rises: [1, 0] });
      room.props!.onPickPoint?.("s1", 1, 2);
    });
    expect(strip()).toMatchObject({ corners: [{ x: 3, y: 1 }], rises: [1, 0] });
    expect(room.props!.shaped).toEqual({ stripId: "s1", point: 1 });
    expect(screen.getByRole("spinbutton", { name: "roomMap:inspector.usbCornerHeightLabel" })).toHaveValue("1.50");
    await press(root, "z", { code: "KeyZ", ctrlKey: true });
    expect(strip()).toMatchObject(bent);
    expect(strip().rises).toBeUndefined();
  });

  it("lays it round the desk it lies at with one press, taken back by one undo", async () => {
    const flat = { startX: 1, startY: 2, corners: null, endX: 2.6, endY: 2 };
    const root = await open(flat, { furniture: [{ id: "t", type: "table", variant: "desk", x: 1, y: 1, width: 1.6, height: 0.75 }] });
    await act(async () => screen.getByRole("button", { name: "roomMap:inspector.usbAround.desk" }).click());
    expect(strip()).toMatchObject({ startX: 0.99, endX: 2.61, mountHeightMeters: 0.74 });
    expect(strip().corners).toHaveLength(2);
    expect(room.props!.shaped).toEqual({ stripId: "s1", point: null });
    await press(root, "z", { code: "KeyZ", ctrlKey: true });
    expect(strip()).toMatchObject({ ...flat, mountHeightMeters: 0.5 });
  });

  // Without it a point's height was the card's alone: eleven Tabs away, for each point.
  it("raises and lowers the picked point with Page Up and Page Down, a held key one step to undo", async () => {
    const root = await open();
    await press(root, "PageUp");
    expect(strip()).toMatchObject(bent);
    await press(root, "Enter");
    await press(root, "Enter");
    await press(root, "PageUp");
    await press(root, "PageUp", { repeat: true });
    expect(strip()).toMatchObject({ mountHeightMeters: 0.5, rises: [0.2, 0], corners: bent.corners });
    expect(room.props!.shaped?.point).toBe(1);
    await press(root, "z", { code: "KeyZ", ctrlKey: true });
    expect(strip().rises).toBeUndefined();
    await press(root, "PageDown", { shiftKey: true });
    expect(strip().rises).toEqual([-0.5, 0]);
  });

  // Its height followed the middle of its box, and an arrow on one point dropped the whole strip.
  it("leaves a strip with no height of its own where it hangs as an arrow takes one end off the wall", async () => {
    const root = await open({ startX: 1, startY: 0.2, corners: null, endX: 3, endY: 0.2, mountHeightMeters: undefined });
    await press(root, "Enter");
    room.azimuth = 0;
    await press(root, "ArrowDown", { shiftKey: true });
    expect(strip()).toMatchObject({ startX: 1, startY: 1.2, endY: 0.2, mountHeightMeters: 0.08 });
  });

  it("goes along the points with Enter, moves one as the camera sees it, and takes a corner out with Delete", async () => {
    const root = await open();
    await press(root, "Enter");
    await press(root, "Enter");
    expect(room.props!.shaped?.point).toBe(1);
    room.azimuth = (3 * Math.PI) / 4;
    await press(root, "ArrowRight");
    expect(strip().corners).toEqual([{ x: 2, y: 0.9 }]);
    expect([strip().startX, strip().endY]).toEqual([1, 2]);
    await press(root, "Delete");
    expect(strip().corners).toBeNull();
    // An end stays, and Escape goes back to the strip.
    await press(root, "Enter");
    await press(root, "Delete");
    expect(room.props!.config.usbStrips).toHaveLength(1);
    await press(root, "Escape");
    expect(room.props!.shaped).toEqual({ stripId: "s1", point: null });
  });
});

describe("RoomMapEditor in 3D — a strip on a pole", () => {
  const lying = { stripId: "s1", startX: 1, startY: 2, endX: 4, endY: 2, ledCount: 180, ledsPerMeter: 60 };
  const strip = () => room.props!.config.usbStrips[0]!;
  const undo = (root: HTMLElement) => press(root, "z", { code: "KeyZ", ctrlKey: true });
  const open = async (over = {}, map: Partial<RoomMapConfig> = {}) => {
    const root = await openEdit({ usbStrips: [{ ...lying, ...over }], ...map });
    act(() => room.props!.onPick?.(usbStripObjectId("s1")));
    return root;
  };
  const more = async (name: string) => {
    await act(async () => screen.getByTestId("dock-more").click());
    await act(async () => screen.getByText(name).click());
  };

  it("is wound and taken off from its card, each one step to undo, and shows no squares", async () => {
    const bent = { corners: [{ x: 4, y: 2 }], endY: 3, rises: [0, 0.5], mountHeightMeters: 0.2 };
    const root = await open(bent);
    expect(room.props!.shaped).not.toBeNull();
    await more("roomMap:inspector.usbWind");
    expect(strip()).toMatchObject({ startX: 2.5, endX: 2.5, startY: 2.5, corners: null, rises: null, wrap: { diameterMeters: 0.1 } });
    expect(room.props!.selectedId).toBe("usb-s1");
    expect(room.props!.shaped).toBeNull();
    await press(root, "Enter");
    expect(room.props!.shaped).toBeNull();
    await more("roomMap:inspector.usbUnwind");
    expect(strip()).toMatchObject({ startX: 1, endX: 4, startY: 2.5, endY: 2.5, wrap: null });
    await undo(root);
    expect(strip().wrap).not.toBeNull();
    await undo(root);
    expect(strip()).toMatchObject({ ...lying, ...bent });
    expect(strip().wrap).toBeUndefined();
  });

  it("goes by the arrows as the camera sees them, onto a column and off it, and is copied and deleted", async () => {
    const root = await open({ startX: 2, endX: 2, wrap: { diameterMeters: 0.1, turns: 8 } }, { structures: [{ id: "c", kind: "column", x: 2.5, y: 2, width: 0.4, depth: 0.4 }] });
    room.azimuth = 0;
    await press(root, "ArrowRight");
    expect(strip()).toMatchObject({ startX: 2.1, endX: 2.1 });
    for (let i = 0; i < 2; i++) await press(root, "ArrowRight", { repeat: true });
    expect(strip()).toMatchObject({ startX: 2.5, endX: 2.5 });
    await press(root, "ArrowRight", { repeat: true });
    expect(strip()).toMatchObject({ startX: 2.8, endX: 2.8 });
    await undo(root);
    expect(strip().startX).toBe(2);
    await press(root, "d", { code: "KeyD", ctrlKey: true });
    expect(room.props!.config.usbStrips.map((s) => s.wrap?.turns)).toEqual([8, 8]);
    await press(root, "Delete");
    expect(room.props!.config.usbStrips).toHaveLength(1);
  });

  it("goes back to its place when its pole, dragged thick at a wall, is dragged thin again", async () => {
    await open({ startX: 0.05, endX: 0.05, wrap: { diameterMeters: 0.1, turns: 8 } });
    const box = screen.getByRole("spinbutton", { name: "roomMap:inspector.usbPoleSizeLabel" }).closest("label")!;
    const at = (type: "pointerDown" | "pointerMove" | "pointerUp", clientX: number) => act(async () => void fireEvent[type](box, { button: 0, pointerId: 1, clientX }));
    await at("pointerDown", 0);
    await at("pointerMove", 80);
    expect(strip()).toMatchObject({ startX: 0.15, wrap: { diameterMeters: 0.3 } });
    await at("pointerMove", 4);
    expect(strip()).toMatchObject({ startX: 0.055, wrap: { diameterMeters: 0.11 } });
    await at("pointerUp", 4);
  });
});

describe("RoomMapEditor in 3D — a room that stops", () => {
  it("shows the plan with one line, and Try again brings the 3D stage back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await openEdit({ furniture: [SOFA] });
    act(() => room.props!.onFail(new Error("WebGL context lost")));
    expect(screen.queryByTestId("room-view-3d")).toBeNull();
    expect(screen.getByText("roomMap:face.viewFailed")).toBeInTheDocument();

    act(() => screen.getByRole("button", { name: "roomMap:persistRetry" }).click());
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "roomMap:stage.room" })).toHaveAttribute("aria-checked", "true");
  });

  it("keeps the line closed once dismissed, with View still a way to try again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await openEdit({ furniture: [SOFA] });
    act(() => room.props!.onFail(new Error("no WebGL")));
    act(() => screen.getByRole("button", { name: "roomMap:hueZones.rejected.dismiss" }).click());
    // Folded away, and taken out of reach at once.
    expect(screen.queryByRole("button", { name: "roomMap:persistRetry" })).toBeNull();
    act(() => screen.getByRole("radio", { name: "roomMap:face.viewUnavailable" }).click());
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
  });
});
