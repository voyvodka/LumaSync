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
  type RoomsRead,
  writeFromOutside,
} from "@/features/room-map/state/roomWriter";
import { stripsOf } from "@/features/strips/model/stripSelectors";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { parseCommandError } from "@/shared/contracts/status";

import { carryOut, type CarriedOut } from "./model/carryOut";
import { catalogue } from "./model/catalogue";
import { type Change, readChanges } from "./model/changes";
import { describeRoom, wholeRoom } from "./model/describe";
import { idFrom } from "./model/hands";
import { CHANGES_MAX, MESSAGE_MAX_BYTES } from "./model/limits";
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
  renamed,
  roomIdOf,
  roomIn,
  seen,
  withRoom,
} from "./model/roomList";
import { fields, id, name, needed, yesOrNo } from "./model/shape";
import { type LightFacts, thingsIn } from "./model/things";
import { type CalledLights, type CalledRoom, type CalledRooms, type ChangedRoom, type Refusal, refuse, Refused } from "./model/wire";
import { readLightFacts } from "./state/lightFacts";
import { lightsNow } from "./state/lightsNow";

/** Who asks waits half a minute; what is saved later is saved for nobody. */
const WAIT_MS = 28_000;

/** `begun`: what is written is on its way, and its end is the answer however long it takes. */
interface Turn {
  until: number;
  begun: boolean;
}
type Call = (given: unknown, turn: Turn) => Promise<unknown>;

const words = () => i18next.t.bind(i18next) as TFunction;
const roomsNow = async (): Promise<RoomsRead> => (await readRoomsNow()) ?? refuse("failed");

/** What the writer asks for at its turn, kept with what it came to: it can ask more than once, and a refusal in there
 *  is the call's answer and no fault of the file. */
