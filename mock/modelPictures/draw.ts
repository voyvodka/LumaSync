// Draws each model as the 3D room does, small and with nothing round it, and hands the pictures to
// `scripts/build/model-pictures.mjs`, which opened this page.
import { Box3, Color, Group, type Material, Mesh, MeshStandardMaterial, OrthographicCamera, PCFShadowMap, PerspectiveCamera, PlaneGeometry, Scene, Vector3, WebGLRenderer } from "three";

import { FIXTURE_ORDER, type LampFamily } from "../../src/features/room-view/model/lampFamily";
import { buildRoomScene, disposeScene } from "../../src/features/room-view/ui/roomScene";
import { createBloom, setRoomCurve } from "../../src/features/room-view/ui/scene/bloom";
import { roomLights } from "../../src/features/room-view/ui/scene/environment";
import { type FinishKind, finishMaterial } from "../../src/features/room-view/ui/scene/finishes";
import { DEVICE_SIZE, isDevice } from "../../src/features/room-view/model/deviceLooks";
import * as devices from "../../src/features/room-view/ui/scene/devices";
import * as looks from "../../src/features/room-view/ui/scene/lookRoom";
import { mergeParts, type Part } from "../../src/features/room-view/ui/scene/parts";
import * as accents from "../../src/features/room-view/ui/scene/accents";
import { furnitureParts } from "../../src/features/room-view/ui/scene/furniture";
import { block } from "../../src/features/room-view/ui/scene/parts";
import { classifyFurniture, type MonitorModel } from "../../src/features/room-view/model/furnitureModel";
import { standsIn } from "../../src/features/room-view/model/screenHold";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig, SCREEN_CURVES, SCREEN_STYLES_OF } from "../../src/shared/contracts/roomMap";
import { kelvinToRgb } from "../../src/shared/lib/color";
import { LAMP_ROOM_M, lampPlace, lampShape, partsOf, PICTURED, type Pictured, type Shape, shapeOf } from "./shape";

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

function modelOf(all: readonly Part[]): Group {
  const byFinish = new Map<FinishKind, Part[]>();
  for (const part of all) byFinish.set(part.finish ?? "matte", [...(byFinish.get(part.finish ?? "matte") ?? []), part]);
  const group = new Group();
  for (const [kind, parts] of byFinish) group.add(mergeParts(parts, materialOf(kind))!);
  group.rotation.y = Math.PI;
  group.updateMatrixWorld(true);
  return group;
}

function draw(pictured: Pictured): string {
  return drawParts(partsOf(pictured));
}

function drawParts(all: readonly Part[], yaw = YAW, rise = RISE): string {
  const group = modelOf(all);
  const scene = new Scene();
  const { hemisphere, key, fill } = roomLights(4, 4, 2.6, true);
  key.position.set(1.4, 5.6, 3);
  [hemisphere.intensity, key.intensity] = [1.5, 2];
  scene.add(group, hemisphere, key, fill);

  const centre = new Box3().setFromObject(group).getCenter(new Vector3());
  const camera = new OrthographicCamera();
  camera.position.set(Math.sin(yaw) * Math.cos(rise), Math.sin(rise), Math.cos(yaw) * Math.cos(rise)).multiplyScalar(10).add(centre);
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
  return pictureOf();
}

function pictureOf(): string {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [WIDTH, HEIGHT];
  const context = canvas.getContext("2d")!;
  context.imageSmoothingQuality = "high";
  context.drawImage(renderer.domElement, 0, 0, WIDTH, HEIGHT);
  return canvas.toDataURL("image/webp", QUALITY);
}

/** A lamp's own white, as it is sold and as the house's are. */
const WARM = (({ r, g, b }) => (r << 16) | (g << 8) | b)(kelvinToRgb(2700));
/** What of the room is seen round it, as a share of the lamp, and at least this many metres. */
const [ROUND, AT_LEAST_M] = [1.4, 0.24];

