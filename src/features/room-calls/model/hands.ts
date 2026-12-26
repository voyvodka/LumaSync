// One room under the changes of one call: each is an edit as the editor makes it, on the room the one before left.
import { classifyFurniture } from "@/features/room-view/model/furnitureModel";
import { ridersOf } from "@/features/room-view/model/riders";
import { takenAlong } from "@/features/room-map/model/carryLanding";
import { shiftAllInside } from "@/features/room-map/model/insideWalls";
import { furnitureObjectId, TV_ANCHOR_OBJECT_ID } from "@/features/room-map/model/objectId";
import { wallHeld } from "@/features/room-map/model/pieceGeometry";
import { insideRoom } from "@/features/room-map/model/roomFootprint";
import { type Box, boxAround } from "@/features/room-map/model/roomGroups";
import { shortHash } from "@/features/room-map/model/roomVersion";
import { editedRoom, type RoomMapPatch } from "@/features/room-map/state/roomMapReducer";
import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { type FurniturePlacement, resolveRoomFootprint, type RoomCorner, type RoomMapConfig, type RoomStructure, type TvAnchorPlacement } from "@/shared/contracts/roomMap";

import { type Models, mm, screenStandsOn } from "./describe";
import { THINGS_MAX } from "./limits";
import { isLocked, type LightFacts, type Thing, thingsIn } from "./things";
import { refuse } from "./wire";

/** The room after an edit: what the editor settles after any of its own is settled here too. */
export const roomAfter = (room: RoomMapConfig, patch: RoomMapPatch): RoomMapConfig => editedRoom("", room, { type: "apply", patch });

/** The `n`th id that `seed` gives. */
const idFrom = (seed: string, n: number): string => shortHash(`${seed}|${n}`);

/** What the piece covers, a box for each part. */
export const boxesOf = (piece: FurniturePlacement | TvAnchorPlacement): Box[] => ("type" in piece ? coveredPieces(wallHeld(piece)) : [piece]).map(boxAround);

export class Hands {
  room: RoomMapConfig;
  readonly made: string[] = [];
  /** What a change named, which went nowhere by itself. */
  readonly asked = new Set<string>();
  /** What a change took out. */
  readonly out = new Set<string>();
  private readonly names = new Map<string, string>();
  private given = 0;

  /** The same `seed` gives new things the same ids, so a trial names what the change will make. */
  constructor(
    room: RoomMapConfig,
    readonly facts: LightFacts,
    private readonly seed: string,
  ) {
    this.room = room;
  }

  apply(patch: Partial<RoomMapConfig>): void {
    this.room = roomAfter(this.room, patch);
  }

  models(): Models {
    return classifyFurniture(this.room);
  }

  things(): Thing[] {
    return thingsIn(this.room, this.facts);
  }

  /** The thing called so, by its id or by the name an earlier change of the call gave it. */
  find(said: string): Thing {
    const id = this.names.get(said) ?? said;
    return this.things().find((thing) => thing.id === id) ?? refuse("not_found", { about: said });
  }

  /** The same for one that is to be changed. */
  take(said: string): Thing {
    const thing = this.find(said);
    if (isLocked(thing)) refuse("locked", { about: said });
    this.asked.add(thing.id);
    return thing;
  }

  call(name: string | undefined, id: string, where: string): void {
    if (name === undefined) return;
    if (this.names.has(name) || this.things().some((thing) => thing.id === name)) refuse("not_understood", { about: `${where}.as` });
    this.names.set(name, id);
  }

  /** An id for something new, that nothing in the room has. */
  newId(): string {
    const { furniture, structures, usbStrips } = this.room;
    const taken = new Set<unknown>([...furniture.map((f) => f.id), ...(Array.isArray(structures) ? structures.map((s) => s?.id) : []), ...usbStrips.map((s) => s.stripId)]);
    for (;;) {
      const id = idFrom(this.seed, this.given++);
      if (!taken.has(id)) return id;
    }
  }

  /** There is a place for one more thing in a message about the room. */
  roomForOne(): void {
    if (this.room.furniture.length + (this.room.structures?.length ?? 0) >= THINGS_MAX) refuse("full", { most: THINGS_MAX });
  }

  addStructure(structure: RoomStructure): void {
    this.roomForOne();
    this.apply({ structures: [...(Array.isArray(this.room.structures) ? this.room.structures : []), structure] });
  }

  /** A place asked for, which has to be on the room's floor. */
  onFloor([x, y]: readonly [number, number]): RoomCorner {
    return insideRoom([{ x, y }], this.room) ? { x, y } : refuse("does_not_fit");
  }

  /** The piece as near where it is as it stands whole in the room, as the editor slides one in; one with no such place
   *  is refused. */
  inside<T extends FurniturePlacement | TvAnchorPlacement>(piece: T): T {
    const by = shiftAllInside(boxesOf(piece), resolveRoomFootprint(this.room)) ?? refuse("does_not_fit");
    return by.x === 0 && by.y === 0 ? piece : { ...piece, x: mm(piece.x + by.x), y: mm(piece.y + by.y) };
  }

  /** `piece` in the place of the one with its id, and with it what stands on it, under it and along it. */
  move(piece: FurniturePlacement, turned: number): void {
    const id = furnitureObjectId(piece.id);
    const models = this.models();
    const riders = ridersOf(this.room, new Set([id]), models);
    // The editor leaves a TV where it is when its unit goes.
    const screen = this.room.tvAnchor?.locked ? null : screenStandsOn(this.room, models);
    if (screen?.id === piece.id && !riders.includes(TV_ANCHOR_OBJECT_ID)) riders.push(TV_ANCHOR_OBJECT_ID);
    this.carry(id, { furniture: this.room.furniture.map((f) => (f.id === piece.id ? piece : f)) }, turned, riders);
  }

  moveScreen(tvAnchor: TvAnchorPlacement, turned: number): void {
    this.carry(TV_ANCHOR_OBJECT_ID, { tvAnchor }, turned, ridersOf(this.room, new Set([TV_ANCHOR_OBJECT_ID]), this.models()));
  }

  private carry(objectId: string, put: Partial<RoomMapConfig>, turned: number, riders: readonly string[]): void {
    if (riders.length === 0) return this.apply(put);
    // Put there and not carried there: no inner wall on the way holds one of them back from the others.
    const { footprint: _walls, ...open } = this.room;
    this.apply(takenAlong(open, objectId, put, turned, riders));
    const { furniture, tvAnchor: tv } = this.room;
    const slid = furniture.map((f) => (riders.includes(furnitureObjectId(f.id)) ? this.inside(f) : f));
    const screen = tv && riders.includes(TV_ANCHOR_OBJECT_ID) ? this.inside(tv) : tv;
    if (screen !== tv || slid.some((f, i) => f !== furniture[i])) this.apply({ furniture: slid, tvAnchor: screen });
  }
}
