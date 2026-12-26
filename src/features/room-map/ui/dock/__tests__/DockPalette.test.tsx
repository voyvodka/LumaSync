import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { __setMissingHueAreaForTests } from "@/features/hue/state/missingHueArea";
import { DEFAULT_ROOM_MAP, type FurnitureType, type RoomMapConfig } from "@/shared/contracts/roomMap";

import type { LibraryDrop } from "../../../model/libraryDrop";
import { DockPalette, type DockPaletteProps } from "../DockPalette";
import type { PaletteHueArea } from "../HueAreaNote";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

function renderPalette(overrides: Partial<DockPaletteProps> = {}) {
  const props: DockPaletteProps = {
    config: DEFAULT_ROOM_MAP,
    screen: null,
    onAddWallItem: vi.fn<DockPaletteProps["onAddWallItem"]>(),
    onAddPieces: vi.fn<DockPaletteProps["onAddPieces"]>(),
    onAddMonitor: vi.fn<DockPaletteProps["onAddMonitor"]>(),
    onFollowMonitor: vi.fn<DockPaletteProps["onFollowMonitor"]>(),
    onAddFurniture: vi.fn<(type: FurnitureType) => void>(),
    onAddTv: vi.fn<() => void>(),
    onAddScreen: vi.fn<DockPaletteProps["onAddScreen"]>(),
    onSelectTv: vi.fn<() => void>(),
    onAddStrip: vi.fn<() => void>(),
    onAddZone: vi.fn<() => void>(),
    hue: null,
    room: { dimensions: DEFAULT_ROOM_MAP.dimensions, onDimensionsChange: vi.fn<DockPaletteProps["room"]["onDimensionsChange"]>(), minimumSize: { widthMeters: 0, depthMeters: 0 }, previewing: false },
    ...overrides,
  };
  render(<DockPalette {...props} />);
  return props;
}

const tile = (testId: string) => screen.getByTestId(testId);
// The drawer is its own chunk: the first open waits for it.
const openLibrary = async () => {
  fireEvent.click(tile("palette-add"));
  await screen.findByRole("dialog", { name: "roomMap:library.label" });
};
const shelf = async (tab: "furniture" | "light") => {
  if (tile("palette-add").getAttribute("aria-expanded") !== "true") await openLibrary();
  fireEvent.click(tile(`library-tab-${tab}`));
};
const ready: PaletteHueArea = { state: { kind: "ready", orphanedAreaId: false }, zoneCount: 2, lightCount: 4, channelsStatus: null, refreshing: false };

