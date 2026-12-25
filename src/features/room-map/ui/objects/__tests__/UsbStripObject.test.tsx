/**
 * UsbStripObject — ROOM-05 structural render test
 *
 * ROOM-05: USB strip renders two-point line with drag handles at each endpoint.
 *
 * happy-dom does not fire real pointer events at SVG coordinates, so drag-move
 * deltas cannot be measured. The test covers the rendered DOM structure:
 * the SVG line element is present and the two circular handle divs are
 * positioned at the start and end pixel coordinates.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, it, expect, vi } from "vitest";

import type { PlanBacklight } from "../../../model/planBacklight";
import { UsbStripObject } from "../UsbStripObject";
import type { UsbStripPlacement } from "@/shared/contracts/roomMap";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const PLACEMENT: UsbStripPlacement = {
  stripId: "strip-1",
  startX: 1,
  startY: 1,
  endX: 3,
  endY: 1,
  ledCount: 30,
  locked: false,
};

const PX_PER_METER = 80;

describe("UsbStripObject", () => {
  // ROOM-05: USB strip renders two-point line with drag handles at each endpoint
  it("ROOM-05: renders an SVG line and two circular drag handles at start and end positions", () => {
    const { container } = render(
      <UsbStripObject
        placement={PLACEMENT}
        pxPerMeter={PX_PER_METER}
        selected={false}
        onSelect={vi.fn()}
        onChange={vi.fn()}
      />,
    );

    // The invisible wide hit area for its one leg, and the visible dashed line.
    expect(container.querySelectorAll("line")).toHaveLength(1);
    expect(container.querySelector("polyline")?.getAttribute("points")).toBe("80,80 240,80");

    // Two circular handle divs (start + end) — they are absolute-positioned
    // rounded-full divs with inline style left/top derived from pixel coordinates.
    const sx = PLACEMENT.startX * PX_PER_METER; // 80
    const sy = PLACEMENT.startY * PX_PER_METER; // 80
    const ex = PLACEMENT.endX * PX_PER_METER;   // 240
    const ey = PLACEMENT.endY * PX_PER_METER;   // 80

    // Handles are 12x12 px divs positioned at (pos - 6) to center them
    const handles = Array.from(container.querySelectorAll<HTMLElement>("div[style]")).filter(
      (el) => el.style.width === "12px" && el.style.height === "12px",
    );
    expect(handles.length).toBe(2);

    const startHandle = handles.find(
      (el) => el.style.left === `${sx - 6}px` && el.style.top === `${sy - 6}px`,
    );
    const endHandle = handles.find(
      (el) => el.style.left === `${ex - 6}px` && el.style.top === `${ey - 6}px`,
    );

    expect(startHandle).toBeDefined();
    expect(endHandle).toBeDefined();
  });

  // The count is set in the inspector; a field on the plan stood over the strip's own badge.
  it("draws no LED count field on the plan, even when selected", () => {
    const { container } = render(
      <UsbStripObject placement={PLACEMENT} pxPerMeter={PX_PER_METER} selected onSelect={vi.fn()} onChange={vi.fn()} />,
    );
    expect(container.querySelector("input")).toBeNull();
  });

  it("says a strip that names no port has none, rather than offline", () => {
    render(<UsbStripObject placement={PLACEMENT} pxPerMeter={PX_PER_METER} selected={false} connectionStatus="unlinked" onSelect={vi.fn()} onChange={vi.fn()} />);
    expect(screen.getByText("roomMap:usbStrip.noPort")).toBeTruthy();
    expect(screen.queryByText("roomMap:usbStrip.offline")).toBeNull();
  });

  it("names its state and port in one pill over its start, one size on screen at any zoom", () => {
    render(
      <UsbStripObject
        placement={{ ...PLACEMENT, portName: "/dev/cu.usbserial-10" }}
        pxPerMeter={PX_PER_METER}
        selected={false}
        zoom={2.5}
        connectionStatus="disconnected"
        onSelect={vi.fn<(id: string) => void>()}
        onChange={vi.fn<(updated: UsbStripPlacement) => void>()}
      />,
    );
    const pill = screen.getByText("roomMap:usbStrip.offline").parentElement!;
    expect(pill.lastElementChild!.textContent).toBe("cu.usbserial-10");
    expect(pill.title).toBe("/dev/cu.usbserial-10");
    expect([pill.style.left, pill.style.top]).toEqual(["80px", "80px"]);
    expect(pill.style.getPropertyValue("--lm-usb-badge-scale")).toBe("0.4");
  });
});

describe("UsbStripObject — dragging", () => {
  const renderStrip = () => {
    const onChange = vi.fn<(updated: UsbStripPlacement) => void>();
    const { container } = render(
      <UsbStripObject placement={PLACEMENT} pxPerMeter={PX_PER_METER} selected room={{ width: 4, depth: 3 }} onSelect={vi.fn<(id: string) => void>()} onChange={onChange} />,
    );
    const line = container.querySelectorAll("line")[0]!;
    return { onChange, line };
  };

  // The strip had no stop at the walls and could be dragged off the room.
  it("keeps both ends inside the room when the whole strip is dragged past a wall", () => {
    const { onChange, line } = renderStrip();
    fireEvent.pointerDown(line, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(line, { clientX: 900, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(line, { clientX: 900, clientY: 100, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ startX: 2, endX: 4 }));
  });

  it("moves nothing on a click's wobble or after Esc", () => {
    const { onChange, line } = renderStrip();
    fireEvent.pointerDown(line, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(line, { clientX: 103, clientY: 101, pointerId: 1 });
    fireEvent.pointerUp(line, { clientX: 103, clientY: 101, pointerId: 1 });
    fireEvent.pointerDown(line, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(line, { clientX: 160, clientY: 100, pointerId: 1 });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(line, { clientX: 160, clientY: 100, pointerId: 1 });
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("UsbStripObject — behind the screen", () => {
  const BAND: PlanBacklight = { stripId: "strip-1", x: 2.5, y: 0.2, width: 1.232, bend: 0, runs: [{ from: -0.6, to: 0.6, leds: 34 }] };
  const renderBand = (over: Partial<ComponentProps<typeof UsbStripObject>> = {}) => {
    const onChange = vi.fn<(updated: UsbStripPlacement) => void>();
    const onSelect = vi.fn<(id: string) => void>();
    const { container } = render(
      <UsbStripObject placement={{ ...PLACEMENT, portName: "COM3" }} pxPerMeter={PX_PER_METER} selected={false} room={{ width: 5, depth: 4 }} connectionStatus="connected" bendable={false} behind={BAND} stops={[0xff0000, 0x0000ff]} onSelect={onSelect} onChange={onChange} {...over} />,
    );
    return { onChange, onSelect, container, leds: () => container.querySelector("[data-leds]"), hit: () => container.querySelector('path[stroke="transparent"]')! };
  };

  // Two handles and the port's name lay over the screen they were behind.
  it("is a tape on the screen's back, with no handles and no port", () => {
    const { container, leds } = renderBand();
    expect(container.querySelector("polyline")).toBeNull();
    expect(container.querySelector("div")).toBeNull();
    expect(screen.queryByText("COM3")).toBeNull();
    expect(leds()!.getAttribute("stroke-dasharray")).toBeNull();
    const zoomed = renderBand({ zoom: 4 });
    expect([zoomed.leds()!.getAttribute("pathLength"), zoomed.leds()!.getAttribute("stroke-dasharray")]).toEqual(["34", "0.64 0.36"]);
    expect([...zoomed.container.querySelectorAll("stop")].map((stop) => stop.getAttribute("stop-color"))).toEqual(["#ff0000", "#0000ff"]);
  });

  it("is picked there, and carried off from there though it was stored elsewhere", () => {
    const { container, onChange, onSelect, hit } = renderBand();
    const press = hit();
    fireEvent.pointerDown(press, { clientX: 100, clientY: 100, pointerId: 1 });
    expect(onSelect).toHaveBeenCalledWith("strip-1");
    fireEvent.pointerMove(press, { clientX: 100, clientY: 180, pointerId: 1 });
    // The press holds on to the same element, faint, while the strip's own line follows.
    expect(hit()).toBe(press);
    expect(container.querySelector("polyline")).not.toBeNull();
    fireEvent.pointerUp(press, { clientX: 100, clientY: 180, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ startX: 1.5, startY: 1.2, endX: 3.5, endY: 1.2 }));
    expect(container.querySelector("polyline")).toBeNull();
  });

  it("writes nothing for a click, or while it is locked", () => {
    const click = renderBand();
    fireEvent.pointerDown(click.hit(), { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(click.hit(), { clientX: 100, clientY: 100, pointerId: 1 });
    expect(click.onChange).not.toHaveBeenCalled();
    const locked = renderBand({ placement: { ...PLACEMENT, locked: true } });
    fireEvent.pointerDown(locked.hit(), { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(locked.hit(), { clientX: 100, clientY: 180, pointerId: 1 });
    fireEvent.pointerUp(locked.hit(), { clientX: 100, clientY: 180, pointerId: 1 });
    expect(locked.onChange).not.toHaveBeenCalled();
  });
});

describe("UsbStripObject — corners", () => {
  const BENT: UsbStripPlacement = { ...PLACEMENT, corners: [{ x: 3, y: 2 }], endX: 2, endY: 2.5 };
  const renderStrip = (placement: UsbStripPlacement, selected = true, bendable = true) => {
    const onChange = vi.fn<(updated: UsbStripPlacement) => void>();
    const { container } = render(
      <UsbStripObject
        placement={placement}
        pxPerMeter={PX_PER_METER}
        selected={selected}
        room={{ width: 4, depth: 3 }}
        bendable={bendable}
        onSelect={vi.fn<(id: string) => void>()}
        onChange={onChange}
      />,
    );
    return { onChange, container };
  };

  it("draws a bent strip through its corners, a hit area per leg and a handle on each corner", () => {
    const { container } = renderStrip(BENT);
    expect(container.querySelector("polyline")?.getAttribute("points")).toBe("80,80 240,160 160,200");
    expect(container.querySelectorAll("line")).toHaveLength(2);
    expect(container.querySelectorAll("[data-strip-corner]")).toHaveLength(1);
    expect(renderStrip(BENT, false).container.querySelectorAll("[data-strip-corner]")).toHaveLength(0);
  });

  // A strip folded round a desk corner came back straight when it was dragged: only its ends moved.
  it("carries its corners when the whole strip is dragged", () => {
    const { onChange, container } = renderStrip(BENT);
    const leg = container.querySelectorAll("line")[0]!;
    fireEvent.pointerDown(leg, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(leg, { clientX: 60, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(leg, { clientX: 60, clientY: 100, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ startX: 0.5, endX: 1.5, corners: [{ x: 2.5, y: 2 }] }));
  });

  it("moves a corner on its own, snapping level with the point beside it", () => {
    const { onChange, container } = renderStrip(BENT);
    const corner = container.querySelector("[data-strip-corner]")!;
    fireEvent.pointerDown(corner, { clientX: 240, clientY: 160, pointerId: 1 });
    fireEvent.pointerMove(corner, { clientX: 260, clientY: 88, pointerId: 1 });
    fireEvent.pointerUp(corner, { clientX: 260, clientY: 88, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ startX: 1, endX: 2, corners: [{ x: 3.25, y: 1 }] }));
  });

  it("leaves the corners out of an end's drag when they did not move", () => {
    const { onChange, container } = renderStrip(PLACEMENT);
    const end = Array.from(container.querySelectorAll<HTMLElement>("div[style]")).find((el) => el.style.left === "234px")!;
    fireEvent.pointerDown(end, { clientX: 240, clientY: 80, pointerId: 1 });
    fireEvent.pointerMove(end, { clientX: 240, clientY: 160, pointerId: 1 });
    fireEvent.pointerUp(end, { clientX: 240, clientY: 160, pointerId: 1 });
    expect(onChange.mock.calls[0]![0]).not.toHaveProperty("corners");
    expect(onChange.mock.calls[0]![0]).toMatchObject({ endX: 3, endY: 2 });
  });

  it("bends the line where it is double-clicked, and a double-click on a corner takes it out", () => {
    const { onChange, container } = renderStrip(PLACEMENT);
    fireEvent.doubleClick(container.querySelector("line")!, { clientX: 160, clientY: 80 });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ corners: [{ x: 2, y: 1 }] }));
    const bent = renderStrip(BENT);
    fireEvent.doubleClick(bent.container.querySelector("[data-strip-corner]")!);
    expect(bent.onChange).toHaveBeenLastCalledWith(expect.objectContaining({ corners: null }));
  });

  // The wall's grip is at 2: a double-click for a door's corner cut a notch into the room instead.
  it("takes a press ahead of the wall it lies along, once it is picked", () => {
    const layer = (selected: boolean) => Number(renderStrip(PLACEMENT, selected).container.querySelector("svg")!.style.zIndex);
    expect(layer(false)).toBeLessThan(2);
    expect(layer(true)).toBeGreaterThan(2);
  });

  // A door's gap is painted over the wall's line, and took the strip across it along.
  it("draws its run again over the openings it crosses, picked or not", () => {
    for (const selected of [false, true]) {
      const { container, unmount } = render(
        <UsbStripObject placement={PLACEMENT} pxPerMeter={PX_PER_METER} selected={selected} openings={[{ x: 1.5, y: 0.95, width: 0.9, height: 0.1 }]} onSelect={vi.fn<(id: string) => void>()} onChange={vi.fn<(updated: UsbStripPlacement) => void>()} />,
      );
      const over = container.querySelector<SVGElement>("[data-over-openings]")!;
      expect(Number(over.style.zIndex)).toBeGreaterThan(13);
      expect(over.style.pointerEvents).toBe("none");
      const clip = over.querySelector("clipPath")!;
      expect(over.querySelector("polyline")!.getAttribute("clip-path")).toBe(`url(#${clip.id})`);
      expect(over.querySelector("polyline")!.getAttribute("points")).toBe("80,80 240,80");
      expect(["x", "y", "width", "height"].map((side) => Number(clip.querySelector("rect")!.getAttribute(side)))).toEqual([120, 76, 72, 8]);
      unmount();
    }
    expect(renderStrip(PLACEMENT).container.querySelector("[data-over-openings]")).toBeNull();
  });

  it("does not bend a locked strip or the TV's backlight", () => {
    for (const { onChange, container } of [renderStrip({ ...PLACEMENT, locked: true }), renderStrip(PLACEMENT, true, false)]) {
      fireEvent.doubleClick(container.querySelector("line")!, { clientX: 160, clientY: 80 });
      expect(onChange).not.toHaveBeenCalled();
    }
  });
});

describe("UsbStripObject — points with heights", () => {
  /** Up at 1 m across, over 2 m and down again: two spots on the plan, two points on each. */
  const DOOR: UsbStripPlacement = { ...PLACEMENT, corners: [{ x: 1, y: 1 }, { x: 3, y: 1 }], rises: [2.1, 2.1, 0], mountHeightMeters: 0 };
  const renderDoor = (over: Partial<ComponentProps<typeof UsbStripObject>> = {}) => {
    const onChange = vi.fn<(updated: UsbStripPlacement) => void>();
    const onPickPoint = vi.fn<(id: string, point: number, of: number) => void>();
    const { container } = render(
      <UsbStripObject placement={DOOR} pxPerMeter={PX_PER_METER} selected room={{ width: 4, depth: 3 }} onSelect={vi.fn<(id: string) => void>()} onChange={onChange} onPickPoint={onPickPoint} {...over} />,
    );
    const handle = (point: number) => container.querySelector(`[data-strip-point="${point}"]`)!;
    const press = (point: number, more = {}) => {
      fireEvent.pointerDown(handle(point), { clientX: 80, clientY: 80, pointerId: 1, button: 0, ...more });
      fireEvent.pointerUp(handle(point), { clientX: 80, clientY: 80, pointerId: 1 });
    };
    return { container, onChange, onPickPoint, handle, press };
  };
  const labels = (container: HTMLElement) => [...container.querySelectorAll("[data-strip-height]")].map((el) => el.textContent);

  it("writes the height where the run goes up on one spot, the picked point's if it is there", () => {
    expect(labels(renderDoor().container)).toEqual(["↕ 2.10 m", "↕ 2.10 m"]);
    expect(labels(renderDoor({ startHeight: 0.3, point: 0 }).container)).toEqual(["↕ 0.30 m", "↕ 2.40 m"]);
    // Two points at one height on one spot are one point to anyone looking.
    expect(labels(renderDoor({ placement: { ...DOOR, rises: null } }).container)).toEqual([]);
    expect(labels(renderDoor({ placement: PLACEMENT }).container)).toEqual([]);
  });

  it("picks the highest of the points on a spot, and the other at a second click", () => {
    const first = renderDoor();
    first.press(0);
    expect(first.onPickPoint.mock.calls).toEqual([["strip-1", 1, 3]]);
    const again = renderDoor({ point: 1 });
    again.press(1);
    expect(again.onPickPoint).toHaveBeenLastCalledWith("strip-1", 0, 3);
    const back = renderDoor({ point: 0 });
    back.press(1);
    expect(back.onPickPoint).toHaveBeenLastCalledWith("strip-1", 1, 3);
    for (const { onChange } of [first, again, back]) expect(onChange).not.toHaveBeenCalled();
  });

  it("carries the picked one off, its height with it, and leaves the other", () => {
    const { handle, onChange, onPickPoint } = renderDoor({ point: 0 });
    fireEvent.pointerDown(handle(1), { clientX: 80, clientY: 80, pointerId: 1, button: 0 });
    fireEvent.pointerMove(handle(1), { clientX: 80, clientY: 160, pointerId: 1 });
    fireEvent.pointerUp(handle(1), { clientX: 80, clientY: 160, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ startX: 1, startY: 2, rises: [2.1, 2.1, 0] }));
    expect(onChange.mock.calls[0]![0].corners).toEqual(DOOR.corners);
    expect(onPickPoint).toHaveBeenLastCalledWith("strip-1", 0, 3);
  });

  it("lands on the spot of the point beside it, so the run between them goes straight up", () => {
    const { container, onChange } = renderDoor({ placement: { ...DOOR, corners: [{ x: 2, y: 1 }], rises: [2.1, 2.1] } });
    const corner = container.querySelector("[data-strip-corner]")!;
    fireEvent.pointerDown(corner, { clientX: 160, clientY: 80, pointerId: 1, button: 0 });
    fireEvent.pointerMove(corner, { clientX: 83, clientY: 82, pointerId: 1 });
    fireEvent.pointerUp(corner, { clientX: 83, clientY: 82, pointerId: 1 });
    expect(onChange.mock.calls[0]![0].corners).toEqual([{ x: 1, y: 1 }]);
  });

  it("picks the strip alone at its first press, with ⇧ or while it is locked", () => {
    const unpicked = renderDoor({ selected: false });
    unpicked.press(0);
    const group = renderDoor();
    group.press(0, { shiftKey: true });
    const locked = renderDoor({ placement: { ...DOOR, locked: true } });
    locked.press(0);
    for (const { onPickPoint } of [unpicked, group, locked]) expect(onPickPoint).not.toHaveBeenCalled();
  });

  it("takes no corner out for two quick clicks on a spot with two points", () => {
    const { container, onChange } = renderDoor();
    fireEvent.doubleClick(container.querySelector("[data-strip-corner]")!);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("picks the corner a double-click on the line made, as high as the run is there", () => {
    const { container, onChange, onPickPoint } = renderDoor({ placement: { ...PLACEMENT, mountHeightMeters: 0, rises: [1] } });
    fireEvent.doubleClick(container.querySelector("line")!, { clientX: 120, clientY: 80 });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ corners: [{ x: 1.5, y: 1 }], rises: [0.25, 1] }));
    expect(onPickPoint).toHaveBeenLastCalledWith("strip-1", 1, 2);
  });
});

