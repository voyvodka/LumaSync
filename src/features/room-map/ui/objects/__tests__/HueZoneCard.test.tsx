/**
 * HueZoneCard — a zone is a cube in metres: one edge and its base's height. The edge grows from
 * the base, is capped by the headroom a zone near a wall has, and pushes the base down only
 * once the top meets the ceiling. Its colour is one of the
 * palette's six, and its lights join and leave from their chips.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { HueChannelPlacement, HueZone } from "@/shared/contracts/roomMap";

import { inLamps } from "../../../model/hueLamps";
import type { StickField } from "../../dock/card";
import { cardActions, cardSource, field, renderCard, ROOM } from "../../dock/__tests__/renderCard";
import { DockCard, fetchHueCards } from "../../dock/DockCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) => (vars ? `${key} ${JSON.stringify(vars)}` : key),
  }),
}));

beforeEach(() => {
  cleanup();
});

const BASE_ZONE: HueZone = {
  id: "zone-1",
  name: "Sofa back-light",
  entertainmentAreaId: "area-1",
  centerX: 0,
  centerY: 0,
  centerZ: 0,
  // A 1.25 m cube in a 5 × 4 × 2.5 m room.
  scaleX: 0.25,
  scaleY: 0.3125,
  scaleZ: 0.5,
  channelIndices: [],
  borderColor: "var(--lm-zone-1)",
};

function renderZone({
  zone = BASE_ZONE,
  roomWidthM = 5,
  roomDepthM = 4,
  roomHeightM = 2.5,
  zones = [zone],
  channels = [],
  onPreview,
}: {
  onPreview?: (zone: HueZone | null) => boolean;
  zone?: HueZone;
  roomWidthM?: number;
  roomDepthM?: number;
  roomHeightM?: number;
  zones?: HueZone[];
  channels?: HueChannelPlacement[];
} = {}) {
  const { actions, onClose, store } = renderCard(
    { kind: "hueZone", zone },
    {
      config: { ...ROOM, dimensions: { widthMeters: roomWidthM, depthMeters: roomDepthM, heightMeters: roomHeightM } },
      zones,
      channels,
      actions: { ...cardActions(), onPreviewHueZone: (_id, next) => onPreview?.(next) ?? false },
    },
  );
  // The map answers an edit with a new zone, as the editor's does.
  let stored = zone;
  actions.onUpdateHueZone.mockImplementation((_id, patch) => {
    stored = { ...stored, ...patch };
    store({ kind: "hueZone", zone: stored });
  });
  return {
    ...actions,
    onClose,
    size: screen.getByTestId("hue-zone-size-input") as HTMLInputElement,
    height: field("roomMap:inspector.zoneHeightLabel"),
  };
}

function commit(input: HTMLInputElement, value: string) {
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
}

function drag(input: HTMLInputElement, toX: number) {
  const box = input.closest("label")!;
  fireEvent.pointerDown(box, { button: 0, clientX: 100, pointerId: 1 });
  fireEvent.pointerMove(box, { clientX: 100 + toX / 2, pointerId: 1 });
  fireEvent.pointerMove(box, { clientX: 100 + toX, pointerId: 1 });
  fireEvent.pointerUp(box, { pointerId: 1 });
}

beforeAll(async () => void (await fetchHueCards()));

describe("HueZoneCard — a drag across a field", () => {
  it("is shown held while it lasts and saved once, when let go", async () => {
    const onPreview = vi.fn<(zone: HueZone | null) => boolean>(() => true);
    const { onUpdateHueZone, size } = renderZone({ onPreview });
    const box = size.closest("label")!;
    fireEvent.pointerDown(box, { button: 0, clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(box, { clientX: 120, pointerId: 1 });
    fireEvent.pointerMove(box, { clientX: 140, pointerId: 1 });
    await act(async () => void (await new Promise((resolve) => requestAnimationFrame(resolve))));
    // Ten steps of 5 cm: 1.25 m to 1.75 m, shown in the field and the room but not saved.
    expect(size.value).toBe("1.75");
    expect(onPreview).toHaveBeenLastCalledWith(expect.objectContaining({ scaleX: 0.35, scaleZ: 0.7 }));
    expect(onUpdateHueZone).not.toHaveBeenCalled();
    fireEvent.pointerUp(box, { pointerId: 1 });
    expect(onUpdateHueZone).toHaveBeenCalledTimes(1);
    expect(onUpdateHueZone).toHaveBeenLastCalledWith("zone-1", { centerX: 0, centerY: 0, centerZ: expect.closeTo(0.2, 5), scaleX: 0.35, scaleY: 0.4375, scaleZ: 0.7 }, undefined);
    expect(onPreview).not.toHaveBeenCalledWith(null);
  });

  it("puts the zone back when the drag ends where it began", () => {
    const onPreview = vi.fn<(zone: HueZone | null) => boolean>(() => true);
    // Its base 0.5 m up, a value the field's two places hold exactly.
    const { onUpdateHueZone, height } = renderZone({ onPreview, zone: { ...BASE_ZONE, centerZ: -0.1 } });
    const box = height.closest("label")!;
    fireEvent.pointerDown(box, { button: 0, clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(box, { clientX: 120, pointerId: 1 });
    fireEvent.pointerMove(box, { clientX: 100, pointerId: 1 });
    fireEvent.pointerUp(box, { pointerId: 1 });
    expect(onUpdateHueZone).not.toHaveBeenCalled();
    expect(onPreview).toHaveBeenLastCalledWith(null);
  });

  // The top meets the ceiling at 1.88 m, and each step past it kept the base the last one had pushed down.
  it("is back on its base when its size is dragged past the ceiling and back", () => {
    const onPreview = vi.fn<(zone: HueZone | null) => boolean>(() => true);
    const { onUpdateHueZone, size } = renderZone({ onPreview });
    const box = size.closest("label")!;
    fireEvent.pointerDown(box, { button: 0, clientX: 100, pointerId: 1 });
    for (const clientX of [160, 200, 100]) fireEvent.pointerMove(box, { clientX, pointerId: 1 });
    fireEvent.pointerUp(box, { pointerId: 1 });
    expect(size.value).toBe("1.25");
    expect(onUpdateHueZone).not.toHaveBeenCalled();
    expect(onPreview).toHaveBeenLastCalledWith(null);
  });

  it("saves each step where no room view can show it", () => {
    const onPreview = vi.fn<(zone: HueZone | null) => boolean>(() => false);
    const { onUpdateHueZone, size } = renderZone({ onPreview });
    drag(size, 40);
    expect(onUpdateHueZone).toHaveBeenCalledTimes(2);
    expect(onUpdateHueZone).toHaveBeenLastCalledWith("zone-1", expect.objectContaining({ scaleX: 0.35 }), true);
  });
});

describe("HueZoneCard — size and height", () => {
  it("shows its edge in metres and writes it over each side of the room, on the same base", () => {
    const { onUpdateHueZone, size } = renderZone();
    expect(size.value).toBe("1.25");
    commit(size, "0.75");
    // The base stays 0.625 m up: the 0.75 m cube's centre is 1 m up, -0.2 in Hue units.
    expect(onUpdateHueZone).toHaveBeenLastCalledWith("zone-1", { centerX: 0, centerY: 0, centerZ: expect.closeTo(-0.2, 5), scaleX: 0.15, scaleY: 0.1875, scaleZ: 0.3 }, false);
  });

  it("shows its base's height in metres and moves it between the floor and the ceiling", () => {
    const { onUpdateHueZone, height } = renderZone();
    expect(Number(height.value)).toBeCloseTo(0.63, 2);
    expect(height).toHaveAttribute("aria-valuemin", "0");
    expect(height).toHaveAttribute("aria-valuemax", "1.25");
    commit(height, "1");
    expect(onUpdateHueZone.mock.calls[0]![1].centerZ).toBeCloseTo(0.3, 5);
  });

  it("holds both fields while the room's size has not loaded, rather than dividing by it", () => {
    const { size, height } = renderZone({ roomWidthM: 0, roomDepthM: 0, roomHeightM: 0 });
    expect(size).toBeDisabled();
    expect(height).toBeDisabled();
  });
});

// `hueZoneRules` refuses `|center| + scale > 1`. Bounding the size
// by the room alone let a wall-side zone grow past that, and the refusal was
// invisible because nothing read `status.code`.
describe("HueZoneCard — headroom at the wall", () => {
  const NEAR_WALL: HueZone = { ...BASE_ZONE, centerX: 0.7, centerY: 0, scaleX: 0.2, scaleY: 0.25, scaleZ: 0.4 };

  it("caps its edge at the centre's remaining headroom, not the room's", () => {
    // centerX 0.7 leaves a scale of at most 0.3 of the 5 m width: 1.5 m.
    const { onUpdateHueZone, size } = renderZone({ zone: NEAR_WALL });
    expect(size).toHaveAttribute("aria-valuemax", "1.5");
    commit(size, "1.5");
    const patch = onUpdateHueZone.mock.calls[0]![1];
    expect(Math.abs(NEAR_WALL.centerX) + patch.scaleX!).toBeLessThanOrEqual(1 + 1e-9);
  });

  it("reaches the ceiling from the middle and goes no further", () => {
    const { onUpdateHueZone, size } = renderZone();
    commit(size, "3");
    expect(onUpdateHueZone).not.toHaveBeenCalled();
    commit(size, "2.5");
    expect(onUpdateHueZone.mock.calls[0]![1].scaleZ).toBeCloseTo(1, 5);
    expect(onUpdateHueZone.mock.calls[0]![1].centerZ).toBeCloseTo(0, 5);
  });
});

describe("HueZoneCard — colour", () => {
  const openColour = () => fireEvent.click(screen.getByRole("button", { name: /^roomMap:zoneProperties\.color/ }));

  it("writes a palette token, so the zone follows the theme", () => {
    const { onUpdateHueZone } = renderZone();
    openColour();
    fireEvent.click(screen.getByRole("radio", { name: "roomMap:zoneProperties.swatch.rose" }));
    expect(onUpdateHueZone).toHaveBeenLastCalledWith("zone-1", { borderColor: "var(--lm-zone-5)" });
  });

  it("reads a colour stored as hex by the old inspector as its swatch", () => {
    renderZone({ zone: { ...BASE_ZONE, borderColor: "#10B981" } });
    openColour();
    expect(screen.getByRole("radio", { name: "roomMap:zoneProperties.swatch.emerald" })).toHaveAttribute("aria-checked", "true");
  });

  it("marks no swatch for a colour of the user's own, and keeps it until one is pressed", () => {
    const { onUpdateHueZone } = renderZone({ zone: { ...BASE_ZONE, borderColor: "#123456" } });
    openColour();
    for (const radio of screen.getAllByRole("radio")) expect(radio).toHaveAttribute("aria-checked", "false");
    expect(onUpdateHueZone).not.toHaveBeenCalled();
  });
});

describe("HueZoneCard — its lights", () => {
  const lamp = (channelIndex: number, extra: Partial<HueChannelPlacement> = {}): HueChannelPlacement => ({
    channelIndex,
    channelId: channelIndex,
    x: 0,
    y: 0,
    z: 0,
    ...extra,
  });
  const other: HueZone = { ...BASE_ZONE, id: "zone-2", name: "Desk" };

  it("shows every light of the area as a chip, pressed when it is in the zone", () => {
    renderZone({ channels: [lamp(0, { zoneId: "zone-1" }), lamp(1)], zones: [BASE_ZONE, other] });
    expect(screen.getByTestId("hue-zone-chip-0")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("hue-zone-chip-1")).toHaveAttribute("aria-pressed", "false");
  });

  it("adds a light with a press and takes it out with another", () => {
    const { onAssignChannelToZone } = renderZone({ channels: [lamp(0, { zoneId: "zone-1" }), lamp(1)] });
    fireEvent.click(screen.getByTestId("hue-zone-chip-1"));
    expect(onAssignChannelToZone).toHaveBeenLastCalledWith(1, "zone-1");
    fireEvent.click(screen.getByTestId("hue-zone-chip-0"));
    expect(onAssignChannelToZone).toHaveBeenLastCalledWith(0, null);
  });

  it("says which zone a light is in now when it is another one", () => {
    renderZone({ channels: [lamp(1, { zoneId: "zone-2" })], zones: [BASE_ZONE, other] });
    expect(screen.getByTestId("hue-zone-chip-1").getAttribute("title")).toContain('roomMap:inspector.zoneChipElsewhere {"zone":"Desk"}');
  });

  it("leaves a locked light where it is: joining a zone may bring it inside", () => {
    const { onAssignChannelToZone } = renderZone({ channels: [lamp(0, { locked: true })] });
    const chip = screen.getByTestId("hue-zone-chip-0");
    expect(chip).toBeDisabled();
    fireEvent.click(chip);
    expect(onAssignChannelToZone).not.toHaveBeenCalled();
  });
});

describe("HueZoneCard — name and actions", () => {
  it("renames, deletes and closes from its row", () => {
    const handlers = renderZone();
    const name = screen.getByRole("textbox", { name: "roomMap:inspector.furnitureNameLabel" }) as HTMLInputElement;
    expect(name.value).toBe("Sofa back-light");
    fireEvent.focus(name);
    fireEvent.change(name, { target: { value: "Behind the sofa" } });
    fireEvent.keyDown(name, { key: "Enter" });
    expect(handlers.onRenameHueZone).toHaveBeenCalledWith("zone-1", "Behind the sofa");
    fireEvent.click(screen.getByRole("button", { name: "roomMap:objectPanel.delete" }));
    fireEvent.click(screen.getByRole("button", { name: "roomMap:dock.close" }));
    expect(handlers.onDeleteHueZone).toHaveBeenCalledWith("zone-1");
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "roomMap:objectPanel.lock" })).toBeNull();
  });
});

describe("HueZoneCard — its base on the stick", () => {
  const stickOf = (zone: HueZone, onPreviewHueZone = vi.fn<(id: string, zone: HueZone | null) => boolean>(() => true)) => {
    const actions = { ...cardActions(), onPreviewHueZone };
    let field: StickField | undefined;
    render(
      <DockCard target={{ kind: "hueZone", zone }} group={null} source={cardSource({ zones: [zone], actions })}>
        {(card) => {
          field = card.stick;
          return null;
        }}
      </DockCard>,
    );
    return { actions, stick: () => field! };
  };

  it("runs from the floor to where its top meets the ceiling, shown held and saved once", () => {
    const { actions, stick } = stickOf(BASE_ZONE);
    expect([stick().value, stick().min, stick().max]).toEqual([0.625, 0, 1.25]);
    act(() => stick().onChange(0.2, { stop: false, held: true, typed: false }));
    expect(actions.onUpdateHueZone).not.toHaveBeenCalled();
    act(() => stick().onRelease?.());
    // 1.25 m high on a base of 0.2: its middle at 0.825 of 2.5 m.
    expect(actions.onUpdateHueZone).toHaveBeenCalledTimes(1);
    expect(actions.onUpdateHueZone.mock.calls[0]![1]).toMatchObject({ centerZ: expect.closeTo(-0.34) });
  });

  it("reads zero for one on the floor, not a hair under it", () => {
    const { stick } = stickOf({ ...BASE_ZONE, scaleZ: 0.6296296, centerZ: -0.37037041 });
    expect(Object.is(Math.max(0, stick().value), stick().value)).toBe(true);
  });
});

describe("HueZoneCard — a lamp with part of it in the zone", () => {
  const lamp = (i: number, over: Partial<HueChannelPlacement> = {}): HueChannelPlacement => ({ channelIndex: i, channelId: i, lightKey: `lamp:${i}`, x: 0, y: 0, z: 0, ...over });
  const partly = inLamps({ ...ROOM, zones: [BASE_ZONE], hueChannels: [lamp(0), lamp(1, { zoneId: "zone-1", zoneRelativePosition: { x: 0, y: 0, z: 0 } })] }).hueChannels;

  it("counts it, says it is there in part, and lets it out with one press", () => {
    const { onAssignChannelToZone } = renderZone({ channels: partly });
    expect(screen.getByText('roomMap:view.lightCount {"count":1}')).toBeInTheDocument();
    const chip = screen.getByTestId("hue-zone-chip-0");
    expect(chip).toHaveAttribute("aria-pressed", "mixed");
    expect(chip.title).toContain('roomMap:inspector.zonePartly {"zone":"Sofa back-light"}');
    fireEvent.click(chip);
    expect(onAssignChannelToZone).toHaveBeenLastCalledWith(0, null);
  });
});
