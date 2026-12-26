// The squares a picked strip is shaped by: one on each point, a smaller hollow one in the middle of each
// leg. One draw for them all, over the finished picture, the same size on screen at any zoom.
import type { Camera, Color, Scene, WebGLRenderer } from "three";

import { MAX_STRIP_CORNERS } from "@/shared/contracts/roomMap";

import type { ScenePoint } from "../../model/roomSpace";
import type { EditKit } from "./editKit";

export interface HandleMark {
  at: ScenePoint;
  /** In the middle of a leg: a corner that is not there yet. */
  hollow?: boolean;
  picked?: boolean;
  /** Under the pointer. */
  near?: boolean;
}

const POINT_PX = 12;
const HOLLOW_PX = 9;
const EDGE_PX = 2;
/** The white line a hollow one is drawn with. */
const LINE_PX = 1.5;
const NEAR_PX = 3;
/** Over a snap guide's line and under its tag (`snapGuides`), which a square covered in a small window. */
const ORDER = 12.5;
const MOST_POINTS = MAX_STRIP_CORNERS + 2;
/** Two squares a point, three a hollow one. */
const MOST_SQUARES = MOST_POINTS * 2 + (MOST_POINTS - 1) * 3;

export interface StripHandles {
  /** The picture they are drawn in, for what goes with them while one is held. */
  over: Scene;
  /** Whether any is out. */
  shown(): boolean;
  /** Later ones are drawn over earlier ones. */
  show(marks: readonly HandleMark[]): void;
  /** Draws them over what is on the canvas, sized and turned for the view; without `squares`, only what goes
   *  with them, where they are drawn over the view instead. */
  draw(renderer: WebGLRenderer, camera: Camera, pixelsPerMetre: number, squares: boolean): void;
  dispose(): void;
}

export function buildStripHandles({ three: { Color, InstancedMesh, Matrix4, MeshBasicMaterial, PlaneGeometry, Quaternion, Scene, Vector3 }, SELECTION_COLOUR }: EditKit): StripHandles {
  // The approved drawing's: a white square with a dark edge, the picked one amber.
  const [EDGE, FACE, PICKED] = [new Color(0x0b0d12), new Color(0xffffff), new Color(SELECTION_COLOUR)];
  // A scene of its own: in the room's they lay under the strip's own glow, and the picked one's amber came
  // out pink beside a violet tape.
  const over = new Scene();
  const geometry = new PlaneGeometry(1, 1);
  const material = new MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
  const squares = new InstancedMesh(geometry, material, MOST_SQUARES);
  // Its instances move after the bounds were taken.
  squares.frustumCulled = false;
  squares.count = 0;
  squares.renderOrder = ORDER;
  over.add(squares);

  let layers: { at: ScenePoint; px: number; colour: Color }[] = [];
  let drawnAt = 0;
  const turned = new Quaternion();
  const matrix = new Matrix4();
  const [at, size] = [new Vector3(), new Vector3()];
  const place = () => {
    const metres = drawnAt > 0 ? 1 / drawnAt : 0;
    layers.forEach(({ at: { x, y, z }, px }, i) => squares.setMatrixAt(i, matrix.compose(at.set(x, y, z), turned, size.setScalar(px * metres))));
    squares.instanceMatrix.needsUpdate = true;
  };
  return {
    over,
    shown: () => layers.length > 0,
    show(marks) {
      layers = marks.slice(0, MOST_POINTS * 2 - 1).flatMap(({ at, hollow, picked, near }) => {
        const px = (hollow ? HOLLOW_PX : POINT_PX) + (near ? NEAR_PX : 0);
        const face = { at, px, colour: picked ? PICKED : FACE };
        return [{ at, px: px + EDGE_PX * 2, colour: EDGE }, face, ...(hollow ? [{ at, px: px - LINE_PX * 2, colour: EDGE }] : [])];
      });
      squares.count = layers.length;
      layers.forEach(({ colour }, i) => squares.setColorAt(i, colour));
      if (squares.instanceColor) squares.instanceColor.needsUpdate = true;
      place();
    },
    draw(renderer, camera, pixelsPerMetre, own) {
      if (layers.length === 0) return;
      squares.visible = own;
      if (pixelsPerMetre !== drawnAt || !turned.equals(camera.quaternion)) {
        drawnAt = pixelsPerMetre;
        turned.copy(camera.quaternion);
        place();
      }
      const clears = renderer.autoClear;
      renderer.autoClear = false;
      renderer.render(over, camera);
      renderer.autoClear = clears;
    },
    dispose() {
      squares.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}
