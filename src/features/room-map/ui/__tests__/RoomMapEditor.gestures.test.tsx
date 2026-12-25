/**
 * The editor on its real state path — reducer, object components, dock — with
 * only the Tauri boundary and the store file mocked. What these pin is what a
 * gesture costs: undo entries and `shellStore.save` calls.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { lightsStore } from "@/features/lights/state/lightsStore";
import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import { lightsNow, stripRow } from "@/test/lights";

import type { RoomMapConfig, UsbStripPlacement } from "@/shared/contracts/roomMap";
import { DEFAULT_ROOM_MAP, stripCentre } from "@/shared/contracts/roomMap";
import { isBacklightStrip } from "../../model/backlight";
import { planMetresToHue, resolveHueChannelWorldZ } from "../../model/hueChannelPosition";
import { buildFootprint } from "../../model/roomFootprint";
import { GESTURE_COALESCE_MS } from "../../state/roomMapReducer";
import { HueChannelOverlay } from "../HueChannelOverlay";
import { FurnitureObject } from "../objects/FurnitureObject";
import { TvAnchorObject } from "../objects/TvAnchorObject";
import { UsbStripObject } from "../objects/UsbStripObject";
import { __openOnPlanForTests, __preloadFacesForTests, RoomMapSurface } from "../RoomMapSurface";
import { fetchHueCards } from "../dock/DockCard";

const RoomMapEditor = ({ onNavigateToDevices }: { onNavigateToDevices?: () => void }) => {
  __openOnPlanForTests();
  return <RoomMapSurface onNavigateToDevices={onNavigateToDevices} />;
};

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: async () => () => {} }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(null),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn().mockResolvedValue(null),
}));

const store = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  save: vi.fn(),
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    onSaved: () => () => {},
    load: () => Promise.resolve(store.state),
    save: (partial: Record<string, unknown>) => store.save(partial),
    update: async (fn: (current: Record<string, unknown>) => Record<string, unknown> | null) => {
      const partial = fn(store.state);
      if (partial === null) return store.state;
      store.save(partial);
      store.state = { ...store.state, ...partial };
      return store.state;
    },
  },
}));

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const SOFA = { id: "sofa", type: "sofa" as const, x: 1, y: 2, width: 1, height: 1, label: "Couch" };

function stored(roomMap: Partial<RoomMapConfig>, extra: Record<string, unknown> = {}) {
  store.state = {
    roomMap: { ...DEFAULT_ROOM_MAP, ...roomMap },
    roomMapShowGrid: true,
    ...extra,
  };
}

function roomMapSaves(): RoomMapConfig[] {
  return store.save.mock.calls
    .map(([partial]) => (partial as { roomMap?: RoomMapConfig }).roomMap)
    .filter((m): m is RoomMapConfig => m !== undefined);
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** The sofa on the canvas, not its name in the dock. */
function canvasSofa(): HTMLElement {
  const label = screen
    .getAllByText("Couch")
    .find((el) => el.parentElement?.hasAttribute("data-furniture-id"));
  if (!label?.parentElement) throw new Error("couch is not on the canvas");
  return label.parentElement;
}

async function renderEditor(onNavigateToDevices?: () => void) {
  const view = render(<RoomMapEditor onNavigateToDevices={onNavigateToDevices} />);
  await flush();
  const root = view.container.querySelector(".lm-room-editor") as HTMLElement;
  expect(root).not.toBeNull();
  return { ...view, root };
}

let realResizeObserver: typeof globalThis.ResizeObserver;

beforeAll(async () => {
  __preloadFacesForTests();
  await vi.dynamicImportSettled();
});

beforeEach(() => {
  lightsStore.ingest(lightsNow());
  store.save.mockReset();
  store.save.mockResolvedValue(undefined);
  realResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = StubResizeObserver as unknown as typeof globalThis.ResizeObserver;
});

afterEach(() => {
  globalThis.ResizeObserver = realResizeObserver;
  vi.useRealTimers();
});

beforeAll(() => Promise.all([fetchHueCards(), import("../dock/RoomPanel"), import("../dock/ObjectsPopover"), import("../objects/ImageLayerCard")]));

describe("RoomMapEditor — a drag is one undo step and one save", () => {
  it("commits a twenty-move drag once, and one undo puts it back", async () => {
    stored({ furniture: [SOFA] });
    const { root } = await renderEditor();
    const sofa = canvasSofa();

    fireEvent.pointerDown(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    for (let i = 1; i <= 20; i++) {
      fireEvent.pointerMove(sofa, { clientX: 100 + i * 8, clientY: 100, pointerId: 1 });
    }
    expect(roomMapSaves()).toHaveLength(0);
    fireEvent.pointerUp(sofa, { clientX: 260, clientY: 100, pointerId: 1 });
    await flush();

    expect(roomMapSaves()).toHaveLength(1);
    expect(roomMapSaves()[0]?.furniture[0]?.x).toBe(3);

    fireEvent.keyDown(root, { key: "z", code: "KeyZ", metaKey: true });
    await flush();
    expect(roomMapSaves()).toHaveLength(2);
    expect(roomMapSaves()[1]?.furniture[0]?.x).toBe(1);

    // Nothing left to undo: the drag was one entry, not twenty.
    fireEvent.keyDown(root, { key: "z", code: "KeyZ", metaKey: true });
    await flush();
    expect(roomMapSaves()).toHaveLength(2);
  });

  // With ⇧ the key reads "Z", so a match on "z" never redid on Windows or Linux.
  it("redoes on ⇧ with the capital the key reports", async () => {
    stored({ furniture: [SOFA] });
    const { root } = await renderEditor();
    const sofa = canvasSofa();
    fireEvent.pointerDown(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(sofa, { clientX: 260, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(sofa, { clientX: 260, clientY: 100, pointerId: 1 });
    await flush();
    fireEvent.keyDown(root, { key: "z", code: "KeyZ", ctrlKey: true });
    await flush();
    fireEvent.keyDown(root, { key: "Z", code: "KeyZ", ctrlKey: true, shiftKey: true });
    await flush();
    const saves = roomMapSaves();
    expect(saves[saves.length - 1]?.furniture[0]?.x).toBe(3);
  });
});

// Matched by the key's place on a US keyboard, Ctrl and the key marked Z did nothing on these three.
describe.each([
  ["German", "KeyY", "KeyD", { key: "y", code: "KeyZ" }],
  ["French", "KeyW", "KeyD", { key: "w", code: "KeyZ" }],
  ["Turkish F", "KeyN", "KeyT", { key: "j", code: "KeyZ" }],
])("RoomMapEditor — the letter shortcuts on a %s keyboard", (_layout, z, d, inThePlaceOfZ) => {
  it("undo, redo and duplicate by the letter the key prints", async () => {
    stored({ furniture: [SOFA] });
    const { root } = await renderEditor();
    const sofa = canvasSofa();
    fireEvent.pointerDown(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    const press = async (init: KeyboardEventInit) => {
      fireEvent.keyDown(root, { ctrlKey: true, ...init });
      await flush();
      return roomMapSaves()[roomMapSaves().length - 1]?.furniture.length;
    };
    expect(await press({ key: "d", code: d })).toBe(2);
    expect(await press(inThePlaceOfZ)).toBe(2);
    expect(await press({ key: "z", code: z })).toBe(1);
    expect(await press({ key: "Z", code: z, shiftKey: true })).toBe(2);
  });
});

describe("RoomMapEditor — a picture and the walls", () => {
  const L = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 2 }, { x: 3, y: 2 }, { x: 3, y: 4 }, { x: 0, y: 4 }];
  const picture = { id: "p", kind: "picture" as const, x: 3, y: 3.4, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 };

  it("takes it along with the inner wall it hangs on, and back on Esc", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    stored({ footprint: L, structures: [picture] });
    await renderEditor();
    const drag = async (escape: boolean) => {
      const wall = screen.getByTestId("room-wall-3");
      fireEvent.pointerDown(wall, { button: 0, clientX: 300, clientY: 300, pointerId: 1 });
      for (const clientX of [320, 340, 360]) fireEvent.pointerMove(wall, { clientX, clientY: 300, pointerId: 1 });
      if (escape) fireEvent.keyDown(window, { key: "Escape" });
      fireEvent.pointerUp(wall, { clientX: 360, clientY: 300, pointerId: 1 });
      await act(async () => void vi.advanceTimersByTime(GESTURE_COALESCE_MS));
      return roomMapSaves()[roomMapSaves().length - 1];
    };
    const moved = (await drag(false))!;
    expect(moved.footprint![3]!.x).toBeGreaterThan(3.3);
    expect(moved.structures).toEqual([{ ...picture, x: moved.footprint![3]!.x }]);
    expect((await drag(true))!.structures).toEqual(moved.structures);
  });
});

const pause = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
const undoKey = (root: HTMLElement) => fireEvent.keyDown(root, { key: "z", code: "KeyZ", metaKey: true });
const lastSave = () => roomMapSaves()[roomMapSaves().length - 1];

describe("RoomMapEditor — a press that is not the left button", () => {
  const area = "area-b";
  const room = {
    furniture: [SOFA],
    tvAnchor: { x: 3, y: 0, width: 1.2, height: 0.1 },
    usbStrips: [{ stripId: "s1", startX: 1, startY: 1, endX: 3, endY: 1, ledCount: 60 }],
    hueChannels: [{ channelIndex: 0, x: 0.5, y: -0.5, z: 0, entertainmentAreaId: area, label: "Lamp" }],
    zones: [{ id: "z", name: "Sofa", entertainmentAreaId: area, centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.4, scaleY: 0.5, scaleZ: 0.8, channelIndices: [] }],
    structures: [
      { id: "lamp", kind: "light" as const, x: 2, y: 3, fixture: "pendant" as const },
      { id: "p", kind: "picture" as const, x: 3, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 },
    ],
  };
  const kinds: [string, () => Element][] = [
    ["a piece", () => document.querySelector('[data-object-id="furniture-sofa"]')!],
    ["the screen", () => document.querySelector('[data-object-id="tv"]')!],
    ["a strip", () => document.querySelector('[data-object-id="usb-s1"] line')!],
    ["a Hue light", () => screen.getByRole("button", { name: "Lamp" })],
    ["a house lamp", () => document.querySelector('[data-object-id="decor-lamp"]')!],
    ["a picture", () => document.querySelector('[data-object-id="picture-p"]')!],
  ];

  // The canvas takes the pointer for its pan, so the piece never heard the release and followed the mouse after it.
  it.each(kinds)("pans over %s with the wheel button, and leaves it behind", async (_what, target) => {
    stored(room, { lastHueAreaId: area });
    await renderEditor();
    await flush();
    const layer = screen.getByTestId("room-map-object-layer");
    const canvas = layer.parentElement!;
    const before = layer.style.transform;
    fireEvent.pointerDown(target(), { button: 1, clientX: 200, clientY: 200, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 260, clientY: 240, pointerId: 1 });
    fireEvent.pointerUp(canvas, { button: 1, clientX: 260, clientY: 240, pointerId: 1 });
    expect(layer.style.transform).not.toBe(before);

    fireEvent.pointerMove(target(), { clientX: 340, clientY: 300, pointerId: 1 });
    expect(document.querySelector("[data-dragging]")).toBeNull();
    fireEvent.pointerUp(target(), { button: 0, clientX: 340, clientY: 300, pointerId: 1 });
    await flush();
    expect(roomMapSaves()).toEqual([]);
  });

  it.each(kinds)("picks %s with the right button, for its menu, and drags nothing", async (_what, target) => {
    stored(room, { lastHueAreaId: area });
    await renderEditor();
    await flush();
    fireEvent.pointerDown(target(), { button: 2, clientX: 200, clientY: 200, pointerId: 1 });
    expect(screen.getByTestId("dock-card")).toBeInTheDocument();
    fireEvent.pointerMove(target(), { clientX: 340, clientY: 300, pointerId: 1 });
    fireEvent.pointerUp(target(), { button: 2, clientX: 340, clientY: 300, pointerId: 1 });
    await flush();
    expect(roomMapSaves()).toEqual([]);
  });
});

describe("RoomMapEditor — a wall dragged", () => {
  const zone = { id: "z", name: "Sofa", entertainmentAreaId: "", centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.4, scaleY: 0.5, scaleZ: 0.8, channelIndices: [0, 1] };
  const light = (channelIndex: number, x: number) => ({ channelIndex, x: x * 0.4, y: 0, z: 0, zoneId: "z", zoneRelativePosition: { x, y: 0, z: 0 } });
  const room = { furniture: [SOFA], zones: [zone], hueChannels: [light(0, -0.95), light(1, 0.95)] };
  const wall = () => screen.getByTestId("room-wall-right");
  const press = () => fireEvent.pointerDown(wall(), { button: 0, clientX: 500, clientY: 200, pointerId: 1 });
  const pull = (clientX: number) => fireEvent.pointerMove(wall(), { clientX, clientY: 200, pointerId: 1 });

  // Out 3 m the zone is no cube until it is made one, and its lights leave it; back, none of that was undone.
  it.each([
    ["Esc", () => fireEvent.keyDown(window, { key: "Escape" })],
    ["the drag itself", () => pull(500)],
  ])("leaves its Hue zones and their lights as they were when %s takes it back", async (_how, back) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    stored(room);
    const { root } = await renderEditor();
    press();
    pull(900);
    await pause(GESTURE_COALESCE_MS);
    expect(lastSave()!.dimensions.widthMeters).toBeGreaterThan(7);
    expect(lastSave()!.zones).not.toEqual(room.zones);

    back();
    fireEvent.pointerUp(wall(), { pointerId: 1 });
    await pause(GESTURE_COALESCE_MS);
    expect(lastSave()).toMatchObject({ dimensions: { widthMeters: 5 }, ...room });
    const saves = roomMapSaves().length;
    undoKey(root);
    await pause(GESTURE_COALESCE_MS);
    expect(roomMapSaves()).toHaveLength(saves);
  });

  it("is one undo step however long it rests on the way", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    stored({ furniture: [SOFA] });
    const { root } = await renderEditor();
    press();
    pull(560);
    await pause(2 * GESTURE_COALESCE_MS);
    pull(620);
    fireEvent.pointerUp(wall(), { pointerId: 1 });
    await pause(GESTURE_COALESCE_MS);
    undoKey(root);
    await pause(GESTURE_COALESCE_MS);
    expect(lastSave()!.dimensions.widthMeters).toBe(5);
  });

  it.each([
    ["an inner wall", "room-wall-3", { clientX: 440, clientY: 200 }, { clientX: 400, clientY: 200 }],
    ["the shape's grip", "room-shape-grip", { clientX: 100, clientY: 200 }, { clientX: 100, clientY: -200 }],
  ])("is one undo step for %s too", async (_what, handle, first, then) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const L = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 2 }, { x: 3, y: 2 }, { x: 3, y: 4 }, { x: 0, y: 4 }];
    stored({ footprint: L });
    const { root } = await renderEditor();
    const grip = () => screen.getByTestId(handle);
    fireEvent.pointerDown(grip(), { button: 0, clientX: 500, clientY: 200, pointerId: 1 });
    fireEvent.pointerMove(grip(), { ...first, pointerId: 1 });
    await pause(2 * GESTURE_COALESCE_MS);
    const resting = lastSave()!.footprint;
    fireEvent.pointerMove(grip(), { ...then, pointerId: 1 });
    fireEvent.pointerUp(grip(), { pointerId: 1 });
    await pause(GESTURE_COALESCE_MS);
    expect(lastSave()!.footprint).not.toEqual(resting);
    undoKey(root);
    await pause(GESTURE_COALESCE_MS);
    expect(lastSave()!.footprint).toEqual(L);
  });
});

