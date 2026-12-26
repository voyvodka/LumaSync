import { Mesh, MeshBasicMaterial, PlaneGeometry, Scene } from "three";
import { describe, expect, it, vi } from "vitest";

import type { FloorPlan } from "../../aboveView";
import { FLOOR_NAME } from "../environment";
import { EDIT_KIT } from "../editKit";
import { createFloorPlans } from "../floorPlans";

const dims = { widthMeters: 6, depthMeters: 4, heightMeters: 2.6 };
const plan = (id: string, over: Partial<FloorPlan> = {}): FloorPlan => ({ id, image: document.createElement("img"), opacity: 0.6, x: -1, y: 0, width: 8, depth: 4, ...over });
const room = () => {
  const scene = new Scene();
  const floor = new Mesh(new PlaneGeometry(), new MeshBasicMaterial());
  floor.name = FLOOR_NAME;
  const sofa = new Mesh(new PlaneGeometry(), new MeshBasicMaterial());
  scene.add(floor, sofa);
  return { scene, floor, sofa, laid: () => scene.children.filter((c) => c !== floor && c !== sofa) as Mesh<PlaneGeometry, MeshBasicMaterial>[] };
};

describe("floor plans under the room", () => {
  it("lie on the floor at the room's metres, in the list's order and under what stands there", () => {
    const { scene, laid } = room();
    const plans = createFloorPlans(EDIT_KIT);
    plans.lay(scene, dims);
    expect(plans.show([plan("a"), plan("b", { x: 0, y: 0, width: 6 })], false)).toBe(true);
    const [a, b] = laid();
    // Its middle is 3 m along and 2 m in: the room's own, which is the scene's nought.
    expect([a!.position.x, a!.position.z, a!.scale.x, a!.scale.z]).toEqual([0, 0, 8, 4]);
    expect(a!.position.y).toBeGreaterThan(0);
    expect(a!.renderOrder).toBeLessThan(b!.renderOrder);
    expect(b!.renderOrder).toBeLessThan(0);
    expect(a!.material.opacity).toBe(0.6);
  });

  it("follow the hand, and go back to where the map has them", () => {
    const { scene, laid } = room();
    const plans = createFloorPlans(EDIT_KIT);
    plans.lay(scene, dims);
    plans.show([plan("a")], false);
    plans.hold("a", { x: 0, y: 1, width: 4, depth: 2 });
    expect([laid()[0]!.position.x, laid()[0]!.position.z, laid()[0]!.scale.x]).toEqual([-1, 0, 4]);
    plans.hold("a", null);
    expect(laid()[0]!.scale.x).toBe(8);
  });

  it("fade everything on them but the floor while one is picked, the room built since as well", () => {
    const first = room();
    const plans = createFloorPlans(EDIT_KIT);
    plans.lay(first.scene, dims);
    const [a] = [plan("a")];
    plans.show([a], true);
    expect(first.sofa.material.opacity).toBeLessThan(0.5);
    expect(first.floor.material.opacity).toBe(1);
    expect(first.laid()[0]!.material.opacity).toBe(0.6);
    const next = room();
    plans.takeUp();
    expect(first.laid()).toHaveLength(0);
    plans.lay(next.scene, dims);
    expect(next.sofa.material.opacity).toBeLessThan(0.5);
    expect(plans.show([a], false)).toBe(true);
    expect([next.sofa.material.opacity, next.sofa.material.transparent]).toEqual([1, false]);
  });

  it("give their pictures back once taken away", () => {
    const { scene, laid } = room();
    const plans = createFloorPlans(EDIT_KIT);
    plans.lay(scene, dims);
    const a = plan("a");
    plans.show([a], false);
    const freed = vi.spyOn(laid()[0]!.material.map!, "dispose");
    expect(plans.show([a], false)).toBe(false);
    expect(plans.show([], false)).toBe(true);
    expect(freed).toHaveBeenCalledOnce();
    expect(laid()).toHaveLength(0);
  });
});
