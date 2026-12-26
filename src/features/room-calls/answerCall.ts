// The rooms for a program outside the editor: one call in as text, one answer out as text. It reads, tries and changes,
// and never throws. Nothing in the app imports it yet; it is loaded apart, when the first call comes.
// See docs/architecture/room-calls.md.
import i18next, { type TFunction } from "i18next";

import type { RoomsNow } from "@/features/room-map/model/roomCopies";
import { roomVersion } from "@/features/room-map/model/roomVersion";
import {
  editListFromOutside,
  newStripId,
  openFromOutside,
  putRoomBack,
  readRoomsNow,
  removeFromOutside,
  undoFromOutside,
  writeFromOutside,
} from "@/features/room-map/state/roomWriter";
import { stripsOf } from "@/features/strips/model/stripSelectors";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { parseCommandError } from "@/shared/contracts/status";

import { carryOut, type CarriedOut } from "./model/carryOut";
import { catalogue } from "./model/catalogue";
import { type Change, readChanges } from "./model/changes";
import { describeRoom } from "./model/describe";
import { MESSAGE_MAX_BYTES } from "./model/limits";
import {
  blankRoom,
  copiedInto,
  describeRooms,
  isMade,
  listAfter,
  type ListChange,
  nameOfRoom,
  once,
  opened,
  readListChange,
  refuseRemoval,
  refuseUndo,
  renamed,
  roomIdOf,
  roomIn,
  seen,
  seenAs,
  withRoom,
} from "./model/roomList";
import { Pace } from "./model/pace";
import { fields, id, name, needed, yesOrNo } from "./model/shape";
import { type CalledLights, type CalledRoom, type CalledRooms, type ChangedRoom, type Refusal, refuse, Refused } from "./model/wire";
import { lightsNow } from "./state/lightsNow";
import { numbersTaken, roomsNow } from "./state/roomsNow";

/** Who asks waits half a minute; what is saved later is saved for nobody. */
const WAIT_MS = 28_000;

/** `begun`: what is written is on its way, and its end is the answer however long it takes. */
interface Turn {
  until: number;
  begun: boolean;
}
type Call = (given: unknown, turn: Turn) => Promise<unknown>;

const bytesOf = (text: string) => new TextEncoder().encode(text).length;
/** What stands round the room in an answer. */
const ENVELOPE_BYTES = 256;

const words = () => i18next.t.bind(i18next) as TFunction;

/** What the writer asks for at its turn, kept with what it came to: it can ask more than once, and a refusal in there
 *  is the call's answer and no fault of the file. */
function decided(turn: Turn) {
  const made: { refused?: unknown } = {};
  return {
    ask<R>(run: () => R): R | null {
      delete made.refused;
      try {
        const write = run();
        // Asked after the work and not before it alone: later than this nobody hears of what is written.
        if (Date.now() > turn.until) refuse("busy");
        turn.begun = true;
        return write;
      } catch (error) {
        made.refused = error;
        return null;
      }
    },
    /** Throws what it was refused with. */
    settle(): void {
      if (made.refused !== undefined) throw made.refused;
    },
  };
}

/** What the writer said where it is not done. */
function notDone(said: string, roomId: string): void {
  if (said === "late") refuse("busy");
  if (said === "failed") refuse("failed");
  if (said === "gone") refuse("not_found", { about: roomId });
}

async function readRoom(given: unknown): Promise<CalledRoom> {
  const { room } = fields(given, "", { room: id });
  const { rooms, facts } = await roomsNow();
  const roomId = room ?? rooms.layouts.activeId;
  const config = roomIn(rooms, roomId);
  return describeRoom({ id: roomId, name: nameOfRoom(rooms, roomId, words()) }, config, facts);
}

async function readLights(given: unknown): Promise<CalledLights> {
  // To say how the lights are would be to say they were set.
  if (typeof given === "object" && given !== null && "set" in given) refuse("not_understood", { about: "set" });
  const now = await roomsNow();
  return lightsNow(now, now.facts, words());
}

const NEW_ROOM = "new";
const CHANGE = { room: id, seen, once, name, trial: yesOrNo, changes: readChanges };

/** The room was another at the write's turn than the one the work was done on, though nobody edited it: numbers of the
 *  bridge, or a port. */
class Again extends Error {}
const TRIES = 3;

/** `attempt` until the room stays as it was found for as long as the work on it takes. */
async function untilStill<T>(attempt: () => Promise<T>): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof Again)) throw error;
      if (i === TRIES) return refuse("busy");
    }
  }
}

