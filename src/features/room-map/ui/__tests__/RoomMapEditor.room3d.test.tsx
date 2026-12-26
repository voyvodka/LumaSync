/** Edit's 3D stage on the editor's real state path: the room stands in as the props it is given. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { lightsStore } from "@/features/lights/state/lightsStore";
import { lightsNow, stripRow } from "@/test/lights";
import type { RoomDropTarget, RoomView3DProps } from "@/features/room-view/ui/RoomView3D";
import { DEFAULT_ROOM_MAP, type HueZone, resolveScreenRotation, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { furnitureObjectId, hueChannelObjectId, usbStripObjectId } from "../../model/objectId";
import { __resetEditStage } from "../RoomMapEditor";
import { __openFlatForTests, __preloadFacesForTests, __resetRoomViewFailure, RoomMapSurface } from "../RoomMapSurface";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn<() => Promise<null>>().mockResolvedValue(null) }));
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: async () => () => {} }));
vi.mock("@/features/room-view/roomLightsApi", () => ({ subscribeRoomLights: () => Promise.resolve(null), unsubscribeRoomLights: () => Promise.resolve() }));
vi.mock("../../state/useRoomMapHueArea", () => ({
  useRoomMapHueArea: () => ({ hueAreaId: "area", hueBridgeConfigured: true, hueBridgeIp: "192.0.2.1" }),
}));
const lamps = vi.hoisted(() => ({ families: new Map(), names: new Map() }));
vi.mock("../../state/useHueLampFamilies", () => ({ useHueLampFamilies: () => lamps }));
const live = vi.hoisted(() => ({ areaChannels: [], channelsStatus: null, isLoadingChannels: false, liveChannelIds: null, refreshChannels: () => {} }));
vi.mock("../../state/useRoomMapHueChannels", () => ({ useRoomMapHueChannels: () => live }));

vi.mock("../../roomMapFilesApi", () => ({ readRoomMapImage: () => Promise.resolve(new Uint8Array([1])), pickRoomMapImage: () => Promise.resolve(null) }));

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

const room = vi.hoisted(() => ({ props: null as RoomView3DProps | null, azimuth: Math.PI / 4, holdZone: vi.fn<RoomDropTarget["holdZone"]>(), holdPiece: vi.fn<RoomDropTarget["holdPiece"]>(), stay: vi.fn<RoomDropTarget["stay"]>(), holdPlan: vi.fn<RoomDropTarget["holdPlan"]>(), pieceAt: vi.fn<RoomDropTarget["pieceAt"]>(() => null) }));
vi.mock("@/features/room-view/ui/RoomView3DHost", () => ({
  RoomView3DHost: (props: RoomView3DProps) => {
    room.props = props;
    if (props.dropRef) props.dropRef.current = { azimuth: () => room.azimuth, holdZone: room.holdZone, holdPiece: room.holdPiece, stay: room.stay, holdPlan: room.holdPlan, pieceAt: room.pieceAt } as unknown as RoomDropTarget;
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
  lightsStore.ingest(lightsNow());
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

  // A zone has no X or Y field.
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

  it("turns the room with nothing selected", async () => {
    const root = await openEdit({ furniture: [SOFA] });
    await press(root, "ArrowRight");
    expect(room.props!.cameraCommand).toMatchObject({ kind: "right" });
  });
});

describe("RoomMapEditor in 3D — a desk turned by itself", () => {
  const DESK = { id: "d", type: "table" as const, variant: "desk" as const, x: 1.6, y: 1.5, width: 1.4, height: 0.7 };
  const SPEAKER = { id: "sp", type: "other" as const, variant: "speaker" as const, x: 1.7, y: 1.6, width: 0.2, height: 0.2 };
  const TV = { x: 2, y: 1.6, width: 0.6, height: 0.06, screenKind: "monitor" as const };
  const desk = furnitureObjectId("d");
  const open = async (map: Partial<RoomMapConfig> = {}, pick = true) => {
    const root = await openEdit({ furniture: [DESK, SPEAKER], tvAnchor: TV, ...map });
    if (pick) act(() => room.props!.onPick?.(desk));
    return root;
  };
  const undo = (root: HTMLElement) => press(root, "z", { code: "KeyZ", ctrlKey: true });
  const undoable = () => screen.getByRole("button", { name: "roomMap:toolbar.undo" }).getAttribute("aria-disabled") !== "true";
  /** The middles, about the desk's own, which is (2.3, 1.85), and how far each is turned. */
  const round = () => {
    const { furniture: [d, sp], tvAnchor: tv } = room.props!.config;
    const from = (piece: { x: number; y: number; width: number; height: number }) => [piece.x + piece.width / 2 - 2.3, piece.y + piece.height / 2 - 1.85].map((v) => Math.round(v * 100) / 100 + 0);
    return { desk: [...from(d!), d!.rotation ?? 0], speaker: [...from(sp!), sp!.rotation ?? 0], tv: [...from(tv!), resolveScreenRotation(tv!)] };
  };
  const QUARTER = { desk: [0, 0, 90], speaker: [0.15, -0.5, 90], tv: [0.22, 0, 270] };
  const pull = async (dx: number, dy: number) => {
    await act(async () => room.props!.onFrame!({ pxPerMetre: 100, x: 0, y: 0, held: null, strip: null, squares: [] }));
    const knob = screen.getByTestId("frame-rotate");
    fireEvent.pointerDown(knob, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(knob, { clientX: dx, clientY: dy, pointerId: 1 });
    await act(async () => void fireEvent.pointerUp(knob, { clientX: dx, clientY: dy, pointerId: 1 }));
  };

  // Its monitor and speakers hung where they had stood, where a turn in the hand took them round.
  it.each([
    ["R", async (root: HTMLElement) => press(root, "r", { shiftKey: true })],
    ["the card's angle", async () => {
      const field = screen.getAllByRole("spinbutton", { name: "roomMap:inspector.furnitureRotationLabel" })[0]!;
      fireEvent.focus(field);
      fireEvent.change(field, { target: { value: "90" } });
      await act(async () => void fireEvent.keyDown(field, { key: "Enter" }));
    }],
    ["the menu", async () => {
      act(() => room.props!.onMenu?.(desk, 200, 200));
      await act(async () => screen.getByRole("menuitem", { name: "roomMap:contextMenu.rotateQuarter" }).click());
    }],
    ["the knob from above", async (root: HTMLElement) => {
      await press(root, "t");
      await pull(100, 0);
    }],
  ])("takes along what stands on it by %s, in one step to undo", async (what, turn) => {
    const root = await open();
    if (what === "the card's angle") await act(async () => screen.getByTestId("dock-more").click());
    await turn(root);
    expect(round()).toEqual(QUARTER);
    await undo(root);
    expect([furniture(), room.props!.config.furniture[1], room.props!.config.tvAnchor]).toEqual([DESK, SPEAKER, TV]);
    expect(undoable()).toBe(false);
  });

  it.each([[false, 0.67], [true, 0.1]])("takes the monitor off the wall with the desk, unless it is locked (%s)", async (locked, y) => {
    const root = await open({ furniture: [{ ...DESK, y: 0 }, { ...SPEAKER, y: 0.1, locked: true }], tvAnchor: { ...TV, y: 0.1, locked } });
    await press(root, "r", { shiftKey: true });
    // Half its width out, where half its depth had been.
    expect(furniture()).toMatchObject({ rotation: 90, y: 0.35 });
    expect(room.props!.config.tvAnchor!.y).toBeCloseTo(y);
    expect(room.props!.config.furniture[1]).toMatchObject({ x: 1.7, y: 0.1 });
  });

  it("leaves a TV that hangs over its unit by R, and takes it to the next wall by the menu", async () => {
    const unit = { id: "u", type: "storage" as const, variant: "tvUnit" as const, x: 1.5, y: 0.02, width: 1.5, height: 0.4, rotation: 180 };
    const tv = { x: 1.6, y: 0, width: 1.2, height: 0.08, screenKind: "tv" as const, mountHeightMeters: 1.5 };
    const root = await open({ furniture: [unit], tvAnchor: tv }, false);
    act(() => room.props!.onPick?.("tv"));
    await press(root, "r");
    await press(root, "r", { shiftKey: true });
    expect(room.props!.config.tvAnchor).toEqual(tv);
    expect(undoable()).toBe(false);
    act(() => room.props!.onMenu?.("tv", 200, 200));
    const item = screen.getByRole("menuitem", { name: "roomMap:contextMenu.nextWall" });
    expect(item).not.toHaveTextContent(/R$/);
    await act(async () => item.click());
    expect(resolveScreenRotation(room.props!.config.tvAnchor!)).toBe(270);
  });

  // Every step went on from the last, so what a wall had pushed aside stayed there.
  it.each([
    ["a desk with its things", true],
    ["a group with it", false],
  ])("has %s back where it began after a whole turn by a held key beside a wall", async (_what, alone) => {
    const map = { furniture: [{ ...DESK, x: 0.1, y: 0.1 }, { ...SPEAKER, x: 0.2, y: 0.2 }, { ...SOFA, x: 0.1, y: 1 }], tvAnchor: { ...TV, x: 0.5, y: 0.2 } };
    const root = await open(map);
    if (!alone) act(() => room.props!.onPick?.(furnitureObjectId("sofa"), true));
    await press(root, "r");
    for (let i = 1; i < 6; i++) await press(root, "r", { repeat: true });
    // A quarter turn, held off the wall.
    expect(furniture()).toMatchObject({ rotation: 90 });
    expect(furniture().y).not.toBeCloseTo(0.1);
    for (let i = 6; i < 24; i++) await press(root, "r", { repeat: true });
    expect(room.props!.config.furniture.map((f) => [f.x, f.y, f.rotation ?? 0])).toEqual(map.furniture.map((f) => [f.x, f.y, 0]));
    expect(room.props!.config.tvAnchor).toMatchObject(map.tvAnchor);
    expect(undoable()).toBe(false);
    // Held on, it goes round again from there.
    await press(root, "r", { repeat: true });
    await press(root, "r", { repeat: true });
    expect(furniture().rotation).toBe(30);
    await undo(root);
    expect(furniture()).toMatchObject({ x: 0.1, y: 0.1 });
    expect(undoable()).toBe(false);
  });
});

