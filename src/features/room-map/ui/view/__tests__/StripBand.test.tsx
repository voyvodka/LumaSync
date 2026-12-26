import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";
import { LAYOUT } from "@/test/lights";

import { type Reach, stripParts } from "../../../model/lightParts";
import { createRoomSight } from "../roomSight";
import { StripBand } from "../StripBand";

const STRIP = { stripId: "s", portName: "COM3", startX: 1, startY: 0.1, endX: 2.2, endY: 0.1, ledCount: 40 };
const CONFIG: RoomMapConfig = { ...DEFAULT_ROOM_MAP, tvAnchor: { x: 1, y: 0.1, width: 1.2, height: 0.06 }, usbStrips: [STRIP] };
const STRIPS = [{ id: "x", transport: { kind: "serial" as const, portName: "COM3" }, layout: LAYOUT }];
/** A hundred pixels to the metre, seen from the front. */
const front = ({ x, y }: { x: number; y: number }) => ({ x: 500 + x * 100, y: 500 - y * 100 });

let chosen: Reach | null = null;
function open(layout = LAYOUT, start: Reach | null = null) {
  const sight = createRoomSight();
  sight.show(front);
  function Harness() {
    const [reach, setReach] = useState(start);
    chosen = reach;
    return (
      <div>
        <canvas data-testid="room" />
        <StripBand config={CONFIG} strips={[{ ...STRIPS[0]!, layout }]} strip={STRIP} along={{ parts: stripParts(layout)!, own: [], chosen: reach, onChoose: setReach }} all={{ r: 255, g: 0, b: 0 }} sight={sight} />
      </div>
    );
  }
  render(<Harness />);
  return sight;
}
const line = () => screen.getByTestId("strip-band-line");
/** The four corners as they are drawn, from the first LED on. */
const corners = () => [...line().getAttribute("d")!.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => ({ x: Number(x), y: Number(y) }));
const between = (a: { x: number; y: number }, b: { x: number; y: number }, k: number) => ({ clientX: a.x + (b.x - a.x) * k, clientY: a.y + (b.y - a.y) * k });
const pointer = { pointerId: 1, button: 0 };
const drag = (from: object, ...to: object[]) => {
  fireEvent.pointerDown(line(), { ...pointer, ...from });
  for (const at of to) fireEvent.pointerMove(line(), { ...pointer, ...at });
  fireEvent.pointerUp(line(), { ...pointer, ...(to[to.length - 1] ?? from) });
};

beforeEach(() => void vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 1000)));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the band over the room", () => {
  it("takes the side that is pressed, and the whole strip at a second press", () => {
    open();
    const [, topRight, bottomRight] = corners();
    drag(between(topRight!, bottomRight!, 0.5));
    expect(chosen).toEqual({ from: 2500, to: 5000 });
    drag(between(topRight!, bottomRight!, 0.4));
    expect(chosen).toBeNull();
  });

  it("takes a stretch round a corner, and stops at the first LED instead of going on from the last", () => {
    open();
    const [topLeft, topRight, bottomRight, bottomLeft] = corners();
    drag(between(topLeft!, topRight!, 0.5), between(topRight!, bottomRight!, 0.5));
    expect(chosen).toEqual({ from: 1250, to: 3750 });
    drag(between(topLeft!, topRight!, 0.5), between(topLeft!, topRight!, 0.2), between(bottomLeft!, topLeft!, 0.8));
    expect(chosen).toEqual({ from: 0, to: 1250 });
  });

  /** The knob of an end, taken where it stands or a few pixels off, and drawn through `to`. */
  const pull = (end: string, from: object, ...to: object[]) => {
    fireEvent.pointerDown(document.querySelector(`[data-end="${end}"]`)!, { ...pointer, ...from });
    for (const at of to) fireEvent.pointerMove(line(), { ...pointer, ...at });
    fireEvent.pointerUp(line(), { ...pointer, ...to[to.length - 1] });
  };

  it("pulls the end it has at the corner where the strip starts and ends", () => {
    open(LAYOUT, { from: 7500, to: 10_000 });
    const [topLeft, topRight, , bottomLeft] = corners();
    // Nearer to the first LED than to the last, whose knob it is.
    pull("to", between(topLeft!, topRight!, 0.04), between(bottomLeft!, topLeft!, 0.8), between(bottomLeft!, topLeft!, 0.5));
    expect(chosen).toEqual({ from: 7500, to: 8750 });
    cleanup();
    open(LAYOUT, { from: 0, to: 2500 });
    pull("from", between(bottomLeft!, topLeft!, 0.96), between(topLeft!, topRight!, 0.2), between(topLeft!, topRight!, 0.5));
    expect(chosen).toEqual({ from: 1250, to: 2500 });
  });

  it("lets the first movement say which end goes where both are under the pointer, and which way a drag begins there", () => {
    const [topLeft, topRight, , bottomLeft] = (open(LAYOUT, { from: 250, to: 9750 }), corners());
    pull("to", between(topLeft!, topLeft!, 0), between(topLeft!, topRight!, 0.5));
    expect(chosen).toEqual({ from: 1250, to: 9750 });
    cleanup();
    open(LAYOUT, { from: 250, to: 9750 });
    pull("to", between(topLeft!, topLeft!, 0), between(bottomLeft!, topLeft!, 0.5));
    expect(chosen).toEqual({ from: 250, to: 8750 });
    cleanup();
    open();
    drag(between(topLeft!, topLeft!, 0), between(bottomLeft!, topLeft!, 0.5));
    expect(chosen).toEqual({ from: 8750, to: 10_000 });
    drag(between(topLeft!, topLeft!, 0), between(topLeft!, topRight!, 0.5));
    expect(chosen).toEqual({ from: 0, to: 1250 });
  });

  it("stops at a stand, whose two sides are its ends, until the pointer is back on the side it came from", () => {
    // From the stand's right half round to its left one.
    open({ ...LAYOUT, bottomMissing: 4, startAnchor: "bottom-gap-left" });
    const points = corners();
    const [first, next] = [points[0]!, points[1]!];
    const last = points[points.length - 1]!;
    const before = points[points.length - 2]!;
    expect(Math.hypot(first.x - last.x, first.y - last.y)).toBeGreaterThan(20);
    // Over the gap, and on along the sides that follow.
    drag(between(before, last, 0.5), between(first, next, 0.1), between(next, points[2]!, 0.5), between(points[2]!, points[3]!, 0.5));
    expect(chosen!.to).toBe(10_000);
    const { from } = chosen!;
    expect(from).toBeGreaterThan(7500);
    drag(between(before, last, 0.5), between(first, next, 0.1), between(before, last, 0.9));
    expect(chosen!.from).toBe(from);
    expect(chosen!.to).toBeGreaterThan(from);
  });

  it("goes with the room as the camera moves", () => {
    const sight = open();
    const before = corners();
    act(() => sight.show((at) => ({ x: front(at).x + 40, y: front(at).y })));
    expect(corners()[0]!.x).toBeCloseTo(before[0]!.x + 40, 1);
  });

  it("hands the wheel on to the room", () => {
    open();
    const zoomed = vi.fn<(event: Event) => void>();
    screen.getByTestId("room").addEventListener("wheel", zoomed);
    fireEvent.wheel(line(), { deltaY: -100 });
    expect(zoomed).toHaveBeenCalledTimes(1);
  });
});
