// The devices with lights in them: what lies on a desk, a computer's case and a chair. In a chunk of their own beside the
// looks', which a room with one of them fetches: nothing is imported here but types, the shapes come in the kit. Sizes in
// metres, of common models; the shapes are our own.
import type { DeviceLook } from "../../model/deviceLooks";
import type { AccentKit } from "./accentKit";
import type { Look } from "./looks";
import type { Part } from "./parts";
import { pcShowcase, pcTower } from "./deviceCases";
import { deviceShapes } from "./deviceShapes";
import { deskDevice, gamepad, gamingChair, mousePad, wheel } from "./devicePlay";
import { headsetLying, headsetStand, microphone, speakers } from "./deviceSound";
import { keyboard, keyboardCompact, keypad, laptop, mouse } from "./deviceTyping";

export interface DevicePlace {
  /** The top it stands on. */
  surface: number;
  /** Which of its few shapes it has: any whole number. */
  variant: number;
  /** How far each of a pair of speakers stands from their middle. */
  apart?: number;
}

const WHITE = 0xffffff;

export interface DeviceTools {
  k: AccentKit;
  shapes: ReturnType<typeof deviceShapes>;
  top: number;
  pick<T>(...of: readonly T[]): T;
  /** A part that shines, `strength` of what its light is. */
  lit(part: Part, strength?: number): Part;
  /** What a light leaves on the top beside it: a soft patch, gone at its edge. */
  patch(x: number, z: number, w: number, d: number, strength: number): Part;
  cast(part: Part, from?: number, to?: number): { part: Part; from: number; to: number };
  made(body: Part[], zones: Part[][], more?: Partial<Look>): Look;
}

// Every edit rebuilds the room, and these shapes take longer to work out than all the rest of it: a copy does not.
const KEPT = 24;
const kept = new Map<string, Look>();

/** Drawn about x 0 as it stands before its owner, who sits at +z and looks to -z. */
export function device(k: AccentKit, kind: DeviceLook, place: DevicePlace): Look {
  const { surface, variant, apart } = place;
  const key = `${kind}|${surface.toFixed(4)}|${variant % 6}|${kind === "speakers" ? apart?.toFixed(3) : ""}`;
  const drawn = kept.get(key) ?? draw(k, kind, place);
  // The one asked for last goes to the end, so that the first is the longest unused.
  kept.delete(key);
  kept.set(key, drawn);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
  const copy = (part: Part): Part => ({ ...part, geometry: part.geometry.clone() });
  return { ...drawn, body: drawn.body.map(copy), zones: drawn.zones.map((parts) => parts.map(copy)), cast: drawn.cast?.map((one) => ({ ...one, part: copy(one.part) })) };
}

function draw(k: AccentKit, kind: DeviceLook, { surface: top, variant, apart = 0.42 }: DevicePlace): Look {
  const { surface, shaded } = k;
  const shapes = deviceShapes(k);
  const lit = (part: Part, strength = 1): Part => ({ ...(strength === 1 ? part : shaded(part, () => strength)), finish: "matte", castShadow: false });
  const pick = <T,>(...of: readonly T[]): T => of[variant % of.length]!;

  /** What a light leaves on the top beside it: a soft patch, gone at its edge. */
  const patch = (x: number, z: number, w: number, d: number, strength: number): Part => {
    const [columns, rows] = [12, 10];
    const [position, normal, index]: [number[], number[], number[]] = [[], [], []];
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= columns; i++) {
        // Over the pad that a keyboard or a mouse may lie on.
        position.push(x + (i / columns - 0.5) * w, top + 0.0062, z + (j / rows - 0.5) * d);
        normal.push(0, 1, 0);
        if (i === columns || j === rows) continue;
        const a = j * (columns + 1) + i;
        index.push(a, a + columns + 1, a + 1, a + 1, a + columns + 1, a + columns + 2);
      }
    }
    const fall = (at: number, middle: number, side: number) => Math.max(1 - ((at - middle) / (side / 2)) ** 2, 0) ** 1.6;
    return shaded(surface(position, normal, index, WHITE), (px, _y, pz) => strength * fall(px, x, w) * fall(pz, z, d));
  };
  const cast = (part: Part, from = 0, to = 1) => ({ part, from, to });
  const made = (body: Part[], zones: Part[][], more: Partial<Look> = {}): Look => ({ body, zones, gain: 0.85, at: [0, top + 0.05, 0], strength: 0, spill: [], ...more });

  /** Forward by `z`, so that its middle is the middle of all it covers. */
  const forward = (z: number, drawn: Look): Look => {
    for (const { geometry } of [...drawn.body, ...drawn.zones.flat(), ...(drawn.cast ?? []).map(({ part }) => part)]) geometry.translate(0, 0, z);
    return drawn;
  };

  const tools: DeviceTools = { k, shapes, top, pick, lit, patch, cast, made };
  switch (kind) {
    case "keyboard":
      return keyboard(tools);
    case "keyboardCompact":
      return keyboardCompact(tools);
    case "keypad":
      return keypad(tools);
    case "mouse":
      return mouse(tools);
    case "laptop":
      return forward(0.035, laptop(tools));
    case "headset":
      return forward(-0.036, headsetLying(tools));
    case "headsetStand":
      return headsetStand(tools);
    case "pcTower":
      return pcTower(tools);
    case "pcShowcase":
      return pcShowcase(tools);
    case "mousePad":
      return mousePad(tools);
    case "speakers":
      return speakers(tools, apart);
    case "microphone":
      return microphone(tools);
    case "gamepad":
      return gamepad(tools);
    case "wheel":
      return wheel(tools);
    case "gamingChair":
      return gamingChair(tools);
    case "deskDevice":
      return deskDevice(tools);
  }
}
