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
function open() {
  const sight = createRoomSight();
  sight.show(front);
  function Harness() {
    const [reach, setReach] = useState<Reach | null>(null);
    chosen = reach;
    return (
      <div>
        <canvas data-testid="room" />
        <StripBand config={CONFIG} strips={STRIPS} strip={STRIP} along={{ parts: stripParts(LAYOUT)!, own: [], chosen: reach, onChoose: setReach }} all={{ r: 255, g: 0, b: 0 }} sight={sight} />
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
