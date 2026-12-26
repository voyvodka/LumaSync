// What a stored room is called, as far as the file can be read.
import { ROOM_NAME_MAX, type StoredRoomNumber } from "@/shared/contracts/roomLayouts";

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function roomName(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().slice(0, ROOM_NAME_MAX);
  return trimmed.length > 0 ? trimmed : undefined;
}

export function roomNumber(raw: unknown): StoredRoomNumber | undefined {
  if (!isRecord(raw) || typeof raw.of !== "string" || !Number.isSafeInteger(raw.n) || (raw.n as number) < 1) return undefined;
  return { of: raw.of, n: raw.n as number };
}
