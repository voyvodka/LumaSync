import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { lightsStore } from "@/features/lights/state/lightsStore";
import { LAYOUT, lightsNow, stripRow } from "@/test/lights";
import { renderWithShellStores } from "@/test/shellProviders";

import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";

import { furnitureObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "../../model/objectId";
import type { RoomMapDocument } from "../../state/useRoomMapDocument";
import { __closeLightList } from "../view/ViewStage";
import type { RoomFailure } from "../RoomMapEditor";
import { __openFlatForTests, __preloadFacesForTests, __resetRoomViewFailure, RoomMapSurface } from "../RoomMapSurface";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: async () => () => {} }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn<() => Promise<null>>().mockResolvedValue(null),
  Channel: class {
    onmessage = null;
  },
}));

const store = vi.hoisted(() => ({ state: {} as Record<string, unknown>, failLoad: false }));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    onSaved: () => () => {},
    load: () => (store.failLoad ? Promise.reject(new Error("unreadable")) : Promise.resolve(store.state)),
    update: async (fn: (current: Record<string, unknown>) => Record<string, unknown> | null) => {
      const partial = fn(store.state);
      if (partial !== null) store.state = { ...store.state, ...partial };
      return store.state;
    },
  },
}));

const held = vi.hoisted(() => ({ doc: null as RoomMapDocument | null }));

// The editor stands in as a button that edits the map and a readout of its history, so a test can
// tell whether the map outlived a switch.
vi.mock("../RoomMapEditor", () => ({
  RoomMapEditor: ({ doc, roomFailure, lampFamilies, room3d }: { room3d?: boolean; lampFamilies?: ReadonlyMap<number, string>; doc: RoomMapDocument; roomFailure?: RoomFailure | null }) => {
    held.doc = doc;
    return (
    <div data-testid="editor" data-can-undo={String(doc.canUndo)} data-furniture={doc.config.furniture.length} data-lamps={lampFamilies?.size} data-room-failed={roomFailure ? "true" : undefined} data-room3d={room3d}>
      <button type="button" data-testid="editor-say" onClick={() => doc.notice.show({ text: "said" })} />
      <button type="button" data-testid="editor-retry" onClick={() => roomFailure?.onRetry()} />
      <button
        type="button"
        data-testid="editor-edit"
        onClick={() => doc.apply({ dimensions: { ...doc.config.dimensions, widthMeters: 6 } })}
      />
      <button
        type="button"
        data-testid="editor-template"
        onClick={() => void doc.rooms.onPick({ ...DEFAULT_ROOM_MAP, furniture: [{ id: "f", type: "bed", x: 0, y: 0, width: 1.6, height: 2 }] })}
      />
    </div>
    );
  },
}));

interface ViewerProps {
  onFail: (error: unknown) => void;
  onPick?: (objectId: string | null, additive?: boolean) => void;
  onMovePiece?: unknown;
  morphKey?: number;
  config?: RoomMapConfig;
  selectedId?: string | null;
  group?: ReadonlyMap<string, boolean> | null;
  leftInset?: number;
  hintedId?: string | null;
  facesOf?: (objectId: string) => number | null;
  lampFamilies?: ReadonlyMap<number, string>;
}

const viewer = vi.hoisted(() => ({ fail: null as ((error: unknown) => void) | null, props: null as ViewerProps | null }));

vi.mock("@/features/room-view/ui/RoomView3DHost", () => ({
  RoomView3DHost: (props: ViewerProps) => {
    viewer.fail = props.onFail;
    viewer.props = props;
    return <div data-testid="room-view-3d" />;
  },
}));

const lamps = vi.hoisted(() => ({ families: new Map([[0, "playBar"]]), names: new Map([[0, "Reading lamp"]]) }));
vi.mock("../../state/useHueLampFamilies", () => ({ useHueLampFamilies: () => lamps }));

vi.mock("../TemplateSelector", () => ({
  TemplateSelector: ({ onSelect }: { onSelect: (config: RoomMapConfig) => void }) => (
    <div data-testid="templates">
      <button type="button" data-testid="template-pick" onClick={() => onSelect({ ...DEFAULT_ROOM_MAP, furniture: [{ id: "f", type: "bed", x: 0, y: 0, width: 1.6, height: 2 }] })} />
      <button type="button" data-testid="template-blank" onClick={() => onSelect({ ...DEFAULT_ROOM_MAP, laidOut: { template: "empty" } })} />
    </div>
  ),
}));

