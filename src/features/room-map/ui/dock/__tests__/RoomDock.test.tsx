import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import type { StandingSpot } from "@/features/room-view/ui/standingSpot";

import type { FollowSpot } from "../../../state/useStandingSpot";
import { DOCK_HEIGHT_PX } from "../dockGeometry";
import type { GroupSelection } from "../GroupCard";
import { RoomDock, type RoomDockProps } from "../RoomDock";
import { cardActions, cardSource, field, openMore } from "./renderCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

const strip = (stripId: string, ledCount: number): UsbStripPlacement => ({ stripId, startX: 1, startY: 0.2, endX: 3, endY: 0.2, ledCount });

const LAMP = { channelIndex: 0, channelId: 0, x: 0, y: 0, z: 0, label: "Shelf lamp" };

const config: RoomMapConfig = {
  ...DEFAULT_ROOM_MAP,
  furniture: [{ id: "sofa", type: "sofa", x: 1, y: 2, width: 2, height: 0.9, label: "Couch" }],
  usbStrips: [strip("a", 60), strip("b", 144)],
  tvAnchor: { x: 1, y: 0, width: 1.2, height: 0.1 },
  structures: [{ id: "lamp", kind: "light", x: 1, y: 1, fixture: "pendant" }],
};

// Read ahead, as reaching for a button does: on a loaded machine the first read outran the wait for the panel.
beforeAll(() => Promise.all([import("../RoomPanel"), import("../ObjectsPopover"), import("../LibraryPopover")]));

const spies = {
  onFocusEditor: vi.fn<() => void>(),
  onCopy: vi.fn<() => void>(),
  onAddFurniture: vi.fn<(type: string) => void>(),
  onAddImage: vi.fn<() => void>(),
  onPreview: vi.fn<(template: RoomMapConfig | null) => void>(),
  onApply: vi.fn<(template: RoomMapConfig) => void>(),
};

