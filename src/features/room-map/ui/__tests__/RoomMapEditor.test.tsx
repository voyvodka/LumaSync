/**
 * RoomMapEditor — keys, the dock stand-in, room resizing and what an edit saves.
 */
import { render, act, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import type { RoomChange } from "../../state/useRoomMapState";

import type { FlatRoomProps } from "../flat/FlatRoom";
import { __resetEditStage } from "../RoomMapEditor";
import { __openFlatForTests, __preloadFacesForTests, __resetRoomViewFailure, RoomMapSurface, type RoomMapSurfaceProps } from "../RoomMapSurface";

// The editor on the surface that owns its map; the 3D face and its switch are RoomMapSurface's tests.
const RoomMapEditor = (props: RoomMapSurfaceProps) => {
  __openFlatForTests();
  return <RoomMapSurface {...props} />;
};

// ---------------------------------------------------------------------------
// Module-level mocks
// ---------------------------------------------------------------------------

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn().mockResolvedValue(null),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    onSaved: () => () => {},
    load: vi.fn().mockResolvedValue({
      roomMap: null,
      roomMapShowGrid: true,
      roomMapGridStrokeWidth: 0.5,
      roomMapShowHueZones: true,
    }),
    save: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: async () => () => {} }));

// Read already, as the map itself is here.
vi.mock("../../state/useSavedStrips", () => {
  const strips: never[] = [];
  return { useSavedStrips: () => strips };
});

// Mutable so a test can start the editor in its loading state and flip it.
const persistState = vi.hoisted(() => ({
  loading: false,
  roomSeq: 0,
  configOverride: {} as Record<string, unknown>,
  config: null as RoomMapConfig | null,
  apply: vi.fn(),
  undo: vi.fn(),
  replace: vi.fn<(config: unknown) => void>(),
}));

const TEMPLATE = vi.hoisted(() => ({
  dimensions: { widthMeters: 12, depthMeters: 8, heightMeters: 2.6 },
  furniture: [
    { id: "a", type: "sofa", x: 1, y: 1, width: 2, height: 0.9 },
    { id: "b", type: "bed", x: 5, y: 3, width: 1.6, height: 2 },
  ],
  usbStrips: [],
  hueChannels: [],
  zones: [],
  imageLayers: [],
}));

vi.mock("../../state/useRoomMapState", async () => {
  const { useState } = await import("react");
  return {
    useRoomMapState: () => {
      // Selection is real state, as it is in the reducer, so a click on the TV
      // stub re-renders the editor with the TV selected.
      const [selectedId, select] = useState<string | null>(null);
      const [activeHueZoneId, selectHueZone] = useState<string | null>(null);
      const config = {
        dimensions: { widthMeters: 5, depthMeters: 4 },
        furniture: [],
        // Something in it, or the start list is shown in its place.
        tvAnchor: { x: 0, y: 0, widthMeters: 1, depthMeters: 0.1 },
        usbStrips: [],
        hueChannels: [],
        hueZones: [],
        // zones needed by hueZones = config.zones references
        zones: [],
        backgroundImagePath: null,
        imageLayers: [],
        ...persistState.configOverride,
      };
      persistState.config = config as unknown as RoomMapConfig;
      return {
        config,
        roomId: "room-1",
        roomSeq: persistState.roomSeq,
        layouts: null,
        // Nothing is written: a pick only learns whether it takes the room's place.
        changeRoom: async (change: RoomChange) => {
          change({ activeId: "room-1", rooms: [{ id: "room-1" }] }, persistState.config!, []);
          return "refused" as const;
        },
        editLayouts: () => Promise.resolve(true),
        roomBusy: false,
        selectedId,
        activeHueZoneId,
        apply: persistState.apply,
        takeLights: vi.fn(async () => true),
        takeAgain: 0,
        replace: persistState.replace,
        undo: persistState.undo,
        redo: vi.fn(),
        select,
        selectHueZone,
        clearSelection: () => {
          select(null);
          selectHueZone(null);
        },
        // canUndo: true bypasses the isEmpty && !canUndo early-return to TemplateSelector
        canUndo: true,
        canRedo: false,
        loading: persistState.loading,
        error: null,
      };
    },
  };
});

