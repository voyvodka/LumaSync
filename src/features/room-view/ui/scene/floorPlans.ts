// Floor plans laid under the room, seen from straight above: flat pictures on the floor, at the room's own metres.
import type { Material, Mesh as SceneMesh, MeshBasicMaterial as BasicMaterial, PlaneGeometry as Plane, Scene } from "three";

import type { RoomDimensions } from "@/shared/contracts/roomMap";

import { roomToScene } from "../../model/roomSpace";
import type { FloorPlan, FloorPlanPlace } from "../aboveView";
import type { EditKit } from "./editKit";

/** Over the floor and under the shade at a piece's foot. */
const PLAN_Y = 0.002;
/** What is left of everything that stands on a plan while that is in the hand. */
const FADED = 0.4;

export interface FloorPlans {
  /** What lies there now, and whether what stands on it is faded; true when that changed. */
  show(plans: readonly FloorPlan[], faded: boolean): boolean;
  /** One carried or pulled by a corner; null where the map has it. */
  hold(id: string, at: FloorPlanPlace | null): void;
  /** Into a room just built. They outlive the scene, so they are taken out before it is disposed. */
  lay(scene: Scene, dims: RoomDimensions): void;
  takeUp(): void;
  dispose(): void;
}

export function createFloorPlans({ three: { Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace, Texture }, FLOOR_NAME }: EditKit): FloorPlans {
  const shape = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const laid = new Map<string, { mesh: SceneMesh<Plane, BasicMaterial>; plan: FloorPlan }>();
  let scene: Scene | null = null;
  let dims: RoomDimensions | null = null;
  let faded = false;
  let was: Map<Material, { opacity: number; transparent: boolean }> | null = null;

  const put = (mesh: SceneMesh, { x, y, width, depth }: FloorPlanPlace) => {
    if (!dims) return;
    const at = roomToScene(x + width / 2, y + depth / 2, 0, dims);
    mesh.position.set(at.x, PLAN_Y, at.z);
    mesh.scale.set(width, 1, depth);
  };
  const free = (id: string) => {
    const it = laid.get(id);
    if (!it) return;
    laid.delete(id);
    it.mesh.removeFromParent();
    it.mesh.material.map?.dispose();
    it.mesh.material.dispose();
  };
  const fade = () => {
    if (was) for (const [material, { opacity, transparent }] of was) Object.assign(material, { opacity, transparent, needsUpdate: true });
    was = null;
    if (!faded || !scene) return;
    was = new Map();
    const own = new Set<unknown>([...laid.values()].map(({ mesh }) => mesh));
    for (const child of scene.children) {
      if (!(child instanceof Mesh) || own.has(child) || child.name === FLOOR_NAME) continue;
      const material = child.material as Material;
      if (was.has(material)) continue;
      was.set(material, { opacity: material.opacity, transparent: material.transparent });
      Object.assign(material, { opacity: material.opacity * FADED, transparent: true, needsUpdate: true });
    }
  };

  return {
    show(plans, fades) {
      let changed = fades !== faded;
      for (const id of [...laid.keys()]) {
        if (plans.some((plan) => plan.id === id)) continue;
        free(id);
        changed = true;
      }
      plans.forEach((plan, i) => {
        const has = laid.get(plan.id);
        if (has?.plan === plan) return;
        changed = true;
        if (has && has.plan.image !== plan.image) free(plan.id);
        let mesh = laid.get(plan.id)?.mesh;
        if (!mesh) {
          const map = new Texture(plan.image);
          map.colorSpace = SRGBColorSpace;
          map.anisotropy = 4;
          map.needsUpdate = true;
          mesh = new Mesh(shape, new MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false }));
          scene?.add(mesh);
        }
        // In the list's order, all of them before the shade at a piece's foot.
        mesh.renderOrder = i - plans.length;
        mesh.material.opacity = plan.opacity;
        laid.set(plan.id, { mesh, plan });
        put(mesh, plan);
      });
      if (fades !== faded) {
        faded = fades;
        fade();
      }
      return changed;
    },
    hold(id, at) {
      const it = laid.get(id);
      if (it) put(it.mesh, at ?? it.plan);
    },
    lay(into, room) {
      scene = into;
      dims = room;
      was = null;
      for (const { mesh, plan } of laid.values()) {
        into.add(mesh);
        put(mesh, plan);
      }
      fade();
    },
    takeUp() {
      for (const { mesh } of laid.values()) mesh.removeFromParent();
      scene = null;
    },
    dispose() {
      for (const id of [...laid.keys()]) free(id);
      shape.dispose();
    },
  };
}