describe("RoomMapEditor — a piece the user adds comes in", () => {
  const landing = () => document.querySelectorAll('[class*="landing"]');
  const pieces = () => document.querySelectorAll("[data-furniture-id]");
  const duplicate = async (root: HTMLElement) => {
    fireEvent.keyDown(root, { key: "d", code: "KeyD", ctrlKey: true });
    await flush();
  };

  it("draws a stored room at once", async () => {
    stored({ furniture: [SOFA], tvAnchor: { x: 1, y: 0.2, width: 1.2, height: 0.1 } });
    await renderEditor();
    expect(pieces()).toHaveLength(1);
    expect(landing()).toHaveLength(0);
  });

  it("scales the drawing of a duplicate alone, its box in place and carried from the first frame", async () => {
    stored({ furniture: [SOFA] });
    const { root } = await renderEditor();
    const sofa = canvasSofa();
    fireEvent.pointerDown(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    await duplicate(root);

    expect(pieces()).toHaveLength(2);
    expect(landing()).toHaveLength(1);
    const added = landing()[0]!.closest<HTMLElement>("[data-furniture-id]")!;
    expect(added.dataset.furnitureId).not.toBe("sofa");
    expect(added.className).not.toMatch(/landing/);
    expect(added.style.transform).toBe("rotate(0deg)");

    fireEvent.pointerDown(added, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(added, { clientX: 180, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(added, { clientX: 180, clientY: 100, pointerId: 1 });
    await flush();
    const saves = roomMapSaves();
    expect(saves[saves.length - 1]!.furniture[1]!.x).toBeCloseTo(saves[saves.length - 2]!.furniture[1]!.x + 1, 10);
  });

  it("plays once: not again when its drawing has landed, nor when undo or redo draws it", async () => {
    stored({ furniture: [SOFA] });
    const { root } = await renderEditor();
    const sofa = canvasSofa();
    fireEvent.pointerDown(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    await duplicate(root);
    fireEvent.animationEnd(landing()[0]!);
    expect(landing()).toHaveLength(0);

    fireEvent.keyDown(root, { key: "z", code: "KeyZ", ctrlKey: true });
    await flush();
    expect(pieces()).toHaveLength(1);
    fireEvent.keyDown(root, { key: "Z", code: "KeyZ", ctrlKey: true, shiftKey: true });
    await flush();
    expect(pieces()).toHaveLength(2);
    expect(landing()).toHaveLength(0);
  });
});

describe("a TV and a strip the user adds", () => {
  const landing = () => document.querySelectorAll('[class*="landing"]');

  it("scale their drawing, not what takes the pointer", () => {
    const shared = { pxPerMeter: 100, selected: true, added: true, onSelect: () => {}, onChange: () => {} };
    const tv = render(<TvAnchorObject {...shared} placement={{ x: 1, y: 0.2, width: 1.2, height: 0.1 }} gridStepPx={50} snapEnabled={false} />);
    expect(landing()).toHaveLength(1);
    expect(tv.container.querySelector('[data-object-id="tv"]')!.className).not.toMatch(/landing/);
    tv.unmount();

    render(<UsbStripObject {...shared} placement={{ stripId: "s", startX: 1, startY: 1, endX: 3, endY: 1, ledCount: 60 }} />);
    expect(landing()).toHaveLength(1);
    expect(landing()[0]!.querySelectorAll("line")).toHaveLength(0);
  });
});

describe("RoomMapEditor — a held arrow key is one undo step and one save", () => {
  it("coalesces the auto-repeats and writes once the key goes quiet", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    stored({ furniture: [SOFA] });
    const { root } = await renderEditor();
    const sofa = canvasSofa();
    fireEvent.pointerDown(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    expect(roomMapSaves()).toHaveLength(0);

    fireEvent.keyDown(root, { key: "ArrowRight" });
    // The OS waits before its first auto-repeat.
    act(() => vi.advanceTimersByTime(400));
    for (let i = 0; i < 15; i++) {
      fireEvent.keyDown(root, { key: "ArrowRight", repeat: true });
      act(() => vi.advanceTimersByTime(30));
    }
    fireEvent.keyUp(root, { key: "ArrowRight" });
    expect(roomMapSaves()).toHaveLength(0);

    await act(async () => {
      vi.advanceTimersByTime(GESTURE_COALESCE_MS);
    });
    expect(roomMapSaves()).toHaveLength(1);
    expect(roomMapSaves()[0]?.furniture[0]?.x).toBeCloseTo(1 + 16 * 0.1, 10);

    fireEvent.keyDown(root, { key: "z", code: "KeyZ", metaKey: true });
    await flush();
    expect(roomMapSaves()).toHaveLength(2);
    expect(roomMapSaves()[1]?.furniture[0]?.x).toBe(1);

    fireEvent.keyDown(root, { key: "z", code: "KeyZ", metaKey: true });
    await flush();
    expect(roomMapSaves()).toHaveLength(2);
  });
});

describe("RoomMapEditor — the zones the plan outlines", () => {
  const zone = (id: string, entertainmentAreaId: string, centerX: number) => ({ id, name: id, entertainmentAreaId, centerX, centerY: 0, centerZ: 0, scaleX: 0.2, scaleY: 0.25, scaleZ: 0.4, channelIndices: [] });
  const outlines = () => [...document.querySelectorAll<HTMLElement>("div")].filter((el) => el.style.zIndex === "17").map((el) => el.style.left);
  const show = async (shown: boolean) => {
    const bound = { channelIndex: 0, x: 0, y: 0, z: 0, entertainmentAreaId: "a", label: "Lamp", zoneId: "far", zoneRelativePosition: { x: 0, y: 0, z: 0 } };
    stored(
      { furniture: [SOFA], zones: [zone("near", "a", -0.5), zone("far", "b", 0.5)], hueChannels: [bound] },
      { lastHueAreaId: "a", roomMapShowHueZones: shown },
    );
    await renderEditor();
    await flush();
  };

  // The 3D room and the dock show the area's alone, and another area's box cannot be picked.
  it("are the shown area's alone, though a light bound to another's still stands in it", async () => {
    await show(true);
    expect(outlines()).toEqual(["60px"]);
    expect(screen.getByRole("button", { name: "Lamp" }).parentElement!.style.left).toBe("300px");
  });

  it("are none with the zones switched off", async () => {
    await show(false);
    expect(outlines()).toEqual([]);
  });
});

describe("RoomMapEditor — a light set on what is under it", () => {
  const DESK = { id: "desk", type: "table" as const, variant: "desk" as const, x: 2, y: 1.5, width: 1, height: 1 };
  const DESK_TOP = 0.755;
  const area = "area-b";
  /** On the plan 1 m left of the desk's middle, `metres` off the floor. */
  const lamp = (metres: number) => ({ channelIndex: 0, x: -0.4, y: 0, z: (metres / 2.5) * 2 - 1, zOrigin: "user" as const, entertainmentAreaId: area, label: "Lamp" });
  const heightOf = (map: RoomMapConfig) => ((resolveHueChannelWorldZ(map.hueChannels[0]!, map.zones) + 1) / 2) * 2.5;
  const dot = () => screen.getByRole("button", { name: "Lamp" });

  it.each([
    ["the floor", 0],
    ["under the desk's top", 0.5],
  ])("stands on the desk an arrow key takes it over, and is back at %s past it", async (_from, metres) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    stored({ furniture: [DESK], hueChannels: [lamp(metres)] }, { lastHueAreaId: area });
    const { root } = await renderEditor();
    fireEvent.click(dot());
    fireEvent.keyDown(root, { key: "ArrowRight" });
    for (let i = 1; i < 8; i++) fireEvent.keyDown(root, { key: "ArrowRight", repeat: true });
    await pause(GESTURE_COALESCE_MS);
    expect(lastSave()!.hueChannels[0]!.x).toBeCloseTo(0, 6);
    expect(heightOf(lastSave()!)).toBeCloseTo(DESK_TOP, 6);

    for (let i = 0; i < 8; i++) fireEvent.keyDown(root, { key: "ArrowRight", repeat: true });
    await pause(GESTURE_COALESCE_MS);
    expect(lastSave()!.hueChannels[0]!.x).toBeCloseTo(0.4, 6);
    expect(heightOf(lastSave()!)).toBeCloseTo(metres, 6);
  });

  // It joined at the height it had on the floor, inside the desk, where the same drop in 3D stands on it.
  it("joins a drawn zone at the desk's height when it is dropped on the desk in it", async () => {
    const zone = { id: "z", name: "Desk", entertainmentAreaId: area, centerX: 0, centerY: 0, centerZ: -0.2, scaleX: 0.4, scaleY: 0.5, scaleZ: 0.8, channelIndices: [] };
    stored({ furniture: [DESK], zones: [zone], hueChannels: [lamp(0)] }, { lastHueAreaId: area, roomMapShowHueZones: true });
    await renderEditor();
    await flush();
    const press = { clientX: 300, clientY: 300, pointerId: 1 };
    fireEvent.pointerDown(dot(), { ...press, button: 0 });
    fireEvent.pointerMove(dot(), { ...press, clientX: 380 });
    fireEvent.pointerUp(dot(), { ...press, clientX: 380 });
    await flush();
    expect(lastSave()!.hueChannels[0]!.zoneId).toBe("z");
    expect(heightOf(lastSave()!)).toBeCloseTo(DESK_TOP, 6);
  });

  // Forgetting a bridge keeps the lights of every area on the map with none of them the one shown.
  it("moves the light dragged, not another area's with its number, and keeps its height over bare floor", async () => {
    const onDesk = { ...lamp(DESK_TOP), x: 0, label: "Desk lamp" };
    const high = { ...lamp(1.6), x: -0.8, y: 0.6, entertainmentAreaId: "area-a", label: "High lamp" };
    stored({ furniture: [DESK], hueChannels: [onDesk, high] });
    await renderEditor();
    const dragged = screen.getByRole("button", { name: "High lamp" });
    const press = { clientX: 300, clientY: 300, pointerId: 1 };
    fireEvent.pointerDown(dragged, { ...press, button: 0 });
    fireEvent.pointerMove(dragged, { ...press, clientX: 340 });
    fireEvent.pointerUp(dragged, { ...press, clientX: 340 });
    await flush();
    const [desk, moved] = lastSave()!.hueChannels;
    expect(desk).toEqual(onDesk);
    expect(moved!.x).toBeGreaterThan(high.x);
    expect(moved!.z).toBe(high.z);
  });
});

// `hue-<index>` names no area, so the dock and its inspector have to read
// the one area the canvas draws. See docs/architecture/room-map.md.
describe("RoomMapEditor — the dock and its card show the viewed area only", () => {
  it("lists, inspects and reports the viewed area's channel 0, not another area's", async () => {
    stored(
      {
        tvAnchor: { x: 2, y: 0.3, width: 1, height: 0.1 },
        hueChannels: [
          { channelIndex: 0, x: -0.5, y: 0, z: 0, entertainmentAreaId: "area-a", label: "Lamp A" },
          { channelIndex: 0, x: 0.5, y: 0, z: 0, entertainmentAreaId: "area-b", label: "Lamp B" },
        ],
      },
      { lastHueAreaId: "area-b" },
    );
    await renderEditor();
    await flush();

    fireEvent.click(screen.getByRole("button", { name: "roomMap:dock.objects" }));
    const list = within(await screen.findByRole("dialog", { name: "roomMap:dock.objects" }));
    expect(list.queryByRole("button", { name: "Lamp A" })).toBeNull();
    fireEvent.click(list.getByRole("button", { name: "Lamp B" }));
    expect(screen.queryByText("Lamp A")).toBeNull();

    // Cube x 0.5 is three quarters across the 5 m room; area A's channel 0 would read 1.25.
    fireEvent.click(screen.getByTestId("dock-more"));
    const x = screen.getByRole("spinbutton", { name: "roomMap:inspector.xLabel" }) as HTMLInputElement;
    expect(x.value).toBe("3.75");
  });
});

describe("RoomMapEditor — stepping a typed position is one undo step and one save", () => {
  it("coalesces a run of arrow steps in a Hue light's X field", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    stored(
      {
        tvAnchor: { x: 2, y: 0.3, width: 1, height: 0.1 },
        hueChannels: [{ channelIndex: 0, x: 0.5, y: 0, z: 0, entertainmentAreaId: "area-b", label: "Lamp B" }],
      },
      { lastHueAreaId: "area-b" },
    );
    const { root } = await renderEditor();
    await flush();
    // The light's dot on the plan.
    fireEvent.click(screen.getByRole("button", { name: "Lamp B" }));

    fireEvent.click(screen.getByTestId("dock-more"));
    const x = screen.getByRole("spinbutton", { name: "roomMap:inspector.xLabel" }) as HTMLInputElement;
    fireEvent.focus(x);
    for (let i = 0; i < 5; i++) {
      fireEvent.keyDown(x, { key: "ArrowUp" });
      act(() => vi.advanceTimersByTime(60));
    }
    expect(roomMapSaves()).toHaveLength(0);

    await act(async () => {
      vi.advanceTimersByTime(GESTURE_COALESCE_MS);
    });
    expect(roomMapSaves()).toHaveLength(1);
    // Five 5 cm steps across a 5 m room are 0.1 of the cube.
    expect(roomMapSaves()[0]?.hueChannels[0]?.x).toBeCloseTo(0.6, 6);

    fireEvent.keyDown(root, { key: "z", code: "KeyZ", metaKey: true });
    await flush();
    expect(roomMapSaves()).toHaveLength(2);
    expect(roomMapSaves()[1]?.hueChannels[0]?.x).toBe(0.5);
  });
});

describe("RoomMapEditor — a light chosen as a ceiling light goes up in the same step", () => {
  it("writes the fixture and the height in one save, and one undo takes both back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    stored(
      {
        tvAnchor: { x: 2, y: 0.3, width: 1, height: 0.1 },
        hueChannels: [{ channelIndex: 0, x: 0.5, y: 0, z: -1, zOrigin: "user", entertainmentAreaId: "area-b", label: "Lamp B" }],
      },
      { lastHueAreaId: "area-b" },
    );
    const { root } = await renderEditor();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Lamp B" }));

    fireEvent.click(screen.getByTestId("dock-more"));
    fireEvent.click(screen.getByRole("button", { name: /^roomMap:inspector\.modelLabel: / }));
    fireEvent.click(screen.getByRole("option", { name: "roomMap:view.family.ceiling" }));
    act(() => vi.advanceTimersByTime(200));
    await act(async () => {
      vi.advanceTimersByTime(GESTURE_COALESCE_MS);
    });
    expect(roomMapSaves()).toHaveLength(1);
    expect(roomMapSaves()[0]?.hueChannels[0]).toMatchObject({ fixture: "ceiling", z: 1, zOrigin: "user" });

    fireEvent.keyDown(root, { key: "z", code: "KeyZ", metaKey: true });
    await flush();
    expect(roomMapSaves()[1]?.hueChannels[0]).toMatchObject({ z: -1 });
    expect(roomMapSaves()[1]?.hueChannels[0]?.fixture).toBeUndefined();
  });
});

describe("RoomMapEditor — a desk's shape and legs are an undo step each", () => {
  it("takes in the desk beside it, gives both back on undo, and keeps two quick picks apart", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const side = { id: "side", type: "table" as const, variant: "desk" as const, x: 1, y: 0, width: 0.6, height: 1.3, label: "Side" };
    const main = { id: "main", type: "table" as const, variant: "desk" as const, x: 1.6, y: 0, width: 1.4, height: 0.7, label: "Main" };
    stored({ furniture: [side, main] });
    const { root } = await renderEditor();
    const desk = root.querySelector<HTMLElement>("[data-furniture-id=main]")!;
    fireEvent.pointerDown(desk, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerUp(desk, { clientX: 0, clientY: 0, pointerId: 1 });
    await flush();
    const pick = (testId: string, name: string) => {
      fireEvent.click(screen.getByTestId(testId));
      fireEvent.click(screen.getByRole("option", { name }));
      // Lands after the list's short exit; well inside the time two edits of one field join.
      act(() => vi.advanceTimersByTime(200));
    };
    const undo = async () => {
      fireEvent.keyDown(root, { key: "z", code: "KeyZ", metaKey: true });
      await flush();
    };
    const drawn = () => [...root.querySelectorAll<HTMLElement>("[data-furniture-id]")].map((el) => el.dataset.furnitureId).sort();

    pick("desk-shape", "roomMap:inspector.deskJoins");
    expect(drawn()).toEqual(["main"]);
    pick("desk-legs", "roomMap:inspector.deskLegs.wood");
    pick("desk-legs", "roomMap:inspector.deskLegs.lift");
    await undo();
    expect(screen.getByTestId("desk-legs")).toHaveAccessibleName(/deskLegs\.wood$/);
    await undo();
    expect(screen.getByTestId("desk-legs")).toHaveAccessibleName(/deskLegs\.frame$/);
    expect(drawn()).toEqual(["main"]);
    await undo();
    expect(drawn()).toEqual(["main", "side"]);
    await flush();
    expect(roomMapSaves().pop()?.furniture).toEqual([side, main]);
  });
});

describe("canvas objects are memoised", () => {
  // The editor keeps their callbacks stable so a pan commit re-renders none of
  // them; that is worth nothing if the components themselves are not memos.
  it.each([
    ["FurnitureObject", FurnitureObject],
    ["TvAnchorObject", TvAnchorObject],
    ["UsbStripObject", UsbStripObject],
    ["HueChannelOverlay", HueChannelOverlay],
  ])("%s", (_name, component) => {
    expect((component as unknown as { $$typeof: symbol }).$$typeof).toBe(Symbol.for("react.memo"));
  });
});

describe("RoomMapEditor — several pieces at once", () => {
  const CHAIR = { id: "chair", type: "chair" as const, x: 3, y: 2, width: 0.6, height: 0.6, label: "Chair" };
  const piece = (id: string) => document.querySelector(`[data-furniture-id="${id}"]`) as HTMLElement;
  const press = (id: string, shiftKey = false) => {
    fireEvent.pointerDown(piece(id), { clientX: 100, clientY: 100, pointerId: 1, shiftKey });
    fireEvent.pointerUp(piece(id), { clientX: 100, clientY: 100, pointerId: 1, shiftKey });
  };

  it("moves every piece ⇧-clicked into the selection with one drag, as one save", async () => {
    stored({ furniture: [SOFA, CHAIR] });
    await renderEditor();
    fireEvent.pointerDown(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerDown(piece("chair"), { clientX: 300, clientY: 100, pointerId: 2, shiftKey: true });
    fireEvent.pointerUp(piece("chair"), { clientX: 300, clientY: 100, pointerId: 2, shiftKey: true });
    await flush();

    fireEvent.pointerDown(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 3 });
    fireEvent.pointerMove(piece("sofa"), { clientX: 180, clientY: 100, pointerId: 3, altKey: true });
    fireEvent.pointerUp(piece("sofa"), { clientX: 180, clientY: 100, pointerId: 3, altKey: true });
    await flush();

    const saves = roomMapSaves();
    const last = saves[saves.length - 1];
    expect(roomMapSaves()).toHaveLength(1);
    const sofa = last?.furniture.find((f) => f.id === "sofa");
    const chair = last?.furniture.find((f) => f.id === "chair");
    expect(sofa!.x - SOFA.x).toBeCloseTo(chair!.x - CHAIR.x);
    expect(sofa!.x).toBeGreaterThan(SOFA.x);
  });

  // A desk dragged with its monitor and its strip left both behind: only furniture grouped.
  it("carries the TV and a strip in the selection along with the piece dragged", async () => {
    const TV = { x: 1, y: 0.1, width: 1.2, height: 0.1 };
    const STRIP = { stripId: "s1", startX: 1, startY: 0.2, endX: 2, endY: 0.2, ledCount: 60 };
    const FAR = { stripId: "s2", startX: 0, startY: 3, endX: 1, endY: 3, ledCount: 60 };
    stored({ furniture: [SOFA], tvAnchor: TV, usbStrips: [STRIP, FAR] });
    await renderEditor();
    const tv = document.querySelector('[data-object-id="tv"]') as HTMLElement;
    fireEvent.pointerDown(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.keyDown(window, { key: "Shift", shiftKey: true });
    fireEvent.pointerDown(tv, { clientX: 200, clientY: 20, pointerId: 2 });
    fireEvent.pointerUp(tv, { clientX: 200, clientY: 20, pointerId: 2 });
    fireEvent.keyUp(window, { key: "Shift", shiftKey: false });
    await flush();

    fireEvent.pointerDown(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 3 });
    fireEvent.pointerMove(piece("sofa"), { clientX: 180, clientY: 100, pointerId: 3, altKey: true });
    fireEvent.pointerUp(piece("sofa"), { clientX: 180, clientY: 100, pointerId: 3, altKey: true });
    await flush();

    const saves = roomMapSaves();
    const last = saves[saves.length - 1]!;
    const moved = last.furniture[0]!.x - SOFA.x;
    expect(moved).toBeGreaterThan(0);
    expect(last.tvAnchor!.x - TV.x).toBeCloseTo(moved);
    // The screen's backlight goes behind it, as on a drag of the TV alone; a strip elsewhere stays.
    expect(stripCentre(last.usbStrips[0]!)).toEqual({ x: expect.closeTo(TV.x + 0.6 + moved), y: expect.closeTo(0.15) });
    expect(last.usbStrips[1]!.startX).toBe(FAR.startX);
  });

  it("adds a Hue light and a strip to the selection on a ⇧-click, and drags them along", async () => {
    const STRIP = { stripId: "s1", startX: 3, startY: 3, endX: 4, endY: 3, ledCount: 60 };
    stored(
      { furniture: [SOFA], usbStrips: [STRIP], hueChannels: [{ channelIndex: 0, x: 0.5, y: 0, z: 0, entertainmentAreaId: "area-b", label: "Lamp B" }] },
      { lastHueAreaId: "area-b" },
    );
    await renderEditor();
    await flush();
    fireEvent.pointerDown(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 1 });
    const dot = screen.getByRole("button", { name: "Lamp B" });
    const strip = document.querySelector('[data-object-id="usb-s1"] line') as Element;
    fireEvent.keyDown(window, { key: "Shift", shiftKey: true });
    for (const [target, pointerId] of [[dot, 2], [strip, 3]] as const) {
      fireEvent.pointerDown(target, { clientX: 200, clientY: 200, pointerId, shiftKey: true });
      fireEvent.pointerUp(target, { clientX: 200, clientY: 200, pointerId, shiftKey: true });
      fireEvent.click(target, { detail: 1, shiftKey: true });
    }
    fireEvent.keyUp(window, { key: "Shift", shiftKey: false });
    await flush();

    fireEvent.pointerDown(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 4 });
    fireEvent.pointerMove(piece("sofa"), { clientX: 180, clientY: 100, pointerId: 4, altKey: true });
    fireEvent.pointerUp(piece("sofa"), { clientX: 180, clientY: 100, pointerId: 4, altKey: true });
    await flush();
    const saves = roomMapSaves();
    const last = saves[saves.length - 1]!;
    expect(last.furniture[0]!.x).toBeGreaterThan(SOFA.x);
    expect(last.hueChannels[0]!.x).toBeGreaterThan(0.5);
    expect(last.usbStrips[0]!.startX).toBeGreaterThan(STRIP.startX);
  });

  // It followed the pointer all the way once and jumped back as it was let go; then it stayed behind.
  it("takes a house lamp in the selection along, on the way and as it lands", async () => {
    stored({ furniture: [SOFA, CHAIR], structures: [{ id: "lamp", kind: "light", x: 2, y: 1, fixture: "pendant" }] });
    await renderEditor();
    const lamp = document.querySelector<HTMLElement>('[data-object-id="decor-lamp"]')!;
    fireEvent.pointerDown(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 1 });
    for (const [target, pointerId] of [[lamp, 2], [piece("chair"), 3]] as const) {
      fireEvent.pointerDown(target, { clientX: 200, clientY: 100, pointerId, shiftKey: true });
      fireEvent.pointerUp(target, { clientX: 200, clientY: 100, pointerId, shiftKey: true });
    }
    await flush();
    fireEvent.pointerDown(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 4 });
    fireEvent.pointerMove(piece("sofa"), { clientX: 180, clientY: 100, pointerId: 4, altKey: true });
    expect(piece("chair").style.translate).not.toBe("");
    expect(lamp.style.translate).toBe(piece("chair").style.translate);
    fireEvent.pointerUp(piece("sofa"), { clientX: 180, clientY: 100, pointerId: 4, altKey: true });
    await flush();
    expect(lamp.style.translate).toBe("");
    const last = roomMapSaves()[roomMapSaves().length - 1]!;
    const moved = last.furniture[0]!.x - SOFA.x;
    expect(moved).toBeGreaterThan(0);
    expect((last.structures![0] as { x: number }).x).toBeCloseTo(2 + moved);
  });

  it("takes what stands on a desk along, on the way and as it lands", async () => {
    const DESK = { id: "desk", type: "table" as const, variant: "desk" as const, x: 1.8, y: 0, width: 1.4, height: 0.7 };
    stored({ furniture: [DESK, CHAIR], tvAnchor: { x: 2.2, y: 0.115, width: 0.598, height: 0.05, screenKind: "monitor" } });
    await renderEditor();
    press("desk");
    press("chair", true);
    await flush();
    const screenThere = document.querySelector<HTMLElement>('[data-object-id="tv"]')!;
    fireEvent.pointerDown(piece("chair"), { clientX: 100, clientY: 100, pointerId: 4 });
    fireEvent.pointerMove(piece("chair"), { clientX: 180, clientY: 100, pointerId: 4, altKey: true });
    expect(piece("desk").style.translate).not.toBe("");
    expect(screenThere.style.translate).toBe(piece("desk").style.translate);
    fireEvent.pointerUp(piece("chair"), { clientX: 180, clientY: 100, pointerId: 4, altKey: true });
    await flush();
    const last = roomMapSaves()[roomMapSaves().length - 1]!;
    expect(last.furniture[0]!.x).toBeGreaterThan(DESK.x);
    expect(last.tvAnchor!.x - 2.2).toBeCloseTo(last.furniture[0]!.x - DESK.x);
  });

  it("keeps a locked one still while the rest are dragged", async () => {
    stored({ furniture: [SOFA, CHAIR, { ...CHAIR, id: "stool", x: 4, locked: true }] });
    await renderEditor();
    press("sofa");
    press("chair", true);
    press("stool", true);
    await flush();
    fireEvent.pointerDown(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 4 });
    fireEvent.pointerMove(piece("sofa"), { clientX: 180, clientY: 100, pointerId: 4, altKey: true });
    expect([piece("chair").style.translate !== "", piece("stool").style.translate]).toEqual([true, ""]);
    fireEvent.pointerUp(piece("sofa"), { clientX: 180, clientY: 100, pointerId: 4, altKey: true });
  });

  // The rest of the group went with it, and only the one taken away stayed selected.
  it("takes one away with a second ⇧-click and keeps the rest", async () => {
    stored({ furniture: [SOFA, CHAIR, { ...CHAIR, id: "stool", x: 4 }] });
    await renderEditor();
    press("sofa");
    press("chair", true);
    press("stool", true);
    await flush();
    expect(piece("sofa").className).toMatch(/grouped/);
    press("stool", true);
    await flush();
    expect(screen.getByTestId("dock-card-name")).toHaveTextContent("roomMap:dock.groupSelected");
    expect(piece("chair")).toHaveAttribute("data-selected");
    expect(piece("sofa").className).toMatch(/grouped/);
    expect(piece("stool").className).not.toMatch(/grouped/);
  });

  it("moves them all with the arrows as far as the first wall, a held key one step to undo", async () => {
    stored({ furniture: [SOFA, CHAIR] });
    const { root } = await renderEditor();
    press("sofa");
    press("chair", true);
    await flush();
    const at = () => roomMapSaves()[roomMapSaves().length - 1]!.furniture.map((f) => [f.x, f.y]);
    fireEvent.keyDown(root, { key: "ArrowRight" });
    for (let i = 0; i < 3; i++) fireEvent.keyDown(root, { key: "ArrowRight", repeat: true });
    fireEvent.keyDown(root, { key: "ArrowRight", shiftKey: true, repeat: true });
    await act(async () => new Promise((resolve) => setTimeout(resolve, GESTURE_COALESCE_MS + 50)));
    // The chair, 0.6 m wide, stops at the wall 5 m off, and the sofa as far behind it as before.
    expect(at()).toEqual([[2.4, 2], [4.4, 2]]);
    fireEvent.keyDown(root, { key: "z", code: "KeyZ", ctrlKey: true });
    await flush();
    expect(at()).toEqual([[1, 2], [3, 2]]);
  });

  it("opens no menu for the selection on a right-click on empty ground", async () => {
    stored({ furniture: [SOFA] });
    await renderEditor();
    fireEvent.pointerDown(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.contextMenu(screen.getByTestId("room-map-object-layer"));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.contextMenu(piece("sofa"));
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("deletes the whole selection with Delete", async () => {
    stored({ furniture: [SOFA, CHAIR] });
    const { root } = await renderEditor();
    fireEvent.pointerDown(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(piece("sofa"), { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerDown(piece("chair"), { clientX: 300, clientY: 100, pointerId: 2, shiftKey: true });
    fireEvent.pointerUp(piece("chair"), { clientX: 300, clientY: 100, pointerId: 2, shiftKey: true });
    await flush();
    fireEvent.keyDown(root, { key: "Delete", code: "Delete" });
    await flush();
    const saves = roomMapSaves();
    expect(saves[saves.length - 1]?.furniture).toEqual([]);
  });
});

describe("RoomMapEditor — what stands on a desk and under it", () => {
  it("draws a speaker over its desk, whatever its own height, and a computer under it within reach of a press", async () => {
    const at = (id: string, over: object) => ({ id, type: "other" as const, x: 1.1, y: 0.1, width: 0.17, height: 0.2, ...over });
    stored({
      furniture: [
        at("pc", { variant: "computer", x: 2.2, width: 0.22, height: 0.45 }),
        at("speaker", { variant: "speaker", topMeters: 0.2 }),
        { id: "desk", type: "table", variant: "desk", x: 1, y: 0, width: 1.6, height: 0.7 },
      ],
    });
    await renderEditor();
    expect([...document.querySelectorAll("[data-furniture-id]")].map((el) => el.getAttribute("data-furniture-id"))).toEqual(["desk", "speaker", "pc"]);
  });
});

describe("RoomMapEditor — deleting several", () => {
  const CHAIR = { id: "chair", type: "chair" as const, x: 3, y: 2, width: 1, height: 1, label: "Seat" };
  const TABLE = { id: "table", type: "table" as const, x: 0, y: 0, width: 1, height: 1, label: "Bar", locked: true };
  const piece = (id: string) => document.querySelector(`[data-furniture-id="${id}"]`) as HTMLElement;
  const press = (id: string, shiftKey = false) => {
    fireEvent.pointerDown(piece(id), { clientX: 100, clientY: 100, pointerId: 1, shiftKey });
    fireEvent.pointerUp(piece(id), { clientX: 100, clientY: 100, pointerId: 1, shiftKey });
  };
  const left = () => roomMapSaves()[roomMapSaves().length - 1]?.furniture.map((f) => f.id);

  // The card showed the last piece's bin, which took that one alone while Delete took them all.
  it.each([
    ["the card's bin", () => fireEvent.click(screen.getByTestId("dock-delete-all"))],
    ["Delete", (root: HTMLElement) => fireEvent.keyDown(root, { key: "Delete", code: "Delete" })],
    [
      "the menu",
      () => {
        fireEvent.contextMenu(piece("chair"));
        fireEvent.click(screen.getByRole("menuitem", { name: /dock\.deleteAll/ }));
      },
    ],
  ] as [string, (root: HTMLElement) => void][])("takes every one that is not locked with %s, and one undo brings them back", async (_way, remove) => {
    stored({ furniture: [SOFA, CHAIR, TABLE] });
    const { root } = await renderEditor();
    press("sofa");
    press("table", true);
    press("chair", true);
    await flush();
    expect(screen.getByTestId("dock-card-name")).toHaveTextContent("roomMap:dock.groupSelected");
    remove(root);
    await flush();
    expect(left()).toEqual(["table"]);
    fireEvent.keyDown(root, { key: "z", code: "KeyZ", ctrlKey: true });
    await flush();
    expect(left()).toEqual(["sofa", "chair", "table"]);
  });
});

describe("RoomMapEditor — a house light", () => {
  const LAMP = { id: "dining", kind: "light" as const, x: 2, y: 2, fixture: "pendant" as const };
  const lamps = () => roomMapSaves()[roomMapSaves().length - 1]?.structures;
  const lamp = () => document.querySelector('[data-object-id="decor-dining"]') as HTMLElement;
  const press = () => {
    fireEvent.pointerDown(lamp(), { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(lamp(), { clientX: 100, clientY: 100, pointerId: 1 });
  };

  it("is deleted with the Delete key, and undo brings it back", async () => {
    stored({ structures: [LAMP] });
    const { root } = await renderEditor();
    press();
    await flush();
    fireEvent.keyDown(root, { key: "Delete", code: "Delete" });
    await flush();
    expect(lamps()).toEqual([]);
    fireEvent.keyDown(root, { key: "z", code: "KeyZ", ctrlKey: true });
    await flush();
    expect(lamps()).toEqual([LAMP]);
  });

  it("is deleted from its right-click menu", async () => {
    stored({ structures: [LAMP] });
    await renderEditor();
    fireEvent.contextMenu(lamp());
    fireEvent.click(screen.getByRole("menuitem", { name: /contextMenu\.delete/ }));
    await flush();
    expect(lamps()).toEqual([]);
  });
});

describe("RoomMapEditor — the room's floor and walls", () => {
  // Rust refuses a TV whose centre lies outside the room, and room-aware sampling went quiet.
  it("pushes the TV, pieces and strips back inside when the room is made narrower", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    stored({
      dimensions: { widthMeters: 6, depthMeters: 4, heightMeters: 2.6 },
      tvAnchor: { x: 4.8, y: 0, width: 1.2, height: 0.1 },
      furniture: [{ ...SOFA, x: 5 }],
      usbStrips: [{ stripId: "s1", startX: 5, startY: 3, endX: 6, endY: 3, ledCount: 60 }],
    });
    await renderEditor();
    fireEvent.click(screen.getByTestId("dock-room"));
    await flush();
    const width = screen.getByTestId("room-width");
    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: "4" } });
    fireEvent.keyDown(width, { key: "Enter" });
    // A size's steps are one gesture: the save waits for it to go quiet.
    await pause(GESTURE_COALESCE_MS);
    const saves = roomMapSaves();
    const last = saves[saves.length - 1]!;
    expect(last.dimensions.widthMeters).toBe(4);
    expect(last.tvAnchor!.x + last.tvAnchor!.width).toBeLessThanOrEqual(4);
    expect(last.furniture[0]!.x + last.furniture[0]!.width).toBeLessThanOrEqual(4);
    expect(Math.max(last.usbStrips[0]!.startX, last.usbStrips[0]!.endX)).toBeLessThanOrEqual(4);
  });

  // A newer build's floor must survive this build picking a wall colour.
  it("writes the surface picked over what is stored, keeping a floor it does not know", async () => {
    stored({ furniture: [SOFA], surfaces: { floor: "marble", walls: "sage" } as unknown as RoomMapConfig["surfaces"] });
    await renderEditor();
    fireEvent.click(screen.getByTestId("dock-room"));
    await flush();
    fireEvent.click(await screen.findByRole("radio", { name: "roomMap:surfaces.walls.clay" }));
    // Swatch picks are one gesture: the save waits for it to go quiet.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
    });
    const saves = roomMapSaves();
    expect(saves[saves.length - 1]?.surfaces).toEqual({ floor: "marble", walls: "clay" });
  });
});

