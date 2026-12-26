import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type DoorStructure, type RoomMapConfig, type RoomStructure, type UsbStripPlacement, type WindowStructure } from "@/shared/contracts/roomMap";

import { buildFootprint } from "../roomFootprint";
import { reshaped, resizeRoom, resizeRoomFromSide, shiftedContents } from "../roomResize";
import { stripAround } from "../stripAround";
import { drawnStripPath } from "../stripPath";

const dims = { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 };
const door = (x: number, y = 4): DoorStructure => ({ id: "d", kind: "door", x, y, width: 0.85, heightMeters: 2.05, hinge: "left", swing: "in" });
const win = (x: number, y = 4, width = 1.2): WindowStructure => ({ id: "w", kind: "window", x, y, width, sillMeters: 0.9, heightMeters: 1.2 });
const line: UsbStripPlacement = { stripId: "s", startX: 1, startY: 3.8, endX: 3, endY: 3.8, ledCount: 150, ledsPerMeter: 60 };
/** All the way round a window, by hand: from its lower left corner and back to it. */
const roundWindow = (x: number, y = 3.99): UsbStripPlacement => {
  const [left, right] = [x - 0.65, x + 0.65];
  return { ...line, startX: left, startY: y, endX: left, endY: y, corners: [{ x: left, y }, { x: right, y }, { x: right, y }], mountHeightMeters: 0.85, rises: [1.3, 1.3, 0, 0] };
};
const room = (structures: RoomStructure[], strip: UsbStripPlacement, footprint?: RoomMapConfig["footprint"]): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, tvAnchor: undefined, furniture: [], dimensions: dims, structures, usbStrips: [strip], footprint });
const roundDoor = (structures: RoomStructure[], footprint?: RoomMapConfig["footprint"]): RoomMapConfig => {
  const map = room(structures, line, footprint);
  const offer = stripAround(line, map)!;
  expect(offer.kind).toBe("door");
  return { ...map, usbStrips: [offer.strip] };
};
const pulled = (map: RoomMapConfig, side: "left" | "right" | "bottom", by: number): RoomMapConfig => {
  const next = resizeRoomFromSide(map.dimensions, map.footprint, side, by)!;
  return { ...map, dimensions: next.dimensions, footprint: next.footprint, ...shiftedContents(map, next.shift.x, next.shift.y, next, 100) };
};
const points = (map: RoomMapConfig) => drawnStripPath(map, map.usbStrips[0]!).map((p) => [p.x, p.y, p.z]);
const opening = (map: RoomMapConfig, i = 0) => map.structures![i] as DoorStructure | WindowStructure;

describe("a strip laid round a door or a window, on a wall that changes", () => {
  it("goes with the door a pulled wall pushes along", () => {
    const before = roundDoor([door(2.5), win(3.65)]);
    const now = pulled(before, "right", -1.45);
    expect(opening(now).x).toBeCloseTo(1.825);
    expect(points(now)).toEqual(points(before).map(([x, y, z]) => [expect.closeTo(x! - 0.675), y, z]));
    // Laid so already, it has no offer to be laid round it again.
    expect(stripAround(now.usbStrips[0]!, now)).toBeNull();
  });

  it("goes with the wall itself, pulled out or in", () => {
    for (const by of [1, -1]) {
      const now = pulled(roundDoor([door(2.5)]), "bottom", by);
      expect(points(now).map(([, y]) => y)).toEqual(Array(4).fill(expect.closeTo(3.99 + by)));
      expect(stripAround(now.usbStrips[0]!, now)).toBeNull();
    }
  });

  it("stays round a window all the way, and narrows with it on a wall too short for both", () => {
    const now = pulled(room([win(3.65), door(1)], roundWindow(3.65)), "right", -1.45);
    const xs = points(now).map(([x]) => x!);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([expect.closeTo(opening(now).x - 0.65), expect.closeTo(opening(now).x + 0.6 - 0.01)]);
    const wide = { ...roundWindow(3), startX: 1.75, endX: 1.75, corners: [{ x: 1.75, y: 3.99 }, { x: 4.25, y: 3.99 }, { x: 4.25, y: 3.99 }] };
    const tight = pulled(room([win(3, 4, 2.4), door(1)], wide), "right", -2.4);
    const at = opening(tight);
    expect(at.width).toBeLessThan(2.4);
    expect(Math.min(...points(tight).map(([x]) => x!))).toBeCloseTo(at.x - at.width / 2 - 0.05, 2);
  });

  it("goes with it in a room typed smaller, and in one of another shape", () => {
    const before = roundDoor([door(3.4), win(1.2)]);
    const typed = { ...before, ...resizeRoom(before, { ...dims, widthMeters: 2.5 }, 100) };
    const xs = points(typed).map(([x]) => x!);
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(opening(typed).x, 1);

    const L = (width: number) => buildFootprint({ kind: "L", corner: "bottomRight", width, depth: 1.5 }, dims);
    const cut = roundDoor([door(2), win(0.7)], L(2));
    const shaped = { ...cut, ...reshaped(cut, L(2.8)) };
    expect(opening(shaped).x).toBeLessThan(2);
    expect(stripAround(shaped.usbStrips[0]!, shaped)).toBeNull();
  });

  it("leaves one that lies elsewhere where it stands", () => {
    // On the floor, straight along the wall under the door's middle, and bent at the wall across from it.
    for (const strip of [line, { ...line, startY: 3.99, endY: 3.99 }, roundWindow(2.5, 0.01)]) {
      expect(pulled(room([door(2.5), win(3.65)], strip), "right", -1.45).usbStrips[0]).toEqual(strip);
    }
  });
});
