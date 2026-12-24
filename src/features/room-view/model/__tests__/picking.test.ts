import { describe, expect, it } from "vitest";

import { lightPickHalf, type Pickable, type PickRay, pickObject, rayBoxDistance } from "../picking";

const down = (x: number, z: number): PickRay => ({ origin: { x, y: 10, z }, direction: { x: 0, y: -1, z: 0 } });

const sofa: Pickable = { id: "furniture-sofa", kind: "furniture", centre: { x: 0, y: 0.4, z: 0 }, half: [1, 0.4, 0.45], angle: 0 };
const lampOnSofa: Pickable = { id: "hue-1", kind: "light", centre: { x: 0.5, y: 0.3, z: 0 }, half: [0.15, 0.15, 0.15], angle: 0 };

describe("rayBoxDistance", () => {
  it("measures to the top of a box below the ray", () => {
    expect(rayBoxDistance(down(0, 0), sofa)).toBeCloseTo(10 - 0.8);
  });

  it("misses beside the box", () => {
    expect(rayBoxDistance(down(1.2, 0), sofa)).toBeNull();
  });

  it("misses a box behind the ray's origin", () => {
    expect(rayBoxDistance({ origin: { x: 0, y: 10, z: 0 }, direction: { x: 0, y: 1, z: 0 } }, sofa)).toBeNull();
  });

  it("turns the box as the plan turned the piece", () => {
    const turned: Pickable = { ...sofa, angle: Math.PI / 2 };
    // Long along x unturned; a quarter turn makes it long along z.
    expect(rayBoxDistance(down(0, 0.9), turned)).not.toBeNull();
    expect(rayBoxDistance(down(0.9, 0), turned)).toBeNull();
  });

  it("matches the placement's direction of turn", () => {
    // A box offset along its own +x; turned by +30°, the plan's -angle about y puts it at (cos, sin)·d.
    const angle = Math.PI / 6;
    const item: Pickable = { id: "x", kind: "furniture", centre: { x: 0, y: 0, z: 0 }, half: [2, 0.1, 0.05], angle };
    expect(rayBoxDistance(down(1.5 * Math.cos(angle), 1.5 * Math.sin(angle)), item)).not.toBeNull();
    expect(rayBoxDistance(down(1.5 * Math.cos(angle), -1.5 * Math.sin(angle)), item)).toBeNull();
  });
});

describe("pickObject", () => {
  it("picks a light the ray passes through over nearer furniture", () => {
    expect(pickObject(down(0.5, 0), [sofa, lampOnSofa])).toBe("hue-1");
  });

  it("picks the nearest piece when no light is hit", () => {
    const rug: Pickable = { id: "furniture-rug", kind: "furniture", centre: { x: 0, y: 0.005, z: 0 }, half: [1.5, 0.005, 1], angle: 0 };
    expect(pickObject(down(-0.5, 0), [rug, sofa, lampOnSofa])).toBe("furniture-sofa");
  });

  // An L-shaped strip was picked by the box round both legs, so a click in the L's open corner took it.
  it("picks a bent strip on its legs, not in the box round them", () => {
    const leg = (x: number, z: number, angle: number) => ({ centre: { x, y: 0.003, z }, half: [1, 0.002, 0.006] as const, angle });
    const bent: Pickable = {
      id: "usb-l",
      kind: "light",
      centre: { x: 0, y: 0.003, z: 0 },
      half: [1, 0.002, 1],
      angle: 0,
      line: true,
      legs: [leg(0, -1, 0), leg(-1, 0, Math.PI / 2)],
    };
    expect(pickObject(down(0.5, -1), [bent], 0.05)).toBe("usb-l");
    expect(pickObject(down(-1, 0.5), [bent], 0.05)).toBe("usb-l");
    expect(pickObject(down(0.5, 0.5), [bent], 0.05)).toBeNull();
  });

  it("picks a strip up a door's side and over it, not through the doorway", () => {
    const door: Pickable = {
      id: "usb-door",
      kind: "light",
      centre: { x: 0, y: 1.05, z: -1 },
      half: [0.5, 1.05, 0],
      angle: 0,
      line: true,
      legs: [
        { centre: { x: -0.5, y: 1.05, z: -1 }, half: [1.05, 0.006, 0.002], angle: 0, tilt: Math.PI / 2 },
        { centre: { x: 0, y: 2.1, z: -1 }, half: [0.5, 0.006, 0.002], angle: 0 },
        // A slope the other way, turned to run along z.
        { centre: { x: 2, y: 1, z: 0 }, half: [Math.SQRT2, 0.006, 0.002], angle: Math.PI / 2, tilt: -Math.PI / 4 },
      ],
    };
    const fromFront = (x: number, y: number): PickRay => ({ origin: { x, y, z: 10 }, direction: { x: 0, y: 0, z: -1 } });
    const fromSide = (y: number, z: number): PickRay => ({ origin: { x: 10, y, z }, direction: { x: -1, y: 0, z: 0 } });
    expect(pickObject(fromFront(-0.5, 0.3), [door], 0.05)).toBe("usb-door");
    expect(pickObject(fromFront(0.2, 2.1), [door], 0.05)).toBe("usb-door");
    expect(pickObject(fromFront(0, 1), [door], 0.05)).toBeNull();
    expect(pickObject(fromSide(1.7, -0.7), [door], 0.05)).toBe("usb-door");
    expect(pickObject(fromSide(0.3, -0.7), [door], 0.05)).toBeNull();
  });

  // Grown to a lamp's target size, a strip along the wall took every press on the cabinet before it.
  it("picks the cabinet in front of a strip, and the strip where nothing stands before it", () => {
    const strip: Pickable = { id: "usb-wall", kind: "light", centre: { x: 0, y: 0.5, z: -1 }, half: [2, 0.005, 0.005], angle: 0, line: true };
    const cabinet: Pickable = { id: "furniture-cabinet", kind: "furniture", centre: { x: 0, y: 0.4, z: -0.6 }, half: [0.5, 0.4, 0.3], angle: 0 };
    const fromFront = (x: number): PickRay => ({ origin: { x, y: 0.5, z: 10 }, direction: { x: 0, y: 0, z: -1 } });
    expect(pickObject(fromFront(0), [strip, cabinet])).toBe("furniture-cabinet");
    expect(pickObject(fromFront(1.5), [strip, cabinet])).toBe("usb-wall");
  });

  it("picks the screen inside its backlight's box, and the backlight on the rim", () => {
    const tv: Pickable = { id: "tv", kind: "tv", centre: { x: 0, y: 1, z: 0 }, half: [0.6, 0.35, 0.03], angle: 0 };
    const backlight: Pickable = { id: "usb-bl", kind: "light", centre: { x: 0, y: 1, z: 0 }, half: [0.65, 0.4, 0.08], angle: 0, around: "tv" };
    const fromFront = (x: number): PickRay => ({ origin: { x, y: 1, z: 10 }, direction: { x: 0, y: 0, z: -1 } });
    expect(pickObject(fromFront(0), [backlight, tv])).toBe("tv");
    expect(pickObject(fromFront(0.63), [backlight, tv], 0.05)).toBe("usb-bl");
  });

  it("picks nothing on empty ground", () => {
    expect(pickObject(down(5, 5), [sofa, lampOnSofa])).toBeNull();
  });
});