describe("RoomMapEditor — a strip's points", () => {
  const DOOR = { stripId: "s1", startX: 1, startY: 0.5, corners: [{ x: 1, y: 0.5 }, { x: 2, y: 0.5 }], endX: 2, endY: 0.5, mountHeightMeters: 0, rises: [2, 2, 0], ledCount: 120 };
  const point = (n: number) => document.querySelector(`[data-strip-point="${n}"]`) as Element;
  const press = (el: Element) => {
    fireEvent.pointerDown(el, { clientX: 200, clientY: 200, pointerId: 1, button: 0 });
    fireEvent.pointerUp(el, { clientX: 200, clientY: 200, pointerId: 1 });
  };
  const card = (label: string) => screen.queryByRole("spinbutton", { name: `roomMap:inspector.${label}` });
  const saved = async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
    });
    const saves = roomMapSaves();
    return saves[saves.length - 1]?.usbStrips;
  };

  it("sets a picked corner's height, one undo step, and lets go of the corner before the strip", async () => {
    stored({ usbStrips: [DOOR] });
    const { root } = await renderEditor();
    press(point(0));
    await flush();
    expect(card("heightLabel")).not.toBeNull();
    press(point(0));
    await flush();
    fireEvent.focus(card("usbCornerHeightLabel")!);
    fireEvent.change(card("usbCornerHeightLabel")!, { target: { value: "1.5" } });
    fireEvent.keyDown(card("usbCornerHeightLabel")!, { key: "Enter" });
    expect((await saved())![0]).toMatchObject({ rises: [1.5, 2, 0], mountHeightMeters: 0 });
    fireEvent.keyDown(root, { key: "z", code: "KeyZ", metaKey: true });
    expect((await saved())![0]).toMatchObject({ rises: [2, 2, 0] });
    fireEvent.keyDown(root, { key: "Escape" });
    expect(card("heightLabel")).not.toBeNull();
    fireEvent.keyDown(root, { key: "Escape" });
    expect(card("heightLabel")).toBeNull();
  });

  it("deletes the picked corner, not the strip, and nothing for an end", async () => {
    stored({ usbStrips: [DOOR] });
    const { root } = await renderEditor();
    press(point(3));
    await flush();
    press(point(3));
    press(point(3));
    await flush();
    expect(card("usbEndHeightLabel")).not.toBeNull();
    fireEvent.keyDown(root, { key: "Delete" });
    expect(document.querySelectorAll("[data-strip-corner]")).toHaveLength(2);
    press(point(3));
    await flush();
    fireEvent.keyDown(root, { key: "Delete" });
    // Held a little long, the key went on to the strip.
    fireEvent.keyDown(root, { key: "Delete", repeat: true });
    fireEvent.keyDown(root, { key: "Backspace", repeat: true });
    expect((await saved())![0]).toMatchObject({ corners: [{ x: 1, y: 0.5 }], rises: [2, 0] });
    // The corner gone, the key is the strip's again.
    fireEvent.keyDown(root, { key: "Delete" });
    expect(await saved()).toEqual([]);
  });

  it("goes from point to point with Enter and moves the one it is on with the arrows, one undo step held", async () => {
    stored({ usbStrips: [DOOR] });
    const { root } = await renderEditor();
    press(point(0));
    await flush();
    const key = (name: string, more = {}) => fireEvent.keyDown(root, { key: name, ...more });
    key("Enter");
    expect(card("usbStartHeightLabel")).not.toBeNull();
    key("Enter");
    expect(card("usbCornerHeightLabel")).not.toBeNull();
    key("ArrowDown");
    key("ArrowDown", { repeat: true });
    expect((await saved())![0]).toEqual({ ...DOOR, corners: [{ x: 1, y: 0.7 }, { x: 2, y: 0.5 }] });
    key("z", { code: "KeyZ", metaKey: true });
    expect((await saved())![0]).toEqual(DOOR);
    key("Enter", { shiftKey: true });
    key("Enter", { shiftKey: true });
    expect(card("usbEndHeightLabel")).not.toBeNull();
    // Held in the room, the rest of the strip where it was.
    for (let i = 0; i < 9; i++) key("ArrowUp");
    expect((await saved())![0]).toEqual({ ...DOOR, endY: 0 });
    key("Enter");
    expect(card("usbStartHeightLabel")).not.toBeNull();
    key("Escape");
    key("ArrowRight");
    expect((await saved())![0]).toMatchObject({ startX: 1.1, endX: 2.1 });
  });

  it("goes to no point of a locked strip", async () => {
    stored({ usbStrips: [{ ...DOOR, locked: true }] });
    const { root } = await renderEditor();
    press(point(0));
    await flush();
    fireEvent.keyDown(root, { key: "Enter" });
    expect(card("heightLabel")).not.toBeNull();
  });

  // The corner stayed picked under the group: Delete took it alone, and with an end picked nothing.
  it.each([1, 3])("lets go of point %i of a strip a box takes with other pieces", async (n) => {
    const DESK = { id: "desk", type: "table" as const, x: 1, y: 1, width: 1, height: 0.6, label: "Desk" };
    stored({ furniture: [DESK], usbStrips: [DOOR] });
    const { root } = await renderEditor();
    press(point(0));
    await flush();
    press(point(n));
    await flush();
    expect(card("heightLabel")).toBeNull();
    const floor = screen.getByTestId("room-map-object-layer");
    fireEvent.pointerDown(floor, { clientX: -2000, clientY: -2000, pointerId: 5, button: 0 });
    fireEvent.pointerMove(floor, { clientX: 2000, clientY: 2000, pointerId: 5 });
    fireEvent.pointerUp(floor, { clientX: 2000, clientY: 2000, pointerId: 5 });
    await flush();
    expect(screen.getByTestId("dock-delete-all")).toBeInTheDocument();
    fireEvent.keyDown(root, { key: "ArrowRight" });
    expect((await saved())![0]).toMatchObject({ corners: [{ x: 1.1, y: 0.5 }, { x: 2.1, y: 0.5 }] });
    fireEvent.keyDown(root, { key: "Delete" });
    expect(await saved()).toEqual([]);
    expect(lastSave()!.furniture).toEqual([]);
  });

  // Put behind the screen, the point was still held: Delete did nothing and Esc took one press more.
  it("lets go of the point of a strip put behind the screen", async () => {
    const near = { ...DOOR, rises: undefined, corners: undefined, mountHeightMeters: 0.4 };
    stored({ usbStrips: [near], tvAnchor: { x: 1, y: 0.3, width: 1.2, height: 0.1 } });
    const { root } = await renderEditor();
    press(point(1));
    await flush();
    press(point(1));
    await flush();
    expect(card("usbEndHeightLabel")).not.toBeNull();
    fireEvent.click(screen.getByTestId("dock-more"));
    fireEvent.click(screen.getByText("roomMap:inspector.usbPutBehind"));
    await flush();
    fireEvent.keyDown(root, { key: "Delete" });
    expect(await saved()).toEqual([]);
  });

  // 5 m of tape in a 4 m room: let go, the start sprang back and the far end came in.
  it("moves the dragged point alone of a strip longer than the room", async () => {
    const LONG = { stripId: "s1", startX: 0, startY: 2, endX: DEFAULT_ROOM_MAP.dimensions.widthMeters + 1, endY: 2, ledCount: 120 };
    stored({ usbStrips: [LONG] });
    await renderEditor();
    const start = point(0);
    fireEvent.pointerDown(start, { clientX: 100, clientY: 100, pointerId: 1, button: 0 });
    fireEvent.pointerMove(start, { clientX: 180, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(start, { clientX: 180, clientY: 100, pointerId: 1 });
    const moved = (await saved())![0]!;
    expect(moved.startX).toBeGreaterThan(0.3);
    expect(moved).toMatchObject({ endX: LONG.endX, endY: 2 });
    // Nor does an edit of something else bring it back.
    press(point(0));
    await flush();
    const height = card("usbStartHeightLabel") ?? card("heightLabel")!;
    fireEvent.focus(height);
    fireEvent.change(height, { target: { value: "0.6" } });
    fireEvent.keyDown(height, { key: "Enter" });
    expect((await saved())![0]).toMatchObject({ startX: moved.startX, endX: LONG.endX, mountHeightMeters: 0.6 });
  });

  it("draws the run of a strip across a door over the gap in the wall", async () => {
    stored({ usbStrips: [{ ...DOOR, startY: 0, corners: [{ x: 1, y: 0 }, { x: 2, y: 0 }], endY: 0 }], structures: [{ id: "d", kind: "door", x: 1.5, y: 0, width: 0.9, heightMeters: 2, hinge: "left", swing: "in" }] });
    await renderEditor();
    expect(document.querySelectorAll("[data-over-openings] clipPath rect")).toHaveLength(1);
  });
});

