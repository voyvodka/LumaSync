// What the 3D room needs only while it is edited: a strip shaped by its squares, the lines a carried piece meets, the
// floor plans under it, a piece stepped in place. The editor brings it (`tools` of `RoomView3D`), so a room that is
// looked at never fetches it.
import type { RoomDimensions, RoomMapConfig, UsbStripPlacement } from "@/shared/contracts/roomMap";

import { hungAnew, pieceNudges } from "../model/pieceNudge";
import { redrawnStrip } from "../model/stripDrag";
import { createAsidePictures } from "./asidePictures";
import type { RoomScene } from "./roomScene";
import type { EditKit } from "./scene/editKit";
import { createFloorLaying } from "./scene/floorLaying";
import { createFloorPlans } from "./scene/floorPlans";
import { settleNewModel } from "./scene/newModel";
import { buildSnapGuides } from "./scene/snapGuides";
import { createStripShaping, type ShapingDeps } from "./stripShaping";
import { carryWound, carryWoundGroup } from "./woundCarry";

export const editTools = (kit: EditKit) => ({
  hungAnew,
  pieceNudges,
  redrawnStrip,
  createAsidePictures,
  createFloorLaying: () => createFloorLaying(kit),
  createFloorPlans: () => createFloorPlans(kit),
  settleNewModel: (rooms: Parameters<typeof settleNewModel>[1]) => settleNewModel(kit, rooms),
  buildSnapGuides: (dims: RoomDimensions) => buildSnapGuides(kit, dims),
  createStripShaping: (deps: ShapingDeps) => createStripShaping(kit, deps),
  carryWound: (room: RoomScene, config: RoomMapConfig, objectId: string, strip: UsbStripPlacement) => carryWound(kit, room, config, objectId, strip),
  carryWoundGroup: (room: RoomScene, config: RoomMapConfig, members: readonly string[]) => carryWoundGroup(kit, room, config, members),
});
export type EditTools = ReturnType<typeof editTools>;