// The flat picture as what it hands the editor: the pick, and what it is told.
vi.mock("../flat/FlatRoom", () => ({
  FLAT_ROOM_ATTR: "data-flat-room",
  FlatRoom: ({ config, command, panning, group, onPick }: Pick<FlatRoomProps, "config" | "command" | "panning" | "group" | "onPick">) => (
    <div data-testid="room-flat" data-flat-room="" data-command={command?.kind} data-panning={String(panning)}>
      <button type="button" data-testid="select-tv" onClick={() => onPick("tv")} />
      <button type="button" data-testid="empty-ground" onClick={() => onPick(null)} />
      {config.furniture.map((piece) => (
        <i key={piece.id} data-testid="flat-piece" data-piece={piece.id} data-grouped={group?.has(`furniture-${piece.id}`) || undefined} onClick={() => onPick(`furniture-${piece.id}`, true)} />
      ))}
    </div>
  ),
}));

vi.mock("../dock/RoomDock", () => ({
  // A real field and a control inside the editor root, standing in for the dock's, and stand-ins
  // for the inspector's width field on the first piece and the room panel's size fields.
  RoomDock: ({
    config,
    actions,
    add,
    room,
    selectedId,
    activeHueZoneId,
    onSelectZone,
    onSelect,
    templates,
  }: {
    templates?: { onPreview: (template: unknown) => void; onApply: (template: unknown) => void };
    onSelect: (id: string) => void;
    add: { onAddZone: (keyboard: boolean) => void; onSelectTv: () => void };
    selectedId: string | null;
    activeHueZoneId: string | null;
    onSelectZone: (zoneId: string) => void;
    config: { furniture: Array<{ id: string }> };
    actions: { onUpdateFurniture: (id: string, patch: Record<string, unknown>) => void };
    room: {
      dimensions: { widthMeters: number; depthMeters: number; heightMeters: number };
      onDimensionsChange: (d: { widthMeters: number; depthMeters: number; heightMeters: number }) => void;
    };
  }) => (
    <section
      data-testid="room-dock"
      data-room-dock=""
      data-selected={selectedId ?? ""}
      data-zone={activeHueZoneId ?? ""}
      data-furniture={config.furniture.length}
    >
      <button type="button" data-testid="preview-template" onClick={() => templates?.onPreview(TEMPLATE)} />
      <button type="button" data-testid="leave-template" onClick={() => templates?.onPreview(null)} />
      <button type="button" data-testid="apply-template" onClick={() => templates?.onApply(TEMPLATE)} />
      <button type="button" data-testid="dock-tab" />
      <button type="button" data-testid="pick-zone" onClick={() => onSelectZone("zone-1")} />
      <button type="button" data-testid="add-zone" onClick={() => add.onAddZone(false)} />
      <button type="button" data-testid="add-zone-key" onClick={() => add.onAddZone(true)} />
      <button type="button" data-testid="card-tv" onClick={() => add.onSelectTv()} />
      <button type="button" data-testid="pick-image" onClick={() => onSelect("img-layer-1")} />
      <input data-testid="dock-field" type="text" defaultValue={60} />
      <button
        type="button"
        data-testid="widen-first"
        onClick={() => {
          const first = config.furniture[0];
          if (first) actions.onUpdateFurniture(first.id, { width: 3 });
        }}
      />
      <button
        type="button"
        data-testid="grow-room"
        onClick={() => room.onDimensionsChange({ ...room.dimensions, widthMeters: 7, depthMeters: 6 })}
      />
    </section>
  ),
}));

vi.mock("../ContextMenu", () => ({
  ContextMenu: () => null,
}));

vi.mock("../TemplateSelector", () => ({
  TemplateSelector: () => null,
}));

// The 3D room as what it hands the editor: the pick, and a WebGL failure.
const room3d = vi.hoisted(() => ({
  pick: null as ((objectId: string | null) => void) | null,
  fail: null as ((error: unknown) => void) | null,
  camera: undefined as { kind: string } | undefined,
  config: null as Record<string, unknown> | null,
  morphKey: undefined as number | undefined,
  zones: null as { active: string | null; others: readonly string[] } | null | undefined,
  hover: null as ((objectId: string | null, x: number, y: number) => void) | null,
}));