describe("RoomMapEditor in 3D — several pieces at once", () => {
  const CHAIR = { id: "chair", type: "chair" as const, x: 3.5, y: 2, width: 0.6, height: 0.6 };
  const LAMP = { channelIndex: 0, entertainmentAreaId: "area", x: 0, y: 0, z: 0 };
  const [sofa, chair] = [furnitureObjectId("sofa"), furnitureObjectId("chair")];
  const pick = (id: string | null, additive?: boolean) => act(() => room.props!.onPick?.(id, additive));
  const at = () => room.props!.config.furniture.map((f) => [f.x, f.y]);
  const open = async (map: Partial<RoomMapConfig> = {}) => {
    const root = await openEdit({ furniture: [SOFA, CHAIR], ...map });
    pick(sofa);
    pick(chair, true);
    return root;
  };

  it("adds with ⇧ and takes away, and a plain press on one of them keeps the group", async () => {
    await open({ hueChannels: [LAMP] });
    expect([...room.props!.group!]).toEqual([[sofa, true], [chair, true]]);
    pick(hueChannelObjectId(0), true);
    expect(room.props!.selectedId).toBe(hueChannelObjectId(0));
    pick(sofa);
    expect([room.props!.selectedId, room.props!.group!.size]).toEqual([sofa, 3]);
    pick(sofa, true);
    pick(chair, true);
    expect(room.props!.group).toBeNull();
    expect(room.props!.selectedId).toBe(hueChannelObjectId(0));
  });

  it("lets the group go with a press on another piece, on the floor, and with Escape", async () => {
    const root = await open({ furniture: [SOFA, CHAIR, { ...SOFA, id: "bed", x: 0 }] });
    pick(furnitureObjectId("bed"));
    expect([room.props!.group, room.props!.selectedId]).toEqual([null, furnitureObjectId("bed")]);
    for (const leave of [() => Promise.resolve(pick(null)), () => press(root, "Escape")]) {
      pick(sofa);
      pick(chair, true);
      expect(room.props!.group!.size).toBe(2);
      await leave();
      expect([room.props!.group, room.props!.selectedId]).toEqual([null, null]);
    }
  });

  it("picks a window alone, which is built into its wall", async () => {
    await open({ structures: [{ id: "w", kind: "window", x: 3, y: 0, width: 1, sillMeters: 0.9, heightMeters: 1.2 }] });
    pick("window-w", true);
    expect([room.props!.group, room.props!.selectedId]).toEqual([null, "window-w"]);
  });

  it("is made and taken apart from the objects list with ⇧, which stays open", async () => {
    await openEdit({ furniture: [SOFA, CHAIR] });
    await act(async () => screen.getByTestId("dock-objects").click());
    const row = (name: string) => screen.getByRole("button", { name });
    await screen.findByRole("dialog", { name: "roomMap:dock.objects" });
    const [first, second] = ["roomMap:furniture.type.sofa", "roomMap:furniture.type.chair"];
    act(() => void fireEvent.click(row(first!), { shiftKey: true }));
    act(() => void fireEvent.click(row(second!), { shiftKey: true }));
    expect([...room.props!.group!.keys()]).toEqual([sofa, chair]);
    expect(row(first!)).toHaveAttribute("aria-current", "true");
    act(() => void fireEvent.click(row(first!), { shiftKey: true }));
    expect([room.props!.group, room.props!.selectedId]).toEqual([null, chair]);
  });

  it("moves them all as the camera sees the arrow, stops as one at a wall, and undoes a held key at once", async () => {
    const root = await open();
    room.azimuth = (3 * Math.PI) / 4;
    await press(root, "ArrowRight");
    expect(at()).toEqual([[2, 1.9], [3.5, 1.9]]);
    for (let i = 0; i < 4; i++) await press(root, "ArrowRight", { repeat: true });
    await press(root, "ArrowRight", { shiftKey: true, repeat: true });
    await press(root, "ArrowRight", { shiftKey: true, repeat: true });
    expect(at()).toEqual([[2, 0], [3.5, 0]]);
    expect(room.props!.group!.size).toBe(2);
    await press(root, "z", { code: "KeyZ", ctrlKey: true });
    expect(at()).toEqual([[2, 2], [3.5, 2]]);
  });

  describe("turned by R", () => {
    const turns = () => room.props!.config.furniture.map((f) => f.rotation ?? 0);

    // Only the one picked last turned, on its spot.
    it("goes round its middle as one, a held key one step to undo", async () => {
      const root = await open();
      await press(root, "r", { shiftKey: true });
      // The middle is (3.15, 2.4).
      expect(at()).toEqual([[2.55, 1.25], [2.95, 2.75]]);
      expect(turns()).toEqual([90, 90]);
      await press(root, "r");
      await press(root, "r", { repeat: true });
      await press(root, "r", { repeat: true });
      expect(turns()).toEqual([135, 135]);
      await press(root, "z", { code: "KeyZ", ctrlKey: true });
      expect(turns()).toEqual([90, 90]);
      await press(root, "z", { code: "KeyZ", ctrlKey: true });
      expect([at(), turns()]).toEqual([[[2, 2], [3.5, 2]], [0, 0]]);
      expect(room.props!.group!.size).toBe(2);
    });

    it("has the strip behind the screen back there after a key held for a whole turn", async () => {
      const strip = { stripId: "own", startX: 2.2, startY: 1.93, endX: 2.8, endY: 1.93, ledCount: 40 };
      const root = await open({ tvAnchor: { x: 2.2, y: 1.9, width: 0.6, height: 0.06 }, usbStrips: [strip] });
      pick("tv", true);
      await press(root, "r", { shiftKey: true });
      expect(room.props!.config.usbStrips[0]).not.toMatchObject(strip);
      for (let i = 0; i < 3; i++) await press(root, "r", { shiftKey: true, repeat: true });
      expect(at()).toEqual([[2, 2], [3.5, 2]]);
      expect(room.props!.config.usbStrips[0]).toMatchObject(strip);
    });

    it("does so from the menu too", async () => {
      await open();
      act(() => room.props!.onMenu?.(sofa, 200, 200));
      await act(async () => screen.getByRole("menuitem", { name: "roomMap:contextMenu.rotateQuarter" }).click());
      expect(turns()).toEqual([90, 90]);
    });

    it("does so from its card, which copies too", async () => {
      await open();
      await act(async () => screen.getByRole("button", { name: "roomMap:contextMenu.rotate" }).click());
      expect(turns()).toEqual([15, 15]);
      await act(async () => screen.getByRole("button", { name: "roomMap:contextMenu.duplicate" }).click());
      expect(turns()).toEqual([15, 15, 15, 15]);
      expect(room.props!.group!.size).toBe(2);
    });

    it("says so where the room has no place for it, and nothing turns", async () => {
      const root = await open({ dimensions: { widthMeters: 6, depthMeters: 1.2, heightMeters: 2.5 }, furniture: [{ ...SOFA, y: 0 }, { ...CHAIR, y: 0 }] });
      await press(root, "r", { shiftKey: true });
      expect(turns()).toEqual([0, 0]);
      expect(screen.getByTestId("room-said")).toHaveTextContent("roomMap:notice.noRoomToTurn");
      await press(root, "ArrowLeft");
      expect(screen.getByTestId("room-said")).toBeEmptyDOMElement();
    });
  });

  it("says which of them stay, and leaves those where they are", async () => {
    const root = await open({ furniture: [SOFA, { ...CHAIR, locked: true }] });
    expect([...room.props!.group!]).toEqual([[sofa, true], [chair, false]]);
    room.azimuth = Math.PI / 4;
    await press(root, "ArrowRight");
    expect(at()).toEqual([[2.1, 2], [3.5, 2]]);
  });

  it("lands a group carried in the room as one step, with what rode on it", async () => {
    const root = await open({ tvAnchor: { x: 0.5, y: 0.1, width: 1, height: 0.1, screenKind: "tv" } });
    let landed: boolean | undefined;
    act(() => {
      landed = room.props!.onMoveGroup?.(3, 0.5, ["tv"]);
    });
    expect(landed).toBe(true);
    // The chair has 0.9 m to the wall, and none goes further.
    expect(at()).toEqual([[2.9, 2.5], [4.4, 2.5]]);
    expect(room.props!.config.tvAnchor).toMatchObject({ x: 1.4, y: 0.6 });
    await press(root, "z", { code: "KeyZ", ctrlKey: true });
    expect(at()).toEqual([[2, 2], [3.5, 2]]);
    expect(room.props!.config.tvAnchor).toMatchObject({ x: 0.5, y: 0.1 });
  });

  describe("with a desk among them", () => {
    const DESK = { id: "desk", type: "table" as const, variant: "desk" as const, x: 1.8, y: 0, width: 1.4, height: 0.7 };
    const SPEAKER = { id: "sp", type: "other" as const, variant: "speaker" as const, x: 1.9, y: 0.1, width: 0.17, height: 0.2 };
    const tvAnchor = { x: 2.2, y: 0.115, width: 0.598, height: 0.05, screenKind: "monitor" as const };
    const desk = furnitureObjectId("desk");
    const down = async (root: HTMLElement, times: number) => {
      room.azimuth = 0;
      for (let i = 0; i < times; i++) await press(root, "ArrowDown", { repeat: i > 0 });
    };

    // The desk left and they stayed, the monitor in the air.
    it("steps what stands on the desk along, picked or not, and puts all of it back at once", async () => {
      const root = await openEdit({ furniture: [DESK, CHAIR, SPEAKER], tvAnchor });
      pick(desk);
      pick(chair, true);
      await down(root, 5);
      expect(at()).toEqual([[1.8, 0.5], [3.5, 2.5], [1.9, 0.6]]);
      expect(room.props!.config.tvAnchor).toMatchObject({ x: 2.2, y: 0.615 });
      await press(root, "z", { code: "KeyZ", ctrlKey: true });
      expect(at()).toEqual([[1.8, 0], [3.5, 2], [1.9, 0.1]]);
      expect(room.props!.config.tvAnchor).toMatchObject({ x: 2.2, y: 0.115 });
    });

    it("leaves a locked one where it is, and all of them where the desk is locked", async () => {
      const root = await openEdit({ furniture: [DESK, CHAIR, { ...SPEAKER, locked: true }], tvAnchor });
      pick(desk);
      pick(chair, true);
      await down(root, 1);
      expect(at()).toEqual([[1.8, 0.1], [3.5, 2.1], [1.9, 0.1]]);
      cleanup();
      const other = await openEdit({ furniture: [{ ...DESK, locked: true }, CHAIR, SPEAKER], tvAnchor });
      pick(desk);
      pick(chair, true);
      await down(other, 1);
      expect(at()).toEqual([[1.8, 0], [3.5, 2.1], [1.9, 0.1]]);
      expect(room.props!.config.tvAnchor).toMatchObject({ y: 0.115 });
    });

    it("does not pick up on the way what the desk is held over", async () => {
      const root = await openEdit({ furniture: [DESK, CHAIR, { ...SPEAKER, y: 0.9 }] });
      pick(desk);
      pick(chair, true);
      await down(root, 8);
      expect(at()).toEqual([[1.8, 0.8], [3.5, 2.8], [1.9, 0.9]]);
    });
  });

  describe("with a strip round a column among them", () => {
    const COLUMN = { id: "c", kind: "column" as const, x: 2.5, y: 1, width: 0.4, depth: 0.4 };
    const strip = { stripId: "s1", startX: 2.5, startY: 1, endX: 2.5, endY: 1, ledCount: 180, ledsPerMeter: 60, wrap: { diameterMeters: 0.1, turns: 2 } };
    const PLANT = { id: "plant", type: "plant" as const, x: 1, y: 2, width: 0.4, height: 0.4 };
    const places = () => [room.props!.config.furniture[0]!.x, room.props!.config.usbStrips[0]!.startX];
    const pickBoth = async () => {
      const root = await openEdit({ furniture: [PLANT], usbStrips: [strip], structures: [COLUMN] });
      pick(furnitureObjectId("plant"));
      pick(usbStripObjectId("s1"), true);
      room.azimuth = 0;
      return root;
    };
    const hold = async (root: HTMLElement, key: string, times: number) => {
      for (let i = 0; i < times; i++) await press(root, key, { repeat: i > 0 });
    };
    const undo = (root: HTMLElement) => press(root, "z", { code: "KeyZ", ctrlKey: true });

    it("steps it off the column and back with held arrows, each hold one step to undo", async () => {
      const root = await pickBoth();
      await hold(root, "ArrowRight", 1);
      expect(places()).toEqual([1.1, 2.8]);
      await undo(root);
      await hold(root, "ArrowRight", 6);
      expect(places()).toEqual([1.6, 3.1]);
      await press(root, "Shift");
      await hold(root, "ArrowLeft", 6);
      expect(places()).toEqual([1, 2.5]);
      expect(room.props!.config.usbStrips[0]!.wrap).toEqual(strip.wrap);
    });

    it("finds its way back after an undo", async () => {
      const root = await pickBoth();
      await press(root, "ArrowRight", { shiftKey: true });
      act(() => void room.props!.onMoveGroup?.(0.5, 0, []));
      expect(places()).toEqual([2.5, 4]);
      await undo(root);
      expect(places()).toEqual([2, 3.5]);
      await hold(root, "ArrowLeft", 10);
      expect(places()).toEqual([1, 2.5]);
    });

    it("lands it where a carry let go of it, near the column on that", async () => {
      await pickBoth();
      act(() => void room.props!.onMoveGroup?.(0.15, 0, []));
      expect(places()).toEqual([1.15, 2.5]);
      act(() => void room.props!.onMoveGroup?.(0.65, 0, []));
      expect(places()).toEqual([1.8, 3.3]);
    });
  });

  // It stayed in the count, by its id.
  it("lets go of one an undo takes away, and keeps the rest", async () => {
    const root = await openEdit({ furniture: [SOFA, CHAIR] });
    pick(sofa);
    await press(root, "d", { ctrlKey: true });
    expect(room.props!.selectedId).toBe(furnitureObjectId(room.props!.config.furniture[2]!.id));
    pick(sofa, true);
    pick(chair, true);
    expect(room.props!.group!.size).toBe(3);
    await press(root, "z", { code: "KeyZ", ctrlKey: true });
    expect([...room.props!.group!.keys()]).toEqual([sofa, chair]);
    expect(room.props!.selectedId).toBe(chair);
  });

  describe("copied by ⌘D", () => {
    const said = () => screen.getByTestId("room-said").textContent;

    // Only the one picked last was.
    it("puts all of them down beside, picked in place of the originals, and takes them back in one step", async () => {
      const root = await open({ tvAnchor: { x: 0.5, y: 0.1, width: 1, height: 0.1 } });
      pick("tv", true);
      await press(root, "d", { ctrlKey: true });
      const pieces = room.props!.config.furniture;
      expect(pieces).toHaveLength(4);
      const copies = pieces.slice(2).map((f) => furnitureObjectId(f.id));
      expect([...room.props!.group!.keys()]).toEqual(copies);
      expect(room.props!.selectedId).toBe(copies[1]);
      expect(said()).toBe("");
      await press(root, "d", { ctrlKey: true, repeat: true });
      expect(room.props!.config.furniture).toHaveLength(4);
      await press(root, "z", { code: "KeyZ", ctrlKey: true });
      expect(at()).toEqual([[2, 2], [3.5, 2]]);
    });

    // One copy alone is no group: the next repeat copied that one, and so on across the room.
    it("copies once for a held key, also where a single piece of the group has a copy", async () => {
      const root = await openEdit({ furniture: [SOFA], tvAnchor: { x: 0.5, y: 0.1, width: 1, height: 0.1 } });
      pick(sofa);
      pick("tv", true);
      await press(root, "d", { ctrlKey: true });
      for (let i = 0; i < 3; i++) await press(root, "d", { ctrlKey: true, repeat: true });
      expect(room.props!.config.furniture).toHaveLength(2);
      // Pressed anew it is about the copy, one piece, which a held key goes on copying.
      await press(root, "d", { ctrlKey: true });
      await press(root, "d", { ctrlKey: true, repeat: true });
      expect(room.props!.config.furniture).toHaveLength(4);
    });

    it("does so from the menu too, which offers none where nothing in it can be copied", async () => {
      await open({ hueChannels: [LAMP], tvAnchor: { x: 0.5, y: 0.1, width: 1, height: 0.1 } });
      act(() => room.props!.onMenu?.(sofa, 200, 200));
      await act(async () => screen.getByRole("menuitem", { name: "roomMap:contextMenu.duplicate" }).click());
      expect(room.props!.config.furniture).toHaveLength(4);
      pick("tv");
      pick(hueChannelObjectId(0), true);
      act(() => room.props!.onMenu?.("tv", 200, 200));
      expect(screen.queryByRole("menuitem", { name: "roomMap:contextMenu.duplicate" })).toBeNull();
      expect(screen.getByRole("menuitem", { name: "roomMap:contextMenu.rotate" })).toBeInTheDocument();
    });

    it("says so where nothing can be copied, and where there is no free floor", async () => {
      const root = await open({ hueChannels: [LAMP], tvAnchor: { x: 0.5, y: 0.1, width: 1, height: 0.1 }, dimensions: { widthMeters: 4.4, depthMeters: 3.1, heightMeters: 2.5 }, furniture: [{ ...SOFA, x: 0.2, y: 0.3, width: 4, height: 2 }, { ...CHAIR, x: 1, y: 2.4 }] });
      await press(root, "d", { ctrlKey: true });
      expect(said()).toBe("roomMap:notice.noRoomForCopies");
      expect(room.props!.config.furniture).toHaveLength(2);
      pick("tv");
      expect(said()).toBe("");
      await press(root, "d", { ctrlKey: true });
      expect(said()).toBe("roomMap:notice.noCopy");
      pick(hueChannelObjectId(0), true);
      await press(root, "d", { ctrlKey: true });
      expect(said()).toBe("roomMap:notice.noCopy");
      expect(room.props!.group!.size).toBe(2);
    });

    it("still puts one piece alone a step from its original", async () => {
      const root = await openEdit({ furniture: [SOFA, CHAIR] });
      pick(sofa);
      await press(root, "d", { ctrlKey: true });
      expect(at()[2]).toEqual([2.2, 2.2]);
    });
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

describe("RoomMapEditor — a strip that is not there to be lit", () => {
  const LINE = { startX: 1, endX: 2, startY: 1, endY: 1, ledCount: 30, mountHeightMeters: 0.5 };
  const strips = [["lit", "COM1"], ["out", "COM2"], ["mute", "COM4"], ["none", undefined]].map(([stripId, portName], i) => ({ ...LINE, stripId: stripId!, portName, startY: 1 + i / 2, endY: 1 + i / 2 }));
  const now = () =>
    lightsNow(stripRow("ready", { id: "a", address: "COM1" }), stripRow("notConnected", { id: "b", address: "COM2" }), stripRow("unreachable", { id: "c", address: "COM4" }));
  const WORDS = { lit: null, out: "lights:state.notConnected", mute: "lights:state.unreachable", none: "roomMap:inspector.usbNoPort" };

  it.each(["above", "flat"])("is told beside it, with the word Lights has, %s", async (stage) => {
    act(() => lightsStore.ingest(now()));
    if (stage === "flat") vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    if (stage === "flat") vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    if (stage === "flat") __openFlatForTests();
    const root = await openEdit({ furniture: [SOFA], usbStrips: strips });
    if (stage === "above") {
      await press(root, "t");
      act(() => room.props!.onFrame!({ pxPerMetre: 100, x: 0, y: 0, held: null, strip: null, squares: [] }));
    }
    for (const [id, word] of Object.entries(WORDS)) {
      expect(document.querySelector(`[data-above-height="usb-${id}"]`)).toHaveTextContent(new RegExp(`^↕ 0.50 m${word ? ` · ${word}` : ""}$`));
    }
    // Plugged in, it says no more.
    act(() => lightsStore.ingest(lightsNow(stripRow("lit", { id: "b", address: "COM2" }))));
    expect(document.querySelector('[data-above-height="usb-out"]')).toHaveTextContent(/^↕ 0.50 m$/);
  });

  it("is drawn dark in the room of either face", async () => {
    act(() => lightsStore.ingest(now()));
    await openEdit({ usbStrips: strips });
    expect([...room.props!.unlit!]).toEqual(["usb-out", "usb-mute"]);
    await act(async () => screen.getByRole("radio", { name: "roomMap:face.view" }).click());
    expect([...room.props!.unlit!]).toEqual(["usb-out", "usb-mute"]);
  });

  it("is told by its name under the pointer in 3D, and by the screen it lights", async () => {
    act(() => lightsStore.ingest(now()));
    await openEdit({ furniture: [SOFA], usbStrips: strips, tvAnchor: { x: 1, y: 0, width: 1.2, height: 0.1, backlightStripId: "out" } });
    const chip = (id: string) => {
      act(() => room.props!.onHover?.(id, 10, 10));
      return document.querySelector('[class*="chip"][aria-hidden]')?.textContent ?? "";
    };
    expect(chip("usb-mute")).toContain("lights:state.unreachable");
    expect(chip("usb-none")).toContain("roomMap:inspector.usbNoPort");
    expect(chip("tv")).toContain("lights:state.notConnected");
    expect(chip("usb-lit")).not.toMatch(/lights:state|hover/);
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
  it("shows the flat picture with one line, and Try again brings the 3D stage back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await openEdit({ furniture: [SOFA] });
    act(() => room.props!.onFail(new Error("WebGL context lost")));
    expect(screen.queryByTestId("room-view-3d")).toBeNull();
    expect(screen.getByText("roomMap:face.viewFailed")).toBeInTheDocument();

    act(() => screen.getByRole("button", { name: "roomMap:persistRetry" }).click());
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "roomMap:stage.room" })).toHaveAttribute("aria-checked", "true");
  });

  // It went on naming walls, wheels and squares that only the 3D room answers.
  it("says there how the room is shaped and moved about, and what a strip's corner is moved by", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bent = { stripId: "s1", startX: 1, startY: 2, endX: 3, endY: 3, corners: [{ x: 3, y: 2 }], ledCount: 60 };
    await openEdit({ usbStrips: [bent] });
    act(() => room.props!.onPick?.(usbStripObjectId("s1")));
    const corner = () => screen.getByRole("button", { name: "roomMap:inspector.usbAddCorner" }).title;
    const whole = () => screen.getByTestId("view-reset-camera").title;
    const drags = () => screen.getByTestId("carry-hint").dataset.hint;
    expect([corner(), whole(), drags()]).toEqual(["roomMap:inspector.usbCornerHint", "roomMap:view.cameraCarryHint", "rise"]);
    act(() => room.props!.onFail(new Error("no WebGL")));
    expect([corner(), whole(), drags()]).toEqual(["roomMap:inspector.usbCornerFlatHint", "roomMap:view.cameraFlatHint", undefined]);
    await act(async () => screen.getByTestId("dock-room").click());
    fireEvent.click((await screen.findAllByRole("button", { name: /^common:hintFor/ }))[1]!);
    expect(await screen.findByText("roomMap:shape.flatHint")).toBeInTheDocument();
    expect(screen.queryByText("roomMap:shape.planHintRect")).toBeNull();
  });

  // The stick is the one place a height is set, so the flat picture has it too.
  it("keeps the height stick beside what is picked", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await openEdit({ structures: [{ id: "p", kind: "picture", x: 1, y: 0, width: 1, heightMeters: 0.6, bottomMeters: 1.2 }] });
    act(() => room.props!.onPick?.("picture-p"));
    expect(await screen.findByTestId("height-stick")).toBeInTheDocument();
    act(() => room.props!.onFail(new Error("no WebGL")));
    expect(await screen.findByTestId("height-stick")).toBeInTheDocument();
    expect(screen.getAllByRole("slider")).toHaveLength(1);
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

describe("RoomMapEditor from straight above", () => {
  const SOFA_ID = furnitureObjectId("sofa");
  const stage = () => screen.getByTestId("room-map-stage").dataset.stage;

  it("goes there and back with T, from a dock button as well, and never while typing", async () => {
    const root = await openEdit({ furniture: [SOFA] });
    await press(root, "t");
    expect([stage(), room.props!.above]).toEqual(["above", true]);
    // Not a key of the room's alone: it touches no piece.
    await act(async () => void fireEvent.keyDown(screen.getByTestId("dock-objects"), { key: "t" }));
    expect(stage()).toBe("room");
    const width = screen.getAllByRole("spinbutton")[0]!;
    await act(async () => void fireEvent.keyDown(width, { key: "t" }));
    await press(root, "t", { ctrlKey: true });
    await press(root, "t", { repeat: true });
    expect(stage()).toBe("room");
  });

  it("leaves T to a list, where it looks an entry up", async () => {
    const root = await openEdit({ furniture: [SOFA] });
    const list = document.createElement("div");
    list.setAttribute("role", "listbox");
    root.append(list);
    await act(async () => void fireEvent.keyDown(list, { key: "t" }));
    expect(stage()).toBe("room");
  });

  it("gives the keys to the room after a press on the button, and leaves them on it after a key", async () => {
    const root = await openEdit({ furniture: [SOFA] });
    const top = screen.getByTestId("room-edit-stage-above");
    await act(async () => {
      fireEvent.pointerDown(top);
      top.focus();
      fireEvent.click(top);
    });
    expect(document.activeElement).toBe(root);
    await act(async () => void fireEvent.keyDown(top, { key: "ArrowLeft" }));
    expect(stage()).toBe("room");
    expect(document.activeElement).toBe(screen.getByTestId("room-edit-stage-room"));
  });

  it("is opened on again, as the stage last picked is", async () => {
    const root = await openEdit({ furniture: [SOFA] });
    await press(root, "t");
    cleanup();
    await openEdit({ furniture: [SOFA] });
    expect(stage()).toBe("above");
  });

  it("has no daylight to set, moves the view under the arrows, and offers the grid", async () => {
    const root = await openEdit({ furniture: [SOFA] });
    expect(screen.getByRole("button", { name: /roomMap:view.daylight/ })).toBeInTheDocument();
    await press(root, "t");
    expect(screen.queryByRole("button", { name: /roomMap:view.daylight/ })).toBeNull();
    await press(root, "ArrowDown", { shiftKey: true });
    expect(room.props!.cameraCommand).toMatchObject({ kind: "down", far: true });
    await act(async () => screen.getByTestId("dock-room").click());
    expect(await screen.findByRole("switch", { name: "roomMap:settings.showGrid" })).toBeInTheDocument();
  });

  it("carries whatever is not locked, and hints at no raising", async () => {
    const window_ = { id: "w", kind: "window" as const, x: 3, y: 0, width: 1, sillMeters: 0.9, heightMeters: 1.2 };
    const root = await openEdit({ furniture: [SOFA, { ...SOFA, id: "bed", locked: true }], tvAnchor: { x: 1, y: 0, width: 1.2, height: 0.08 }, structures: [window_, { ...window_, id: "l", x: 5, y: 2, locked: true }] });
    await press(root, "t");
    const may = room.props!.canCarry!;
    expect([may(SOFA_ID), may(furnitureObjectId("bed")), may("tv"), may("window-w"), may("window-l")]).toEqual([true, false, true, true, false]);
    act(() => room.props!.onPick?.("tv"));
    expect(screen.getByTestId("carry-hint").dataset.hint).toBe("move");
    await press(root, "t");
    expect(screen.getByTestId("carry-hint").dataset.hint).toBe("rise");
  });

  const FRAME = { pxPerMetre: 100, x: 0, y: 0, held: null, strip: null, squares: [] };
  const from = async (map: Partial<RoomMapConfig>) => {
    const root = await openEdit(map);
    await press(root, "t");
    act(() => room.props!.onFrame!(FRAME));
    return root;
  };

  it("says what a press is on by the marks drawn over the room", async () => {
    await from({ furniture: [{ ...SOFA, x: 4, y: 3 }], hueChannels: [{ channelIndex: 0, channelId: 3, entertainmentAreaId: "area", x: 0, y: 0, z: 0 }] });
    expect(document.querySelector('[data-above="hue-0"]')).toHaveTextContent("3");
    expect(room.props!.onAim!({ x: 2.5, y: 2 }, 100)).toEqual({ id: hueChannelObjectId(0) });
    expect(room.props!.onAim!({ x: 1, y: 1 }, 100)).toBeNull();
  });

  it("marks every light and strip of a group, not the one picked last alone", async () => {
    const light = (channelIndex: number, x: number) => ({ channelIndex, channelId: channelIndex, entertainmentAreaId: "area", x, y: 0, z: 0 });
    const strip = (stripId: string, y: number) => ({ stripId, startX: 1, startY: y, endX: 3, endY: y, ledCount: 60, mountHeightMeters: 0.5 });
    await from({ hueChannels: [light(0, -0.5), light(1, 0), light(2, 0.5)], usbStrips: [strip("a", 3), strip("b", 3.5)] });
    act(() => room.props!.onPick?.(hueChannelObjectId(0)));
    for (const id of [hueChannelObjectId(1), "usb-a"]) act(() => room.props!.onPick?.(id, true));
    const picked = (id: string) => {
      const mark = document.querySelector(`[data-above="${id}"]:not([data-ring])`)!;
      return mark.hasAttribute("data-picked") || mark.querySelector('path[stroke-width="10"]') !== null;
    };
    expect([0, 1, 2].map((i) => picked(hueChannelObjectId(i)))).toEqual([true, true, false]);
    expect(["usb-a", "usb-b"].map(picked)).toEqual([true, false]);
  });

  it("sizes the picked piece in the room as its handle goes, in one step to undo", async () => {
    const root = await from({ furniture: [SOFA] });
    act(() => room.props!.onPick?.(SOFA_ID));
    const handle = screen.getByTestId("frame-handle-e");
    fireEvent.pointerDown(handle, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    for (const x of [20, 40]) fireEvent.pointerMove(handle, { clientX: x, clientY: 0, pointerId: 1 });
    expect(room.holdPiece).toHaveBeenLastCalledWith(SOFA_ID, expect.objectContaining({ scaleX: expect.closeTo(1.4) }));
    expect(furniture().width).toBe(1);
    fireEvent.pointerUp(handle, { clientX: 40, clientY: 0, pointerId: 1 });
    expect(room.holdPiece).toHaveBeenLastCalledWith(SOFA_ID, null);
    expect(furniture().width).toBe(1.4);
    await press(root, "z", { ctrlKey: true });
    expect(furniture()).toEqual(SOFA);
  });

  describe("beside the walls of a room that is no rectangle", () => {
    const L = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3.5 }, { x: 5, y: 3.5 }, { x: 5, y: 4 }, { x: 0, y: 4 }];
    /** What the room was last shown to do with it, on the plan: its middle and its size. */
    const shown = (was: { width: number; height: number }) => {
      const to = room.holdPiece.mock.calls.filter(([, held]) => held !== null).pop()![1]!;
      return { x: to.x + 2.5, y: to.z + 2, width: to.scaleX * was.width, height: to.scaleZ * was.height };
    };
    const pull = async (mark: string, dx: number, dy: number) => {
      const handle = screen.getByTestId(mark);
      fireEvent.pointerDown(handle, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
      fireEvent.pointerMove(handle, { clientX: dx, clientY: dy, pointerId: 1 });
      await act(async () => void fireEvent.pointerUp(handle, { clientX: dx, clientY: dy, pointerId: 1 }));
    };

    // It went through, and past an outer wall it was pushed back in at its other side as it was let go.
    it.each([
      ["an inner wall", "e", 300, 0, { x: 2, y: 2, width: 2, height: 1 }],
      ["an outer wall", "w", -300, 0, { x: 0, y: 2, width: 3, height: 1 }],
      ["both at once", "se", 300, 300, { x: 2, y: 2, width: 2, height: 2 }],
    ])("sizes a piece as far as %s, its other side staying, and shows it so on the way", async (_what, side, dx, dy, to) => {
      await from({ furniture: [SOFA], footprint: L });
      act(() => room.props!.onPick?.(SOFA_ID));
      await pull(`frame-handle-${side}`, dx, dy);
      expect(furniture()).toMatchObject(to);
      expect(shown(SOFA)).toEqual({ x: expect.closeTo(to.x + to.width / 2), y: expect.closeTo(to.y + to.height / 2), width: expect.closeTo(to.width), height: expect.closeTo(to.height) });
    });

    it("sizes the screen no further", async () => {
      await from({ tvAnchor: { x: 2, y: 0.1, width: 1.2, height: 0.08 }, footprint: L });
      act(() => room.props!.onPick?.("tv"));
      await pull("frame-handle-e", 300, 0);
      expect(room.props!.config.tvAnchor).toMatchObject({ x: 2, width: 2 });
    });

    it("turns a piece off the wall as its knob goes, and lets it go where it was shown", async () => {
      const long = { ...SOFA, x: 3, y: 1, width: 0.8, height: 2 };
      await from({ furniture: [long], footprint: L });
      act(() => room.props!.onPick?.(SOFA_ID));
      await pull("frame-rotate", 100, 0);
      expect(furniture()).toMatchObject({ rotation: 90, width: 0.8, height: 2 });
      expect(furniture().x + 0.4 + 1).toBeCloseTo(4, 3);
      expect(shown(long).x).toBeCloseTo(3, 3);
    });
  });

  it("keeps a piece its knob turns at a wall inside the room, at its own size", async () => {
    await from({ furniture: [{ ...SOFA, x: 1, y: 0, width: 2, height: 0.9 }] });
    act(() => room.props!.onPick?.(SOFA_ID));
    const knob = screen.getByTestId("frame-rotate");
    fireEvent.pointerDown(knob, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(knob, { clientX: 100, clientY: 0, pointerId: 1 });
    fireEvent.pointerUp(knob, { clientX: 100, clientY: 0, pointerId: 1 });
    expect(furniture()).toMatchObject({ rotation: 90, width: 2, height: 0.9 });
    // Turned a quarter, half its length reaches up from its middle.
    expect(furniture().y + furniture().height / 2).toBeCloseTo(1, 3);
  });

  // The knob kept the focus after its press, and the × took it along as it went.
  it("leaves the keys to the room after a press on the knob or on the notch's ×", async () => {
    const root = await from({ furniture: [SOFA] });
    const user = userEvent.setup();
    act(() => room.props!.onPick?.(SOFA_ID));
    for (const [mark, key, turned] of [["frame-rotate", "r", 15], ["frame-handle-e", "r", 30]] as const) {
      act(() => (document.activeElement as HTMLElement).blur());
      await user.click(screen.getByTestId(mark));
      expect(document.activeElement).toBe(root);
      await user.keyboard(key);
      expect(furniture().rotation).toBe(turned);
    }
    act(() => void room.props!.ground!.twice({ x: 1, y: 4.05 }, 100, null));
    await user.click(screen.getByTestId("room-shape-remove"));
    expect(room.props!.config.footprint).toBeUndefined();
    await user.keyboard("{Control>}z{/Control}");
    expect(room.props!.config.footprint).toBeDefined();
  });

  // The keys were dead after each of them, and Space pressed it again.
  it.each([
    ["the card's turn", "roomMap:contextMenu.rotate"],
    ["undo", "roomMap:toolbar.undo"],
    ["redo", "roomMap:toolbar.redo"],
    ["closer", "roomMap:zoomControl.in"],
    ["the whole room", "roomMap:view.resetCamera"],
  ])("leaves the keys to the room after %s was pressed by the pointer, and to the button after a key", async (_, name) => {
    const root = await from({ furniture: [SOFA] });
    const user = userEvent.setup();
    act(() => room.props!.onPick?.(SOFA_ID));
    const button = screen.getAllByRole("button", { name })[0]!;
    await user.click(button);
    expect(document.activeElement).toBe(root);
    act(() => button.focus());
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(button);
  });

  it("keeps the focus on a button that opens something, however it is pressed", async () => {
    await from({ furniture: [SOFA] });
    const user = userEvent.setup();
    act(() => room.props!.onPick?.(SOFA_ID));
    await user.click(screen.getByTestId("dock-more"));
    expect(screen.getByTestId("dock-more")).toHaveAttribute("aria-expanded", "true");
    expect(document.activeElement).not.toBe(document.querySelector(".lm-room-editor"));
  });

  // Every press beside a picked sofa was its handle's, and the lamp there could not be picked.
  it("gives a press where a handle only reaches to what lies there, but for what the piece stands on", async () => {
    const root = await from({ furniture: [SOFA, { id: "rug", type: "rug", x: 1, y: 1, width: 3, height: 3 }], hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0 }] });
    act(() => room.props!.onPick?.(SOFA_ID));
    const canvas = screen.getByTestId("room-view-3d").appendChild(document.createElement("canvas"));
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [canvas] });
    const pressed = vi.fn<(event: Event) => void>();
    canvas.addEventListener("pointerdown", pressed);
    const handle = screen.getByTestId("frame-handle-e");
    const press = () => fireEvent.pointerDown(handle, { button: 0, clientX: 12, clientY: 0, pointerId: 1 });
    for (const [there, taken] of [[SOFA_ID, 0], ["furniture-rug", 0], ["hue-0", 1]] as const) {
      room.pieceAt.mockReturnValue(there);
      press();
      expect(pressed).toHaveBeenCalledTimes(taken);
    }
    expect(document.activeElement).toBe(root);
    room.pieceAt.mockReturnValue(null);
    Reflect.deleteProperty(document, "elementsFromPoint");
  });

  it("opens the piece's own menu from its marks, not the window's, and none from the notch's", async () => {
    await from({ furniture: [SOFA] });
    act(() => room.props!.onPick?.(SOFA_ID));
    act(() => void room.props!.ground!.twice({ x: 1, y: 4.05 }, 100, null));
    // `fireEvent` answers false where the default was prevented.
    expect(fireEvent.contextMenu(screen.getByTestId("room-shape-grip"))).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
    for (const mark of ["frame-handle-e", "frame-rotate", "gap-left"]) {
      expect(fireEvent.contextMenu(screen.getByTestId(mark))).toBe(false);
      expect(screen.getByRole("menu")).toHaveTextContent("roomMap:contextMenu.duplicate");
      act(() => void fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" }));
    }
  });

  // A drag begun on a handle sized the piece, and one on a distance moved it.
  it("lets a drag through its marks to the view while Space is held", async () => {
    const root = await from({ furniture: [SOFA] });
    act(() => room.props!.onPick?.(SOFA_ID));
    const marks = () => screen.getByTestId("room-above").hasAttribute("data-panning");
    expect(marks()).toBe(false);
    act(() => void fireEvent.keyDown(root, { key: " " }));
    expect([marks(), room.props!.panning]).toEqual([true, true]);
    act(() => void fireEvent.keyUp(root, { key: " " }));
    expect(marks()).toBe(false);
  });

  it("zooms the room under a mark the wheel is turned over, and not while that is pulled", async () => {
    await from({ furniture: [SOFA] });
    act(() => room.props!.onPick?.(SOFA_ID));
    const canvas = screen.getByTestId("room-view-3d").appendChild(document.createElement("canvas"));
    const handle = screen.getByTestId("frame-handle-e");
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [handle, canvas, document.body] });
    const turned: number[] = [];
    canvas.addEventListener("wheel", (event) => turned.push(event.deltaY));
    expect(fireEvent.wheel(handle, { deltaY: 100 })).toBe(false);
    expect(turned).toEqual([100]);
    const pulling = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true });
    Object.defineProperty(pulling, "buttons", { value: 1 });
    expect(handle.dispatchEvent(pulling)).toBe(false);
    expect(turned).toEqual([100]);
    Reflect.deleteProperty(document, "elementsFromPoint");
  });

  it.each([
    ["a piece", { furniture: [{ ...SOFA, x: 0, width: 5 }] }, SOFA_ID],
    ["a screen", { tvAnchor: { x: 0, y: 0, width: 5, height: 0.1 } }, "tv"],
  ])("lets go of %s as wide as the room at its own size after a pull past the wall", async (_what, map, id) => {
    await from(map);
    act(() => room.props!.onPick?.(id));
    const before = room.props!.config;
    const handle = screen.getByTestId("frame-handle-e");
    fireEvent.pointerDown(handle, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 120, clientY: 0, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientX: 120, clientY: 0, pointerId: 1 });
    expect(room.holdPiece).toHaveBeenLastCalledWith(id, null);
    expect(room.props!.config).toBe(before);
    expect(screen.getByRole("button", { name: "roomMap:toolbar.undo" })).toHaveAttribute("aria-disabled", "true");
  });

  it("moves it by a distance typed, and keeps the arrows in the field", async () => {
    await from({ furniture: [SOFA] });
    act(() => room.props!.onPick?.(SOFA_ID));
    const left = screen.getByTestId("gap-left");
    fireEvent.focus(left);
    fireEvent.change(left, { target: { value: "0.5" } });
    await act(async () => void fireEvent.keyDown(left, { key: "Enter" }));
    expect(furniture()).toMatchObject({ x: 0.5, y: 2 });
    await act(async () => void fireEvent.keyDown(left, { key: "ArrowUp" }));
    expect(furniture()).toMatchObject({ x: expect.closeTo(0.51), y: 2 });
  });

  it("takes along what stands on a desk by a distance typed, no further than an inner wall, in one step to undo", async () => {
    const DESK = { id: "d", type: "table" as const, variant: "desk" as const, x: 1, y: 1, width: 1.4, height: 0.7 };
    const TV = { x: 1.4, y: 1.1, width: 0.6, height: 0.06, screenKind: "monitor" as const };
    const root = await from({ furniture: [DESK], tvAnchor: TV, footprint: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 2 }, { x: 5, y: 2 }, { x: 5, y: 4 }, { x: 0, y: 4 }] });
    act(() => room.props!.onPick?.(furnitureObjectId("d")));
    const type = async (side: string, value: string) => {
      const box = screen.getByTestId(`gap-${side}`);
      fireEvent.focus(box);
      fireEvent.change(box, { target: { value } });
      await act(async () => void fireEvent.keyDown(box, { key: "Enter" }));
    };
    await type("left", "0.4");
    expect([furniture().x, room.props!.config.tvAnchor!.x]).toEqual([expect.closeTo(0.4), expect.closeTo(0.8)]);
    await press(root, "z", { ctrlKey: true });
    expect([furniture(), room.props!.config.tvAnchor]).toEqual([DESK, TV]);
    // The inner wall is 0.6 m to its right: a number past it is no distance here, the one at it stands it there.
    await type("left", "3.4");
    expect(furniture()).toEqual(DESK);
    await type("left", "1.6");
    expect([furniture().x, room.props!.config.tvAnchor!.x]).toEqual([expect.closeTo(1.6), expect.closeTo(2)]);
  });

  /** Pressed at the first point, dragged over the rest and let go. */
  const sweep = async (points: [number, number][], { additive = false, first = false, up = true } = {}) => {
    const [start, ...rest] = points.map(([x, y]) => ({ x, y }));
    const grab = room.props!.ground!.grab(start!, 100, additive, first ? undefined : null)!;
    for (const point of rest) act(() => grab.move(point, false));
    if (up) await act(async () => grab.drop(true));
    return grab;
  };

  it("picks with a box what lies in it, adds with ⇧, and moves them as one", async () => {
    const lamp = { channelIndex: 0, entertainmentAreaId: "area", x: 0.8, y: -0.8, z: 0 };
    await from({ furniture: [SOFA, { ...SOFA, id: "far", x: 0, y: 0 }], hueChannels: [lamp] });
    const box = await sweep([[1.5, 1.5], [3, 3], [4.9, 3.9]], { up: false });
    expect(screen.getByTestId("above-box").style.width).toBe("340px");
    await act(async () => box.drop(true));
    expect(screen.queryByTestId("above-box")).toBeNull();
    expect([...room.props!.group!.keys()]).toEqual([SOFA_ID, hueChannelObjectId(0)]);
    await sweep([[-0.2, -0.2], [1.2, 1.2]], { additive: true });
    expect(room.props!.group!.size).toBe(3);
    act(() => void room.props!.onMoveGroup?.(0.5, 0, []));
    expect(room.props!.config.furniture.map((f) => f.x)).toEqual([2.5, 0.5]);
    await sweep([[4, 0.3], [4.5, 0.5]]);
    expect([room.props!.group, room.props!.selectedId]).toEqual([null, null]);
  });

  it("turns and copies the group by the keys, its marks going with it", async () => {
    const lamp = { channelIndex: 0, channelId: 3, entertainmentAreaId: "area", x: 0, y: 0.5, z: 0 };
    const root = await from({ furniture: [SOFA], hueChannels: [lamp] });
    act(() => room.props!.onPick?.(SOFA_ID));
    act(() => room.props!.onPick?.(hueChannelObjectId(0), true));
    const number = () => document.querySelector<HTMLElement>('[data-above="hue-0"]')!.style;
    expect([number().left, number().top]).toEqual(["250px", "100px"]);
    await press(root, "r", { shiftKey: true });
    await press(root, "r", { shiftKey: true, repeat: true });
    // Half round the middle of the two, (2.5, 1.75).
    expect(furniture()).toMatchObject({ x: 2, y: 0.5, rotation: 180 });
    expect([number().left, number().top].map(Number.parseFloat)).toEqual([expect.closeTo(250), expect.closeTo(250)]);
    expect([...room.props!.group!.keys()]).toEqual([SOFA_ID, hueChannelObjectId(0)]);
    await press(root, "z", { ctrlKey: true });
    expect(furniture()).toEqual(SOFA);
    await press(root, "d", { ctrlKey: true });
    // The lamp has no copy, so the one of the sofa is picked alone, with a frame of its own.
    expect(room.props!.config.furniture).toHaveLength(2);
    expect(room.props!.group).toBeNull();
    expect(screen.getByTestId("selection-frame")).toBeInTheDocument();
  });

  it("pulls a wall out in one step, everything in the room staying where it is on screen", async () => {
    const root = await from({ furniture: [SOFA], structures: [{ id: "w", kind: "window", x: 5, y: 2, width: 1, sillMeters: 0.9, heightMeters: 1.2 }] });
    const wall = await sweep([[-0.05, 2], [-0.3, 2], [-0.55, 2]], { up: false });
    expect(screen.getByTestId("above-length")).toHaveTextContent("5.00 → 5.50 m");
    expect(screen.getByTestId("above-outline")).toBeInTheDocument();
    expect(room.props!.config.dimensions.widthMeters).toBe(5);
    await act(async () => wall.drop(true));
    expect(screen.queryByTestId("above-outline")).toBeNull();
    expect(room.stay).toHaveBeenLastCalledWith({ x: 0.5, y: 0 });
    expect(room.props!.config.dimensions.widthMeters).toBe(5.5);
    expect(furniture().x).toBe(2.5);
    expect(room.props!.config.structures![0]).toMatchObject({ x: 5.5 });
    await press(root, "z", { ctrlKey: true });
    expect(room.props!.config.dimensions.widthMeters).toBe(5);
    expect(furniture()).toEqual(SOFA);
  });

  it("takes the picture along that hangs on an inner wall", async () => {
    const footprint = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 2 }, { x: 3, y: 2 }, { x: 3, y: 4 }, { x: 0, y: 4 }];
    const picture = { id: "p", kind: "picture" as const, x: 3, y: 3.4, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 };
    const root = await from({ footprint, structures: [picture] });
    await sweep([[3.02, 2.6], [3.52, 2.6]]);
    expect(room.props!.config.footprint![3]).toEqual({ x: 3.5, y: 2 });
    expect(room.props!.config.structures).toEqual([{ ...picture, x: 3.5 }]);
    await press(root, "z", { ctrlKey: true });
    expect(room.props!.config.structures).toEqual([picture]);
  });

  it("cuts a notch with a double-click, slides it by its mark and takes it away with the ×", async () => {
    await from({ furniture: [SOFA] });
    expect(screen.queryByTestId("room-shape-grip")).toBeNull();
    act(() => void room.props!.ground!.twice({ x: 1, y: 4.05 }, 100, null));
    expect(room.props!.config.footprint).toContainEqual({ x: 0.7, y: 3.6 });
    const grip = screen.getByTestId("room-shape-grip");
    fireEvent.pointerDown(grip, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(grip, { clientX: 100, clientY: 0, pointerId: 1 });
    expect(screen.getAllByTestId("above-length").map((l) => l.textContent)).toEqual(["1.70 m", "2.70 m"]);
    expect(room.props!.config.footprint).toContainEqual({ x: 0.7, y: 3.6 });
    fireEvent.pointerUp(grip, { clientX: 100, clientY: 0, pointerId: 1 });
    expect(room.props!.config.footprint).toContainEqual({ x: 1.7, y: 3.6 });
    fireEvent.click(screen.getByTestId("room-shape-remove"));
    expect(room.props!.config.footprint).toBeUndefined();
  });

  // Cut under a piece the outline leaves it where it stands, in the dark outside.
  it("says when a wall let go leaves a piece outside", async () => {
    const footprint = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 3.5 }, { x: 4, y: 3.5 }, { x: 4, y: 4 }, { x: 0, y: 4 }];
    await from({ furniture: [{ ...SOFA, x: 4, y: 2 }], footprint });
    await sweep([[4.5, 3.52], [4.5, 1.02]]);
    expect(room.props!.config.footprint).toContainEqual({ x: 5, y: 1 });
    expect(screen.getAllByText("roomMap:notice.outside")).not.toHaveLength(0);
  });

  it("draws a new zone over whatever stands there, and Escape or a template puts the pen down", async () => {
    await from({ furniture: [SOFA] });
    const add = async () => {
      await act(async () => screen.getByTestId("palette-add").click());
      const shelf = await screen.findByTestId("library-tab-light");
      await act(async () => shelf.click());
      await act(async () => void fireEvent.click(screen.getByTestId("palette-zone"), { detail: 1 }));
    };
    await add();
    expect(room.props!.config.zones).toHaveLength(0);
    expect(screen.getByTestId("carry-hint").dataset.hint).toBe("draw");
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    expect(screen.getByTestId("carry-hint").dataset.hint).toBeUndefined();
    expect(room.props!.ground!.grab({ x: 1, y: 1 }, 100, false, undefined)).toBeNull();
    await add();
    await sweep([[2, 2], [3.5, 2.4]], { first: true });
    const [drawn] = room.props!.config.zones;
    // A cube: 1.5 m on both sides, about 2.75, 2.75.
    expect([drawn!.centerX, drawn!.centerY]).toEqual([expect.closeTo(0.1), expect.closeTo(-0.375)]);
    expect([drawn!.scaleX, drawn!.scaleY]).toEqual([expect.closeTo(0.3), expect.closeTo(0.375)]);
    expect(room.props!.ground!.hover({ x: 1, y: 1 }, 100)).toBeNull();
  });

  describe("with a floor plan under the room", () => {
    const PLAN = { id: "p", path: "/p.png", label: "Flat", offsetX: -40, offsetY: 0, scale: 0.4 };
    const layer = () => room.props!.config.imageLayers[0]!;
    beforeEach(() => {
      vi.spyOn(HTMLImageElement.prototype, "decode").mockResolvedValue(undefined);
      vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(1200);
      vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(1000);
      room.holdPlan.mockClear();
    });
    const click = (x: number, y: number) => act(() => void (room.props!.ground!.click({ x, y }) || room.props!.onPick?.(null)));

    it("lays it there at the room's metres, and takes it with a click on bare floor once nothing is picked", async () => {
      await from({ furniture: [SOFA], imageLayers: [PLAN] });
      expect(room.props!.floorPlans).toMatchObject([{ id: "p", x: -0.5, y: 0, width: 6, depth: 5 }]);
      act(() => room.props!.onPick?.(SOFA_ID));
      click(1, 1);
      expect([room.props!.selectedId, room.props!.fadedForPlan]).toEqual([null, false]);
      click(1, 1);
      expect([room.props!.selectedId, room.props!.fadedForPlan]).toEqual(["img-p", true]);
      // On itself it stays; past its edge it is let go.
      click(2, 2);
      expect(room.props!.selectedId).toBe("img-p");
      click(5.8, 1);
      expect(room.props!.selectedId).toBeNull();
    });

    it("carries it over the pieces and sizes it by a corner, each one step to undo", async () => {
      const root = await from({ furniture: [SOFA], imageLayers: [PLAN] });
      click(1, 1);
      await sweep([[2.5, 2.5], [3, 2.75]], { first: true });
      expect(room.holdPlan.mock.calls.map(([, at]) => at && [at.x, at.y])).toEqual([[0, 0.25], null]);
      expect(layer()).toEqual({ ...PLAN, offsetX: 0, offsetY: 20 });
      const corner = screen.getByTestId("above-plan-se");
      fireEvent.pointerDown(corner, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
      fireEvent.pointerMove(corner, { clientX: 60, clientY: 50, pointerId: 1 });
      expect(screen.getByTestId("above-plan").style.width).toBe("660px");
      await act(async () => void fireEvent.pointerUp(corner, { clientX: 60, clientY: 50, pointerId: 1 }));
      expect(layer()).toMatchObject({ offsetX: 0, scale: 0.4, scaleX: expect.closeTo(0.44), scaleY: expect.closeTo(0.44) });
      await press(root, "z", { ctrlKey: true });
      await press(root, "z", { ctrlKey: true });
      expect(layer()).toEqual(PLAN);
    });

    it("leaves a locked one where it is, with no corners, and the pieces and walls to the hand", async () => {
      await from({ furniture: [SOFA], imageLayers: [{ ...PLAN, locked: true }] });
      click(1, 1);
      expect(room.props!.selectedId).toBe("img-p");
      expect(screen.queryByTestId("above-plan-se")).toBeNull();
      expect(room.props!.ground!.grab({ x: 2.5, y: 2.5 }, 100, false)).toBeNull();
    });
  });

  it("gives the lines of the grid to land on while they are drawn, and draws nothing over a view that is gone", async () => {
    await from({ furniture: [SOFA] });
    const shown = screen.queryByTestId("above-grid") !== null;
    expect(room.props!.gridStep! > 0).toBe(shown);
    act(() => room.props!.onFrame!(null));
    expect(screen.queryByTestId("room-above")).toBeNull();
  });
});