describe("lightPickHalf", () => {
  it("keeps a light 32 px across when the room is drawn small", () => {
    expect(lightPickHalf(50)).toBeCloseTo(16 / 50);
  });

  it("never drops below the room-size floor when zoomed in", () => {
    expect(lightPickHalf(400)).toBe(0.15);
    expect(lightPickHalf(0)).toBe(0.15);
  });

  it("widens a light's box, so a click just beside a bulb still picks it", () => {
    const bulb: Pickable = { id: "hue-2", kind: "light", centre: { x: 0, y: 1, z: 0 }, half: [0.055, 0.055, 0.055], angle: 0 };
    expect(pickObject(down(0.2, 0), [bulb])).toBeNull();
    expect(pickObject(down(0.2, 0), [bulb], lightPickHalf(50))).toBe("hue-2");
  });

  it("does not pick what is on a wall cut away", () => {
    const window_: Pickable = { id: "window-w", kind: "window", centre: { x: 0, y: 1.5, z: 0 }, half: [0.6, 0.6, 0.04], angle: 0 };
    expect(pickObject(down(0, 0), [sofa, window_])).toBe("window-w");
    expect(pickObject(down(0, 0), [sofa, { ...window_, hidden: true }])).toBe("furniture-sofa");
  });

  // A desk's box is the whole of it, legs' room and all, so what stood under it could not be reached.
  it("picks a computer through the side of the desk it stands under, and the desk by its top", () => {
    const desk: Pickable = { id: "furniture-desk", kind: "furniture", centre: { x: 0, y: 0.375, z: 0 }, half: [0.8, 0.375, 0.35], angle: 0 };
    const pc: Pickable = { id: "furniture-pc", kind: "furniture", centre: { x: 0.5, y: 0.23, z: 0 }, half: [0.11, 0.23, 0.22], angle: 0, under: "furniture-desk" };
    const level = (y: number, x = 0.5): PickRay => ({ origin: { x, y, z: 5 }, direction: { x: 0, y: 0, z: -1 } });
    expect(pickObject(down(0.5, 0), [desk, pc])).toBe("furniture-desk");
    expect(pickObject(level(0.3), [desk, pc])).toBe("furniture-pc");
    expect(pickObject(level(0.74), [desk, pc])).toBe("furniture-desk");
    expect(pickObject(level(0.3, -0.4), [desk, pc])).toBe("furniture-desk");
    const chair: Pickable = { ...pc, id: "furniture-chair", centre: { x: 0.5, y: 0.5, z: 1 }, half: [0.3, 0.5, 0.3], under: undefined };
    expect(pickObject(level(0.3), [desk, pc, chair])).toBe("furniture-chair");
  });
});
