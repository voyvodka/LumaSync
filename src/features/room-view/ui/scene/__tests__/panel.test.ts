import { Box3, type BufferAttribute, Matrix4, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig, type ScreenAspect, type ScreenStyle } from "@/shared/contracts/roomMap";

import { classifyFurniture, DESK_TOP } from "../../../model/furnitureModel";
import * as accents from "../accents";
import { furnitureParts, groundShade } from "../furniture";
import type { Part } from "../parts";
import { buildScreen } from "../screen";

const desk: FurniturePlacement = { id: "desk", type: "table", variant: "desk", x: 1.2, y: 0, width: 1.6, height: 0.7 };
const piece = (over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id: "m", type: "other", variant: "monitor", x: 1.4, y: 0.1, width: 0.6, height: 0.2, rotation: 180, ...over });
const roomOf = (over: Partial<RoomMapConfig>): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, furniture: [desk], ...over });
const built = (item: FurniturePlacement, models: typeof accents | null = accents) => {
  const model = classifyFurniture(roomOf({ furniture: [desk, item] })).get(item.id)!;
  return furnitureParts(item, model, models ?? undefined);
};
const boxOf = (parts: readonly Part[]) => {
  const box = new Box3();
  for (const { geometry } of parts) box.union(new Box3().setFromBufferAttribute(geometry.getAttribute("position") as BufferAttribute));
  return box;
};
const glassOf = (parts: readonly Part[]) => parts.filter((part) => part.finish === "glass");

describe("a second monitor in the room", () => {
  const SHAPES = [[0.598, "16:9"], [0.336, "9:16"], [0.8, "21:9"], [1.2, "32:9"], [0.41, "4:3"]] as const satisfies ReadonlyArray<readonly [number, ScreenAspect]>;

  it.each(SHAPES)("is the followed one's own body, turned to where it faces: %s m wide, %s", (width, screenAspect) => {
    for (const screenStyle of [undefined, "disc", "arm"] as const satisfies readonly (ScreenStyle | undefined)[]) {
      const shape = { width, screenAspect, ...(screenStyle && { screenStyle }) };
      const config = roomOf({ tvAnchor: { x: 2 - width / 2, y: 0.115, height: 0.05, screenKind: "monitor", ...shape } });
      const followed = buildScreen(config, classifyFurniture(config), accents)!;
      const own = built(piece({ ...shape, x: 2 - width / 2, y: 0.04 })).filter((part) => part.finish !== "glass");
      const place = new Matrix4().makeTranslation(followed.layout.centre.x, DESK_TOP, followed.layout.centre.z).multiply(new Matrix4().makeRotationY(Math.PI));
      for (const { geometry } of own) geometry.applyMatrix4(place);
      const spans = (parts: readonly Part[]) => parts.map((part) => boxOf([part])).map(({ min, max }) => [...min.toArray(), ...max.toArray()]);
      // Each of its parts lies where one of the other's does.
      const there = spans(followed.parts);
      expect(own).toHaveLength(there.length);
      for (const span of spans(own)) expect(there.some((other) => other.every((v, i) => Math.abs(v - span[i]!) < 1e-4)), `${screenStyle} ${span}`).toBe(true);
    }
  });

  it.each(SHAPES)("stays over its foot and in its own width: %s m wide, %s", (width, screenAspect) => {
    const box = boxOf(built(piece({ width, screenAspect })));
    expect(box.max.x - box.min.x).toBeLessThanOrEqual(width * 1.005);
    // A very wide one is bent, and its ends come forward of the foot.
    if (width < 1) for (const z of [-box.min.z, box.max.z]) expect(z).toBeLessThanOrEqual(0.1);
    expect(box.min.y).toBeCloseTo(0, 3);
  });

  it("is moved by its height and not stretched", () => {
    const [low, high] = [undefined, 0.6].map((topMeters) => boxOf(glassOf(built(piece({ topMeters })))));
    expect(high!.max.y - high!.min.y).toBeCloseTo(low!.max.y - low!.min.y);
    expect(high!.max.y).toBeCloseTo(0.593);
    expect(boxOf(built(piece({ topMeters: 0.6 }))).min.y).toBeCloseTo(0, 3);
  });

  it("has one dark glass, to the side it faces", () => {
    const glass = glassOf(built(piece()));
    expect(glass).toHaveLength(1);
    const { geometry } = glass[0]!;
    // Unturned, a piece faces the TV wall.
    expect(new Vector3().fromBufferAttribute(geometry.getAttribute("normal") as BufferAttribute, 0).z).toBeCloseTo(-1);
    expect(geometry.getAttribute("uv").getX(1) - geometry.getAttribute("uv").getX(0)).toBeCloseTo(0.586);
    expect(boxOf(glass).min.z).toBeCloseTo(-0.01, 4);
  });

  it("is a bare panel at its height until its models have been read", () => {
    const parts = built(piece({ topMeters: 0.8 }), null);
    expect(parts).toHaveLength(1);
    expect(boxOf(parts).max.y).toBeCloseTo(0.8);
    expect(boxOf(parts).min.y).toBeCloseTo(0.8 - (0.6 * 9) / 16);
  });

  it("shades the floor under its foot, and no floor from a desk", () => {
    const shadeOf = (furniture: FurniturePlacement[]) => groundShade(piece(), classifyFurniture(roomOf({ furniture })).get("m")!);
    expect(shadeOf([desk, piece()])).toEqual([]);
    expect(shadeOf([piece()])).toMatchObject([{ x: 0, hw: 0.125 }]);
  });
});
