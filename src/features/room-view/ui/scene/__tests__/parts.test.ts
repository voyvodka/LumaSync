import { type BufferGeometry, MeshBasicMaterial, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { bar, block, cushion, joined, mergeParts, type Part, rounded, strap } from "../parts";

const points = (geometry: BufferGeometry, name: "position" | "normal" = "position") => {
  const attribute = geometry.getAttribute(name);
  return Array.from({ length: attribute.count }, (_, i) => new Vector3().fromBufferAttribute(attribute, i));
};

/** Every triangle must face the way its corners' normals say, or it is drawn from inside. */
function facesOut({ geometry }: Part): boolean {
  const at = points(geometry);
  const normal = points(geometry, "normal");
  const index = geometry.index!;
  for (let i = 0; i < index.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => index.getX(i + k)) as [number, number, number];
    const face = at[b]!.clone().sub(at[a]!).cross(at[c]!.clone().sub(at[a]!));
    if (face.length() > 1e-9 && face.dot(normal[a]!.clone().add(normal[b]!).add(normal[c]!)) <= 0) return false;
  }
  return true;
}

describe("block", () => {
  it("builds the same rounded box again without sharing its buffers", () => {
    const first = block(0.6, 0.4, 0.5, 0, 0, 0, 0xffffff).geometry;
    const second = block(0.6, 0.4, 0.5, 0, 0, 0, 0xffffff).geometry;
    expect(second.getAttribute("position").array).not.toBe(first.getAttribute("position").array);
    second.translate(1, 0, 0);
    const third = block(0.6, 0.4, 0.5, 0, 0, 0, 0xffffff).geometry;
    expect(Array.from(third.getAttribute("position").array)).toEqual(Array.from(first.getAttribute("position").array));
    expect(third.index!.count).toBe(first.index!.count);
  });

  it("rounds every edge by its radius, its normals square to the rounding", () => {
    const r = 0.03 * 0.98;
    const part = block(0.6, 0.4, 0.5, 0, 0, 0, 0xffffff, 0.03);
    const normals = points(part.geometry, "normal");
    points(part.geometry).forEach((p, i) => {
      p.y -= 0.2;
      const core = new Vector3(0.3 - r, 0.2 - r, 0.25 - r);
      const out = p.clone().sub(p.clone().clamp(core.clone().negate(), core));
      expect(out.length()).toBeCloseTo(r, 5);
      expect(out.normalize().distanceTo(normals[i]!)).toBeLessThan(1e-4);
    });
    expect(facesOut(part)).toBe(true);
  });

  it("keeps a box with no rounding to its twelve triangles", () => {
    expect(block(0.02, 0.2, 0.15, 0, 0, 0, 0xffffff, 0).geometry.index!.count).toBe(36);
  });
});

describe("cushion", () => {
  it("swells its top toward the middle and leaves its underside flat", () => {
    const part = cushion(0.6, 0.12, 0.6, 0, 0.3, 0, 0xffffff, 0.04, 0.03);
    const at = points(part.geometry);
    const top = Math.max(...at.map((p) => p.y));
    expect(top).toBeCloseTo(0.3 + 0.12 + 0.03, 2);
    expect(Math.min(...at.map((p) => p.y))).toBeCloseTo(0.3, 5);
    const crest = at.filter((p) => p.y > top - 1e-4);
    expect(crest.every((p) => Math.hypot(p.x, p.z) < 0.05)).toBe(true);
    expect(facesOut(part)).toBe(true);
    expect(facesOut(cushion(0.4, 0.03, 0.4, 0, 0, 0, 0xffffff, 0.015, 0.06, true))).toBe(true);
  });
});

describe("strap", () => {
  it("runs through its path's points with half its thickness either side", () => {
    const path = rounded([[-0.2, 0], [-0.2, 0.3], [0.2, 0.3], [0.2, 0]], 0.05);
    const part = strap(path, 0.02, 0.1, 0, 0xffffff);
    const at = points(part.geometry);
    expect(Math.max(...at.map((p) => p.y))).toBeCloseTo(0.31, 4);
    expect(Math.max(...at.map((p) => p.x))).toBeCloseTo(0.21, 4);
    expect(Math.min(...at.map((p) => p.x))).toBeCloseTo(-0.21, 4);
    expect(facesOut(part)).toBe(true);
  });
});

describe("bar", () => {
  it("runs from one point to the other, whichever way", () => {
    const { geometry } = bar([0.1, 0, 0.1], [0.4, 0.5, 0.1], 0.02, 0.01, 0xffffff);
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox!;
    expect(min.x).toBeGreaterThan(0.1 - 0.021);
    expect(max.x).toBeLessThan(0.4 + 0.011);
    expect(max.y).toBeCloseTo(0.5, 1);
  });
});

describe("joined", () => {
  it("keeps each input's vertices in a run of their own and points its triangles at them", () => {
    const list = [block(1, 1, 1, 0, 0, 0, 0, 0), block(1, 1, 1, 5, 0, 0, 0, 0)].map(({ geometry }) => geometry);
    const [first, second] = list.map((g) => g.getAttribute("position").count) as [number, number];
    const all = joined(list);
    const xs = points(all).map((p) => p.x);
    expect(xs.slice(0, first).every((x) => x < 1)).toBe(true);
    expect(xs.slice(first).every((x) => x > 4)).toBe(true);
    expect(xs).toHaveLength(first + second);
    const index = Array.from(all.index!.array);
    expect(index.slice(0, 36).every((i) => i < first)).toBe(true);
    expect(index.slice(36).every((i) => i >= first && i < first + second)).toBe(true);
  });

  it("merges nothing into nothing", () => {
    expect(mergeParts([], new MeshBasicMaterial())).toBeNull();
  });
});