vi.mock("@/features/room-view/ui/RoomView3DHost", () => ({
  RoomView3DHost: ({
    config,
    onPick,
    onFail,
    cameraCommand,
    zones,
    onHover,
    morphKey,
  }: {
    morphKey?: number;
    onHover?: (objectId: string | null, x: number, y: number) => void;
    zones?: { active: string | null; others: readonly string[] } | null;
    config: Record<string, unknown>;
    onPick?: (objectId: string | null) => void;
    onFail: (error: unknown) => void;
    cameraCommand?: { kind: string };
  }) => {
    room3d.config = config;
    room3d.morphKey = morphKey;
    room3d.pick = onPick ?? null;
    room3d.camera = cameraCommand;
    room3d.fail = onFail;
    room3d.zones = zones;
    room3d.hover = onHover ?? null;
    return <div data-testid="room-view-3d" />;
  },
}));

beforeAll(async () => {
  __preloadFacesForTests();
  await vi.dynamicImportSettled();
});

describe("RoomMapEditor — arrow keys move the view, or what is picked", () => {
  class StubResizeObserver {
    constructor(_cb: ResizeObserverCallback) {}
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  let realResizeObserver: typeof globalThis.ResizeObserver;

  beforeEach(() => {
    realResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = StubResizeObserver as unknown as typeof globalThis.ResizeObserver;
  });

  afterEach(() => {
    globalThis.ResizeObserver = realResizeObserver;
  });

  /** The editor root owns `onKeyDown`; it is the outermost div React renders. */
  function renderEditor() {
    const { container, getByTestId } = render(<RoomMapEditor />);
    const root = container.querySelector(".lm-room-editor") as HTMLElement;
    return { container, root, command: () => getByTestId("room-flat").dataset.command };
  }

  it("nudges the selected object instead, so selection still wins", () => {
    const { root, command, container } = renderEditor();
    act(() => (container.querySelector('[data-testid="select-tv"]') as HTMLElement).click());
    act(() => void fireEvent.keyDown(root, { key: "ArrowRight" }));
    expect(command()).toBeUndefined();
  });
});

describe("RoomMapEditor — the 3D room as the editing stage", () => {
  afterEach(() => {
    __resetEditStage();
    __resetRoomViewFailure();
    room3d.pick = null;
    room3d.fail = null;
    room3d.camera = undefined;
  });

  it("shows a template the drawer rests on without saving it, and lays it out as one step when applied", async () => {
    persistState.apply.mockClear();
    persistState.replace.mockClear();
    persistState.configOverride = { laidOut: { template: "tv55" }, furniture: [{ id: "mine", type: "chair", x: 1, y: 1, width: 0.5, height: 0.5 }] };
    const view = render(<RoomMapEditor />);
    await act(async () => {});
    const stage = view.getByTestId("room-map-stage");
    await act(async () => view.getByTestId("preview-template").click());
    expect(view.getAllByTestId("flat-piece")).toHaveLength(2);
    expect(view.getByTestId("room-dock")).toHaveAttribute("data-furniture", "1");
    expect(stage).toHaveAttribute("data-previewing");
    await act(async () => view.getByTestId("leave-template").click());
    expect(view.getAllByTestId("flat-piece")).toHaveLength(1);
    expect(stage).not.toHaveAttribute("data-previewing");
    expect(persistState.apply).not.toHaveBeenCalled();
    expect(persistState.replace).not.toHaveBeenCalled();

    await act(async () => view.getByTestId("preview-template").click());
    await act(async () => view.getByTestId("apply-template").click());
    expect(persistState.replace).toHaveBeenCalledOnce();
    expect(persistState.replace).toHaveBeenCalledWith(expect.objectContaining({ furniture: TEMPLATE.furniture }));
    expect(persistState.apply).not.toHaveBeenCalled();
    persistState.configOverride = {};
  });
});