/** The dock over a selection it shares with "the canvas": `select` stands for a click there. */
function Harness({
  initial = null,
  initialZone = null,
  onSelectRef,
  onMapRef,
  group = null,
  followSpot = null,
}: {
  initial?: string | null;
  initialZone?: string | null;
  onSelectRef?: { current: (id: string | null) => void };
  onMapRef?: { current: (edit: (map: RoomMapConfig) => RoomMapConfig) => void };
  group?: GroupSelection | null;
  followSpot?: FollowSpot | null;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(initial);
  const [map, setMap] = useState(config);
  if (onSelectRef) onSelectRef.current = setSelectedId;
  if (onMapRef) onMapRef.current = setMap;
  const actions = {
    ...cardActions(),
    // As the editor does: a copy comes selected, a deleted object leaves nothing selected.
    onDuplicate: () => setSelectedId("usb-b"),
    onDelete: () => setSelectedId(null),
    onToggleLock: () => setMap((m) => ({ ...m, furniture: m.furniture.map((f) => ({ ...f, locked: !f.locked })) })),
    // The Hue light takes the house light's place, as it does in the editor.
    onDriveDecorWithHue: () => {
      setMap((m) => ({ ...m, structures: [], hueChannels: [LAMP] }));
      setSelectedId("hue-0");
    },
  };
  const props: RoomDockProps = {
    ...cardSource({ config: map, channels: [LAMP], actions }),
    selectedId,
    activeHueZoneId: initialZone,
    group,
    followSpot,
    add: {
      screen: null,
      onAddFurniture: (type) => {
        spies.onAddFurniture(type);
        setSelectedId("furniture-sofa");
      },
      onAddPieces: vi.fn<RoomDockProps["add"]["onAddPieces"]>(),
      onAddMonitor: vi.fn<RoomDockProps["add"]["onAddMonitor"]>(),
    onAddWallItem: vi.fn<RoomDockProps["add"]["onAddWallItem"]>(),
      onAddTv: vi.fn<() => void>(),
      onAddScreen: vi.fn<RoomDockProps["add"]["onAddScreen"]>(),
      onSelectTv: vi.fn<() => void>(),
      onAddStrip: vi.fn<() => void>(),
      onAddImage: spies.onAddImage,
      onAddZone: vi.fn<(keyboard: boolean) => void>(),
    },
    hue: null,
    room: {
      dimensions: DEFAULT_ROOM_MAP.dimensions,
      onDimensionsChange: vi.fn<RoomDockProps["room"]["onDimensionsChange"]>(),
      shape: { kind: "rect" },
      onShapeChange: vi.fn<RoomDockProps["room"]["onShapeChange"]>(),
      minimumSize: { widthMeters: 0, depthMeters: 0 },
      previewing: false,
      gridDrawn: false,
      wallsPulled: true,
      showGrid: true,
      onShowGridChange: vi.fn<(show: boolean) => void>(),
      gridStrokeWidth: 1,
      onGridStrokeWidthChange: vi.fn<(width: number) => void>(),
      showHueZones: true,
      onShowHueZonesChange: vi.fn<(show: boolean) => void>(),
      surfaces: { value: undefined, onChange: vi.fn<RoomDockProps["room"]["surfaces"]["onChange"]>() },
      onCopy: spies.onCopy,
      copyFull: false,
    },
    onSelect: setSelectedId,
    onSelectZone: vi.fn<(zoneId: string) => void>(),
    onPopSelection: () => setSelectedId(null),
    onFocusEditor: spies.onFocusEditor,
    templates: { onPreview: spies.onPreview, onApply: spies.onApply, full: false },
  };
  return <RoomDock {...props} />;
}

const dock = () => screen.getByRole("region", { name: "roomMap:dock.label" });

beforeEach(() => {
  for (const spy of Object.values(spies)) spy.mockReset();
});

describe("RoomDock", () => {
  it("keeps one height whatever it shows", () => {
    render(<Harness />);
    expect(dock().style.getPropertyValue("--room-dock-h")).toBe(`${DOCK_HEIGHT_PX}px`);
  });

  it("shows what can be added with nothing selected, and the selection's card once there is one", () => {
    const select = { current: (_id: string | null) => {} };
    render(<Harness onSelectRef={select} />);
    expect(screen.getByRole("toolbar", { name: "roomMap:palette.label" })).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "roomMap:settings.roomWidth" })).toHaveValue("5.00");
    act(() => select.current("usb-a"));
    expect(screen.queryByRole("spinbutton", { name: "roomMap:settings.roomWidth" })).toBeNull();
    expect(screen.getByRole("spinbutton", { name: "roomMap:inspector.usbLedCountLabel" })).toHaveValue("60");
  });

  // Without the `kind:id` remount, the LED field's typed text carried from one strip to the next.
  it("starts a new strip's card afresh rather than carrying the last one's typing", () => {
    const select = { current: (_id: string | null) => {} };
    render(<Harness initial="usb-a" onSelectRef={select} />);
    const field = screen.getByRole("spinbutton", { name: "roomMap:inspector.usbLedCountLabel" });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "99" } });
    act(() => select.current("usb-b"));
    expect(screen.getByRole("spinbutton", { name: "roomMap:inspector.usbLedCountLabel" })).toHaveValue("144");
  });

  it("announces a selection made on the canvas, and leaves focus alone", () => {
    const select = { current: (_id: string | null) => {} };
    render(<Harness onSelectRef={select} />);
    act(() => select.current("furniture-sofa"));
    expect(screen.getByRole("status")).toHaveTextContent('roomMap:dock.selected {"type":"roomMap:inspector.typeFurniture","name":"Couch"}');
    expect(spies.onFocusEditor).not.toHaveBeenCalled();
  });

  it("lands a keyboard pick from the dock on the card's first field, without announcing it", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId("palette-add"));
    fireEvent.click(await screen.findByTestId("library-tab-furniture"));
    // A click with no pointer behind it is Enter or Space on the card.
    fireEvent.click(screen.getByTestId("palette-sofa"), { detail: 0 });
    expect(spies.onAddFurniture).toHaveBeenCalledWith("sofa");
    expect(screen.getByRole("textbox", { name: "roomMap:inspector.furnitureNameLabel" })).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("hands the keys back to the editor after a pointer pick", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId("palette-add"));
    fireEvent.click(await screen.findByTestId("library-tab-furniture"));
    fireEvent.click(screen.getByTestId("palette-sofa"), { detail: 1 });
    expect(spies.onFocusEditor).toHaveBeenCalledTimes(1);
  });

  it("picks from the objects list and closes it", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "roomMap:dock.objects" }));
    const list = within(await screen.findByRole("dialog", { name: "roomMap:dock.objects" }));
    fireEvent.click(list.getByRole("button", { name: "roomMap:objectPanel.ledLabel {\"count\":\"144\"}" }), { detail: 0 });
    expect(field("roomMap:inspector.heightLabel")).toHaveFocus();
    expect(screen.getByRole("button", { name: "roomMap:dock.objects" })).toHaveAttribute("aria-expanded", "false");
  });

  it("goes back to the palette on ✕ and hands the keys back to the editor", () => {
    render(<Harness initial="usb-a" />);
    fireEvent.click(screen.getByRole("button", { name: "roomMap:dock.close" }));
    expect(screen.getByRole("toolbar", { name: "roomMap:palette.label" })).toBeInTheDocument();
    expect(spies.onFocusEditor).toHaveBeenCalled();
  });

  it("sends Escape in the dock back to the editor without letting go of the selection", () => {
    render(<Harness initial="usb-a" />);
    const close = screen.getByRole("button", { name: "roomMap:dock.close" });
    close.focus();
    fireEvent.keyDown(close, { key: "Escape" });
    expect(spies.onFocusEditor).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("spinbutton", { name: "roomMap:inspector.usbLedCountLabel" })).toBeInTheDocument();
  });

  it("copies the room from its panel, which closes, and hands the keys to the room that opens", async () => {
    render(<Harness />);
    const room = screen.getByRole("button", { name: "roomMap:dock.room" });
    fireEvent.click(room);
    fireEvent.click(await screen.findByTestId("room-panel-copy"));
    expect(spies.onCopy).toHaveBeenCalledTimes(1);
    expect(room).toHaveAttribute("aria-expanded", "false");
    expect(spies.onFocusEditor).toHaveBeenCalledTimes(1);
  });

  it("adds an image from the room panel, which closes for it", async () => {
    render(<Harness />);
    const room = screen.getByRole("button", { name: "roomMap:dock.room" });
    fireEvent.click(room);
    fireEvent.click(await screen.findByTestId("room-add-image"));
    expect(spies.onAddImage).toHaveBeenCalledTimes(1);
    expect(room).toHaveAttribute("aria-expanded", "false");
    expect(room).toHaveFocus();
  });

  // The focused button goes with the card it was in; the keys must not be left with nowhere.
  it("hands the keys back to the editor after a delete from the card", () => {
    render(<Harness initial="usb-a" />);
    const del = screen.getByRole("button", { name: "roomMap:objectPanel.delete" });
    act(() => del.focus());
    fireEvent.click(del, { detail: 0 });
    expect(spies.onFocusEditor).toHaveBeenCalledTimes(1);
  });

  it("hands the keys back after a duplicate too", () => {
    render(<Harness initial="usb-a" />);
    const dup = screen.getByRole("button", { name: "roomMap:contextMenu.duplicate" });
    act(() => dup.focus());
    fireEvent.click(dup, { detail: 0 });
    expect(spies.onFocusEditor).toHaveBeenCalledTimes(1);
  });

  describe("a button that goes with its own press", () => {
    const press = (button: HTMLElement, detail: number) => {
      act(() => button.focus());
      fireEvent.click(button, { detail });
    };
    const lock = () => screen.getByRole("button", { name: "roomMap:objectPanel.lock" });
    const unlock = () => screen.getByRole("button", { name: "roomMap:objectPanel.unlock" });
    const said = () => screen.getByRole("status").textContent;

    it("hands the keys to More when it was pressed by keyboard, and says what became of the piece", () => {
      render(<Harness initial="furniture-sofa" />);
      openMore();
      press(lock(), 0);
      expect(screen.getByTestId("dock-more")).toHaveFocus();
      expect(said()).toBe("roomMap:dock.locked");
      press(unlock(), 0);
      expect(screen.getByTestId("dock-more")).toHaveFocus();
      expect(said()).toBe("roomMap:dock.unlocked");
      expect(spies.onFocusEditor).not.toHaveBeenCalled();
    });

    it("hands them to the editor when it was pressed by pointer", () => {
      render(<Harness initial="furniture-sofa" />);
      openMore();
      press(lock(), 1);
      // The sheet it was in is still open, and Escape in the editor would let go of the piece under it.
      expect(screen.getByTestId("dock-more")).toHaveFocus();
      expect(spies.onFocusEditor).not.toHaveBeenCalled();
      press(unlock(), 1);
      expect(spies.onFocusEditor).toHaveBeenCalledTimes(1);
    });

    it("leaves focus on a button that stays", () => {
      render(<Harness initial="furniture-sofa" />);
      const rotate = screen.getByRole("button", { name: "roomMap:contextMenu.rotate" });
      press(rotate, 0);
      act(() => screen.getByTestId("dock-objects").focus());
      expect(screen.getByTestId("dock-objects")).toHaveFocus();
      expect(spies.onFocusEditor).not.toHaveBeenCalled();
    });

    it.each([true, false])("hands them back after a keyboard pick of the Hue light in a house light's place (reduced motion: %s)", async (reduced) => {
      if (reduced) document.documentElement.setAttribute("data-reduced-motion", "");
      render(<Harness initial="decor-lamp" />);
      press(screen.getByRole("button", { name: "roomMap:inspector.decorDriveLabel" }), 0);
      const option = screen.getByRole("option");
      expect(option).toHaveFocus();
      fireEvent.click(option, { detail: 0 });
      await waitFor(() => expect(spies.onFocusEditor).toHaveBeenCalledTimes(1));
      document.documentElement.removeAttribute("data-reduced-motion");
    });
  });

  it("lands focus at once on a pick of what is already selected", async () => {
    render(<Harness initial="usb-a" />);
    fireEvent.click(screen.getByRole("button", { name: "roomMap:dock.objects" }));
    const list = within(await screen.findByRole("dialog", { name: "roomMap:dock.objects" }));
    fireEvent.click(list.getByRole("button", { name: 'roomMap:objectPanel.ledLabel {"count":"60"}' }), { detail: 0 });
    expect(field("roomMap:inspector.heightLabel")).toHaveFocus();
  });

  it("lands a keyboard pick on a card that is still being fetched, once it comes", async () => {
    const map: { current: (edit: (map: RoomMapConfig) => RoomMapConfig) => void } = { current: () => {} };
    render(<Harness onMapRef={map} />);
    act(() => map.current((m) => ({ ...m, imageLayers: [{ id: "plan", path: "/plan.png", label: "Floor plan", offsetX: 0, offsetY: 0, scale: 1 }] })));
    fireEvent.click(screen.getByRole("button", { name: "roomMap:dock.objects" }));
    const list = within(await screen.findByRole("dialog", { name: "roomMap:dock.objects" }));
    fireEvent.click(list.getByRole("button", { name: "Floor plan" }), { detail: 0 });
    await waitFor(() => expect(screen.getByRole("textbox", { name: "roomMap:inspector.furnitureNameLabel" })).toHaveFocus());
    expect(spies.onFocusEditor).not.toHaveBeenCalled();
  });

  it("shows no card for a zone of another area, whose lights are not these", () => {
    render(<Harness initialZone="zone-elsewhere" />);
    expect(screen.getByRole("toolbar", { name: "roomMap:palette.label" })).toBeInTheDocument();
  });

  it("names each button of the rail, in words where there is room and always for a reader", () => {
    render(<Harness />);
    const objects = screen.getByTestId("dock-objects");
    expect(objects).toHaveTextContent("roomMap:dock.objects");
    expect(objects).toHaveAccessibleName("roomMap:dock.objects");
    expect(objects).toHaveAttribute("title", "roomMap:dock.objects");
  });

  it("keeps the ✕ from the sheet under More: Escape there closes the sheet alone", () => {
    render(<Harness initial="usb-a" />);
    openMore();
    fireEvent.keyDown(field("roomMap:inspector.xLabel").closest("[role=dialog]")!, { key: "Escape" });
    expect(screen.getByTestId("dock-more")).toHaveAttribute("aria-expanded", "false");
    expect(spies.onFocusEditor).not.toHaveBeenCalled();
    expect(field("roomMap:inspector.usbLedCountLabel")).toBeInTheDocument();
  });

  const group = (over: Partial<GroupSelection> = {}): GroupSelection => ({
    ids: new Set(["furniture-sofa", "furniture-armchair"]),
    names: ["Couch", "Armchair"],
    removable: true,
    holdsHue: false,
    movesTogether: true,
    turns: true,
    copies: true,
    onRotate: vi.fn<() => void>(),
    onDuplicate: vi.fn<() => void>(),
    onDelete: vi.fn<() => void>(),
    ...over,
  });

  describe("several selected", () => {
    it("says how many and which, not the last one's values", () => {
      render(<Harness initial="furniture-sofa" group={group()} />);
      expect(screen.getByTestId("dock-card-name")).toHaveTextContent('roomMap:dock.groupSelected {"count":2}');
      expect(screen.getByText("Couch, Armchair")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /^common:hintFor/ }));
      expect(screen.getByText("roomMap:dock.groupHint")).toBeInTheDocument();
      expect(screen.queryByRole("spinbutton")).toBeNull();
      expect(screen.queryByTestId("dock-more")).toBeNull();
    });

    it("turns and copies them by the icons a single piece has, side by side in the same order", () => {
      const icons = () => ["roomMap:contextMenu.rotate", "roomMap:contextMenu.duplicate"].map((name) => screen.getByRole("button", { name }));
      const { unmount } = render(<Harness initial="furniture-sofa" />);
      expect(icons()[0]!.nextElementSibling).toBe(icons()[1]);
      unmount();
      const all = group();
      const { unmount: close } = render(<Harness initial="furniture-sofa" group={all} />);
      const [turn, copy] = icons();
      expect(turn!.nextElementSibling).toBe(copy);
      // The bin comes after them, as it does there.
      expect(copy!.nextElementSibling).toBe(screen.getByTestId("dock-delete-all"));
      fireEvent.click(turn!);
      fireEvent.click(copy!);
      expect([all.onRotate, all.onDuplicate].map((done) => vi.mocked(done).mock.calls.length)).toEqual([1, 1]);
      close();
      const none = group({ turns: false, copies: false });
      render(<Harness initial="furniture-sofa" group={none} />);
      for (const icon of icons()) expect(icon).toBeDisabled();
    });

    it("deletes them all, or says by being off that none of them can go", () => {
      const all = group();
      const { unmount } = render(<Harness initial="furniture-sofa" group={all} />);
      fireEvent.click(screen.getByTestId("dock-delete-all"));
      expect(all.onDelete).toHaveBeenCalledTimes(1);
      unmount();
      const none = group({ removable: false, holdsHue: true, movesTogether: false });
      render(<Harness initial="furniture-sofa" group={none} />);
      const button = screen.getByTestId("dock-delete-all");
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).toHaveAttribute("title", "roomMap:dock.deleteAllHue");
      fireEvent.click(button);
      expect(none.onDelete).not.toHaveBeenCalled();
      // Where every one is locked, a drag moves none.
      expect(screen.queryByRole("button", { name: /^common:hintFor/ })).toBeNull();
    });
  });

  describe("the height stick", () => {
    // Its own chunk: imported here, so no query races its first load.
    beforeAll(() => import("../HeightStick"));

    const spot: StandingSpot = { id: "tv", left: 400, right: 480, top: 200, bottom: 260, floorY: 420, ceilingY: 120, stageWidth: 1000, stageHeight: 700 };
    const follow: FollowSpot = (place) => {
      place(spot);
      return () => {};
    };

    it("stands in the room beside the selected light or screen, and beside nothing else", async () => {
      const select = { current: (_id: string | null) => {} };
      render(<Harness onSelectRef={select} followSpot={follow} />);
      expect(screen.queryByTestId("height-stick")).toBeNull();
      act(() => select.current("tv"));
      const stick = await screen.findByTestId("height-stick");
      expect(dock().contains(stick)).toBe(false);
      expect(stick).not.toHaveAttribute("data-away");
      act(() => select.current("usb-a"));
      expect(screen.queryByTestId("height-stick")).toBeNull();
      act(() => select.current("furniture-sofa"));
      expect(screen.queryByTestId("height-stick")).toBeNull();
    });

    it("is not there while a template is on show, or for several", async () => {
      const { unmount } = render(<Harness initial="tv" />);
      expect(screen.queryByTestId("height-stick")).toBeNull();
      unmount();
      render(<Harness initial="tv" followSpot={follow} group={group()} />);
      await act(async () => {});
      expect(screen.queryByTestId("height-stick")).toBeNull();
    });

    // An undo that locks the light again holds the stick, with the focus on it: the next undo went nowhere.
    it("hands the keys back to the editor when it is locked with the focus on it, and only then", async () => {
      const edit = { current: (_edit: (map: RoomMapConfig) => RoomMapConfig) => {} };
      const lock = (locked: boolean) => act(() => edit.current((map) => ({ ...map, tvAnchor: { ...map.tvAnchor!, locked } })));
      render(<Harness initial="tv" followSpot={follow} onMapRef={edit} />);
      await screen.findByTestId("height-stick");
      lock(true);
      expect(screen.getByTestId("height-stick")).toHaveAttribute("data-held");
      expect(spies.onFocusEditor).not.toHaveBeenCalled();
      lock(false);
      act(() => within(screen.getByTestId("height-stick")).getByRole("slider").focus());
      lock(true);
      expect(spies.onFocusEditor).toHaveBeenCalledTimes(1);
    });

    it("hands the keys back too when a template takes the room's place", async () => {
      const { rerender } = render(<Harness initial="tv" followSpot={follow} />);
      act(() => within(screen.getByTestId("height-stick")).getByRole("slider").focus());
      rerender(<Harness initial="tv" />);
      expect(spies.onFocusEditor).toHaveBeenCalledTimes(1);
    });
  });

  describe("the templates drawer", () => {
    // The drawer is a lazy chunk: imported here, so no query races its first load.
    beforeAll(() => import("../TemplatesPopover"));

    const drawer = () => screen.findByRole("dialog", { name: "roomMap:palette.templates" });

    it("opens from Templates over the room, its own press closing it and showing the room again", async () => {
      render(<Harness />);
      const button = screen.getByTestId("palette-templates");
      fireEvent.click(button);
      await drawer();
      expect(button).toHaveAttribute("aria-expanded", "true");
      fireEvent.click(button);
      expect(button).toHaveAttribute("aria-expanded", "false");
      expect(spies.onPreview).toHaveBeenLastCalledWith(null);
    });

    it("opens from the room's settings too, and applying hands the keys to the editor", async () => {
      render(<Harness initial="sofa" />);
      fireEvent.click(screen.getByRole("button", { name: "roomMap:dock.room" }));
      fireEvent.click(await screen.findByRole("button", { name: "roomMap:settings.templates" }));
      await drawer();
      fireEvent.click(screen.getByTestId("template-fullroom"));
      expect(spies.onApply).toHaveBeenCalledWith(expect.objectContaining({ dimensions: expect.objectContaining({ widthMeters: 5.5 }) }));
      expect(spies.onFocusEditor).toHaveBeenCalled();
    });

    it("shows the room again when Escape or a press outside closes it", async () => {
      render(<Harness />);
      fireEvent.click(screen.getByTestId("palette-templates"));
      const dialog = await drawer();
      spies.onPreview.mockClear();
      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(spies.onPreview).toHaveBeenLastCalledWith(null);
      expect(screen.getByTestId("palette-templates")).toHaveFocus();

      fireEvent.click(screen.getByTestId("palette-templates"));
      await drawer();
      spies.onPreview.mockClear();
      fireEvent.pointerDown(document.body);
      expect(spies.onPreview).toHaveBeenLastCalledWith(null);
    });
  });
});
