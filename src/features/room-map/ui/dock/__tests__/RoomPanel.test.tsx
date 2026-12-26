// Room height drives Hue's vertical sampling, every metre readout on a Hue
// channel, and the TV's "above the ceiling" check — and had no field at all.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetPreferencesForTests, __setPreferenceForTests } from "@/features/persistence/preferences";
import { DEFAULT_ROOM_DIMENSIONS, type RoomDimensions } from "@/shared/contracts/roomMap";

import { ROOM_HEIGHT_MAX_M, ROOM_HEIGHT_MIN_M } from "../../../model/roomResize";
import { RoomPanel, type RoomSettings } from "../RoomPanel";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { percent?: number; band?: string }) => (values?.band ? `${key}:${values.percent}:${values.band}` : key),
  }),
}));

const saves = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: () => Promise.resolve({}),
    save: (partial: Record<string, unknown>) => {
      saves.push(partial);
      return Promise.resolve();
    },
    onSaved: () => () => {},
  },
}));

// Seeded, so the Ambient row never starts a load that lands outside act().
beforeEach(() => {
  __setPreferenceForTests("roomMapAmbient", 35);
});

afterEach(() => {
  saves.length = 0;
  // Unmounted first: a reset under a mounted row is an update outside act().
  cleanup();
  __resetPreferencesForTests();
});

function settings(overrides: Partial<RoomSettings> = {}): RoomSettings {
  return {
    dimensions: DEFAULT_ROOM_DIMENSIONS,
    onDimensionsChange: vi.fn<(d: RoomDimensions, held?: boolean) => void>(),
    shape: { kind: "rect" },
    onShapeChange: vi.fn<RoomSettings["onShapeChange"]>(),
    minimumSize: { widthMeters: 0, depthMeters: 0 },
    previewing: false,
    gridDrawn: true,
    wallsPulled: true,
    showGrid: false,
    onShowGridChange: vi.fn<(show: boolean) => void>(),
    gridStrokeWidth: 1,
    onGridStrokeWidthChange: vi.fn<(width: number) => void>(),
    showHueZones: true,
    onShowHueZonesChange: vi.fn<(show: boolean) => void>(),
    surfaces: { value: undefined, onChange: vi.fn<RoomSettings["surfaces"]["onChange"]>() },
    onCopy: vi.fn<() => void>(),
    copyFull: false,
    ...overrides,
  };
}

function Harness({ values, onClose = () => {}, onTemplates }: { values: RoomSettings; onClose?: () => void; onTemplates?: () => void }) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button ref={anchorRef} type="button">
        anchor
      </button>
      <RoomPanel open onClose={onClose} anchorRef={anchorRef} id="room" settings={values} onTemplates={onTemplates} />
    </>
  );
}

function renderPanel(values = settings()) {
  const onClose = vi.fn<() => void>();
  render(<Harness values={values} onClose={onClose} />);
  return { values, onClose };
}

function commit(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
}

describe("RoomPanel — room height", () => {
  it("edits the height and leaves width and depth alone", () => {
    const { values } = renderPanel();
    commit(screen.getByLabelText("roomMap:settings.roomHeight"), "3.2");
    expect(values.onDimensionsChange).toHaveBeenLastCalledWith({ ...DEFAULT_ROOM_DIMENSIONS, heightMeters: 3.2 }, false);
  });

  it("holds the height inside sensible bounds, putting the old value back outside them", () => {
    const { values } = renderPanel();
    const input = screen.getByLabelText("roomMap:settings.roomHeight") as HTMLInputElement;
    commit(input, "0.2");
    commit(input, "40");
    expect(values.onDimensionsChange).not.toHaveBeenCalled();
    expect(input.value).toBe(DEFAULT_ROOM_DIMENSIONS.heightMeters.toFixed(2));
    commit(input, String(ROOM_HEIGHT_MAX_M));
    expect(values.onDimensionsChange).toHaveBeenLastCalledWith({ ...DEFAULT_ROOM_DIMENSIONS, heightMeters: ROOM_HEIGHT_MAX_M }, false);
    commit(input, String(ROOM_HEIGHT_MIN_M));
    expect(values.onDimensionsChange).toHaveBeenLastCalledWith({ ...DEFAULT_ROOM_DIMENSIONS, heightMeters: ROOM_HEIGHT_MIN_M }, false);
  });

  it("keeps the keys in the panel when Esc leaves a field, so the next Esc closes it", () => {
    const { onClose } = renderPanel();
    const input = screen.getByLabelText("roomMap:settings.roomHeight");
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "3" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toHaveValue(DEFAULT_ROOM_DIMENSIONS.heightMeters.toFixed(2));
    expect(screen.getByRole("dialog")).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("names the height in a word, and leaves the width and depth to the dock", () => {
    renderPanel();
    expect(screen.getByText("roomMap:settings.height")).toBeVisible();
    expect(screen.queryByLabelText("roomMap:settings.roomWidth")).toBeNull();
    expect(screen.queryByLabelText("roomMap:settings.roomDepth")).toBeNull();
  });

  it("says what the height is for behind its ⓘ, and to a reader on the field", () => {
    renderPanel();
    expect(screen.queryByText("roomMap:settings.roomHeightHint", { ignore: "[hidden]" })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "common:hintFor" })[0]!);
    expect(screen.getByText("roomMap:settings.roomHeightHint", { ignore: "[hidden]" })).toBeVisible();
    expect(screen.getByLabelText("roomMap:settings.roomHeight")).toHaveAccessibleDescription("roomMap:settings.roomHeightHint");
  });
});