describe("RoomMapEditor — a strip's LED count scrubbed in the inspector", () => {
  // Each step refit the strip from the last one: run out to the wall and back, it came back beside its place.
  it("refits every step from the strip as the scrub found it, a pause included", async () => {
    const width = DEFAULT_ROOM_MAP.dimensions.widthMeters;
    stored({ usbStrips: [{ stripId: "s1", startX: width - 2, startY: 1, endX: width - 1, endY: 1, ledCount: 60, ledsPerMeter: 60 }] });
    await renderEditor();
    pressOnPlan("usb-s1");
    await flush();
    const box = screen.getByRole("spinbutton", { name: "roomMap:inspector.usbLedCountLabel" }).closest("label")!;
    const saves: UsbStripPlacement[] = [];
    fireEvent.pointerDown(box, { button: 0, clientX: 400, pointerId: 2 });
    for (const clientX of [800, 440]) {
      fireEvent.pointerMove(box, { clientX, pointerId: 2 });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 700));
      });
      saves.push(lastSave()!.usbStrips[0]!);
    }
    fireEvent.pointerUp(box, { pointerId: 2 });
    expect(saves[0]).toMatchObject({ ledCount: 160, startX: expect.closeTo(width - 160 / 60, 2), endX: width });
    expect(saves[1]).toMatchObject({ ledCount: 70, startX: width - 2, endX: expect.closeTo(width - 2 + 70 / 60, 2) });
  });

  // A bent strip lost its corner for good under a scrub, and then for the time of it; its shape is the user's.
  it("leaves a bent strip its corner through the scrub, a pause included, as one undo step", async () => {
    const BENT = { stripId: "s1", startX: 0.5, startY: 0.5, corners: [{ x: 1.5, y: 0.5 }], endX: 1.5, endY: 1.5, ledCount: 120, ledsPerMeter: 60 };
    stored({ usbStrips: [BENT] });
    const { root } = await renderEditor();
    const line = document.querySelector('[data-object-id="usb-s1"] line') as Element;
    fireEvent.pointerDown(line, { clientX: 200, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(line, { clientX: 200, clientY: 200, pointerId: 1 });
    fireEvent.click(line, { detail: 1 });
    await flush();
    const corners = () => document.querySelector('[data-object-id="usb-s1"] polyline')?.getAttribute("points")?.split(" ").length;
    const wait = (ms: number) => act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
    });

    const box = screen.getByRole("spinbutton", { name: "roomMap:inspector.usbLedCountLabel" }).closest("label")!;
    fireEvent.pointerDown(box, { button: 0, clientX: 400, pointerId: 2 });
    fireEvent.pointerMove(box, { clientX: 40, pointerId: 2 });
    expect(corners()).toBe(3);
    // Longer than a gesture's quiet window, with the pointer still down.
    await wait(700);
    fireEvent.pointerMove(box, { clientX: 320, pointerId: 2 });
    fireEvent.pointerUp(box, { pointerId: 2 });
    await wait(700);
    let saves = roomMapSaves();
    expect(saves[saves.length - 1]!.usbStrips[0]).toMatchObject({ ledCount: 100, corners: [{ x: 1.5, y: 0.5 }] });

    fireEvent.keyDown(root, { key: "z", code: "KeyZ", metaKey: true });
    await wait(700);
    saves = roomMapSaves();
    expect(saves[saves.length - 1]!.usbStrips[0]).toMatchObject({ ledCount: 120, endX: 1.5, endY: 1.5 });
  });
});