const TV = { x: 2, y: 0.2, width: 1.2, height: 0.1 };

function stored(roomMap: Partial<RoomMapConfig>) {
  store.state = { roomMap: { ...DEFAULT_ROOM_MAP, ...roomMap } };
}

async function renderSurface() {
  const view = render(<RoomMapSurface />);
  await act(async () => {});
  return view;
}

const radio = (name: string) => screen.getByRole("radio", { name });

beforeAll(async () => {
  __preloadFacesForTests();
  await vi.dynamicImportSettled();
});

beforeEach(() => {
  lightsStore.ingest(lightsNow());
  stored({ tvAnchor: TV });
  viewer.fail = null;
  viewer.props = null;
});

afterEach(() => {
  __resetRoomViewFailure();
  __closeLightList();
  store.failLoad = false;
  vi.restoreAllMocks();
});

describe("RoomMapSurface — faces", () => {
  it("opens on the room, and Edit swaps it for the editor", async () => {
    await renderSurface();
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
    expect(screen.queryByTestId("editor")).toBeNull();
    expect(radio("roomMap:face.view")).toHaveAttribute("aria-checked", "true");

    act(() => radio("roomMap:face.edit").click());

    // The face left behind unmounts.
    expect(screen.getByTestId("editor")).toBeInTheDocument();
    expect(screen.queryByTestId("room-view-3d")).toBeNull();

    act(() => radio("roomMap:face.view").click());
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
    expect(screen.queryByTestId("editor")).toBeNull();
  });

  it("reads the line over the dock out, and drops it with the face it was said in", async () => {
    await renderSurface();
    act(() => radio("roomMap:face.edit").click());
    act(() => screen.getByTestId("editor-say").click());
    expect(screen.getByTestId("room-said")).toHaveTextContent("said");
    act(() => radio("roomMap:face.view").click());
    expect(screen.getByTestId("room-said")).toBeEmptyDOMElement();
  });

  it("carries nothing in View, takes the screen for the strip behind it, and keeps the light at a click on a piece", async () => {
    stored({ tvAnchor: TV, usbStrips: [{ stripId: "s", startX: 2, startY: 0.15, endX: 3.2, endY: 0.15, ledCount: 60 }], furniture: [{ id: "sofa", type: "sofa", x: 1, y: 2, width: 2, height: 0.9 }] });
    await renderSurface();
    expect(viewer.props?.onMovePiece).toBeUndefined();

    act(() => viewer.props?.onPick?.(TV_ANCHOR_OBJECT_ID));
    expect(viewer.props?.selectedId).toBe(usbStripObjectId("s"));

    act(() => viewer.props?.onPick?.(furnitureObjectId("sofa")));
    expect(viewer.props?.selectedId).toBe(usbStripObjectId("s"));
  });

  it("lists the lights beside the room, which moves aside, and keeps the list open for the session", async () => {
    lightsStore.ingest(lightsNow(stripRow("lit", { name: "Screen strip" }), stripRow("lit", { id: "hall", address: "COM4", name: "Hall" })));
    stored({ tvAnchor: TV, usbStrips: [{ stripId: "s", startX: 2, startY: 0.15, endX: 3.2, endY: 0.15, ledCount: 60, portName: "COM3" }] });
    const first = await renderSurface();
    expect(viewer.props?.leftInset).toBe(0);
    await act(async () => fireEvent.click(screen.getByTestId("view-lights-button")));
    expect(viewer.props?.leftInset).toBeGreaterThan(272);

    fireEvent.click(await screen.findByRole("button", { name: "Screen strip" }));
    expect([viewer.props?.selectedId, viewer.props?.group ?? null]).toEqual([usbStripObjectId("s"), null]);
    fireEvent.pointerEnter(screen.getByRole("button", { name: "Hall" }));
    expect(viewer.props?.hintedId).toBe("light-hall");
    // The room has nothing to ring for it, and is shown whole.
    fireEvent.click(screen.getByRole("button", { name: "Hall" }));
    expect(viewer.props?.selectedId).toBeNull();
    expect(screen.getByRole("button", { name: "Hall" })).toHaveAttribute("aria-pressed", "true");

    act(() => viewer.props?.onPick?.(null));
    expect(screen.getByRole("button", { name: "roomMap:view.list.all" })).toHaveAttribute("aria-pressed", "true");
    first.unmount();
    await renderSurface();
    expect(screen.getByTestId("room-lights-panel")).toBeInTheDocument();
  });

  it("marks several lights together, picked in the room with ⇧", async () => {
    lightsStore.ingest(lightsNow(stripRow(), stripRow("lit", { id: "hall", address: "COM4" })));
    const strip = { startX: 1, startY: 2, endX: 2, endY: 2, ledCount: 60 };
    stored({ tvAnchor: TV, usbStrips: [{ ...strip, stripId: "a", portName: "COM3" }, { ...strip, stripId: "b", startY: 3, endY: 3, portName: "COM4" }] });
    await renderSurface();
    act(() => viewer.props?.onPick?.(usbStripObjectId("a")));
    act(() => viewer.props?.onPick?.(usbStripObjectId("b"), true));
    expect([...(viewer.props?.group ?? [])]).toEqual([[usbStripObjectId("a"), false], [usbStripObjectId("b"), false]]);
    // One of them alone.
    act(() => viewer.props?.onPick?.(usbStripObjectId("b")));
    expect([viewer.props?.group, viewer.props?.selectedId]).toEqual([null, usbStripObjectId("b")]);
  });

  it("keeps the pick at ⇧ on one of the house's own lights", async () => {
    const strip = { stripId: "a", startX: 1, startY: 2, endX: 2, endY: 2, ledCount: 60 };
    const light = { channelIndex: 0, x: 0, y: 0, z: 0 };
    stored({ tvAnchor: TV, usbStrips: [strip], hueChannels: [light], structures: [{ id: "p", kind: "light", x: 1, y: 1, fixture: "pendant" }] });
    await renderSurface();
    act(() => viewer.props?.onPick?.(usbStripObjectId("a")));
    act(() => viewer.props?.onPick?.("decor-p", true));
    expect(viewer.props?.selectedId).toBe(usbStripObjectId("a"));
    act(() => viewer.props?.onPick?.("decor-p"));
    expect(viewer.props?.selectedId).toBe("decor-p");
  });

  it("brings the picked strip out as a band and turns to its wall, with the list open and under Solid alone", async () => {
    const strip = { stripId: "a", portName: "COM4", startX: 2, startY: 0.2, endX: 3.2, endY: 0.2, ledCount: 40 };
    stored({ tvAnchor: TV, usbStrips: [strip] });
    lightsStore.ingest(lightsNow(stripRow("lit", { id: "hall", address: "COM4", name: "Hall", layout: LAYOUT })));
    const view = renderWithShellStores(<RoomMapSurface />, { lighting: { lightingMode: { kind: "solid", solid: { r: 255, g: 0, b: 0, brightness: 1 } } } });
    await act(async () => {});
    const id = usbStripObjectId("a");
    act(() => viewer.props?.onPick?.(id));
    expect(viewer.props?.facesOf?.(id)).toBeNull();
    await act(async () => fireEvent.click(screen.getByTestId("view-lights-button")));
    expect(viewer.props?.facesOf?.(id)).toBeCloseTo(0);
    expect(viewer.props?.facesOf?.("light-b")).toBeNull();
    expect(await screen.findByTestId("strip-band")).toBeInTheDocument();
    expect(await screen.findByTestId("light-bar")).toBeInTheDocument();
    view.setLighting({ lightingMode: { kind: "ambilight" } });
    expect(screen.queryByTestId("strip-band")).toBeNull();
    expect(viewer.props?.facesOf?.(id)).toBeNull();
  });

  it("gives a strip a place in the room by its port, and opens Edit on it", async () => {
    lightsStore.ingest(lightsNow(stripRow(), stripRow("lit", { id: "hall", address: "COM4", name: "Hall", layout: LAYOUT })));
    await renderSurface();
    await act(async () => fireEvent.click(screen.getByTestId("view-lights-button")));
    fireEvent.click(await screen.findByRole("button", { name: "Hall" }));
    act(() => fireEvent.click(screen.getByTestId("view-card-place")));
    const placed = held.doc?.config.usbStrips ?? [];
    expect(placed.map(({ portName, ledCount }) => [portName, ledCount])).toEqual([["COM4", 40]]);
    expect(held.doc?.selectedId).toBe(usbStripObjectId(placed[0]!.stripId));
    expect(screen.getByTestId("editor")).toHaveAttribute("data-can-undo", "true");
  });

  it("keeps the map's history across a switch, because the map is the surface's", async () => {
    await renderSurface();
    act(() => radio("roomMap:face.edit").click());
    act(() => screen.getByTestId("editor-edit").click());
    expect(screen.getByTestId("editor")).toHaveAttribute("data-can-undo", "true");

    act(() => radio("roomMap:face.view").click());
    act(() => radio("roomMap:face.edit").click());

    expect(screen.getByTestId("editor")).toHaveAttribute("data-can-undo", "true");
  });

  // Edit needs them too: a Hue light's inspector names the model the bridge reports.
  it("hands the lamp shapes to either face", async () => {
    await renderSurface();
    expect(viewer.props?.lampFamilies).toBe(lamps.families);

    act(() => radio("roomMap:face.edit").click());
    expect(screen.getByTestId("editor")).toHaveAttribute("data-lamps", "1");
  });

  it("keeps keyboard focus on the switch as the arrow keys change the face", async () => {
    await renderSurface();
    const view = radio("roomMap:face.view");
    view.focus();

    act(() => {
      fireEvent.keyDown(view, { key: "ArrowRight" });
    });

    expect(screen.getByTestId("editor")).toBeInTheDocument();
    expect(document.activeElement).toBe(radio("roomMap:face.edit"));
  });

  it("offers no templates over a map it could not read, and reads it again on a retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stored({});
    store.failLoad = true;
    await renderSurface();
    expect(screen.queryByTestId("templates")).toBeNull();
    expect(screen.getByText("roomMap:loadError")).toBeInTheDocument();
    store.failLoad = false;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "roomMap:persistRetry" }));
    });
    expect(screen.getByTestId("templates")).toBeInTheDocument();
  });

  it("opens the editor when a blank room is picked on an untouched map, where nothing changes", async () => {
    stored({});
    await renderSurface();
    await act(async () => fireEvent.click(screen.getByTestId("template-blank")));
    expect(screen.queryByTestId("templates")).toBeNull();
    expect(screen.getByTestId("editor")).toHaveAttribute("data-can-undo", "false");
  });

  it("opens a first pick on the flat picture where the room could not be drawn", async () => {
    __openFlatForTests();
    stored({});
    await renderSurface();
    await act(async () => fireEvent.click(screen.getByTestId("template-pick")));
    expect(screen.getByTestId("editor")).toHaveAttribute("data-furniture", "1");
    expect(screen.getByTestId("editor")).toHaveAttribute("data-room3d", "false");
  });

  it("stays in a blank room picked by hand when the tab is opened again", async () => {
    stored({});
    const first = await renderSurface();
    await act(async () => fireEvent.click(screen.getByTestId("template-blank")));
    first.unmount();
    await renderSurface();
    expect(screen.queryByTestId("templates")).toBeNull();
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
  });

  it("opens an empty map with no history on the templates, before either face", async () => {
    stored({});
    await renderSurface();
    expect(screen.getByTestId("templates")).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByTestId("room-view-3d")).toBeNull();
  });

  it("opens a room that holds only a traced floor plan on the room, not the templates that would drop it", async () => {
    stored({ dimensions: { widthMeters: 8, depthMeters: 6, heightMeters: 2.5 }, imageLayers: [{ id: "i", path: "/plan.png", label: "Plan", offsetX: 0, offsetY: 0, scale: 1 }] });
    await renderSurface();
    expect(screen.queryByTestId("templates")).toBeNull();
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
  });

  it("lays a template out in place of one nothing was done to as one undo step, staying in the editor", async () => {
    stored({ tvAnchor: TV, laidOut: { template: "tv55" } });
    await renderSurface();
    act(() => radio("roomMap:face.edit").click());
    // The pick saves the map; its write settles inside act.
    await act(async () => {
      fireEvent.click(screen.getByTestId("editor-template"));
    });
    expect(screen.queryByTestId("templates")).toBeNull();
    const editor = screen.getByTestId("editor");
    expect(editor).toHaveAttribute("data-furniture", "1");
    expect(editor).toHaveAttribute("data-can-undo", "true");
    expect(store.state).not.toHaveProperty("roomLayouts");
  });

  it("keeps the templates for a map holding only the Hue channels the bridge seeded", async () => {
    stored({ hueChannels: [{ channelIndex: 0, x: 0.5, y: 0, z: 0 }] });
    await renderSurface();
    expect(screen.getByTestId("templates")).toBeInTheDocument();
  });
});