/** Lit, in a room of its own that ends in the dark: the floor, the wall or the ceiling it belongs to is in the picture. */
function drawLamp(family: LampFamily, lying = false): string {
  const { width, depth, height } = LAMP_ROOM_M;
  const [up, off, facing] = lampPlace(family);
  const config: RoomMapConfig = {
    ...DEFAULT_ROOM_MAP,
    dimensions: { widthMeters: width, depthMeters: depth, heightMeters: height },
    tvAnchor: undefined,
    furniture: [],
    surfaces: { floor: "walnut", walls: "charcoal" },
    hueChannels: [{ channelIndex: 0, x: 0, y: 1 - (2 * off) / depth, z: (2 * up) / height - 1, zOrigin: "user", fixture: family, facing, lying }],
  };
  const room = buildRoomScene(config, { shadows: true, lambert: false, looks, devices });
  const overhead = up > 1.6;
  room.scene.background = new Color(0x14161b);
  if (overhead) {
    const ceiling = new Mesh(new PlaneGeometry(width, depth), new MeshStandardMaterial({ color: 0x9a948a, roughness: 0.95 }));
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.y = height + 0.002;
    room.scene.add(ceiling);
  }
  room.setMood(WARM, isDevice(family) ? { level: 0.9, ambient: 1.6, strip: 1, daylight: 1.2 } : { level: 0.7, ambient: 0.6, strip: 1, daylight: overhead ? 0.7 : 0.4 });
  const lamp = room.pickables.find(({ kind }) => kind === "light")!;
  const centre = new Vector3(lamp.centre.x, lamp.centre.y, lamp.centre.z);
  const box = new Box3(centre.clone().sub(new Vector3(...lamp.half)), centre.clone().add(new Vector3(...lamp.half)));
  // The pole, the cord or the foot it has besides.
  if (family === "floorLamp" || family === "signe" || family === "tableLamp") box.expandByPoint(new Vector3(centre.x, 0, centre.z));
  if (overhead) box.expandByPoint(new Vector3(centre.x, height, centre.z));
  const middle = box.getCenter(new Vector3());
  const size = box.getSize(new Vector3());
  const camera = new PerspectiveCamera(24, WIDTH / HEIGHT, 0.05, 30);
  const half = Math.max(size.y / 2, size.x / 2 / camera.aspect, size.z / 2, isDevice(family) ? 0.03 : AT_LEAST_M / 2) * (isDevice(family) ? (DEVICE_SIZE[family].height < 0.13 ? 1.12 : 1.32) : ROUND);
  const yaw = 0.4;
  // What lies flat is looked down on, as it is by who sits before it.
  const rise = isDevice(family) ? (DEVICE_SIZE[family].height < 0.13 ? 0.85 : 0.42) : overhead ? -0.22 : up > 1 ? 0.12 : 0.3;
  camera.position.set(Math.sin(yaw) * Math.cos(rise), Math.sin(rise), Math.cos(yaw) * Math.cos(rise)).multiplyScalar(half / Math.tan((camera.fov * Math.PI) / 360)).add(middle);
  camera.lookAt(middle);
  camera.updateMatrixWorld();
  room.standFrom(height);
  // In through the wall before it: what is nearer than that is left out.
  camera.near = Math.max(camera.position.distanceTo(middle) - 1.2, 0.02);
  camera.updateProjectionMatrix();
  room.faceCamera(camera.quaternion, camera);
  renderer.toneMappingExposure = 0.9;
  // Drawn larger than the furniture, or the glow is as wide as the lamp.
  renderer.setSize(WIDTH * OVER * 2, HEIGHT * OVER * 2);
  bloom.render(room.scene, camera);
  const picture = pictureOf();
  disposeScene(room.scene);
  return picture;
}
const bloom = createBloom(renderer, true);
bloom.setSize(WIDTH * OVER * 2, HEIGHT * OVER * 2);

interface Made {
  pictures: Record<string, string>;
  shapes: Record<string, Shape>;
}
/** By the folder each set is kept in. */
export type MadePictures = Record<"modelPictures" | "lampPictures" | "stylePictures", Made>;

/** A monitor or two over a piece of desk, seen from behind for what holds them and from above for how they are bent. */
function drawScreens(patch: Partial<FurniturePlacement>, two: boolean, behind: boolean): string {
  const at = (x: number, rotation: number, id: string): FurniturePlacement => ({ id, type: "other", variant: "monitor", x: x - 0.299, y: behind ? 1.32 : 1.3, width: 0.598, height: 0.2, rotation, ...patch });
  const monitors = two ? [at(1.49, 172, "a"), at(2.11, 188, "b")] : [at(1.8, 180, "a")];
  const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 3.6, depthMeters: 3.2, heightMeters: 2.5 }, tvAnchor: undefined, furniture: [{ id: "desk", type: "table", variant: "desk", x: 0.9, y: 1.18, width: 1.8, height: 0.75 }, ...monitors] };
  const models = classifyFurniture(config);
  const stands = standsIn(config, models);
  const parts = monitors.flatMap((item) => {
    const made = furnitureParts(item, { ...models.get(item.id)!, pole: stands.get(item.id) } as MonitorModel, accents);
    for (const { geometry } of made) geometry.rotateY((-item.rotation! * Math.PI) / 180).translate(item.x + 0.299 - 1.8, 0, item.y + 0.1 - 1.555);
    return made;
  });
  const top = block(two ? 1.3 : 0.72, 0.028, behind ? 0.42 : 0.5, 0, -0.028, behind ? -0.165 : -0.12, 0xb88d63, 0.004);
  const all = [...parts, { ...top, finish: "wood" as const }];
  // `drawParts` shows the front of what faces -z.
  for (const { geometry } of all) geometry.rotateY(Math.PI);
  return behind ? drawParts(all, Math.PI - 0.5, 0.3) : drawParts(all, 0.3, 1.05);
}


const made: MadePictures = {
  modelPictures: {
    pictures: Object.fromEntries(PICTURED.map((one) => [one.name, draw(one)])),
    shapes: Object.fromEntries(PICTURED.map((one) => [one.name, shapeOf(one)])),
  },
  lampPictures: {
    pictures: Object.fromEntries(FIXTURE_ORDER.map((family) => [family, drawLamp(family)])),
    shapes: Object.fromEntries(FIXTURE_ORDER.map((family) => [family, lampShape(family)])),
  },
  stylePictures: {
    pictures: {
      ...Object.fromEntries(SCREEN_STYLES_OF.monitor.map((style) => [style, drawScreens({ screenStyle: style }, style.startsWith("two"), true)])),
      barLying: drawLamp("playBar", true),
      ...Object.fromEntries(Object.values(SCREEN_CURVES).map((curve) => [curve, drawScreens({ screenCurve: curve }, false, false)])),
    },
    shapes: {},
  },
};
await fetch("/made", { method: "POST", body: JSON.stringify(made) });
document.title = "Done";
