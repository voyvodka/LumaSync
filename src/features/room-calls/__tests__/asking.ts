import { roomVersion } from "@/features/room-map/model/roomVersion";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";

import type { CalledRoom, CalledRooms, ChangedRoom, Refusal } from "../model/wire";
import { answerCall } from "../answerCall";
import { file } from "@/test/storedFile";

export type Said<T> = { ok: T; no?: undefined } | { ok?: undefined; no: Refusal };

let asks = 0;
export async function ask<T>(call: string, given: unknown = {}): Promise<Said<T>> {
  const id = ++asks;
  const said = JSON.parse((await answerCall(JSON.stringify({ type: "ask", id, call, by: "Another program", with: given })))!) as { type: string; id: number } & Said<T>;
  if (said.type !== "answer" || said.id !== id) throw new Error("answered something else");
  return said.no ? { no: said.no } : { ok: said.ok as T };
}

/** The answer, or what it was refused with as the test's failure. */
export function okOf<T>(said: Said<T>): T {
  if (said.no) throw new Error(`refused: ${JSON.stringify(said.no)}`);
  return said.ok as T;
}

export const onFile = (roomId = file.state.roomLayouts!.activeId): RoomMapConfig =>
  roomId === file.state.roomLayouts!.activeId ? (file.state.roomMap ?? DEFAULT_ROOM_MAP) : file.state.roomLayouts!.rooms.find((room) => room.id === roomId)!.config!;

export const seenOf = (roomId?: string) => roomVersion(onFile(roomId));

export const readRoom = async (room?: string): Promise<CalledRoom> => okOf(await ask<CalledRoom>("room", room ? { room } : {}));
export const readRooms = async (): Promise<CalledRooms> => okOf(await ask<CalledRooms>("rooms"));

export const change = (room: string, changes: readonly object[], { trial = false, seen = seenOf(room) } = {}): Promise<Said<ChangedRoom>> => ask<ChangedRoom>("change", { room, seen, trial, changes });
