// The changes of one call on one room, all of them or none.
import { withFreedHeights } from "@/features/room-map/model/hueChannelSeeding";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { withReadableScreenAngle } from "@/shared/contracts/roomMap";

import type { Change } from "./changes";
import { describeRoom, wholeRoom } from "./describe";
import { Hands, roomAfter } from "./hands";
import { BEAM, COLUMN, PIECE_KINDS } from "./kinds";
import { OPENING_KINDS } from "./openingSizes";
import type { Pace } from "./pace";
import { putBuild, setBuild } from "./putBuild";
import { putOpening, setOpening } from "./putOpening";
import { putPiece, setPiece } from "./putPiece";
import { setLight, setStrip } from "./setLights";
import { clearRoom, setFinish, setSize, takeOut } from "./setRoom";
import { putFollowed, setScreen } from "./setScreen";
import { bridgeHeightOf, type LightFacts } from "./things";
import { type CalledRoom, refuse, Refused } from "./wire";

function put(h: Hands, change: Extract<Change, { do: "put" }>): void {
  const { kind } = change;
  const piece = PIECE_KINDS.find((one) => one.kind === kind);
  if (piece && kind === "monitor" && !h.room.tvAnchor) return putFollowed(h, change, piece);
  if (piece) return putPiece(h, change, piece);
  if (kind === COLUMN || kind === BEAM) return putBuild(h, change, kind);
  putOpening(h, change, OPENING_KINDS.find((one) => one === kind) ?? refuse("does_not_fit"));
}

function set(h: Hands, change: Extract<Change, { do: "set" }>): void {
  const thing = h.take(change.id);
  if (thing.sort === "piece") return setPiece(h, thing, change);
  if (thing.sort === "opening") return setOpening(h, thing, change);
  if (thing.sort === "build") return setBuild(h, thing, change);
  // The screen and the lights have changes of their own.
  refuse("not_understood", { about: `${change.where}.id` });
}

function perform(h: Hands, change: Change, pace: Pace): void | Promise<void> {
  switch (change.do) {
    case "size":
      return setSize(h, change, pace);
    case "finish":
      return setFinish(h, change);
    case "clear":
      return clearRoom(h);
    case "put":
      return put(h, change);
    case "set":
      return set(h, change);
    case "take_out":
      return takeOut(h, change);
    case "screen":
      return setScreen(h, change);
    case "lamp":
      return setLight(h, change);
    case "strip":
      return setStrip(h, change);
  }
}

const PLACE = ["wall", "from", "to", "bottom", "top", "at", "turn", "height", "covers", "points"];
const placeOf = (thing: object) => JSON.stringify(PLACE.map((key) => (thing as Record<string, unknown>)[key]));
const thingsOf = ({ openings, pieces, screens, lamps, strips }: CalledRoom) => [...openings, ...pieces, ...screens, ...lamps, ...strips];

/** What stands elsewhere than before and was named by no change. */
function wentAlong(before: CalledRoom, after: CalledRoom, asked: ReadonlySet<string>): string[] {
  const was = new Map(thingsOf(before).map((thing) => [thing.id, placeOf(thing)]));
  return thingsOf(after).flatMap((thing) => (was.has(thing.id) && was.get(thing.id) !== placeOf(thing) && !asked.has(thing.id) ? [thing.id] : []));
}

export interface CarriedOut {
  /** What the write puts in the room, and the room once it has. */
  patch: Partial<RoomMapConfig>;
  after: RoomMapConfig;
  /** The room after it, as it is read. */
  said: CalledRoom;
  made: string[];
  along: string[];
  gone: string[];
}

/** `seed` names the new things: the same one, the same ids. Throws `Refused`, with the change's place where the thing
 *  itself is not named, and then nothing is done. Long enough for a full room to be seen, so between two changes the
 *  page gets its turn. */
export async function carryOut(room: { id: string; name: string }, stored: RoomMapConfig, changes: readonly Change[], facts: LightFacts, seed: string, pace: Pace): Promise<CarriedOut> {
  const hands = new Hands(wholeRoom(withReadableScreenAngle(stored)), facts, seed);
  const before = describeRoom(room, stored, facts);
  const lights = hands.room.hueChannels;
  for (const change of changes) {
    await pace.rest();
    try {
      await perform(hands, change, pace);
    } catch (error) {
      if (error instanceof Refused && error.refusal.about === undefined) refuse(error.refusal.code, { ...error.refusal, about: change.where });
      throw error;
    }
  }
  await pace.rest();
  const settled = withFreedHeights(lights, hands.room.hueChannels, (light) => bridgeHeightOf(light, facts));
  if (settled !== hands.room.hueChannels) hands.apply({ hueChannels: settled });
  const keys = new Set([...Object.keys(stored), ...Object.keys(hands.room)]) as Set<keyof RoomMapConfig>;
  const patch = Object.fromEntries([...keys].filter((key) => stored[key] !== hands.room[key]).map((key) => [key, hands.room[key]])) as Partial<RoomMapConfig>;
  // Once more as the one edit it is written as, and the answer is about what comes of that.
  const after = roomAfter(stored, patch);
  const said = describeRoom(room, after, facts);
  const there = new Set(thingsOf(said).map(({ id }) => id));
  const gone = [...new Set([...thingsOf(before).map(({ id }) => id), ...hands.made])].filter((id) => !there.has(id) && !hands.out.has(id));
  return { patch, after, said, made: hands.made, along: wentAlong(before, said, hands.asked), gone };
}