describe("RoomMapEditor in 3D — a Hue lamp of several zones", () => {
  const lamp = (fixture: "signe" | "tube", places: ReadonlyArray<readonly [number, number, number]>, over = {}) =>
    places.map(([x, y, z], i) => ({ channelIndex: i, channelId: i, lightKey: `lamp:${i}`, entertainmentAreaId: "area", x, y, z, zOrigin: "bridge" as const, fixture, ...over }));
  const stored = () => (store.state.roomMap as RoomMapConfig).hueChannels.map(({ x, y }) => [x, y].map((v) => Math.round(v * 1000) / 1000));
  const menuTurns = () => {
    act(() => room.props!.onMenu?.(hueChannelObjectId(0), 200, 200));
    return screen.queryByRole("menuitem", { name: "roomMap:contextMenu.rotate" }) !== null;
  };

  // Its card has it face a way; R took its zones round, which the bridge was sent and nobody could see.
  it("turns a tube by R and the menu, and neither a Signe whose zones stand a little apart", async () => {
    const signe = await openEdit({ furniture: [SOFA], hueChannels: lamp("signe", [[0.2, 0.2, -0.8], [0.24, 0.2, 0], [0.28, 0.2, 0.8]]) });
    act(() => room.props!.onPick?.(hueChannelObjectId(0)));
    await press(signe, "r");
    expect(screen.getByRole("button", { name: "roomMap:toolbar.undo" })).toHaveAttribute("aria-disabled", "true");
    expect(menuTurns()).toBe(false);
    cleanup();
    const tube = await openEdit({ furniture: [SOFA], hueChannels: lamp("tube", [[0.2, 0.2, 0], [0.24, 0.2, 0], [0.28, 0.2, 0]]) });
    act(() => room.props!.onPick?.(hueChannelObjectId(0)));
    await press(tube, "r", { shiftKey: true });
    await vi.waitFor(() => expect(stored()).toEqual([[0.24, 0.25], [0.24, 0.2], [0.24, 0.15]]));
    expect(menuTurns()).toBe(true);
  });

  // Worked out from the step before, the wall it came in from on the way was not given back.
  it("is where it was once its angle is scrubbed out and back beside a wall", async () => {
    await openEdit({ furniture: [{ ...SOFA, x: 0.1, y: 3 }], hueChannels: lamp("tube", [[-0.3, 0.95, 0], [0, 0.95, 0], [0.3, 0.95, 0]]) });
    act(() => room.props!.onPick?.(hueChannelObjectId(0)));
    await act(async () => void fireEvent.click(screen.getByTestId("dock-more"), { detail: 1 }));
    const box = screen.getByRole("spinbutton", { name: "roomMap:inspector.furnitureRotationLabel" }).closest("label")!;
    const before = stored();
    const at = async (clientX: number) => act(async () => void fireEvent.pointerMove(box, { clientX, pointerId: 1 }));
    await act(async () => void fireEvent.pointerDown(box, { button: 0, clientX: 100, pointerId: 1 }));
    for (const x of [150, 250, 400, 460]) await at(x);
    const spun = () => room.props!.config.hueChannels[0]!;
    expect(spun().y).toBeLessThan(0.9);
    for (const x of [400, 250, 150, 100]) await at(x);
    await act(async () => void fireEvent.pointerUp(box, { clientX: 100, pointerId: 1 }));
    expect(spun().y).toBeCloseTo(0.95, 9);
    expect(stored()).toEqual(before);
    expect(screen.getByRole("button", { name: "roomMap:toolbar.undo" })).toHaveAttribute("aria-disabled", "true");
  });

  it("brings zones that were carried apart together again, in one step to undo", async () => {
    await openEdit({ furniture: [{ ...SOFA, x: 0.1, y: 3 }], hueChannels: lamp("tube", [[-0.6, 0.5, 0], [-0.4, 0.5, 0], [0.7, 0.5, 0]]) });
    act(() => room.props!.onPick?.(hueChannelObjectId(0)));
    const before = stored();
    await act(async () => void fireEvent.click(screen.getByTestId("dock-more"), { detail: 1 }));
    await act(async () => screen.getByRole("button", { name: "roomMap:inspector.hueTogether" }).click());
    await vi.waitFor(() => expect(stored()).toEqual([[-0.284, 0.5], [-0.1, 0.5], [0.084, 0.5]]));
    expect(screen.queryByRole("button", { name: "roomMap:inspector.hueTogether" })).toBeNull();
    await act(async () => screen.getByRole("button", { name: "roomMap:toolbar.undo" }).click());
    await vi.waitFor(() => expect(stored()).toEqual(before));
    expect(screen.getByRole("button", { name: "roomMap:toolbar.undo" })).toHaveAttribute("aria-disabled", "true");
  });

  it("puts each of its channels where the room's new size has a light of its own", async () => {
    const cube = { ...zone("a", [0, 1]), scaleX: 0.2, scaleY: 0.25, scaleZ: 0.4 };
    const inCube = { zoneId: "a" };
    await openEdit({ furniture: [{ ...SOFA, x: 0.1, y: 3 }], zones: [cube], hueChannels: lamp("tube", [[0, 0, 0], [0, 0, 0]], inCube).map((one, i) => ({ ...one, zoneRelativePosition: { x: i ? 0.8 : -0.8, y: 0, z: 0 } })) });
    const width = screen.getByRole("spinbutton", { name: "roomMap:settings.roomWidth" });
    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: "8" } });
    await act(async () => void fireEvent.keyDown(width, { key: "Enter" }));
    const sent = () => {
      const { hueChannels, zones } = store.state.roomMap as RoomMapConfig;
      return hueChannels.map((one) => zones[0]!.centerX + zones[0]!.scaleX * one.zoneRelativePosition!.x);
    };
    await vi.waitFor(() => expect((store.state.roomMap as RoomMapConfig).dimensions.widthMeters).toBe(8));
    expect(sent()).toEqual([expect.closeTo(-0.16, 9), expect.closeTo(0.16, 9)]);
  });
});
