import type { RoomMapConfig } from "@/shared/contracts/roomMap";

// What the bridge, a device or LED Setup says, by the list it stands in.
const NOT_THE_USERS: Partial<Record<keyof RoomMapConfig, readonly string[]>> = {
  hueChannels: ["channelIndex", "channelId", "lightKey", "entertainmentAreaId"],
  zones: ["channelIndices", "entertainmentAreaId"],
  usbStrips: ["lightId", "portName", "ledCount"],
};
const LEFT_OUT: ReadonlySet<string> = new Set<keyof RoomMapConfig>(["laidOut", "hueLightsAside"]);

/** One text for one room, however its keys are ordered and whatever a number lost on its way through Rust. */
function asText(value: unknown, leftOut: readonly string[] = []): string {
  if (typeof value === "number") return String(Number(value.toFixed(6)) + 0);
  if (Array.isArray(value)) return `[${value.map((one) => asText(one, leftOut)).join()}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value) ?? "";
  const fields = value as Record<string, unknown>;
  const kept = Object.keys(fields).filter((key) => fields[key] != null && !leftOut.includes(key) && !(key === "rotation" && fields[key] === 0));
  return `{${kept.sort().map((key) => `${key}:${asText(fields[key], leftOut)}`).join()}}`;
}

/** 53 bits (cyrb53): two rooms with one by accident are not to be expected in any file. */
export function shortHash(text: string): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/**
 * A short name for what a person can change in a room: another one, and somebody changed it. New numbers from
 * the bridge, another port or LED count leave it as it is; a light that gets its key makes it another one, and
 * `mapStoredRooms` moves what was noted down along. A light or strip that is new in the room does not,
 * since where it stands may be anybody's word: whoever compares errs on the side of "changed".
 */
export function roomVersion(room: RoomMapConfig): string {
  const parts = (Object.keys(room) as (keyof RoomMapConfig)[])
    .filter((key) => !LEFT_OUT.has(key) && room[key] != null && (room[key] as { length?: number }).length !== 0)
    .sort()
    .map((key) => {
      const value: unknown = room[key];
      const leftOut = NOT_THE_USERS[key];
      if (!Array.isArray(value)) return `${key}:${asText(value)}`;
      if (key !== "hueChannels") return `${key}:${value.map((one) => asText(one, leftOut)).join()}`;
      // The bridge's order is no more the user's than its numbers are, but which lamp stands where is.
      const lights = (value as RoomMapConfig["hueChannels"]).map((light) => `${light.lightKey ?? light.channelId}=${asText(light, leftOut)}`);
      return `${key}:${lights.sort().join()}`;
    });
  return shortHash(parts.join("\n"));
}