describe("UsbStripObject — round a pole", () => {
  const wound: UsbStripPlacement = { ...PLACEMENT, endX: 1, endY: 1, corners: [{ x: 2, y: 2 }], wrap: { diameterMeters: 0.2, turns: 5 } };
  const pole = { x: 1, y: 1, width: 0.2, depth: 0.2, rotation: 0, round: true, column: null };
  const middleOf = (points: string) => {
    const at = points.split(" ").map((p) => p.split(",").map(Number) as [number, number]);
    return [0, 1].map((k) => (Math.min(...at.map((p) => p[k]!)) + Math.max(...at.map((p) => p[k]!))) / 2);
  };

  it("is a ring of the pole's size with no point to drag, carried whole", () => {
    const onChange = vi.fn<(strip: UsbStripPlacement) => void>();
    const { container } = render(<UsbStripObject placement={wound} pxPerMeter={PX_PER_METER} selected pole={pole} room={{ width: 5, depth: 4 }} onSelect={() => {}} onChange={onChange} />);
    expect(container.querySelector("[data-strip-point]")).toBeNull();
    expect(container.querySelector("polyline")).toBeNull();
    const ring = () => container.querySelector("[data-strip-pole]")!.getAttribute("points")!;
    expect(middleOf(ring())).toEqual([expect.closeTo(80, 6), expect.closeTo(80, 6)]);
    const hit = container.querySelector('polygon[stroke="transparent"]')!;
    fireEvent.pointerDown(hit, { button: 0, pointerId: 1, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(hit, { button: 0, pointerId: 1, clientX: 80, clientY: 40 });
    expect(middleOf(ring())).toEqual([expect.closeTo(160, 6), expect.closeTo(120, 6)]);
    fireEvent.pointerUp(hit, { button: 0, pointerId: 1, clientX: 80, clientY: 40 });
    expect(onChange).toHaveBeenCalledWith({ ...wound, startX: 2, startY: 1.5, endX: 2, endY: 1.5 });
  });
});