describe("DockPalette", () => {
  it("is one row: Add, the templates where the editor has them, and the Hue area's state", async () => {
    const onTemplates = vi.fn<() => void>();
    renderPalette({ onTemplates, hue: ready });
    expect(screen.queryByTestId("library-cards")).toBeNull();
    fireEvent.click(tile("palette-templates"));
    expect(onTemplates).toHaveBeenCalledOnce();
    expect(
      screen.getByText('roomMap:hueZones.areaState.readyZones {"count":4,"zones":"roomMap:hueZones.areaState.zoneCount {\\"count\\":2}"}'),
    ).toBeInTheDocument();
    cleanup();
    renderPalette();
    expect(screen.queryByTestId("palette-templates")).toBeNull();
  });

  describe("the room's width and depth", () => {
    const size = (name: string) => screen.getByRole("spinbutton", { name: `roomMap:settings.${name}` });
    const type = (input: HTMLElement, value: string) => {
      fireEvent.change(input, { target: { value } });
      fireEvent.keyDown(input, { key: "Enter" });
    };

    it("stand under their names, each called whole for a screen reader, after the two buttons", () => {
      renderPalette({ onTemplates: vi.fn<() => void>(), hue: ready });
      expect(screen.getByText("roomMap:settings.width")).toBeVisible();
      expect(screen.getByText("roomMap:settings.depth")).toBeVisible();
      const stops = [tile("palette-add"), size("roomWidth"), size("roomDepth")];
      expect(stops.map((stop) => stop.tabIndex)).toEqual([0, 0, 0]);
      for (const [i, stop] of stops.slice(1).entries()) expect(stops[i]!.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // The arrows walk the buttons; in a field they are the number's.
      expect(screen.getByRole("toolbar")).not.toContainElement(size("roomWidth"));
    });

    it("change one side and leave the rest, a comma for the decimal mark", () => {
      const { room } = renderPalette();
      type(size("roomWidth"), "4,2");
      expect(room.onDimensionsChange).toHaveBeenLastCalledWith({ ...DEFAULT_ROOM_MAP.dimensions, widthMeters: 4.2 }, false);
      type(size("roomDepth"), "3.6");
      expect(room.onDimensionsChange).toHaveBeenLastCalledWith({ ...DEFAULT_ROOM_MAP.dimensions, depthMeters: 3.6 }, false);
    });

    it("take nothing smaller than the outline, or a cupboard, or larger than a hall", () => {
      const { room } = renderPalette({ room: { dimensions: DEFAULT_ROOM_MAP.dimensions, onDimensionsChange: vi.fn<DockPaletteProps["room"]["onDimensionsChange"]>(), minimumSize: { widthMeters: 2.5, depthMeters: 0 }, previewing: false } });
      for (const [field, value] of [["roomWidth", "2.4"], ["roomDepth", "0.9"], ["roomDepth", "31"]] as const) type(size(field), value);
      expect(room.onDimensionsChange).not.toHaveBeenCalled();
      expect(size("roomWidth")).toHaveValue("5.00");
      type(size("roomWidth"), "2.5");
      expect(room.onDimensionsChange).toHaveBeenCalledOnce();
    });

    it("take no input while a template is on show in the room's place", () => {
      renderPalette({ room: { dimensions: DEFAULT_ROOM_MAP.dimensions, onDimensionsChange: vi.fn<DockPaletteProps["room"]["onDimensionsChange"]>(), minimumSize: { widthMeters: 0, depthMeters: 0 }, previewing: true } });
      expect(size("roomWidth")).toBeDisabled();
      expect(size("roomDepth")).toBeDisabled();
      expect(size("roomWidth")).toHaveValue("5.00");
    });
  });

  it("opens the library from Add, its own press closing it", async () => {
    renderPalette();
    const add = tile("palette-add");
    expect(add).toHaveAttribute("aria-haspopup", "dialog");
    await openLibrary();
    expect(add).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("radio", { checked: true })).toHaveFocus();
    fireEvent.click(add);
    expect(add).toHaveAttribute("aria-expanded", "false");
  });

  it("adds a computer under the screen's desk and speakers on both sides of the screen, each in one press", async () => {
    const config: RoomMapConfig = {
      ...DEFAULT_ROOM_MAP,
      furniture: [{ id: "desk", type: "table", variant: "desk", x: 1.5, y: 0, width: 1.8, height: 0.7 }],
      tvAnchor: { x: 2.1, y: 0.12, width: 0.6, height: 0.05, screenKind: "monitor" },
    };
    const props = renderPalette({ config, screen: "monitor" });
    await shelf("furniture");
    fireEvent.click(tile("palette-computer"));
    expect(vi.mocked(props.onAddPieces).mock.calls[0]![0]).toEqual([expect.objectContaining({ type: "other", variant: "computer", rotation: 180 })]);
    expect(tile("palette-add")).toHaveAttribute("aria-expanded", "false");
    await shelf("furniture");
    fireEvent.click(tile("palette-speaker"));
    expect(vi.mocked(props.onAddPieces).mock.calls[1]![0].map((p) => p.variant)).toEqual(["speaker", "speaker"]);
    expect(props.onAddFurniture).not.toHaveBeenCalled();
  });

  it("hangs a picture on a free stretch of wall", async () => {
    const props = renderPalette();
    await shelf("furniture");
    fireEvent.click(tile("palette-picture"));
    expect(vi.mocked(props.onAddWallItem).mock.calls[0]![0]).toMatchObject({ kind: "picture", width: 0.8, heightMeters: 0.6 });
  });

  it("adds a piece of the pressed type and closes the library", async () => {
    const props = renderPalette();
    await shelf("furniture");
    fireEvent.click(tile("palette-table"));
    expect(props.onAddFurniture).toHaveBeenCalledWith("table", expect.anything());
    expect(tile("palette-add")).toHaveAttribute("aria-expanded", "false");
  });

  it("names each piece's size in its tooltip", async () => {
    renderPalette();
    await shelf("furniture");
    expect(tile("palette-sofa").getAttribute("title")).toBe(
      'roomMap:palette.size {"name":"roomMap:furniture.type.sofa","width":"2.0","depth":"0.9"}',
    );
  });

  it("takes you to the TV there is instead of adding a second", async () => {
    const props = renderPalette({ screen: "tv" });
    await shelf("furniture");
    expect(tile("palette-tv")).toHaveAccessibleName("roomMap:palette.selectTv");
    fireEvent.click(tile("palette-tv"));
    expect(props.onSelectTv).toHaveBeenCalledTimes(1);
    expect(props.onAddTv).not.toHaveBeenCalled();
  });

  describe("the screen's two cards", () => {
    const screenOf = (over: object = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, tvAnchor: { x: 2, y: 0.3, width: 1, height: 0.1, ...over } });
    const ticked = (id: string) => tile(id).querySelector("[class*=badge]") !== null;

    it("tick the TV the room has, or offer to make the monitor there one", async () => {
      const props = renderPalette({ screen: "monitor", config: screenOf({ screenKind: "monitor" }) });
      await shelf("furniture");
      expect(tile("palette-monitor")).toHaveTextContent("roomMap:inspector.screenKind.monitor");
      expect(tile("palette-monitor").querySelector("[data-screen]")).toHaveAttribute("data-screen", "monitor");
      expect([ticked("palette-monitor"), ticked("palette-tv")]).toEqual([false, false]);
      expect(tile("palette-tv")).toHaveAccessibleName("roomMap:palette.makeTv");
      fireEvent.click(tile("palette-tv"));
      expect(vi.mocked(props.onAddScreen).mock.calls[0]![0]).toEqual({ screen: expect.objectContaining({ screenKind: "tv", x: 2, width: 1 }) });
      cleanup();
      renderPalette({ screen: "tv", config: screenOf() });
      await shelf("furniture");
      expect(ticked("palette-tv")).toBe(true);
    });

    it.each(["monitor", "tv"] as const)("add one more monitor to a room whose %s is followed, and leave that as it is", async (screenKind) => {
      const furniture = [{ id: "d", type: "table" as const, variant: "desk" as const, x: 1.8, y: 0, width: 1.6, height: 0.7 }];
      const props = renderPalette({ screen: screenKind, config: { ...screenOf({ screenKind, x: 2.2, y: 0.1, width: 0.6, mountHeightMeters: screenKind === "tv" ? 1.8 : undefined, locked: true }), furniture } });
      await shelf("furniture");
      expect(tile("palette-monitor")).toHaveAccessibleName('roomMap:palette.add {"name":"roomMap:inspector.screenKind.monitor"}');
      fireEvent.click(tile("palette-monitor"));
      expect(vi.mocked(props.onAddMonitor).mock.calls[0]![0]).toMatchObject({ piece: { variant: "monitor" } });
      expect([props.onAddScreen, props.onAddTv, props.onSelectTv].some((spy) => vi.mocked(spy).mock.calls.length > 0)).toBe(false);
    });

    // The first screen went on the same desk, through the monitor that stood there.
    it("have the lights follow the monitor there is in a room with no screen, the nearest the TV wall, and add none", async () => {
      const at = (id: string, y: number) => ({ id, type: "other" as const, variant: "monitor" as const, x: 2.3, y, width: 0.6, height: 0.2, rotation: 180 });
      const props = renderPalette({ config: { ...DEFAULT_ROOM_MAP, furniture: [at("far", 2), at("near", 0.04)] } });
      await shelf("furniture");
      expect(tile("palette-monitor")).toHaveAccessibleName("roomMap:inspector.followScreen");
      fireEvent.click(tile("palette-monitor"));
      expect(props.onFollowMonitor).toHaveBeenCalledExactlyOnceWith("near", expect.anything());
      expect([props.onAddScreen, props.onAddTv, props.onAddMonitor].some((spy) => vi.mocked(spy).mock.calls.length > 0)).toBe(false);
    });

    it("say that the desk has no room for one more", async () => {
      const furniture = [{ id: "d", type: "table" as const, variant: "desk" as const, x: 2.2, y: 0, width: 0.9, height: 0.7 }];
      const props = renderPalette({ screen: "monitor", config: { ...screenOf({ screenKind: "monitor", x: 2.35, y: 0.1, width: 0.6 }), furniture } });
      await shelf("furniture");
      fireEvent.click(tile("palette-monitor"));
      expect(props.onAddMonitor).toHaveBeenCalledWith(null, expect.anything());
    });

    it("bring a desk with a monitor in a room with none, and hang a TV with no unit as before", async () => {
      const props = renderPalette();
      await shelf("furniture");
      fireEvent.click(tile("palette-monitor"));
      expect(vi.mocked(props.onAddScreen).mock.calls[0]![0]).toMatchObject({ screen: { screenKind: "monitor" }, desk: { type: "table", variant: "desk" } });
      await shelf("furniture");
      fireEvent.click(tile("palette-tv"));
      expect(props.onAddTv).toHaveBeenCalledOnce();
      expect(props.onAddScreen).toHaveBeenCalledOnce();
    });

    it("leave a locked screen as it is", async () => {
      const props = renderPalette({ screen: "monitor", config: screenOf({ locked: true, screenKind: "monitor" }) });
      await shelf("furniture");
      expect(tile("palette-tv")).toHaveAccessibleName("roomMap:palette.selectMonitor");
      fireEvent.click(tile("palette-tv"));
      expect(props.onSelectTv).toHaveBeenCalledOnce();
      expect(props.onAddScreen).not.toHaveBeenCalled();
    });
  });

  it("puts a desk, a bookshelf, a cabinet, a bed and a counter against a wall, and a table on the floor", async () => {
    const props = renderPalette();
    const calls = vi.mocked(props.onAddPieces).mock.calls;
    for (const [id, piece] of [
      ["table-desk", { type: "table", variant: "desk", y: 0 }],
      ["storage-bookshelf", { type: "storage", variant: "bookshelf", y: 0, rotation: 180 }],
      ["storage", { type: "storage", y: 0, rotation: 180 }],
      ["bed", { type: "bed", y: 0, rotation: 180 }],
      ["kitchen", { type: "kitchen", y: 0, rotation: 180 }],
    ] as const) {
      await shelf("furniture");
      fireEvent.click(tile(`palette-${id}`));
      expect(calls[calls.length - 1]![0]).toEqual([expect.objectContaining(piece)]);
    }
    expect(props.onAddFurniture).not.toHaveBeenCalled();
    await shelf("furniture");
    fireEvent.click(tile("palette-table"));
    expect(props.onAddFurniture).toHaveBeenCalledWith("table", expect.anything());
  });

  it("puts one on the free floor where no wall has room for it, as the model its card names", async () => {
    const furniture = [{ id: "full", type: "storage" as const, x: 0, y: 0, width: DEFAULT_ROOM_MAP.dimensions.widthMeters, height: DEFAULT_ROOM_MAP.dimensions.depthMeters }];
    const props = renderPalette({ config: { ...DEFAULT_ROOM_MAP, furniture } });
    await shelf("furniture");
    fireEvent.click(tile("palette-storage-bookshelf"));
    expect(props.onAddFurniture).toHaveBeenCalledWith("storage", expect.anything(), "bookshelf");
  });

  it("adds an LED strip from the Light shelf, there with no Hue side too", async () => {
    const props = renderPalette();
    await shelf("light");
    expect(screen.queryByTestId("palette-zone")).toBeNull();
    fireEvent.click(tile("palette-strip"));
    expect(props.onAddStrip).toHaveBeenCalledTimes(1);
  });

  it("adds a Hue zone from the Light shelf in a room with a Hue side", async () => {
    const props = renderPalette({ hue: ready });
    await shelf("light");
    fireEvent.click(tile("palette-zone"));
    expect(props.onAddZone).toHaveBeenCalledTimes(1);
  });

  it("sends a zone pressed with no area to the way to get one", async () => {
    __setMissingHueAreaForTests("create");
    const onNavigateToHue = vi.fn<() => void>();
    const props = renderPalette({
      hue: { state: { kind: "no-area", orphanedAreaId: false }, zoneCount: 0, lightCount: 0, channelsStatus: null, refreshing: false, onNavigateToHue },
    });
    await shelf("light");
    const zone = tile("palette-zone");
    expect(zone).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(zone);
    expect(props.onAddZone).not.toHaveBeenCalled();
    const ctas = screen.getAllByRole("button", { name: "roomMap:hueZones.areaState.noAreaCta" });
    expect(ctas.some((cta) => cta === document.activeElement)).toBe(true);
    fireEvent.click(document.activeElement as HTMLElement);
    expect(onNavigateToHue).toHaveBeenCalledOnce();
  });

  it("asks for a choice, not for a new area, where the bridge has some", () => {
    __setMissingHueAreaForTests("choose");
    renderPalette({
      hue: { state: { kind: "no-area", orphanedAreaId: false }, zoneCount: 0, lightCount: 0, channelsStatus: null, refreshing: false, onNavigateToHue: () => {} },
    });
    expect(screen.getAllByRole("button", { name: "roomMap:hueZones.areaState.notChosenCta" }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "roomMap:hueZones.areaState.noAreaCta" })).toBeNull();
  });

  it("closes when Tab leaves it, handing focus back to Add", async () => {
    renderPalette();
    await shelf("furniture");
    fireEvent.blur(tile("palette-sofa"), { relatedTarget: null });
    expect(tile("palette-add")).toHaveAttribute("aria-expanded", "false");
    expect(tile("palette-add")).toHaveFocus();
  });

  it("opens on the shelf it was last left on", async () => {
    renderPalette();
    await shelf("light");
    cleanup();
    renderPalette();
    await openLibrary();
    expect(tile("library-tab-light")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("palette-strip")).toBeInTheDocument();
  });

  it("fades a shelf in only when it was changed, the tab keeping focus and its cards ready", async () => {
    const props = renderPalette();
    await openLibrary();
    const first = tile("library-cards");
    expect(first).not.toHaveAttribute("data-switched");
    const other = [tile("library-tab-furniture"), tile("library-tab-light")].find((tab) => tab.getAttribute("aria-checked") === "false")!;
    act(() => other.focus());
    fireEvent.click(other);
    // A new element, or the fade would play on the first change alone.
    expect(tile("library-cards")).not.toBe(first);
    expect(tile("library-cards")).toHaveAttribute("data-switched");
    expect(other).toHaveFocus();
    await shelf("light");
    fireEvent.click(tile("palette-strip"));
    expect(props.onAddStrip).toHaveBeenCalledTimes(1);

    // Opened again, it is simply there.
    await openLibrary();
    expect(tile("library-cards")).not.toHaveAttribute("data-switched");
  });

  it("walks the cards with the arrows as one tab stop, and never adds", async () => {
    const props = renderPalette();
    await shelf("furniture");
    const cards = Array.from(tile("library-cards").querySelectorAll("button"));
    expect(cards.filter((b) => b.tabIndex === 0)).toHaveLength(1);
    expect(cards[0]).toBe(tile("palette-tv"));
    const sofa = tile("palette-sofa");
    act(() => sofa.focus());
    fireEvent.keyDown(sofa, { key: "ArrowRight" });
    expect(cards[3]).toHaveFocus();
    fireEvent.keyDown(cards[3]!, { key: "ArrowDown" });
    expect(cards[8]).toHaveFocus();
    const last = cards[cards.length - 1]!;
    fireEvent.keyDown(cards[8]!, { key: "End" });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Home" });
    expect(cards[0]).toHaveFocus();
    expect(props.onAddFurniture).not.toHaveBeenCalled();
  });

  describe("dragging a card out", () => {
    const fakeDrop = (lands = true): LibraryDrop => ({ hover: vi.fn<LibraryDrop["hover"]>(() => true), land: vi.fn<LibraryDrop["land"]>(() => lands), cancel: vi.fn<() => void>() });
    const pointer = (type: string, x: number, y: number) =>
      act(() => {
        window.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, buttons: type === "pointermove" ? 1 : 0, bubbles: true }));
      });
    const press = (testId: string) => fireEvent.pointerDown(tile(testId), { button: 0, clientX: 10, clientY: 10, pointerId: 1 });

    it("becomes a drag past the click slop, closing the drawer, and lands where it is let go", async () => {
      const drop = fakeDrop();
      const props = renderPalette({ drop });
      await shelf("furniture");
      press("palette-sofa");
      pointer("pointermove", 13, 12);
      expect(drop.hover).not.toHaveBeenCalled();
      pointer("pointermove", 200, 120);
      expect(drop.hover).toHaveBeenCalledWith({ kind: "furniture", type: "sofa" }, 200, 120);
      expect(tile("palette-add")).toHaveAttribute("aria-expanded", "false");
      expect(document.documentElement).toHaveAttribute("data-library-drag");
      pointer("pointerup", 210, 130);
      expect(drop.land).toHaveBeenCalledWith({ kind: "furniture", type: "sofa" }, 210, 130);
      expect(document.documentElement).not.toHaveAttribute("data-library-drag");
      // The click the drag ends with is not a second add.
      fireEvent.click(tile("palette-sofa"));
      expect(props.onAddFurniture).not.toHaveBeenCalled();
    });

    it("cancels on Escape, ahead of the editor, and gives the keys back to Add", async () => {
      const drop = fakeDrop();
      const outer = vi.fn<(event: KeyboardEvent) => void>();
      document.addEventListener("keydown", outer);
      renderPalette({ drop });
      await shelf("furniture");
      press("palette-sofa");
      pointer("pointermove", 200, 120);
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(drop.cancel).toHaveBeenCalledOnce();
      expect(outer).not.toHaveBeenCalled();
      expect(tile("palette-add")).toHaveFocus();
      pointer("pointerup", 200, 120);
      expect(drop.land).not.toHaveBeenCalled();
      document.removeEventListener("keydown", outer);
    });

    it("hands the keys back to Add when the drop finds no floor", async () => {
      renderPalette({ drop: fakeDrop(false) });
      await shelf("furniture");
      press("palette-sofa");
      pointer("pointermove", 200, 120);
      pointer("pointerup", 200, 120);
      expect(tile("palette-add")).toHaveFocus();
      // The drag's click guard lasts until the next task; no click came to spend it.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    it("says where letting go would add nothing", async () => {
      const drop = fakeDrop();
      drop.hover = vi.fn<LibraryDrop["hover"]>(() => false);
      renderPalette({ drop });
      await shelf("furniture");
      press("palette-sofa");
      pointer("pointermove", 200, 120);
      expect(document.documentElement).toHaveAttribute("data-library-drag", "refused");
      pointer("pointerup", 200, 120);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    it("lets go of a card when the window loses the pointer or its focus", async () => {
      const drop = fakeDrop();
      renderPalette({ drop });
      await shelf("furniture");
      press("palette-sofa");
      pointer("pointermove", 200, 120);
      act(() => {
        window.dispatchEvent(new Event("blur"));
      });
      expect(drop.cancel).toHaveBeenCalledOnce();
      expect(document.documentElement).not.toHaveAttribute("data-library-drag");

      press("palette-chair");
      pointer("pointermove", 200, 120);
      act(() => {
        window.dispatchEvent(new PointerEvent("pointermove", { clientX: 220, clientY: 130, pointerId: 1, buttons: 0 }));
      });
      expect(drop.cancel).toHaveBeenCalledTimes(2);
      pointer("pointerup", 220, 130);
      expect(drop.land).not.toHaveBeenCalled();
    });

    it("keeps a press that stays put a click, and a placed TV unheld", async () => {
      const drop = fakeDrop();
      const props = renderPalette({ drop, screen: "tv" });
      await shelf("furniture");
      press("palette-table");
      pointer("pointermove", 12, 11);
      pointer("pointerup", 12, 11);
      fireEvent.click(tile("palette-table"));
      expect(props.onAddFurniture).toHaveBeenCalledWith("table", expect.anything());
      await shelf("furniture");
      press("palette-tv");
      pointer("pointermove", 200, 120);
      expect(drop.hover).not.toHaveBeenCalled();
      pointer("pointerup", 200, 120);
    });
  });
});
