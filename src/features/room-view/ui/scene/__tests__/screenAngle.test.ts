// What the room draws of a screen with an angle, against the file the Rust side sorts its lamps by.
import { type BufferAttribute, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import fixture from "@/shared/contracts/__tests__/fixtures/screenAngle.json";
import { DEFAULT_ROOM_MAP, resolveScreenRotation, type RoomMapConfig, type TvAnchorPlacement, withScreenRotation } from "@/shared/contracts/roomMap";

import { classifyFurniture } from "../../../model/furnitureModel";
import { facingFoot, middleOf } from "../../../model/screenFrame";
import * as accents from "../accents";
import { buildScreen, type ScreenBuild } from "../screen";

const { turned, stored } = fixture;
const monitorAt = (rotation: number): TvAnchorPlacement => withScreenRotation(turned.monitor as TvAnchorPlacement, rotation);
const roomOf = (tvAnchor: TvAnchorPlacement, over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: turned.dimensions, tvAnchor, ...over });
const built = (config: RoomMapConfig): ScreenBuild => buildScreen(config, classifyFurniture(config), accents)!;

/** A plan point of the scene's `(x, z)`. */
const onPlan = ({ x, z }: Vector3, { dimensions: { widthMeters: w, depthMeters: d } }: RoomMapConfig) => ({ x: x + w / 2, y: z + d / 2 });
/** Where the picture's lower left and right corners are, by its own `uv`. */
function pictureEnds(screen: ScreenBuild, config: RoomMapConfig) {
  screen.panel.updateMatrixWorld(true);
  const { geometry } = screen.panel;
  const [at, uv] = [geometry.getAttribute("position") as BufferAttribute, geometry.getAttribute("uv")];
  const end = (u: number) => {
    const i = Array.from({ length: at.count }, (_, k) => k).find((k) => uv.getX(k) === u && uv.getY(k) === 0)!;
    return onPlan(new Vector3().fromBufferAttribute(at, i).applyMatrix4(screen.panel.matrixWorld), config);
  };
  return { left: end(0), right: end(1) };
}

describe("a screen's angle", () => {
  it.each(stored)("read from a file that holds $rotation, faces $faces", ({ rotation, faces }) => {
    expect(resolveScreenRotation({ rotation })).toBeCloseTo(faces, 6);
  });

  it("is written only where it does not face the room, from 0 up to 360", () => {
    const tv = turned.monitor as TvAnchorPlacement;
    for (const none of [180, 540, -180, 180 + 1e-9, Number.NaN]) expect(withScreenRotation({ ...tv, rotation: 90 }, none)).toEqual(tv);
    expect([0, 360, -90, 269.9999999999].map((degrees) => withScreenRotation(tv, degrees).rotation)).toEqual([0, 0, 270, 270]);
  });

  it.each(turned.cases)("$name, has its picture's left and right where the lamps are sorted by", ({ rotation, lamps }) => {
    const config = roomOf(monitorAt(rotation));
    const { left, right } = pictureEnds(built(config), config);
    const middle = middleOf(config.tvAnchor!);
    const way = { x: right.x - left.x, y: right.y - left.y };
    const long = Math.hypot(way.x, way.y);
    lamps.forEach(({ across }, i) => {
      const lamp = turned.lamps[i]!;
      const drawn = ((lamp.x - middle.x) * way.x + (lamp.y - middle.y) * way.y) / long / (turned.monitor.width / 2);
      expect(drawn, lamp.lamp).toBeCloseTo(across, 4);
      // And so does whatever is asked of the screen's own frame.
      expect((facingFoot(config.tvAnchor!)(lamp).x - middle.x) / (turned.monitor.width / 2)).toBeCloseTo(across, 4);
    });
  });
});

