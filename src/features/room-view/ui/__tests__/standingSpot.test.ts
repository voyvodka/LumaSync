import { OrthographicCamera } from "three";
import { describe, expect, it } from "vitest";

import type { Pickable } from "../../model/picking";
import { standingSpot } from "../standingSpot";

/** Looking straight at the back wall, 100 px a metre, the scene's middle in the stage's middle. */
const camera = new OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
camera.position.set(0, 0, 20);
camera.lookAt(0, 0, 0);
camera.updateMatrixWorld();
const stage = { width: 1000, height: 1000 };
const lamp: Pickable = { id: "hue-0", kind: "light", centre: { x: 1, y: 1.5, z: 0 }, half: [0.2, 0.1, 0.4], angle: 0 };

describe("standingSpot", () => {
  it("gives the box's sides, and the floor and the ceiling at its middle", () => {
    const spot = standingSpot(lamp, camera, stage, 2.5);
    expect(spot.left).toBeCloseTo(580);
    expect(spot.right).toBeCloseTo(620);
    expect(spot.top).toBeCloseTo(340);
    expect(spot.bottom).toBeCloseTo(360);
    expect(spot.floorY).toBeCloseTo(500);
    expect(spot.ceilingY).toBeCloseTo(250);
  });

  it("turns with the piece, and moves with one slid since the room was built", () => {
    expect(standingSpot({ ...lamp, angle: Math.PI / 2 }, camera, stage, 2.5).right).toBeCloseTo(640);
    expect(standingSpot(lamp, camera, stage, 2.5, { dx: -1, dz: 0 }).left).toBeCloseTo(480);
  });
});
