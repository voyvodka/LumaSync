// Draws each model as the 3D room does, small and with nothing round it, and hands the pictures to
// `scripts/build/model-pictures.mjs`, which opened this page.
import { Box3, type Material, Group, type Mesh, OrthographicCamera, PCFShadowMap, Scene, Vector3, WebGLRenderer } from "three";

import { setRoomCurve } from "../../src/features/room-view/ui/scene/bloom";
import { roomLights } from "../../src/features/room-view/ui/scene/environment";
import { type FinishKind, finishMaterial } from "../../src/features/room-view/ui/scene/finishes";
import { mergeParts, type Part } from "../../src/features/room-view/ui/scene/parts";
import { partsOf, PICTURED, type Pictured, type Shape, shapeOf } from "./shape";

/** Twice as large as a tile shows it. */
const [WIDTH, HEIGHT] = [176, 120];
/** Drawn larger still and taken down, for clean edges. */
const OVER = 2;
const QUALITY = 0.66;
/** From the front, a little to its right and from above. */
const [YAW, RISE] = [0.62, 0.46];
/** Round the piece, as a share of it. */
const MARGIN = 1.06;

const renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setSize(WIDTH * OVER, HEIGHT * OVER);
setRoomCurve(renderer);
renderer.toneMappingExposure = 1.25;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = PCFShadowMap;

const materials = new Map<FinishKind, Material>();
const materialOf = (kind: FinishKind) => {
  const made = materials.get(kind) ?? finishMaterial(kind, { lambert: false });
  materials.set(kind, made);
  return made;
};

function modelOf(pictured: Pictured): Group {
  const byFinish = new Map<FinishKind, Part[]>();
  for (const part of partsOf(pictured)) byFinish.set(part.finish ?? "matte", [...(byFinish.get(part.finish ?? "matte") ?? []), part]);
  const group = new Group();
  for (const [kind, parts] of byFinish) group.add(mergeParts(parts, materialOf(kind))!);
  group.rotation.y = Math.PI;
  group.updateMatrixWorld(true);
  return group;
}

function draw(pictured: Pictured): string {
  const group = modelOf(pictured);
  const scene = new Scene();
  const { hemisphere, key, fill } = roomLights(4, 4, 2.6, true);
  key.position.set(1.4, 5.6, 3);
  [hemisphere.intensity, key.intensity] = [1.5, 2];
  scene.add(group, hemisphere, key, fill);

  const centre = new Box3().setFromObject(group).getCenter(new Vector3());
  const camera = new OrthographicCamera();
  camera.position.set(Math.sin(YAW) * Math.cos(RISE), Math.sin(RISE), Math.cos(YAW) * Math.cos(RISE)).multiplyScalar(10).add(centre);
  camera.lookAt(centre);
  camera.updateMatrixWorld();
  const seen = new Box3();
  const point = new Vector3();
  group.traverse((node) => {
    const at = (node as Mesh).geometry?.getAttribute("position");
    for (let i = 0; i < (at?.count ?? 0); i++) seen.expandByPoint(point.fromBufferAttribute(at!, i).applyMatrix4(node.matrixWorld).applyMatrix4(camera.matrixWorldInverse));
  });
  const aspect = WIDTH / HEIGHT;
  const size = seen.getSize(new Vector3());
  const middle = seen.getCenter(new Vector3());
  const half = Math.max(size.y / 2, size.x / 2 / aspect) * MARGIN;
  Object.assign(camera, { left: middle.x - half * aspect, right: middle.x + half * aspect, top: middle.y + half, bottom: middle.y - half, near: 0.1, far: 40 });
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);

  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [WIDTH, HEIGHT];
  const context = canvas.getContext("2d")!;
  context.imageSmoothingQuality = "high";
  context.drawImage(renderer.domElement, 0, 0, WIDTH, HEIGHT);
  return canvas.toDataURL("image/webp", QUALITY);
}

export interface MadePictures {
  pictures: Record<string, string>;
  shapes: Record<string, Shape>;
}

const made: MadePictures = {
  pictures: Object.fromEntries(PICTURED.map((one) => [one.name, draw(one)])),
  shapes: Object.fromEntries(PICTURED.map((one) => [one.name, shapeOf(one)])),
};
await fetch("/made", { method: "POST", body: JSON.stringify(made) });
document.title = "Done";
