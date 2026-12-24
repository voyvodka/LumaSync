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
  // A new corner is marked on the plan alone: asked for by the main button here, eight were added unseen.
  it("leaves the main button of a bent strip to its connection", async () => {
    const bent = { stripId: "s1", startX: 1, startY: 1, corners: [{ x: 2, y: 1 }], endX: 2, endY: 2, ledCount: 60 };
    await openEdit({ usbStrips: [bent] });
    act(() => room.props!.onPick?.(usbStripObjectId("s1")));
    expect(screen.queryByRole("button", { name: "roomMap:inspector.usbAddCorner" })).toBeNull();
    await act(async () => screen.getByRole("radio", { name: "roomMap:stage.plan" }).click());
    expect(screen.getByRole("button", { name: "roomMap:inspector.usbAddCorner" })).toBeInTheDocument();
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
