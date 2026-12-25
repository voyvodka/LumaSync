// Room height drives Hue's vertical sampling, every metre readout on a Hue
// channel, and the TV's "above the ceiling" check — and had no field at all.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetPreferencesForTests, __setPreferenceForTests } from "@/features/persistence/preferences";
import { DEFAULT_ROOM_DIMENSIONS, type RoomDimensions } from "@/shared/contracts/roomMap";

import { RoomPanel, ROOM_HEIGHT_MAX_M, ROOM_HEIGHT_MIN_M, type RoomSettings } from "../RoomPanel";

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

  it("says what the height is for", () => {
    renderPanel();
    expect(screen.getByLabelText("roomMap:settings.roomHeight")).toHaveAccessibleDescription("roomMap:settings.roomHeightHint");
  });
});

describe("RoomPanel — what the plan draws", () => {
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

describe("RoomPanel — on the 3D stage", () => {
  // The zones' switch was hidden with the grid's while it still changed what the 3D room drew.
  it("hides the plan's grid switch, and keeps the zones' one, which works on both", () => {
    const onShowHueZonesChange = vi.fn<(show: boolean) => void>();
    renderPanel(settings({ onPlan: false, onShowHueZonesChange }));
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

describe("RoomPanel — snapping to objects", () => {
  it("offers it on both stages, on by default, and saves a change", async () => {
    renderPanel(settings({ onPlan: false }));
    const toggle = screen.getByRole("switch", { name: "roomMap:settings.snapToObjects" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    saves.length = 0;
    fireEvent.click(toggle);
    await Promise.resolve();
    expect(saves).toContainEqual({ roomMapSnapToObjects: false });
  });
});