describe("RoomPanel — what is drawn over the room", () => {
  it("offers the grid thickness only while the grid is shown", () => {
    renderPanel(settings({ showGrid: false }));
    expect(screen.getByRole("slider", { name: "roomMap:settings.gridStrokeWidth" })).toBeDisabled();
  });

  it("switches the grid and the zone bounds as switches", () => {
    const { values } = renderPanel(settings({ showGrid: false, showHueZones: true }));
    fireEvent.click(screen.getByRole("switch", { name: "roomMap:settings.showGrid" }));
    fireEvent.click(screen.getByRole("switch", { name: "roomMap:settings.showHueZones" }));
    expect(values.onShowGridChange).toHaveBeenCalledWith(true);
    expect(values.onShowHueZonesChange).toHaveBeenCalledWith(false);
  });

  it("opens the templates from the panel where the editor offers them", () => {
    renderPanel();
    expect(screen.queryByRole("button", { name: "roomMap:settings.templates" })).toBeNull();
    cleanup();
    const onTemplates = vi.fn<() => void>();
    render(<Harness values={settings()} onTemplates={onTemplates} />);
    fireEvent.click(screen.getByRole("button", { name: "roomMap:settings.templates" }));
    expect(onTemplates).toHaveBeenCalledTimes(1);
  });

  it("copies the room and closes, and offers no copy when there is no space for one", () => {
    const { values, onClose } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:rooms.copy" }));
    expect(values.onCopy).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    cleanup();
    renderPanel(settings({ copyFull: true }));
    const copy = screen.getByRole("button", { name: "roomMap:rooms.copy" });
    expect(copy).toBeDisabled();
    expect(copy).toHaveAccessibleDescription("roomMap:rooms.full");
  });
});

describe("RoomPanel — the room's floor and walls", () => {
  it("marks what is stored and hands over only the surface picked", () => {
    const onChange = vi.fn<(patch: { floor?: string; walls?: string }) => void>();
    renderPanel(settings({ surfaces: { value: { floor: "walnut" }, onChange } }));
    const floor = screen.getByRole("radiogroup", { name: "roomMap:settings.floor" });
    expect(floor.querySelector('[aria-checked="true"]')?.getAttribute("aria-label")).toBe("roomMap:surfaces.floor.walnut");
    fireEvent.click(screen.getByRole("radio", { name: "roomMap:surfaces.walls.clay" }));
    expect(onChange).toHaveBeenLastCalledWith({ walls: "clay" });
  });
});

describe("RoomPanel — its words", () => {
  it("shows names and actions alone, whatever the room is like", () => {
    render(<Harness values={settings({ copyFull: true })} onTemplates={() => {}} />);
    const shown = [...screen.getByRole("dialog").querySelectorAll("p")].filter((p) => !p.closest("[hidden]"));
    expect(shown).toEqual([]);
  });

  it("switches by a press on the name as well, not only on the switch", () => {
    const { values } = renderPanel(settings({ showHueZones: true }));
    fireEvent.click(screen.getByText("roomMap:settings.showHueZones"));
    expect(values.onShowHueZonesChange).toHaveBeenCalledExactlyOnceWith(false);
  });
});

describe("RoomPanel — where the room draws no grid", () => {
  // The zones' switch was hidden with the grid's while it still changed what the 3D room drew.
  it("hides the grid's switch, and keeps the zones' one, which works everywhere", () => {
    const onShowHueZonesChange = vi.fn<(show: boolean) => void>();
    renderPanel(settings({ gridDrawn: false, onShowHueZonesChange }));
    expect(screen.queryByLabelText("roomMap:settings.showGrid")).toBeNull();
    const zones = screen.getByLabelText("roomMap:settings.showHueZones");
    fireEvent.click(zones);
    expect(onShowHueZonesChange).toHaveBeenCalledWith(zones.getAttribute("aria-checked") !== "true");
    expect(screen.getByLabelText("roomMap:settings.roomHeight")).toBeInTheDocument();
    cleanup();
    renderPanel();
    expect(screen.getByLabelText("roomMap:settings.showGrid")).toBeInTheDocument();
  });
});

describe("RoomPanel — how the walls are moved", () => {
  it("names the walls and the cut's marks where there are any to pull, and the fields where there are none", () => {
    const L = { kind: "L", corner: "topLeft", width: 1, depth: 1 } as const;
    const tip = () => screen.getAllByRole("button", { name: "common:hintFor" })[1]!;
    const said = () => {
      fireEvent.click(tip());
      return ["planHintRect", "planHintShaped", "flatHint"].filter((key) => screen.queryByText(`roomMap:shape.${key}`));
    };
    for (const [over, hint] of [[{}, "planHintRect"], [{ shape: L }, "planHintShaped"], [{ wallsPulled: false }, "flatHint"], [{ wallsPulled: false, shape: L }, "flatHint"]] as const) {
      renderPanel(settings(over));
      expect(said()).toEqual([hint]);
      cleanup();
    }
  });
});

describe("RoomPanel — snapping to objects", () => {
  it("offers it wherever the room is seen from, on by default, and saves a change", async () => {
    renderPanel(settings({ gridDrawn: false }));
    const toggle = screen.getByRole("switch", { name: "roomMap:settings.snapToObjects" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    saves.length = 0;
    fireEvent.click(toggle);
    await Promise.resolve();
    expect(saves).toContainEqual({ roomMapSnapToObjects: false });
  });
});