/** The answer, while it fits a message: known before anything is written, or a change would be made and never told. */
function fitting(roomId: string, { said, made, along, gone }: Omit<CarriedOut, "patch" | "after">): ChangedRoom {
  const answer: ChangedRoom = { room: said, made, along, ...(gone.length > 0 && { gone }) };
  return bytesOf(JSON.stringify(answer)) > MESSAGE_MAX_BYTES - ENVELOPE_BYTES ? refuse("full", { about: roomId }) : answer;
}

async function change(given: unknown, turn: Turn): Promise<ChangedRoom> {
  const { room, trial, changes, ...asked } = fields(given, "", CHANGE);
  const [roomId, isTrial, all] = [needed(room, "room"), needed(trial, "trial"), needed(changes, "changes")];
  if (roomId === NEW_ROOM) {
    const word = needed(asked.once, "once");
    return untilStill(() => newRoom(word, asked.name, all, isTrial, turn));
  }
  const said = needed(asked.seen, "seen");
  return untilStill(async () => {
    const now = await roomsNow(!isTrial);
    const config = roomIn(now.rooms, roomId);
    const isOther = roomVersion(config) !== said;
    if (isTrial) seenAs(config, said, roomId);
    // Another by what a person has in their hand is not another yet: the write waits until they let go, and then sees.
    const work = isOther ? null : await carryOut({ id: roomId, name: nameOfRoom(now.rooms, roomId, words()) }, config, all, now.facts, said, new Pace(turn.until));
    const answer = work && fitting(roomId, work);
    if (isTrial && answer) return answer;

    if (work) await numbersTaken(now);
    const base = JSON.stringify(config);
    const done = decided(turn);
    const edit = (found: RoomMapConfig) =>
      done.ask(() => {
        seenAs(found, said, roomId);
        if (!work || JSON.stringify(found) !== base) throw new Again();
        return work.patch;
      });
    const result = await writeFromOutside({ roomId, until: turn.until, edit });
    notDone(result, roomId);
    done.settle();
    return answer ?? refuse("failed");
  });
}

async function newRoom(word: string, called: string | undefined, changes: readonly Change[], isTrial: boolean, turn: Turn): Promise<ChangedRoom> {
  const now = await roomsNow(!isTrial);
  const { rooms, facts } = now;
  const t = words();
  const roomId = roomIdOf(word);
  const blank = blankRoom(rooms);
  const roomFor = (all: RoomsNow, config: RoomMapConfig) => withRoom(all, { id: roomId, name: called || undefined, config });
  const work = (called: { id: string; name: string }) => carryOut(called, blank, changes, facts, word, new Pace(turn.until));
  if (isMade(rooms, roomId)) {
    const said = describeRoom({ id: roomId, name: nameOfRoom(rooms, roomId, t) }, roomIn(rooms, roomId), facts);
    // Done once more for the ids alone, which come out the same; those of them that are still there are told.
    const first = await work(said).catch((error: unknown) => (error instanceof Refused ? { made: [] } : Promise.reject(error)));
    const there = new Set([...said.openings, ...said.pieces, ...said.screens, ...said.lamps].map((thing) => thing.id));
    return fitting(roomId, { said, made: first.made.filter((one) => there.has(one)), along: [], gone: [] });
  }
  const name = nameOfRoom({ layouts: roomFor(rooms, blank).roomLayouts, open: blank }, roomId, t);
  const { after, ...carried } = await work({ id: roomId, name });
  // What an empty room had is nothing that a caller could have placed.
  const answer = fitting(roomId, { ...carried, along: [] });
  if (isTrial) return answer;

  await numbersTaken(now);
  const base = JSON.stringify(blank);
  const done = decided(turn);
  const make = (found: RoomsNow) =>
    done.ask(() => {
      if (isMade(found, roomId) || JSON.stringify(blankRoom(found)) !== base) throw new Again();
      return roomFor(found, after);
    });
  notDone(await openFromOutside({ until: turn.until, change: make }), roomId);
  done.settle();
  return answer;
}

