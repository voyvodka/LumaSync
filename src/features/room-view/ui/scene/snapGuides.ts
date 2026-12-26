import type { BufferGeometry, Float32BufferAttribute, Group, Line, LineDashedMaterial, MeshBasicMaterial, Quaternion } from "three";

import type { SnapGuide } from "@/features/room-map/model/snapGeometry";
import type { RoomDimensions } from "@/shared/contracts/roomMap";

import type { EditKit } from "./editKit";

const TAG_PX = 22;
const TAG_GAP_PX = 12;
/** Past the piece and its target at each end, so the line reads as joining them. */
const OVERRUN_M = 0.25;
/** The plan's dash, 4 on and 3 off, in screen pixels at any zoom. */
const DASH_PX = 4;
const GAP_PX = 3;
/** One per axis, and the mirror's line with the level it sets. */
const LINES = 4;

export interface SnapGuides3D {
  group: Group;
  /** Draws `guides` (plan metres) at height `level`, with `tag` over the point it names, or from straight above
   *  `under` it; empty hides them. */
  show(guides: readonly SnapGuide[], level: number, tag?: { text: string; x: number; z: number; under?: boolean } | null): void;
  setPixelsPerMetre(ppm: number): void;
  orient(cameraQuaternion: Quaternion): void;
  dispose(): void;
}

export function buildSnapGuides({ three, OVERLAY, SELECTION_COLOUR, pillTexture }: EditKit, dims: RoomDimensions): SnapGuides3D {
  const { Mesh, Vector3 } = three;
  const group = new three.Group();
  group.name = "snap-guides";
  group.userData[OVERLAY] = true;
  group.visible = false;
  const w = dims.widthMeters;
  const d = dims.depthMeters;
  const lines: Line<BufferGeometry, LineDashedMaterial>[] = [];
  for (let i = 0; i < LINES; i++) {
    const geometry = new three.BufferGeometry();
    geometry.setAttribute("position", new three.Float32BufferAttribute(new Float32Array(6), 3));
    const line = new three.Line(
      geometry,
      new three.LineDashedMaterial({ color: SELECTION_COLOUR, dashSize: 0.04, gapSize: 0.03, transparent: true, opacity: 0.7, depthTest: false, depthWrite: false, toneMapped: false }),
    );
    line.renderOrder = 12;
    line.visible = false;
    lines.push(line);
    group.add(line);
  }
  const pill = pillTexture(TAG_PX, null, 600);
  const tag = new Mesh(new three.PlaneGeometry(1, 1), new three.MeshBasicMaterial({ map: pill.texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false }));
  tag.renderOrder = 13;
  tag.visible = false;
  group.add(tag);
  let tagText = "";
  const named = new Vector3();
  const up = new Vector3(0, 1, 0);
  let under = false;
  let flat = false;
  const placeTag = () => tag.position.copy(named).addScaledVector(up, (tag.userData.lift as number) * (flat && under ? -1 : 1));
  let metresPerPx = 0.01;
  const sizeTag = () => {
    const h = TAG_PX * metresPerPx;
    tag.scale.set(h * pill.aspect, h, 1);
    tag.userData.lift = (TAG_GAP_PX * metresPerPx) + h / 2;
  };

  return {
    group,
    show(guides, level, label) {
      lines.forEach((line, i) => {
        const guide = guides[i];
        line.visible = guide !== undefined;
        if (!guide) return;
        const at = line.geometry.getAttribute("position") as Float32BufferAttribute;
        // Plan metres to the scene: x from the left wall, the plan's y toward the room from the screen wall.
        const length = guide.axis === "x" ? d : w;
        const [from, to] = guide.span ? [Math.max(guide.span[0] - OVERRUN_M, 0), Math.min(guide.span[1] + OVERRUN_M, length)] : [0, length];
        if (guide.axis === "x") {
          const x = guide.position - w / 2;
          at.setXYZ(0, x, level, from - d / 2);
          at.setXYZ(1, x, level, to - d / 2);
        } else {
          const z = guide.position - d / 2;
          at.setXYZ(0, from - w / 2, level, z);
          at.setXYZ(1, to - w / 2, level, z);
        }
        at.needsUpdate = true;
        line.geometry.computeBoundingSphere();
        line.computeLineDistances();
      });
      tag.visible = !!label;
      if (label) {
        if (label.text !== tagText) {
          tagText = label.text;
          pill.set(label.text);
          sizeTag();
        }
        named.set(label.x, level, label.z);
        under = label.under === true;
        placeTag();
      }
      group.visible = guides.length > 0 || !!label;
    },
    setPixelsPerMetre(ppm) {
      if (ppm <= 0) return;
      metresPerPx = 1 / ppm;
      for (const line of lines) {
        line.material.dashSize = DASH_PX * metresPerPx;
        line.material.gapSize = GAP_PX * metresPerPx;
      }
      if (tagText) {
        sizeTag();
        placeTag();
      }
    },
    orient(q) {
      tag.quaternion.copy(q);
      // Over the point on screen: from straight above, higher in the room is the same spot.
      up.set(0, 1, 0).applyQuaternion(q);
      flat = Math.abs(up.y) < 0.2;
      if (!flat) up.set(0, 1, 0);
      if (tagText) placeTag();
    },
    dispose() {
      for (const line of lines) {
        line.geometry.dispose();
        line.material.dispose();
      }
      tag.geometry.dispose();
      (tag.material as MeshBasicMaterial).dispose();
      pill.texture.dispose();
    },
  };
}
