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
  keyboard: { width: 0.44, depth: 0.14, height: 0.035 },
  keyboardCompact: { width: 0.31, depth: 0.12, height: 0.035 },
  keypad: { width: 0.1, depth: 0.12, height: 0.035 },
  mouse: { width: 0.068, depth: 0.125, height: 0.04 },
  mousePad: { width: 0.8, depth: 0.33, height: 0.004 },
  headset: { width: 0.27, depth: 0.2, height: 0.06 },
  headsetStand: { width: 0.24, depth: 0.13, height: 0.29 },
  speakers: { width: 0.97, depth: 0.14, height: 0.2 },
  microphone: { width: 0.11, depth: 0.11, height: 0.28 },
  gamepad: { width: 0.155, depth: 0.11, height: 0.055 },
  wheel: { width: 0.31, depth: 0.32, height: 0.33 },
  laptop: { width: 0.36, depth: 0.32, height: 0.24 },
  pcTower: { width: 0.22, depth: 0.46, height: 0.47 },
  pcShowcase: { width: 0.29, depth: 0.44, height: 0.46 },
  gamingChair: { width: 0.69, depth: 0.66, height: 1.3 },
  deskDevice: { width: 0.1, depth: 0.1, height: 0.05 },
};

/** Which of its few shapes a light has: by its id, so that it keeps it. */
export function variantOf(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193) >>> 0;
  return hash >>> 8;
}
