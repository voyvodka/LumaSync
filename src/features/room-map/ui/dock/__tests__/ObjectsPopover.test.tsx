import { fireEvent, render, screen, within } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP, type HueZone, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { ObjectsPopover } from "../ObjectsPopover";
import { NAMES } from "./renderCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

const zone: HueZone = {
  id: "z1",
  name: "Couch",
  entertainmentAreaId: "a",
  centerX: 0,
  centerY: 0,
  centerZ: 0,
  scaleX: 0.5,
  scaleY: 0.5,
  scaleZ: 0.5,
  channelIndices: [1],
  borderColor: "var(--lm-zone-2)",
};

const config: RoomMapConfig = {
  ...DEFAULT_ROOM_MAP,
  tvAnchor: { x: 1, y: 0.2, width: 1, height: 0.1 },
  furniture: [{ id: "sofa", type: "sofa", x: 1, y: 2, width: 2, height: 0.9, label: "Couch", locked: true }],
  hueChannels: [
    { channelIndex: 0, channelId: 0, x: 0, y: 0, z: 0, label: "Floor lamp" },
    { channelIndex: 1, channelId: 1, x: 0, y: 0, z: 0, label: "Shelf", zoneId: "z1" },
  ],
};

function Harness(props: { selectedId?: string | null; activeHueZoneId?: string | null; empty?: boolean; bare?: boolean; bounds?: boolean; group?: ReadonlySet<string> }) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button ref={anchorRef} type="button">
        anchor
      </button>
      <ObjectsPopover
        open
        onClose={vi.fn<() => void>()}
        anchorRef={anchorRef}
        id="objects"
        config={props.empty ? DEFAULT_ROOM_MAP : props.bare ? { ...config, tvAnchor: undefined, furniture: [] } : config}
        names={NAMES}
        zones={props.empty ? [] : [zone]}
        selectedId={props.selectedId ?? null}
        activeHueZoneId={props.activeHueZoneId ?? null}
        group={props.group}
        zoneBounds={{ shown: props.bounds ?? true, onChange: setBounds }}
        onAdd={add}
        onSelect={select}
        onSelectZone={selectZone}
      />
    </>
  );
}

const select = vi.fn<(objectId: string) => void>();
const add = vi.fn<(objectId: string) => void>();
const selectZone = vi.fn<(zoneId: string) => void>();
const setBounds = vi.fn<(shown: boolean) => void>();

const list = () => within(screen.getByRole("dialog", { name: "roomMap:dock.objects" }));

describe("ObjectsPopover", () => {
  it("lists the room's objects, then the Hue lights under their zones and the rest apart", () => {
    render(<Harness />);
    const names = list()
      .getAllByRole("button")
      .map((row) => row.getAttribute("aria-label") ?? row.textContent);
    expect(names).toEqual([
      "roomMap:objectPanel.tvLabel",
      "Couch",
      "roomMap:settings.showHueZones",
      'Couch, roomMap:view.lightCount {"count":1}',
      "Shelf",
      "Floor lamp",
    ]);
    expect(list().getByRole("heading", { name: "roomMap:objects.hueLights" })).toBeInTheDocument();
  });

  it("selects a row's object, or a zone from its header", () => {
    render(<Harness />);
    fireEvent.click(list().getByRole("button", { name: "Couch" }));
    expect(select).toHaveBeenLastCalledWith("furniture-sofa", expect.anything());
    fireEvent.click(list().getByRole("button", { name: /^Couch, / }));
    expect(selectZone).toHaveBeenLastCalledWith("z1", expect.anything());
  });

  it("marks what is selected, and opens on it so the arrows start there", () => {
    render(<Harness selectedId="hue-1" />);
    const shelf = list().getByRole("button", { name: "Shelf" });
    expect(shelf).toHaveAttribute("aria-current", "true");
    expect(shelf).toHaveFocus();
    fireEvent.keyDown(shelf, { key: "ArrowDown" });
    expect(list().getByRole("button", { name: "Floor lamp" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(list().getByRole("button", { name: "roomMap:objectPanel.tvLabel" })).toHaveFocus();
  });

  // The keyboard's way to a group: Enter on a row is its click, with ⇧ when that is down.
  it("adds a row to the selection with ⇧, and marks every one of a group", () => {
    render(<Harness selectedId="tv" group={new Set(["furniture-sofa", "tv"])} />);
    select.mockClear();
    fireEvent.click(list().getByRole("button", { name: "Shelf" }), { shiftKey: true });
    expect(add).toHaveBeenLastCalledWith("hue-1");
    expect(select).not.toHaveBeenCalled();
    const marked = list().getAllByRole("button").filter((row) => row.hasAttribute("aria-current"));
    expect(marked.map((row) => row.textContent)).toEqual(["roomMap:objectPanel.tvLabel", "Couch"]);
  });

  it("draws every zone's bounds or the selected one's by the eye over the Hue lights, and stays open", () => {
    const { rerender } = render(<Harness />);
    const eye = () => list().getByRole("button", { name: "roomMap:settings.showHueZones" });
    expect(eye()).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(eye());
    expect(setBounds).toHaveBeenLastCalledWith(false);
    expect(select).not.toHaveBeenCalled();
    rerender(<Harness bounds={false} />);
    expect(eye()).toHaveAttribute("aria-pressed", "false");
  });

  it("opens on the first row, not on the eye, in a room with a zone and nothing else", () => {
    render(<Harness bare />);
    expect(list().getAllByRole("button")[0]).toBe(list().getByTestId("objects-zone-bounds"));
    expect(document.activeElement).toHaveTextContent("Couch");
  });

  it("says when the room is empty, with nothing to draw the bounds of", () => {
    render(<Harness empty />);
    expect(list().queryByTestId("objects-zone-bounds")).toBeNull();
    expect(list().getByText("roomMap:objectPanel.empty")).toBeInTheDocument();
  });
});
