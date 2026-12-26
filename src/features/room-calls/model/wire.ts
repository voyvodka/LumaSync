// What a program outside the editor asks of the rooms, and what it is answered. Metres and degrees; `x` runs right
// along the front wall, where the followed screen stands, and `y` away from it. A `turn` is where a thing's front looks:
// 0 to the back wall, 90 to the left, 180 to the front wall, 270 to the right. See docs/architecture/room-calls.md.

export type At = [x: number, y: number];
export type Size = [width: number, depth: number, height: number];

/** A part of what a thing takes up: a convex outline on the floor, and the heights it reaches from and to. */
export interface Cover {
  outline: At[];
  from: number;
  to: number;
}

export interface CalledOpening {
  id: string;
  kind: string;
  /** Wall n runs from corner n to the next, left to right for who stands in the room facing it. */
  wall: number;
  from: number;
  to: number;
  bottom: number;
  top: number;
  curtains?: "open" | "closed";
  hinge?: "left" | "right";
  opens?: "in" | "out";
  /** Of its curtains, or of a picture's frames. */
  colour?: string;
  /** The floor a door that opens into the room needs free. */
  clear?: At[];
  locked?: true;
}

export interface CalledPiece {
  id: string;
  kind: string;
  name?: string;
  /** Its middle. */
  at: At;
  /** As it is before it is turned: along its back, away from it, and up. */
  size: Size;
  turn: number;
  colour?: string;
  shape?: string;
  legs?: string;
  legs_colour?: string;
  on?: string;
  under?: string;
  locked?: true;
  covers: Cover[];
}

export interface CalledScreen {
  id: string;
  kind: "tv" | "monitor";
  inches: number;
  aspect: string;
  held_by: string;
  at: At;
  turn: number;
  on?: string;
  locked?: true;
  covers: Cover[];
}

export interface CalledLamp {
  id: string;
  /** Absent for a light of the house, which LumaSync does not drive. */
  light?: string;
  name?: string;
  looks: string;
  at: At;
  height: number;
  turn?: number;
  locked?: true;
}

export interface CalledStrip {
  id: string;
  light: string;
  points: [x: number, y: number, height: number][];
  behind?: string;
  locked?: true;
}

export interface CalledRoom {
  id: string;
  name: string;
  /** Another one, and somebody changed the room. */
  seen: string;
  height: number;
  corners: At[];
  floor: string;
  walls: string;
  openings: CalledOpening[];
  pieces: CalledPiece[];
  screens: CalledScreen[];
  lamps: CalledLamp[];
  strips: CalledStrip[];
}

export interface CalledRooms {
  open: string;
  rooms: { id: string; name: string }[];
  removed: { id: string; name: string }[];
  /** The copy a call made. */
  made?: string;
}

export interface ChangedRoom {
  room: CalledRoom;
  /** The ids of what was put, in order. */
  made: string[];
  /** What went along by itself. */
  along: string[];
  /** What is no thing of its own any more though no change took it out: a desk joined to another, a monitor that became
   *  the screen. Only where there is any. */
  gone?: string[];
}

export interface CalledLight {
  id: string;
  name: string;
  kind: "strip" | "hue" | "hue_lamp";
  on: boolean;
  state: "off" | "ready" | "opening" | "lit" | "away";
  can: ("switch" | "blink" | "place")[];
}

export interface CalledLights {
  mode: { kind: "off" | "ambilight" | "colour" | "effect"; colour?: string; effect?: string; scene?: string };
  brightness: number;
  lights: CalledLight[];
  scenes: { id: string; name: string }[];
  effects: string[];
}

export type RefusalCode =
  | "not_found"
  | "changed"
  | "edited"
  | "locked"
  | "does_not_fit"
  | "full"
  | "last_room"
  | "busy"
  | "too_fast"
  | "not_reached"
  | "needs_permission"
  | "unknown_call"
  | "not_understood"
  | "failed";

/** `about`: an id, or a place in the call as `changes.2.under`. `most`: the most that is possible. `wait_ms`: how long
 *  until it can be asked again. */
export interface Refusal {
  code: RefusalCode;
  about?: string;
  most?: number;
  wait_ms?: number;
}

/** Thrown inside a call, whose answer it is: nothing of the call is done. */
export class Refused extends Error {
  readonly refusal: Refusal;
  constructor(code: RefusalCode, more: Omit<Refusal, "code"> = {}) {
    super(code);
    this.refusal = { code, ...more };
  }
}

export const refuse = (code: RefusalCode, more?: Omit<Refusal, "code">): never => {
  throw new Refused(code, more);
};