/** Drags across a number field by `steps` of its step at a time, resting past a gesture's quiet window after each. */
async function scrubField(field: () => HTMLElement, ...stops: number[]) {
  const box = () => field().closest("label, [title]") as HTMLElement;
  fireEvent.pointerDown(box(), { button: 0, clientX: 1000, pointerId: 2 });
  for (const steps of stops) {
    fireEvent.pointerMove(box(), { clientX: 1000 + steps * 4, pointerId: 2 });
    await pause(2 * GESTURE_COALESCE_MS);
  }
  fireEvent.pointerUp(box(), { pointerId: 2 });
}
const pressOnPlan = (id: string) => {
  const piece = document.querySelector(`[data-object-id="${id}"] :is(line, [role="button"])`) ?? document.querySelector(`[data-object-id="${id}"]`)!;
  fireEvent.pointerDown(piece, { button: 0, pointerId: 1 });
  fireEvent.pointerUp(piece, { button: 0, pointerId: 1 });
  fireEvent.click(piece, { detail: 1 });
};
const numberField = (name: string) => () => screen.getByRole("spinbutton", { name: `roomMap:inspector.${name}` });

describe("RoomMapEditor — the room's size dragged across", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));

  const LONG = { ...SOFA, x: 1.3, width: 2.4 };
  const open = async () => {
    const { root } = await renderEditor();
    fireEvent.click(screen.getByTestId("dock-room"));
    await flush();
    return async () => {
      undoKey(root);
      await pause(GESTURE_COALESCE_MS);
      return lastSave()!;
    };
  };

  // Each step was measured from the last, so a room taken in and let out again kept its cut sofa.
  it("cuts nothing for good on the way in and out, and is one undo step", async () => {
    stored({ furniture: [LONG] });
    const undo = await open();
    await scrubField(() => screen.getByTestId("room-width"), -7, 2);
    expect(lastSave()).toMatchObject({ dimensions: { widthMeters: 6 }, furniture: [{ ...LONG, x: 1.8 }] });
    expect(await undo()).toMatchObject({ dimensions: { widthMeters: 5 }, furniture: [LONG] });
  });

  it("leaves nothing to undo when it comes back to the size it had", async () => {
    const L = buildFootprint({ kind: "L", corner: "bottomRight", width: 2, depth: 1.5 }, DEFAULT_ROOM_MAP.dimensions)!;
    stored({ footprint: L, furniture: [LONG] });
    const undo = await open();
    await scrubField(() => screen.getByTestId("room-depth"), 4, 0);
    expect(lastSave()).toMatchObject({ dimensions: DEFAULT_ROOM_MAP.dimensions, footprint: L, furniture: [LONG] });
    const saves = roomMapSaves().length;
    await undo();
    expect(roomMapSaves()).toHaveLength(saves);
  });

  it("is a step of its own for each field, and for the shape's sizes", async () => {
    const L = buildFootprint({ kind: "L", corner: "bottomRight", width: 2, depth: 1.5 }, DEFAULT_ROOM_MAP.dimensions)!;
    stored({ footprint: L, furniture: [LONG] });
    const undo = await open();
    await scrubField(() => screen.getByTestId("room-height"), 3, 5);
    await scrubField(() => screen.getByTestId("room-shape-width"), 3, 5);
    const cut = lastSave()!;
    expect(cut.dimensions.heightMeters).toBeCloseTo(3, 6);
    expect(cut.footprint).not.toEqual(L);
    expect(await undo()).toMatchObject({ dimensions: cut.dimensions, footprint: L });
    expect(await undo()).toMatchObject({ dimensions: DEFAULT_ROOM_MAP.dimensions, footprint: L });
  });
});