describe("RoomMapSurface — several rooms", () => {
  const BED = { id: "bed", type: "bed" as const, x: 0, y: 0, width: 1.6, height: 2 };
  const keep = (roomMap: Partial<RoomMapConfig>, other: Partial<RoomMapConfig>) => {
    stored(roomMap);
    store.state = {
      ...store.state,
      roomLayouts: { activeId: "a", rooms: [{ id: "a" }, { id: "b", config: { ...DEFAULT_ROOM_MAP, ...other } }] },
    };
  };
  /** The View face with the document in hand, read off the editor on the way. */
  async function inView() {
    await renderSurface();
    act(() => radio("roomMap:face.edit").click());
    act(() => radio("roomMap:face.view").click());
    return held.doc!.rooms;
  }

  it("morphs the View face into the room it switches to", async () => {
    keep({ tvAnchor: TV }, { tvAnchor: TV, furniture: [BED] });
    const rooms = await inView();
    const before = viewer.props?.morphKey;
    await act(async () => rooms.onSwitch("b"));
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
    expect(viewer.props?.morphKey).not.toBe(before);
    expect(viewer.props?.config?.furniture).toEqual([BED]);
  });

  it("does not morph for an ordinary edit", async () => {
    keep({ tvAnchor: TV }, {});
    await inView();
    const before = viewer.props?.morphKey;
    await act(async () => held.doc!.apply({ furniture: [BED] }));
    expect(viewer.props?.config?.furniture).toEqual([BED]);
    expect(viewer.props?.morphKey).toBe(before);
  });

  it("opens a blank room where it is drawn, not on the first run's templates", async () => {
    keep({ tvAnchor: TV }, {});
    const rooms = await inView();
    await act(async () => rooms.onSwitch("b"));
    expect(screen.queryByTestId("templates")).toBeNull();
    expect(screen.getByTestId("editor")).toHaveAttribute("data-can-undo", "false");
    expect(radio("roomMap:face.edit")).toHaveAttribute("aria-checked", "true");
  });

  it("opens on a blank room the user left active, not on the templates", async () => {
    keep({}, { tvAnchor: TV });
    await renderSurface();
    expect(screen.queryByTestId("templates")).toBeNull();
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
  });
});

describe("RoomMapSurface — a room that cannot open", () => {
  it("falls back to the flat picture and logs, stays there on the next visit, and View tries again", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const first = await renderSurface();

    act(() => viewer.fail?.(new Error("no WebGL")));

    expect(error).toHaveBeenCalled();
    expect(screen.getByTestId("editor")).toHaveAttribute("data-room-failed", "true");

    first.unmount();
    await renderSurface();
    expect(screen.getByTestId("editor")).toBeInTheDocument();
    expect(screen.queryByTestId("room-view-3d")).toBeNull();

    act(() => radio("roomMap:face.viewUnavailable").click());
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
    expect(radio("roomMap:face.view")).toHaveAttribute("aria-checked", "true");
  });

  it("goes back to View when the line's Try again is pressed after View failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await renderSurface();
    act(() => viewer.fail?.(new Error("WebGL context lost")));
    act(() => screen.getByTestId("editor-retry").click());
    expect(screen.getByTestId("room-view-3d")).toBeInTheDocument();
    // The line it was pressed in is gone: the keys stay on the switch.
    expect(document.activeElement).toBe(radio("roomMap:face.view"));
  });
});