function decided<T>(turn: Turn) {
  const made: { value?: T; refused?: unknown } = {};
  return {
    ask<R>(run: () => { value: T; write: R }): R | null {
      delete made.value;
      delete made.refused;
      try {
        const { value, write } = run();
        made.value = value;
        turn.begun = true;
        return write;
      } catch (error) {
        made.refused = error;
        return null;
      }
    },
    get(): T {
      if (made.refused !== undefined) throw made.refused;
      return made.value ?? refuse("failed");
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
  const read = await roomsNow();
  const { room = read.rooms.layouts.activeId } = fields(given, "", { room: id });
  const config = roomIn(read.rooms, room);
  return describeRoom({ id: room, name: nameOfRoom(read.rooms, room, words()) }, config, await readLightFacts(read));
}

async function readLights(given: unknown): Promise<CalledLights> {
  // To say how the lights are would be to say they were set.
  if (typeof given === "object" && given !== null && "set" in given) refuse("not_understood", { about: "set" });
  const read = await roomsNow();
  return lightsNow(read, await readLightFacts(read), words());
}

const NEW_ROOM = "new";
const CHANGE = { room: id, seen, once, name, trial: yesOrNo, changes: readChanges };

const answerOf = (roomId: string, title: string, { after, made, along }: Pick<CarriedOut, "after" | "made" | "along">, facts: LightFacts): ChangedRoom => ({
  room: describeRoom({ id: roomId, name: title }, after, facts),
  made,
  along,
});

async function change(given: unknown, turn: Turn): Promise<ChangedRoom> {
  const { room, trial, changes, ...asked } = fields(given, "", CHANGE);
  const [roomId, isTrial, all] = [needed(room, "room"), needed(trial, "trial"), needed(changes, "changes")];
  if (roomId === NEW_ROOM) return newRoom(needed(asked.once, "once"), asked.name, all, isTrial, turn);
  const said = needed(asked.seen, "seen");
  const read = await roomsNow();
  const facts = await readLightFacts(read);
  const title = nameOfRoom(read.rooms, roomId, words());
  const carried = (now: RoomMapConfig): CarriedOut => {
    if (roomVersion(now) !== said) refuse("changed", { about: roomId });
    return carryOut(now, all, facts, said);
  };
  if (isTrial) return answerOf(roomId, title, carried(roomIn(read.rooms, roomId)), facts);

  const done = decided<CarriedOut>(turn);
  const result = await writeFromOutside({
    roomId,
    until: turn.until,
    edit: (now) =>
      done.ask(() => {
        const value = carried(now);
        return { value, write: value.patch };
      }),
  });
  notDone(result, roomId);
  return answerOf(roomId, title, done.get(), facts);
}

/** What a call made in a room that is there already, by the ids it gives. */
function madeBefore(config: RoomMapConfig, seed: string, facts: LightFacts): string[] {
  const own = new Map(thingsIn(wholeRoom(config), facts).flatMap((thing) => (thing.sort === "strip" || !("id" in thing.item) ? [] : [[thing.item.id, thing.id] as const])));
  return Array.from({ length: 2 * CHANGES_MAX }, (_, i) => own.get(idFrom(seed, i))).filter((one) => one !== undefined);
}

async function newRoom(word: string, called: string | undefined, changes: readonly Change[], isTrial: boolean, turn: Turn): Promise<ChangedRoom> {
  const read = await roomsNow();
  const facts = await readLightFacts(read);
  const t = words();
  const roomId = roomIdOf(word);
  const make = (rooms: RoomsNow) => {
    if (isMade(rooms, roomId)) {
      const after = roomIn(rooms, roomId);
      return { value: answerOf(roomId, nameOfRoom(rooms, roomId, t), { after, made: madeBefore(after, word, facts), along: [] }, facts), write: null };
    }
    const carried = carryOut(blankRoom(rooms), changes, facts, word);
    const write = withRoom(rooms, { id: roomId, name: called || undefined, config: carried.after });
    const title = nameOfRoom({ layouts: write.roomLayouts, open: carried.after }, roomId, t);
    // What an empty room had is nothing that a caller could have placed.
    return { value: answerOf(roomId, title, { ...carried, along: [] }, facts), write };
  };
  if (isTrial) return make(read.rooms).value;
  const done = decided<ChangedRoom>(turn);
  notDone(await openFromOutside({ until: turn.until, change: (rooms) => done.ask(() => make(rooms)) }), roomId);
  return done.get();
}

async function writeList(asked: ListChange, turn: Turn): Promise<void> {
  const { until } = turn;
  const { room } = asked;
  const done = decided<true>(turn);
  const isSeen = (config: RoomMapConfig) => {
    const same = "seen" in asked && roomVersion(config) === asked.seen;
    turn.begun ||= same;
    return same;
  };
  switch (asked.do) {
    case "open": {
      const said = await openFromOutside({
        until,
        change: (rooms, strips) => done.ask(() => ({ value: true, write: rooms.layouts.activeId === room ? null : opened(rooms, room, strips, newStripId) })),
      });
      notDone(said, room);
      done.get();
      return;
    }
    case "copy":
    case "rename": {
      const edit = (rooms: RoomsNow) => (asked.do === "rename" ? renamed(rooms, asked) : isMade(rooms, roomIdOf(asked.once)) ? null : copiedInto(rooms, asked));
      notDone(await editListFromOutside({ until, edit: (rooms) => done.ask(() => ({ value: true, write: edit(rooms) })) }), room);
      done.get();
      return;
    }
    case "set_aside": {
      const said = await removeFromOutside({ roomId: room, until, allow: isSeen });
      if (said === "refused") refuse("changed", { about: room });
      if (said === "last" || said === "full") refuseRemoval(said, room);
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
  const read = await roomsNow();
  let rooms = listAfter(read.rooms, asked, stripsOf(read.stored), words());
  if (!asked.trial) {
    await writeList(asked, turn);
    rooms = (await readRoomsNow())?.rooms ?? rooms;
  }
  return { ...describeRooms(rooms, words()), ...(asked.do === "copy" && { made: roomIdOf(asked.once) }) };
}

const CALLS: Readonly<Record<string, Call>> = {
  catalogue: async () => catalogue(),
  rooms: async () => describeRooms((await roomsNow()).rooms, words()),
  room: readRoom,
  lights: readLights,
  change,
  list,
};
/** The calls that are answered. */
export const CALL_NAMES: readonly string[] = Object.keys(CALLS);

const bytesOf = (text: string) => new TextEncoder().encode(text).length;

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