describe("RoomMapEditor — the screen moved by its card", () => {
  const TV = { x: 1.9, y: 0, width: 1.2, height: 0.1 };
  const BEHIND = { stripId: "s1", startX: 2, startY: 0, endX: 3, endY: 0, ledCount: 60 };

  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));

  // The card wrote the screen alone, and the strip it lights by stayed on the wall as a stray one.
  it("brings the backlight behind it along to a typed place", async () => {
    stored({ tvAnchor: TV, usbStrips: [BEHIND] });
    await renderEditor();
    pressOnPlan("tv");
    fireEvent.click(screen.getByTestId("dock-more"));
    const x = numberField("xLabel")();
    fireEvent.focus(x);
    fireEvent.change(x, { target: { value: "3.6" } });
    fireEvent.keyDown(x, { key: "Enter" });
    await pause(GESTURE_COALESCE_MS);
    expect(lastSave()!.tvAnchor!.x).toBe(3.6);
    expect(lastSave()!.usbStrips[0]!.startX).toBeCloseTo(3.7, 6);
    expect(isBacklightStrip(lastSave()!.usbStrips[0]!, lastSave()!)).toBe(true);
  });

  it("puts both back when a drag across the field returns to where it began", async () => {
    stored({ tvAnchor: TV, usbStrips: [BEHIND] });
    const { root } = await renderEditor();
    pressOnPlan("tv");
    fireEvent.click(screen.getByTestId("dock-more"));
    await scrubField(numberField("xLabel"), 40, 0);
    expect(lastSave()).toMatchObject({ tvAnchor: TV, usbStrips: [BEHIND] });
    const saves = roomMapSaves().length;
    undoKey(root);
    await pause(GESTURE_COALESCE_MS);
    expect(roomMapSaves()).toHaveLength(saves);
  });

  it("keeps its middle at a typed size", async () => {
    stored({ tvAnchor: TV });
    await renderEditor();
    pressOnPlan("tv");
    const size = screen.getByTestId("tv-size");
    fireEvent.focus(size);
    fireEvent.change(size, { target: { value: "65" } });
    fireEvent.keyDown(size, { key: "Enter" });
    await pause(GESTURE_COALESCE_MS);
    const { x, width } = lastSave()!.tvAnchor!;
    expect(width).toBeCloseTo(1.439, 3);
    expect(x + width / 2).toBeCloseTo(2.5, 3);
  });
});

describe("RoomMapEditor — a size dragged up against a wall and back", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));

  // Each step was held to the walls from the last one, so the piece came back its old size in another place.
  it.each([
    { what: "a sofa", id: "furniture-sofa", field: numberField("widthLabel"), steps: 32, map: { furniture: [{ ...SOFA, x: 2.6, width: 2.4 }] } },
    { what: "the screen", id: "tv", field: () => screen.getByTestId("tv-size"), steps: 40, map: { tvAnchor: { x: 3.7, y: 0, width: 1.2, height: 0.1 } } },
  ])("leaves $what where it stood, and one undo takes the whole drag back", async ({ id, field, steps, map }) => {
    stored(map);
    const { root } = await renderEditor();
    pressOnPlan(id);
    const place = (saved: RoomMapConfig) => (id === "tv" ? saved.tvAnchor! : saved.furniture[0]!);
    const start = place({ ...DEFAULT_ROOM_MAP, ...map } as RoomMapConfig);

    await scrubField(field, steps, 1);
    expect(place(lastSave()!).x).toBeGreaterThan(start.x - 0.1);
    expect(place(lastSave()!).x).toBeLessThanOrEqual(start.x);
    undoKey(root);
    await pause(GESTURE_COALESCE_MS);
    expect(place(lastSave()!)).toEqual(start);
  });
});

const pickFromList = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name: "roomMap:dock.objects" }));
  // Not `findBy`, which waits on the faked `setTimeout`.
  await flush();
  fireEvent.click(within(screen.getByRole("dialog", { name: "roomMap:dock.objects" })).getByRole("button", { name }));
  await flush();
};

describe("RoomMapEditor — a size dragged past a limit and back", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));

  // A 1 m cube with its base 1 m up in a 2.5 m high room, and a light at its top.
  const zone = { id: "z", name: "Nook", entertainmentAreaId: "a", centerX: 0, centerY: 0, centerZ: 0.2, scaleX: 0.2, scaleY: 0.25, scaleZ: 0.4, channelIndices: [0] };
  const light = { channelIndex: 0, x: 0, y: 0, z: 0, zoneId: "z", zoneRelativePosition: { x: 0, y: 0, z: 1 }, entertainmentAreaId: "a" };
  const picture = { id: "p", kind: "picture" as const, label: "Poster", x: 2, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 };
  const image = { id: "img", path: "/plan.png", label: "Sketch", offsetX: 0, offsetY: 0, scale: 1, scaleX: 2, scaleY: 1 };
  const pictureField = () => screen.getByRole("spinbutton", { name: "roomMap:wallItem.pictureTall" });

  // Each step was worked out from the last one, which the ceiling had pushed down or the least scale evened out.
  it.each([
    { what: "a Hue zone", name: "Nook, roomMap:view.lightCount", field: () => screen.getByTestId("hue-zone-size-input"), far: 20, map: { furniture: [SOFA], zones: [zone], hueChannels: [light] }, at: (map: RoomMapConfig) => map.zones[0]! },
    { what: "a picture", name: "Poster", field: pictureField, far: 20, map: { structures: [picture] }, at: (map: RoomMapConfig) => map.structures![0]! },
    { what: "a floor plan", name: "Sketch", field: numberField("imageScaleLabel"), far: -39, map: { imageLayers: [image] }, at: (map: RoomMapConfig) => map.imageLayers[0]! },
  ])("puts $what back as it was with nothing to undo, or undoes the drag whole", async ({ name, field, far, map, at }) => {
    stored(map, { lastHueAreaId: "a" });
    const { root } = await renderEditor();
    await flush();
    await pickFromList(name);
    const start = at({ ...DEFAULT_ROOM_MAP, ...map } as RoomMapConfig);

    await scrubField(field, far / 2, far, 0);
    expect(at(lastSave()!)).toEqual(start);
    const saves = roomMapSaves().length;
    undoKey(root);
    await pause(GESTURE_COALESCE_MS);
    expect(roomMapSaves()).toHaveLength(saves);

    await scrubField(field, far / 2, far, far / 2);
    expect(at(lastSave()!)).not.toEqual(start);
    undoKey(root);
    await pause(GESTURE_COALESCE_MS);
    expect(at(lastSave()!)).toEqual(start);
  });
});

