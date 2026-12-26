// What a stored room is called, as far as the file can be read.
import { ROOM_NAME_MAX, type StoredRoomNumber } from "@/shared/contracts/roomLayouts";
import { cutText, withoutHalves } from "@/shared/lib/wholeText";

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function roomName(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = cutText(withoutHalves(raw).trim(), ROOM_NAME_MAX).trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function roomNumber(raw: unknown): StoredRoomNumber | undefined {
  if (!isRecord(raw) || typeof raw.of !== "string" || !Number.isSafeInteger(raw.n) || (raw.n as number) < 1) return undefined;
  return { of: raw.of, n: raw.n as number };
}
