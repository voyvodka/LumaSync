// Another model picked for a piece: the old one fades out of a still of itself while the new one comes up to its size.
import type { OrthographicCamera, Vector3 } from "three";

import { furnitureObjectId } from "@/features/room-map/model/objectId";
import type { FurniturePlacement, RoomMapConfig } from "@/shared/contracts/roomMap";

import type { Pickable } from "../../model/picking";
import type { RoomScene } from "../roomScene";
import type { EditKit } from "./editKit";
import type { Morph } from "./morph";

export const SETTLE_MS = 280;
const FADE_MS = 140;
const FROM_SCALE = 0.8;
/** Room for a piece's shadow round its own box. */
const MARGIN_PX = 28;
const LONGEST_STEP_MS = 50;

/** `--lm-ease-land`: a little past its size, and back. */
const land = (t: number) => 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2;
/** What was picked, not what a piece reads as: a table that turns into a coffee table as a sofa is put beside it was
 *  not touched. */
const picked = ({ type, variant, deskShape, deskLegs }: FurniturePlacement) => [type, variant, deskShape, deskLegs].join();

/** The pieces that stand in both rooms with another model picked. */
export function remodelled(was: RoomMapConfig, config: RoomMapConfig): string[] {
  const before = new Map(was.furniture.map((item) => [item.id, picked(item)]));
  return config.furniture.filter((item) => before.has(item.id) && before.get(item.id) !== picked(item)).map(({ id }) => furnitureObjectId(id));
}

const footOf = ({ centre, half }: Pickable) => centre.y - half[1];
/** A lamp's box is its lit part, which stands this far over what carries it at the most. */
const LAMP_STEM_M = 0.5;

/** Whether anything stands on `piece`: it keeps its height, and would hang over a desk that comes up. By where it is,
 *  since what is locked, and a light, is no rider of the piece. */
export function hasOnIt(piece: Pickable, all: readonly Pickable[]): boolean {
  const [foot, top] = [footOf(piece), piece.centre.y + piece.half[1]];
  const [cos, sin] = [Math.cos(piece.angle), Math.sin(piece.angle)];
  return all.some((other) => {
    if (other.id === piece.id) return false;
    const over = footOf(other);
    if (over < foot + 0.1 || over > top + (other.kind === "light" ? LAMP_STEM_M : 0.06)) return false;
    const [dx, dz] = [other.centre.x - piece.centre.x, other.centre.z - piece.centre.z];
    return Math.abs(dx * cos + dz * sin) <= piece.half[0] && Math.abs(dz * cos - dx * sin) <= piece.half[2];
  });
}

/** The box round `boxes` on a canvas `width` × `height`, whole pixels and inside it. */
export function screenBox(boxes: readonly Pickable[], camera: OrthographicCamera, width: number, height: number, point: Vector3) {
  let [left, top, right, bottom] = [width, height, 0, 0];
  for (const { centre, half } of boxes) {
    // Whichever way it is turned.
    const reach = Math.hypot(half[0], half[2]);
    for (let corner = 0; corner < 8; corner++) {
      point.set(centre.x + (corner & 1 ? reach : -reach), centre.y + (corner & 2 ? half[1] : -half[1]), centre.z + (corner & 4 ? reach : -reach)).project(camera);
      const [x, y] = [((point.x + 1) / 2) * width, ((1 - point.y) / 2) * height];
      [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
    }
  }
  const [x, y] = [Math.max(Math.floor(left - MARGIN_PX), 0), Math.max(Math.floor(top - MARGIN_PX), 0)];
  return { x, y, width: Math.min(Math.ceil(right + MARGIN_PX), width) - x, height: Math.min(Math.ceil(bottom + MARGIN_PX), height) - y };
}

/** `drawOld` draws the old room once more on `canvas`, which keeps no picture by itself. Null where no model changed. */
export function settleNewModel(kit: EditKit, { was, config, before, after, camera, canvas, drawOld }: {
  was: RoomMapConfig;
  config: RoomMapConfig;
  before: RoomScene;
  after: RoomScene;
  camera: OrthographicCamera;
  canvas: HTMLCanvasElement;
  drawOld: () => void;
}): Morph | null {
  const ids = remodelled(was, config);
  if (ids.length === 0) return null;
  const boxes = [before, after].flatMap(({ pickables }) => pickables.filter(({ id }) => ids.includes(id)));
  const { clientWidth, clientHeight } = canvas;
  const at = screenBox(boxes, camera, clientWidth, clientHeight, new kit.three.Vector3());
  const still = document.createElement("canvas");
  if (at.width > 0 && at.height > 0 && clientWidth > 0) {
    const sharp = canvas.width / clientWidth;
    [still.width, still.height] = [at.width * sharp, at.height * sharp];
    Object.assign(still.style, { position: "absolute", left: `${at.x}px`, top: `${at.y}px`, width: `${at.width}px`, height: `${at.height}px`, pointerEvents: "none", transition: "none" });
    drawOld();
    still.getContext("2d")?.drawImage(canvas, at.x * sharp, at.y * sharp, still.width, still.height, 0, 0, still.width, still.height);
    canvas.after(still);
  }
  const pieces = ids.flatMap((id) => {
    const box = after.pickables.find((pickable) => pickable.id === id);
    if (!box || hasOnIt(box, after.pickables)) return [];
    const lifted = after.lift(id, false);
    // One that stands on a desk comes up from the desk's top.
    return lifted ? [{ lifted, foot: footOf(box) }] : [];
  });
  let t = 0;
  let last: number | null = null;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    still.remove();
    for (const { lifted } of pieces) lifted.restore();
  };
  const pose = () => {
    const scale = FROM_SCALE + (1 - FROM_SCALE) * land(Math.min(t / SETTLE_MS, 1));
    for (const { lifted, foot } of pieces) lifted.reshape(scale, scale, foot, 0, scale);
    still.style.opacity = String(Math.max(1 - t / FADE_MS, 0));
  };
  pose();
  return {
    step(now) {
      if (done) return false;
      t += Math.min(now - (last ?? now), LONGEST_STEP_MS);
      last = now;
      if (t < SETTLE_MS) {
        pose();
        return true;
      }
      finish();
      return false;
    },
    finish,
  };
}