describe("RoomMapEditor — a number dragged across, a pause included", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));

  const strip = { stripId: "s1", startX: 1, startY: 2, endX: 3, endY: 2, ledCount: 60 };
  const picture = { id: "p", kind: "picture" as const, x: 2, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 };
  const playBar = { channelIndex: 0, x: 0, y: 0, z: -1, fixture: "playBar" as const, facing: 15 };
  it.each([
    { what: "a piece's place", id: "furniture-sofa", name: "xLabel", map: { furniture: [SOFA] }, at: (map: RoomMapConfig) => map.furniture[0]!.x },
    { what: "a piece's angle", id: "furniture-sofa", name: "furnitureRotationLabel", map: { furniture: [{ ...SOFA, rotation: 10 }] }, at: (map: RoomMapConfig) => map.furniture[0]!.rotation },
    { what: "a strip's place", id: "usb-s1", name: "xLabel", map: { usbStrips: [strip] }, at: (map: RoomMapConfig) => map.usbStrips[0]!.startX },
    { what: "a strip's LED count", id: "usb-s1", name: "usbLedCountLabel", map: { usbStrips: [strip] }, at: (map: RoomMapConfig) => map.usbStrips[0]!.ledCount },
    { what: "a picture's width", id: "picture-p", name: "widthLabel", map: { structures: [picture] }, at: (map: RoomMapConfig) => (map.structures![0] as typeof picture).width },
    { what: "a Hue light's facing", id: "hue-0", name: "hueFacingLabel", map: { furniture: [SOFA], hueChannels: [playBar] }, at: (map: RoomMapConfig) => map.hueChannels[0]!.facing },
  ])("is one undo step for $what, and the next drag another", async ({ id, name, map, at }) => {
    stored(map);
    const { root } = await renderEditor();
    pressOnPlan(id);
    if (name === "xLabel" || name === "hueFacingLabel") fireEvent.click(screen.getByTestId("dock-more"));
    const undo = async () => {
      undoKey(root);
      await pause(GESTURE_COALESCE_MS);
      return at(lastSave()!);
    };
    const start = at({ ...DEFAULT_ROOM_MAP, ...map } as RoomMapConfig);
    await scrubField(numberField(name), 4, 8);
    const first = at(lastSave()!);
    expect(first).not.toBe(start);
    await scrubField(numberField(name), 4, 8);
    expect(at(lastSave()!)).not.toBe(first);
    expect(await undo()).toBe(first);
    expect(await undo()).toBe(start);
  });

  // The step into the wall changed nothing and still used up the new press.
  it("is another undo step for a drag that begins against the wall the last one ended at", async () => {
    stored({ furniture: [SOFA] });
    const { root } = await renderEditor();
    pressOnPlan("furniture-sofa");
    fireEvent.click(screen.getByTestId("dock-more"));
    await scrubField(numberField("xLabel"), 100);
    expect(lastSave()!.furniture[0]!.x).toBe(4);
    await scrubField(numberField("xLabel"), 1, -10);
    expect(lastSave()!.furniture[0]!.x).toBe(3.5);
    undoKey(root);
    await pause(GESTURE_COALESCE_MS);
    expect(lastSave()!.furniture[0]!.x).toBe(4);
  });
});

describe("RoomMapEditor — a height scrubbed on its number", () => {
  it.each([
    { what: "the screen", id: "tv", map: { tvAnchor: { x: 1, y: 0, width: 1.2, height: 0.1, mountHeightMeters: 1 } }, at: (map: RoomMapConfig) => map.tvAnchor?.mountHeightMeters },
    {
      what: "a strip",
      id: "usb-s1",
      map: { usbStrips: [{ stripId: "s1", startX: 1, startY: 2, endX: 3, endY: 2, ledCount: 60, mountHeightMeters: 1 }] },
      at: (map: RoomMapConfig) => map.usbStrips[0]?.mountHeightMeters,
    },
    {
      what: "a Hue light",
      id: "hue-0",
      // 1 m in the 2.5 m room.
      map: { furniture: [SOFA], hueChannels: [{ channelIndex: 0, channelId: 0, x: 0, y: 0, z: -0.2 }] },
      at: (map: RoomMapConfig) => ((map.hueChannels[0]!.z + 1) / 2) * 2.5,
    },
  ])("is one undo step for $what, a pause included, and the next drag another", async ({ id, map, at }) => {
    vi.useFakeTimers();
    stored(map);
    const { root } = await renderEditor();
    const piece = document.querySelector(`[data-object-id="${id}"] :is(line, [role="button"]), [data-object-id="${id}"]:not(:has(line, [role="button"]))`)!;
    fireEvent.pointerDown(piece, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(piece, { button: 0, pointerId: 1 });
    fireEvent.click(piece, { detail: 1 });
    const box = () => screen.getByRole("spinbutton", { name: "roomMap:inspector.heightLabel" }).closest("label")!;
    const pause = () => act(async () => vi.advanceTimersByTimeAsync(GESTURE_COALESCE_MS + 100));
    const scrub = async () => {
      fireEvent.pointerDown(box(), { button: 0, clientX: 100, pointerId: 2 });
      for (const clientX of [108, 116]) {
        fireEvent.pointerMove(box(), { clientX, pointerId: 2 });
        await pause();
      }
      fireEvent.pointerUp(box(), { clientX: 116, pointerId: 2 });
      await pause();
      return at(roomMapSaves().pop()!);
    };
    const undo = async () => {
      fireEvent.keyDown(root, { code: "KeyZ", key: "z", ctrlKey: true });
      await flush();
      return at(roomMapSaves().pop()!);
    };
    expect(await scrub()).toBeCloseTo(1.2, 6);
    expect(await scrub()).toBeCloseTo(1.4, 6);
    expect(await undo()).toBeCloseTo(1.2, 6);
    expect(await undo()).toBeCloseTo(1, 6);
  });
});

describe("RoomMapEditor — a value typed and left for the plan", () => {
  // The press selects at once and takes the card away, before the browser would have left the field.
  it("is saved when another piece is pressed", async () => {
    stored({ furniture: [SOFA], tvAnchor: { x: 1, y: 0, width: 1.2, height: 0.1 } });
    await renderEditor();
    fireEvent.pointerDown(document.querySelector('[data-object-id="tv"]')!, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(document.querySelector('[data-object-id="tv"]')!, { button: 0, pointerId: 1 });
    const height = screen.getByRole("spinbutton", { name: "roomMap:inspector.heightLabel" });
    act(() => height.focus());
    fireEvent.change(height, { target: { value: "1.5" } });
    const sofa = canvasSofa();
    fireEvent.pointerDown(sofa, { button: 0, pointerId: 2 });
    fireEvent.pointerUp(sofa, { button: 0, pointerId: 2 });
    expect(screen.getByRole("textbox", { name: "roomMap:inspector.furnitureNameLabel" })).toHaveValue("Couch");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, GESTURE_COALESCE_MS + 100));
    });
    expect(roomMapSaves().pop()?.tvAnchor?.mountHeightMeters).toBe(1.5);
  });
});

