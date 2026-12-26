// A room whose screen has no angle is kept, moved, held and drawn as it was before a screen could have one: each
// hash below is what that build made of the room.
import { type BufferAttribute, type InstancedMesh, Matrix4, type Mesh, type Scene } from "three";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { carriedTo, landCarried, landCarriedWith } from "@/features/room-map/model/carryLanding";
import { moveGroup } from "@/features/room-map/model/groupMove";
import { TV_ANCHOR_OBJECT_ID } from "@/features/room-map/model/objectId";
import { pieceGaps } from "@/features/room-map/model/pieceGaps";
import { placeComputer, placeSpeakers } from "@/features/room-map/model/placeExtras";
import { monitorOn } from "@/features/room-map/model/monitorSpot";
import { ROOM_OBJECT_KINDS } from "@/features/room-map/model/roomObjectKinds";
import { resizeRoom } from "@/features/room-map/model/roomResize";
import { getObjectRects } from "@/features/room-map/model/snapGeometry";
import { initialRoomMapState, roomMapReducer } from "@/features/room-map/state/roomMapReducer";
import { RoomPreview } from "@/features/room-map/ui/RoomPreview";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";
import fixture from "@/shared/contracts/__tests__/fixtures/screenAngle.json";

import { classifyFurniture } from "../../model/furnitureModel";
import { ridersOf } from "../../model/riders";
import { screenHold } from "../../model/screenHold";
import { buildRoomScene, disposeScene } from "../roomScene";
import * as accents from "../scene/accents";

const rooms = fixture.rooms.map(({ name, roomMap, drawnBefore }) => ({ name, stored: { ...DEFAULT_ROOM_MAP, ...roomMap } as unknown as RoomMapConfig, drawnBefore }));

/** FNV-1a, 32 bits. */
function hash(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (const byte of bytes) h = Math.imul(h ^ byte, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}
const hashed = (value: unknown) => hash(new TextEncoder().encode(JSON.stringify(value)));

/** Every point of the scene where the world has it, by the bit. */
function sceneHash(scene: Scene): string {
  scene.updateMatrixWorld(true);
  const parts: string[] = [];
  scene.traverse((object) => {
    const { geometry } = object as Mesh;
    if (!geometry) return;
    const { array } = geometry.getAttribute("position") as BufferAttribute;
    parts.push(hash(new Uint8Array(array.buffer, array.byteOffset, array.byteLength)), hashed(new Matrix4().copy(object.matrixWorld).toArray()));
    const { instanceMatrix } = object as InstancedMesh;
    if (instanceMatrix) parts.push(hash(new Uint8Array(instanceMatrix.array.buffer)));
  });
  return hashed(parts);
}

const opened = (config: RoomMapConfig) => roomMapReducer(initialRoomMapState(), { type: "hydrate", roomId: "r", config });
const after = (config: RoomMapConfig, patch: Partial<RoomMapConfig> | null) => hashed(roomMapReducer(opened(config), { type: "apply", patch: patch ?? {} }).config);
const ref = { kind: "tv" } as const;
const ctx = { hueAreaId: "area-1" };

/** What the editor makes of a screen moved every way there is but turned, by its desk or by another wall. */
function edits(config: RoomMapConfig): string[] {
  const { dimensions, furniture } = config;
  const tv = config.tvAnchor!;
  const steps = ([[0, 1], [0, -1], [1, 0], [-1, 0]] as const).flatMap(([x, y]) => [false, true].map((coarse) => ROOM_OBJECT_KINDS.tv.nudge(config, ref, { x, y, coarse })));
  const spots = [{ x: 2, y: 0.05 }, { x: 0.02, y: 2 }, { x: 5.12, y: 1.4 }, { x: 2, y: 4.36 }, { x: 2.4, y: 1.7 }, { x: 4.4, y: 3.4 }];
  const inRoom = spots.filter(({ x, y }) => x > 0.4 && x < dimensions.widthMeters - 0.4 && y < dimensions.depthMeters - 0.4);
  const desk = furniture.find((f) => f.variant === "desk");
  const riders = desk ? ridersOf(config, new Set([`furniture-${desk.id}`])) : [];
  return [
    ...steps.map((patch) => after(config, patch)),
    ...spots.map(({ x, y }) => after(config, ROOM_OBJECT_KINDS.tv.moveTo(config, ref, x, y))),
    ...inRoom.flatMap(({ x, y }) => [after(config, landCarried(config, TV_ANCHOR_OBJECT_ID, x, y, 0, ctx, { rise: 0.1, centreY: 1.3 })), hashed(carriedTo(config, TV_ANCHOR_OBJECT_ID, { x, y }, 0))]),
    ...(desk ? spots.map(({ x, y }) => after(config, landCarriedWith(config, `furniture-${desk.id}`, x, y, 0, riders, ctx))) : []),
    after(config, moveGroup(config, new Set([TV_ANCHOR_OBJECT_ID, ...furniture.map((f) => `furniture-${f.id}`)]), "area-1", 0.3, 0.2)),
    after(config, resizeRoom(config, { ...dimensions, widthMeters: 3.4, depthMeters: 3 }, 100)),
    after(config, { tvAnchor: { ...tv, width: 0.9 } }),
    hashed(placeSpeakers(config)),
    hashed(placeComputer(config)),
    hashed(desk ? monitorOn(config, desk) : null),
    hashed([pieceGaps(config, TV_ANCHOR_OBJECT_ID, { x: tv.x, y: tv.y, w: tv.width, h: tv.height, r: 0 }), getObjectRects(config, "hue-0")]),
  ];
}

function drawn(config: RoomMapConfig) {
  const models = classifyFurniture(config);
  const room = buildRoomScene(config, { shadows: true, lambert: false, accents });
  const now = {
    hold: hashed([screenHold(config, models), [...models]]),
    room: sceneHash(room.scene),
    // Since then a monitor says besides that it has a height stick, which is no part of where it is.
    // A second monitor is raised as the followed screen is, which it was not then.
    picks: hashed(room.pickables.map(({ raised: _, ...pick }) => (pick.kind === "furniture" ? { ...pick, rises: undefined } : pick))),
    fromAbove: hashed(renderToStaticMarkup(<RoomPreview config={config} />)),
    edits: hashed(edits(config)),
  };
  disposeScene(room.scene);
  return now;
}

describe("a screen with no angle", () => {
  it.each(rooms)("goes to the file as it came from it: $name", ({ stored }) => {
    expect(JSON.stringify(opened(stored).config)).toBe(JSON.stringify(stored));
  });

  it.each(rooms)("is held, drawn and moved as before: $name", ({ stored, drawnBefore }) => {
    expect(drawn(opened(stored).config)).toEqual(drawnBefore);
  });
});
