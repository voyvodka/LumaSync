// The small things with a light of their own that are no lamps: what stands on a desk, a computer's case and a chair.
// Drawn in a chunk of their own (`ui/scene/devices.ts`).
import type { HueFixture } from "@/shared/contracts/roomMap";

export const DEVICE_LOOKS = [
  "keyboard",
  "keyboardCompact",
  "keypad",
  "mouse",
  "mousePad",
  "headset",
  "headsetStand",
  "speakers",
  "microphone",
  "gamepad",
  "wheel",
  "laptop",
  "pcTower",
  "pcShowcase",
  "gamingChair",
  "deskDevice",
] as const satisfies readonly HueFixture[];

export type DeviceLook = (typeof DEVICE_LOOKS)[number];

const NAMES: ReadonlySet<string> = new Set(DEVICE_LOOKS);

export const isDevice = (look: string): look is DeviceLook => NAMES.has(look);

/** What each covers on the plan as it faces the wall behind it, and how high it is, in metres. */
export const DEVICE_SIZE: Readonly<Record<DeviceLook, { width: number; depth: number; height: number }>> = {
  keyboard: { width: 0.445, depth: 0.15, height: 0.042 },
  keyboardCompact: { width: 0.325, depth: 0.115, height: 0.04 },
  keypad: { width: 0.09, depth: 0.11, height: 0.04 },
  mouse: { width: 0.068, depth: 0.125, height: 0.041 },
  mousePad: { width: 0.8, depth: 0.33, height: 0.004 },
  headset: { width: 0.215, depth: 0.29, height: 0.12 },
  headsetStand: { width: 0.215, depth: 0.17, height: 0.28 },
  speakers: { width: 0.975, depth: 0.155, height: 0.2 },
  microphone: { width: 0.118, depth: 0.118, height: 0.26 },
  gamepad: { width: 0.16, depth: 0.117, height: 0.051 },
  wheel: { width: 0.31, depth: 0.31, height: 0.325 },
  laptop: { width: 0.315, depth: 0.295, height: 0.22 },
  pcTower: { width: 0.22, depth: 0.43, height: 0.467 },
  pcShowcase: { width: 0.285, depth: 0.435, height: 0.463 },
  gamingChair: { width: 0.735, depth: 0.68, height: 1.32 },
  deskDevice: { width: 0.096, depth: 0.096, height: 0.04 },
};

/** Which of its few shapes a light has: by its id, so that it keeps it. */
export function variantOf(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193) >>> 0;
  return hash >>> 8;
}