describe("RoomMapEditor — the frame's knob at a wall", () => {
  it("keeps the turned piece inside the room, at its own size", async () => {
    stored({ furniture: [{ ...SOFA, y: 0, width: 2, height: 0.9 }] });
    await renderEditor();
    const sofa = canvasSofa();
    fireEvent.pointerDown(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    await flush();
    const knob = screen.getByTestId("frame-rotate");
    fireEvent.pointerDown(knob, { button: 0, clientX: 0, clientY: 0, pointerId: 2 });
    fireEvent.pointerMove(knob, { clientX: 100, clientY: 0, pointerId: 2 });
    fireEvent.pointerUp(knob, { clientX: 100, clientY: 0, pointerId: 2 });
    await flush();

    const saves = roomMapSaves();
    const saved = saves[saves.length - 1]!.furniture[0]!;
    expect(saved).toMatchObject({ rotation: 90, width: 2, height: 0.9 });
    // Turned a quarter, half its length reaches up from its middle.
    expect(saved.y + saved.height / 2).toBeCloseTo(1, 3);
  });
});

// The map keeps less than was dragged, or nothing: what is drawn has to be the map again.
describe("RoomMapEditor — a gesture let go that changes nothing", () => {
  const { widthMeters, depthMeters } = DEFAULT_ROOM_MAP.dimensions;
  const drawn = (el: HTMLElement) => ({ left: el.style.left, top: el.style.top, width: el.style.width, height: el.style.height, transform: el.style.transform });
  const press = (el: HTMLElement) => {
    fireEvent.pointerDown(el, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(el, { clientX: 100, clientY: 100, pointerId: 1 });
  };
  const drag = (el: Element, dx: number, dy: number) => {
    fireEvent.pointerDown(el, { button: 0, clientX: 100, clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(el, { clientX: 100 + dx, clientY: 100 + dy, pointerId: 2, altKey: true });
    fireEvent.pointerUp(el, { clientX: 100 + dx, clientY: 100 + dy, pointerId: 2, altKey: true });
  };

  it("draws a piece as wide as the room at its stored size after a pull past the wall", async () => {
    stored({ furniture: [{ ...SOFA, x: 0, width: widthMeters }] });
    await renderEditor();
    const sofa = canvasSofa();
    press(sofa);
    await flush();
    const before = drawn(sofa);
    drag(screen.getByTestId("frame-handle-e"), 120, 0);
    await flush();
    expect(roomMapSaves()).toHaveLength(0);
    expect(drawn(sofa)).toEqual(before);
    expect(screen.getByTestId("selection-frame").style.width).toBe(before.width);
  });

  it("draws a TV as wide as the room at its stored size after a pull past the wall", async () => {
    stored({ tvAnchor: { x: 0, y: 0, width: widthMeters, height: 0.1 } });
    await renderEditor();
    const tv = document.querySelector('[data-object-id="tv"]') as HTMLElement;
    press(tv);
    await flush();
    const before = drawn(tv);
    drag(screen.getByTestId("frame-handle-e"), 120, 0);
    await flush();
    expect(roomMapSaves()).toHaveLength(0);
    expect(drawn(tv)).toEqual(before);
  });

  it("draws the screen's own strip behind it again after a drag off it", async () => {
    const strip = { stripId: "s1", startX: 1, startY: 0.2, endX: 2.2, endY: 0.2, ledCount: 60 };
    stored({ tvAnchor: { x: 1, y: 0.1, width: 1.2, height: 0.1, backlightStripId: "s1" }, usbStrips: [strip] });
    await renderEditor();
    const line = () => document.querySelector('[data-object-id="usb-s1"] line')!;
    const points = () => document.querySelector('[data-object-id="usb-s1"] polyline')!.getAttribute("points");
    // The first drop seats it; from there a drag has nothing left to change.
    drag(line(), 0, 40);
    await flush();
    const seated = points();
    const saves = roomMapSaves().length;
    drag(line(), 0, 80);
    await flush();
    expect(roomMapSaves()).toHaveLength(saves);
    expect(points()).toBe(seated);
  });

  // Its tape is drawn at the screen wherever it is stored, so a place kept behind it was an undo step that showed nothing.
  it("keeps the tape of a strip put down still behind the screen, and lets go of one put down before it", async () => {
    const strip = { stripId: "s1", portName: "COM3", startX: 0.6, startY: 0.15, endX: 3.6, endY: 0.15, ledCount: 12 };
    const layout = { counts: { top: 4, right: 2, bottom: 4, left: 2 }, bottomMissing: 0, cornerOwnership: "horizontal", visualPreset: "subtle", startAnchor: "top-start", direction: "cw", totalLeds: 12 };
    stored({ tvAnchor: { x: 1.8, y: 0.1, width: 0.6, height: 0.1 }, usbStrips: [strip] });
    lightsStore.ingest(lightsNow(stripRow("lit", { layout: layout as LedCalibrationConfig })));
    await renderEditor();
    const tape = () => document.querySelector('[data-object-id="usb-s1"] path[stroke="transparent"]');
    drag(tape()!, 80, 0);
    await flush();
    expect(roomMapSaves()).toHaveLength(0);
    drag(tape()!, 0, 60);
    await flush();
    expect(roomMapSaves()).toHaveLength(1);
    expect(tape()).toBeNull();
  });

  it("puts a light back where it was when the zone it is dropped in has no room for it", async () => {
    const area = "area-b";
    const zone = { id: "z", name: "Full", entertainmentAreaId: area, centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.5, scaleY: (0.5 * widthMeters) / depthMeters, scaleZ: 1, channelIndices: Array.from({ length: 10 }, (_, i) => i) };
    const loose = { channelIndex: 10, x: -0.95, y: 0, z: 0, entertainmentAreaId: area, label: "Loose" };
    stored({ furniture: [SOFA], zones: [zone], hueChannels: [loose] }, { lastHueAreaId: area, roomMapShowHueZones: true });
    await renderEditor();
    await flush();
    const dot = screen.getByRole("button", { name: "Loose" });
    const wrapper = dot.parentElement!;
    const before = drawn(wrapper);
    // From a fortieth of the width in to its middle, at 80 px a metre.
    drag(dot, 0.475 * widthMeters * 80, 0);
    await flush();
    expect(roomMapSaves()).toHaveLength(0);
    expect(screen.getAllByText("roomMap:hueZones.rejected.limitReached").length).toBeGreaterThan(0);
    expect(drawn(wrapper)).toEqual(before);
  });
});

describe("RoomMapEditor — Esc in a field", () => {
  /** Typed into for real, so leaving it blurs it as a browser does. */
  const typeInto = (input: HTMLInputElement, value: string) => {
    act(() => input.focus());
    fireEvent.change(input, { target: { value } });
  };

  it.each([
    ["the name", () => screen.getByRole("textbox", { name: "roomMap:inspector.furnitureNameLabel" }), "Bench", "Couch"],
    ["a number", () => screen.getByRole("spinbutton", { name: "roomMap:inspector.widthLabel" }), "3", "1.00"],
  ])("puts %s back and hands the keys to the room, whose next Esc deselects", async (_what, find, typed, shown) => {
    stored({ furniture: [SOFA] });
    const { root } = await renderEditor();
    const sofa = canvasSofa();
    fireEvent.pointerDown(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    await flush();
    const input = find() as HTMLInputElement;
    typeInto(input, typed);
    fireEvent.keyDown(input, { key: "Escape" });
    await flush();
    expect(input.value).toBe(shown);
    expect(document.activeElement).toBe(root);
    expect(roomMapSaves()).toHaveLength(0);

    expect(screen.getByTestId("dock-card")).toBeInTheDocument();
    fireEvent.keyDown(root, { key: "Escape" });
    await flush();
    expect(screen.getByTestId("palette-add")).toBeInTheDocument();
  });

  it("puts a side of the room back in the dock, and hands the keys to the room", async () => {
    stored({ furniture: [SOFA] });
    const { root } = await renderEditor();
    const input = screen.getByTestId("room-depth") as HTMLInputElement;
    typeInto(input, "7");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("4.00");
    expect(document.activeElement).toBe(root);
    expect(roomMapSaves()).toHaveLength(0);
  });

  it("only leaves a panel's field, and closes the panel at the next", async () => {
    stored({ furniture: [SOFA] });
    await renderEditor();
    await act(async () => fireEvent.click(screen.getByTestId("dock-room")));
    const input = screen.getByTestId("room-height") as HTMLInputElement;
    typeInto(input, "7");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "roomMap:dock.room" })).toHaveFocus();
    expect(input.value).toBe(DEFAULT_ROOM_MAP.dimensions.heightMeters.toFixed(2));
    expect(screen.getByTestId("dock-room")).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.getByTestId("dock-room")).toHaveAttribute("aria-expanded", "false");
    expect(roomMapSaves()).toHaveLength(0);
  });
});

describe("RoomMapEditor — turning by the keys", () => {
  const press = (root: HTMLElement, shiftKey: boolean, repeat = false) => fireEvent.keyDown(root, { key: shiftKey ? "R" : "r", code: "KeyR", shiftKey, repeat });
  const angle = () => (store.state.roomMap as RoomMapConfig).furniture[0]?.rotation;
  const settled = () => act(async () => void vi.advanceTimersByTime(GESTURE_COALESCE_MS + 10));

  async function picked(patch: { rotation?: number; locked?: boolean }) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    stored({ furniture: [{ ...SOFA, ...patch }] });
    const { root } = await renderEditor();
    const sofa = canvasSofa();
    fireEvent.pointerDown(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(sofa, { clientX: 100, clientY: 100, pointerId: 1 });
    await flush();
    return root;
  }

  it("turns by the key in R's place on a keyboard that prints no Latin letter there", async () => {
    const root = await picked({});
    fireEvent.keyDown(root, { key: "к", code: "KeyR" });
    await settled();
    expect(angle()).toBe(15);
  });

  it("turns by 15° with R and by 90° with ⇧R, each press its own undo step", async () => {
    const root = await picked({ rotation: 15 });
    press(root, true);
    press(root, false);
    await settled();
    expect(angle()).toBe(120);
    fireEvent.keyDown(root, { key: "z", code: "KeyZ", ctrlKey: true });
    await flush();
    expect(angle()).toBe(105);
    fireEvent.keyDown(root, { key: "z", code: "KeyZ", ctrlKey: true });
    await flush();
    expect(angle()).toBe(15);
  });

  it("is one undo step for a held key", async () => {
    const root = await picked({ rotation: 0 });
    press(root, true);
    press(root, true, true);
    press(root, true, true);
    await settled();
    expect(angle()).toBe(270);
    fireEvent.keyDown(root, { key: "z", code: "KeyZ", ctrlKey: true });
    await flush();
    expect(angle()).toBe(0);
  });

  it("refuses a locked piece", async () => {
    const root = await picked({ rotation: 0, locked: true });
    press(root, true);
    await settled();
    expect(angle()).toBe(0);
  });
});

describe("RoomMapEditor — the line over the dock", () => {
  const under = (id: string, label: string) => ({ ...SOFA, id, label, x: 4, y: 3 });
  const line = () => screen.queryByTestId("room-notice");
  const said = () => screen.getByTestId("room-said").textContent;

  async function cutToL(furniture: RoomMapConfig["furniture"]) {
    stored({ furniture });
    const view = await renderEditor();
    await act(async () => fireEvent.click(screen.getByTestId("dock-room")));
    // The cut opens in the corner the pieces stand in.
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "roomMap:shape.kind.L" })));
    return view;
  }
  const outside = [under("a", "Grandpa"), SOFA, under("b", "Lamp")];

  it("counts the pieces a new shape leaves outside, once, and Show picks the first", async () => {
    const { root } = await cutToL(outside);
    expect(line()).toHaveTextContent("roomMap:notice.outside");
    expect(said()).toBe("roomMap:notice.outside");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "roomMap:notice.show" })));
    expect(said()).toBe("");
    expect(screen.getByRole("textbox", { name: "roomMap:inspector.furnitureNameLabel" })).toHaveValue("Grandpa");
    expect(document.activeElement).toBe(root);
  });

  it("says nothing when every piece is still inside", async () => {
    await cutToL([SOFA]);
    expect(said()).toBe("");
  });

  const typeWidth = (...texts: string[]) => typeSize("room-width", texts);
  async function typeSize(testId: string, texts: string[]) {
    const field = screen.getByTestId(testId);
    fireEvent.focus(field);
    for (const value of texts) fireEvent.change(field, { target: { value } });
    await flush();
    const typing = roomMapSaves().length;
    await act(async () => void fireEvent.keyDown(field, { key: "Enter" }));
    fireEvent.blur(field);
    return typing;
  }

  it("says how many pieces a smaller size put over each other, and Show picks the first", async () => {
    const pieces = [{ ...SOFA, id: "a", label: "Shelf", x: 0, y: 0 }, { ...SOFA, id: "b", label: "Desk", x: 2, y: 0 }, { ...SOFA, id: "c", label: "Wardrobe", x: 4, y: 0 }];
    stored({ furniture: pieces });
    await renderEditor();
    await act(async () => fireEvent.click(screen.getByTestId("dock-room")));
    await typeWidth("4");
    expect(said()).toBe("");
    await typeWidth("2");
    expect(said()).toBe("roomMap:notice.overlap");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "roomMap:notice.show" })));
    expect(screen.getByRole("textbox", { name: "roomMap:inspector.furnitureNameLabel" })).toHaveValue("Shelf");
  });

  // Moving nothing, a height read the width's line out again.
  it("says nothing at a height typed after a width, or over a piece already outside", async () => {
    stored({ furniture: [{ ...SOFA, id: "a", x: 0, y: 0 }, { ...SOFA, id: "b", x: 2, y: 0 }, { ...SOFA, id: "c", x: 4, y: 0 }] });
    const view = await renderEditor();
    await act(async () => fireEvent.click(screen.getByTestId("dock-room")));
    await typeWidth("2");
    expect(said()).toBe("roomMap:notice.overlap");
    await typeSize("room-height", ["2,8"]);
    expect(screen.getByTestId("room-height")).toHaveValue("2.80");
    expect(said()).toBe("");
    view.unmount();

    stored({ dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, footprint: buildFootprint({ kind: "L", corner: "bottomRight", width: 2, depth: 2 }, { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }), furniture: [under("a", "Lamp")] });
    await renderEditor();
    await act(async () => fireEvent.click(screen.getByTestId("dock-room")));
    await typeSize("room-height", ["2,8"]);
    expect(said()).toBe("");
  });

  describe("Hue lights a size moved", () => {
    const lamp = (channelIndex: number, x: number, y: number, bridge = true) => ({ channelIndex, ...planMetresToHue(x, y, 5, 4), z: 0, entertainmentAreaId: "a", ...(bridge ? { channelId: channelIndex } : {}) });
    const typed = async (room: Partial<RoomMapConfig>, width: string, toDevices?: () => void) => {
      stored(room, { lastHueAreaId: "a" });
      await renderEditor(toDevices);
      await act(async () => fireEvent.click(screen.getByTestId("dock-room")));
      await typeWidth(width);
    };
    const sofa = { ...SOFA, x: 4 };

    it("says that the bridge has their old places, and leads to Devices", async () => {
      const toDevices = vi.fn<() => void>();
      await typed({ furniture: [sofa], hueChannels: [lamp(0, 4.5, 2.5), lamp(1, 2, 1)] }, "7", toDevices);
      expect(said()).toBe("roomMap:notice.lights");
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "roomMap:notice.openDevices" })));
      expect(toDevices).toHaveBeenCalledTimes(1);
      expect(said()).toBe("");
    });

    it("says it of one near a wall with no piece beside it", async () => {
      await typed({ furniture: [{ ...SOFA, x: 3 }], hueChannels: [lamp(0, 0.14, 2)] }, "8");
      expect(said()).toBe("roomMap:notice.lights");
      expect(screen.queryByRole("button", { name: "roomMap:notice.openDevices" })).toBeNull();
    });

    it("says it after what a size did to the pieces", async () => {
      const row = [0, 2, 4].map((x) => ({ ...SOFA, id: `s${x}`, x, y: 0 }));
      await typed({ furniture: row, hueChannels: [lamp(0, 4.5, 0.7)] }, "2");
      expect(said()).toBe("roomMap:notice.overlap. roomMap:notice.lights");
      expect(screen.getByRole("button", { name: "roomMap:notice.show" })).toBeInTheDocument();
    });

    it("says nothing of one that kept its place on the bridge, or that the bridge cannot be sent", async () => {
      await typed({ furniture: [sofa], hueChannels: [lamp(0, 2, 1), lamp(1, 4.5, 2.5, false)] }, "7");
      expect(said()).toBe("");
    });
  });

  // "4,5" passes through "4": the room follows the number once it is finished.
  it("moves nothing while a size is typed digit by digit", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    stored({ furniture: [{ ...SOFA, x: 4 }] });
    await renderEditor();
    await act(async () => fireEvent.click(screen.getByTestId("dock-room")));
    expect(await typeWidth("2", "2,", "2,5")).toBe(0);
    await pause(GESTURE_COALESCE_MS);
    expect(await typeWidth("4", "4,", "4,5")).toBe(1);
    await pause(GESTURE_COALESCE_MS);
    expect(roomMapSaves().map((m) => [m.dimensions.widthMeters, m.furniture[0]!.x])).toEqual([[2.5, 1.5], [4.5, 3.5]]);
  });

  it("goes at an undo, and a rectangle again says nothing", async () => {
    const { root } = await cutToL(outside);
    fireEvent.keyDown(root, { key: "z", code: "KeyZ", ctrlKey: true });
    await flush();
    expect(said()).toBe("");
    fireEvent.keyDown(root, { key: "Z", code: "KeyZ", ctrlKey: true, shiftKey: true });
    await flush();
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "roomMap:shape.kind.rect" })));
    expect(said()).toBe("");
  });
});

describe("RoomMapEditor — a strip round a pole, on the plan", () => {
  it("goes into the middle of the column it is let go on, over the strip that is round it", async () => {
    const wound = (stripId: string, x: number) => ({ stripId, startX: x, startY: 2, endX: x, endY: 2, ledCount: 180, ledsPerMeter: 60, wrap: { diameterMeters: 0.1, turns: 8 } });
    stored({ structures: [{ id: "c", kind: "column", x: 3, y: 2, width: 0.4, depth: 0.4 }], usbStrips: [wound("s1", 3), wound("s2", 1)] });
    await renderEditor();
    const pole = (id: string) => document.querySelector(`[data-object-id="usb-${id}"] polygon:last-of-type`)!;
    const middle = (id: string) => {
      const xs = pole(id).getAttribute("points")!.split(" ").map((p) => Number(p.split(",")[0]));
      return (Math.min(...xs) + Math.max(...xs)) / 2;
    };
    const metre = (middle("s1") - middle("s2")) / 2;
    const by = (metres: number) => ({ clientX: 200 + metres * metre, clientY: 200, pointerId: 1 });
    fireEvent.pointerDown(pole("s2"), { button: 0, ...by(0) });
    fireEvent.pointerMove(pole("s2"), by(1.9));
    fireEvent.pointerUp(pole("s2"), by(1.9));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
    });
    expect(lastSave()!.usbStrips[1]).toMatchObject({ startX: 3, endX: 3, startY: 2, mountHeightMeters: expect.closeTo(1.1, 0) });
  });
});