async function writeList(asked: ListChange, turn: Turn): Promise<void> {
  const { until } = turn;
  const { room } = asked;
  const done = decided(turn);
  const isSeen = (config: RoomMapConfig) => {
    const same = "seen" in asked && roomVersion(config) === asked.seen;
    turn.begun ||= same;
    return same;
  };
  switch (asked.do) {
    case "open": {
      const said = await openFromOutside({
        until,
        change: (rooms, strips) => done.ask(() => (rooms.layouts.activeId === room ? null : opened(rooms, room, strips, newStripId))),
      });
      notDone(said, room);
      done.settle();
      return;
    }
    case "copy":
    case "rename": {
      const edit = (rooms: RoomsNow) => (asked.do === "rename" ? renamed(rooms, asked) : isMade(rooms, roomIdOf(asked.once)) ? null : copiedInto(rooms, asked));
      notDone(await editListFromOutside({ until, edit: (rooms) => done.ask(() => edit(rooms)) }), room);
      done.settle();
      return;
    }
    case "set_aside": {
      const said = await removeFromOutside({ roomId: room, until, allow: isSeen });
      if (said === "refused") refuse("changed", { about: room });
      if (said === "last" || said === "full") refuseRemoval(said, room);
      return notDone(said, room);
    }
    case "undo": {
      const said = await undoFromOutside({ roomId: room, until });
      if (said === "none" || said === "edited") refuseUndo(said, room);
      return notDone(said, room);
    }
    case "put_back": {
      const said = await putRoomBack({ roomId: room, until, unlessEdited: true, allow: isSeen });
      if (said === "none") refuse("not_found", { about: room });
      if (said === "refused" || said === "edited") refuse("changed", { about: room });
      return notDone(said, room);
    }
  }
}

async function list(given: unknown, turn: Turn): Promise<CalledRooms> {
  const asked = readListChange(given);
  const now = await roomsNow(!asked.trial);
  let rooms = listAfter(now.rooms, asked, stripsOf(now.stored), words());
  if (!asked.trial) {
    // A room is told by what it was read as, and it was read with the lamps under their numbers of now.
    if ("seen" in asked || asked.do === "undo") await numbersTaken(now);
    await writeList(asked, turn);
    rooms = (await readRoomsNow())?.rooms ?? rooms;
  }
  return { ...describeRooms(rooms, words()), ...(asked.do === "copy" && { made: roomIdOf(asked.once) }) };
}

const CALLS: Readonly<Record<string, Call>> = {
  catalogue: async () => catalogue(),
  rooms: async () => describeRooms(((await readRoomsNow()) ?? refuse("failed")).rooms, words()),
  room: readRoom,
  lights: readLights,
  change,
  list,
};
/** The calls that are answered. */
export const CALL_NAMES: readonly string[] = Object.keys(CALLS);

function refusalFor(error: unknown): Refusal {
  if (error instanceof Refused) return error.refusal;
  console.error(`[LumaSync] A call for the rooms failed: ${parseCommandError(error).message}`);
  return { code: "failed" };
}

/** The call's answer or, once the time is up and nothing of it is being written, a refusal: with a person's hand in the
 *  room a write waits for as long as they hold something. */
async function inTime(call: Call, given: unknown): Promise<unknown> {
  const turn: Turn = { until: Date.now() + WAIT_MS, begun: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => !turn.begun && reject(new Refused("busy")), WAIT_MS);
  });
  try {
    return await Promise.race([call(given, turn), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Answers one call. Null for what is none: too large, no JSON, or nothing with a number to answer to. */
export async function answerCall(message: string): Promise<string | null> {
  let ask: { type?: unknown; id?: unknown; call?: unknown; with?: unknown };
  try {
    if (message.length > MESSAGE_MAX_BYTES || bytesOf(message) > MESSAGE_MAX_BYTES) return null;
    ask = JSON.parse(message) as typeof ask;
  } catch {
    return null;
  }
  if (typeof ask !== "object" || ask === null || ask.type !== "ask" || !Number.isSafeInteger(ask.id)) return null;
  const answer = (said: { ok: unknown } | { no: Refusal }) => JSON.stringify({ type: "answer", id: ask.id, ...said });
  try {
    if (typeof ask.call !== "string") refuse("not_understood", { about: "call" });
    const call = Object.prototype.hasOwnProperty.call(CALLS, ask.call as string) ? CALLS[ask.call as string] : undefined;
    if (!call) return answer({ no: { code: "unknown_call" } });
    const said = answer({ ok: await inTime(call, ask.with ?? {}) });
    return bytesOf(said) > MESSAGE_MAX_BYTES ? answer({ no: { code: "failed" } }) : said;
  } catch (error) {
    return answer({ no: refusalFor(error) });
  }
}
