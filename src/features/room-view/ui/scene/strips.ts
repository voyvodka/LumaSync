// A USB strip that runs somewhere other than behind the screen: a tape per straight run, turned to it,
// and what the tape and the run have over each other at the end.
import { BoxGeometry, Group, InstancedMesh, Matrix4, MeshBasicMaterial, type Object3D } from "three";

import { insideRoom, outsideOutline } from "@/features/room-map/model/roomFootprint";
import { isShapedStrip, type StripLeg, legsThrough } from "@/features/room-map/model/stripCorners";
import { drawnStripPath, layTape } from "@/features/room-map/model/stripPath";
import { stripCoil } from "@/features/room-map/model/stripWrap";
import { NEAR_WALL_M, nearestWall, type WallLine } from "@/features/room-map/model/stripWall";
import { resolveRoomFootprint, resolveStripDensity, resolveStripRises, type RoomMapConfig, stripCentre, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { classifyFurniture, type FurnitureModel, onAnyPiece } from "../../model/furnitureModel";
import type { Pickable, PickLeg } from "../../model/picking";
import { roomToScene } from "../../model/roomSpace";
import { SKIRTING_HEIGHT, SKIRTING_PROUD } from "./environment";
import { drawCoil } from "./helixTape";
import { type LedTape, ledTape, partlyLit, TAPE_DEPTH, TAPE_WIDTH } from "./ledTape";
import { sillBoards, type WallFrame, wallFrames } from "./structures";

export const STRIP_GLOW = 0xffc46b;
/** The run the tape does not reach, dashed in the amber the card says it in. */
const BARE_COLOUR = 0xffb020;
const DASH = 0.05;
const DASH_GAP = 0.04;
const BARE_WIDTH = 0.007;
const BARE_MIN_PX = 1.5;
/** Between the middles of two rows of tape folded beside its end, and how long a row is. */
const FOLD_STEP = TAPE_WIDTH * 1.4;
const FOLD_MIN = 0.1;
const FOLD_MAX = 0.5;
/** Rows a folded end aims at before they get longer. */
const FOLD_ROWS = 6;
/** Between the back of a tape and what it runs over. */
const OVER_FRAME = 0.0005;
/** The wall is left standing this far over a strip on it. */
const WALL_OVER_STRIP = 0.1;

export interface DrawnStrip {
  lit: MeshBasicMaterial;
  objects: Object3D[];
  /** Everything drawn by the view's scale, the folded rows among them. */
  tapes: LedTape[];
  pick: Pick<Pickable, "centre" | "half" | "angle" | "legs" | "outline">;
  pivot: { x: number; z: number };
  /** The runs that lie on a wall with no furniture carrying them, `leg` by its place among those picked: gone while that wall is cut
   *  away under their `top`. */
  onWalls: { wall: WallLine; leg: number; top: number; objects: Object3D[] }[];
}

const across = ({ a, b }: StripLeg) => Math.hypot(b.x - a.x, b.y - a.y);
const upright = (leg: StripLeg) => across(leg) < 1e-3;
const wayOf = ({ a, b }: StripLeg) => Math.atan2(b.y - a.y, b.x - a.x);

/** Which way a run faces, as the turn of the plane it lies in: one straight up lies flat on the wall
 *  behind it, else in the plane of the runs beside it. */
function planeOf(leg: StripLeg, i: number, legs: readonly StripLeg[], config: RoomMapConfig): number {
  if (!upright(leg)) return wayOf(leg);
  const wall = nearestWall(config, leg.a.x, leg.a.y);
  if (wall && wall.distance <= NEAR_WALL_M) return wall.alongX ? 0 : Math.PI / 2;
  const beside = [...legs.slice(0, i).reverse(), ...legs.slice(i + 1)].find((other) => !upright(other));
  return beside ? wayOf(beside) : 0;
}

const sameWall = (a: Pick<WallLine, "alongX" | "at" | "lo">, b: Pick<WallLine, "alongX" | "at" | "lo">) => a.alongX === b.alongX && a.at === b.at && a.lo === b.lo;
const acrossOf = (wall: Pick<WallLine, "alongX" | "at">, p: { x: number; y: number }) => (wall.alongX ? p.y : p.x) - wall.at;

/** The wall a run lies along, by its middle: at a room's corner its end is as near to the next wall. */
function wallOf({ a, b }: StripLeg, config: RoomMapConfig): WallLine | null {
  const wall = nearestWall(config, (a.x + b.x) / 2, (a.y + b.y) / 2);
  return wall && [a, b].every((p) => Math.abs(acrossOf(wall, p)) <= NEAR_WALL_M) ? wall : null;
}

const EDGE = TAPE_WIDTH / 2;

/** How far off its wall a run has to lie to run over `frame`, or 0 where it does not cross it. */
function moveOver({ a, b }: StripLeg, wall: WallLine, { wall: on, from, to, low, high, proud }: WallFrame, lying: boolean): number {
  if (!sameWall(wall, on)) return 0;
  const ends = wall.alongX ? [a.x, b.x] : [a.y, b.y];
  if (Math.max(...ends) + EDGE <= from || Math.min(...ends) - EDGE >= to || Math.max(a.z, b.z) + EDGE <= low || Math.min(a.z, b.z) - EDGE >= high) return 0;
  const off = Math.min(...[a, b].map((p) => on.inward * acrossOf(wall, p)));
  return Math.max(0, proud + (lying ? TAPE_WIDTH : TAPE_DEPTH) / 2 + OVER_FRAME - off) * on.inward;
}

const further = (a: number, b: number) => (Math.abs(b) > Math.abs(a) ? b : a);

/** Which side of its wall the room is, for a run on the wall's own line too. */
function inwardOf(wall: WallLine, { a, b }: StripLeg, config: RoomMapConfig): 1 | -1 {
  const [along, by] = [wall.alongX ? (a.x + b.x) / 2 : (a.y + b.y) / 2, wall.at + TAPE_WIDTH];
  return insideRoom([wall.alongX ? { x: along, y: by } : { x: by, y: along }], config) ? 1 : -1;
}

/**
 * How far each run is moved off its wall, to lie on the skirting, on the frame of a door or window it
 * crosses, or on the front edge of a window's sill board: under the board it could not be seen from above.
 * All the runs on one wall go as far as the furthest, or the tape would step at its corners. A run within
 * the board's length goes out to its edge alone, and the runs up the window's sides end on the board.
 */
function offWall(legs: readonly StripLeg[], walls: readonly (WallLine | null)[], lies: (leg: StripLeg) => boolean, config: RoomMapConfig): { x: number; y: number }[] {
  const frames = wallFrames(config);
  // From the sill up a tape lies on the board.
  const boards = sillBoards(config).map((board) => ({ ...board, high: board.high - EDGE }));
  const alone = legs.map(() => 0);
  const moves = legs.map((leg, i) => {
    const wall = walls[i];
    if (!wall) return 0;
    const skirting: WallFrame = { wall: { ...wall, inward: inwardOf(wall, leg, config) }, from: wall.lo, to: wall.hi, low: 0, high: SKIRTING_HEIGHT, proud: SKIRTING_PROUD };
    let move = [...frames, skirting].reduce((most, frame) => further(most, moveOver(leg, wall, frame, lies(leg))), 0);
    if (Math.abs(leg.a.z - leg.b.z) > 1e-3) return move;
    const ends = wall.alongX ? [leg.a.x, leg.b.x] : [leg.a.y, leg.b.y];
    for (const board of boards) {
      const by = moveOver(leg, wall, board, lies(leg));
      if (Math.min(...ends) >= board.from && Math.max(...ends) <= board.to) alone[i] = further(alone[i]!, by);
      else move = further(move, by);
    }
    return move;
  });
  return legs.map((_, i) => {
    const wall = walls[i];
    const by = moves.reduce((most, move, j) => (wall && walls[j] && sameWall(walls[j], wall) ? further(most, move) : most), alone[i]!);
    return wall?.alongX ? { x: 0, y: by } : { x: by, y: 0 };
  });
}

/** Between two points a run is asked for at whether furniture carries it. */
const CARRIED_STEP = 0.05;

/** Whether most of a run lies on furniture, which stands on when the wall behind it is cut away. */
function isCarried({ a, b, length }: StripLeg, onPiece: ReturnType<typeof onAnyPiece>): boolean {
  const steps = Math.max(1, Math.ceil(length / CARRIED_STEP));
  let on = 0;
  for (let i = 0; i < steps; i++) {
    const k = (i + 0.5) / steps;
    if (onPiece({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k })) on += 1;
  }
  return on * 2 > steps;
}

/** The highest a strip goes up a wall, with some wall over it: its light ran on over a wall cut lower. */
export function stripsTop(config: RoomMapConfig, behindScreen: UsbStripPlacement | undefined): number {
  let top = 0;
  for (const strip of config.usbStrips) {
    if (strip === behindScreen || !resolveStripRises(strip)) continue;
    for (const { x, y, z } of drawnStripPath(config, strip)) {
      const wall = nearestWall(config, x, y);
      if (wall && wall.distance <= NEAR_WALL_M) top = Math.max(top, z + WALL_OVER_STRIP);
    }
  }
  return top;
}

/** How high each column with a strip round it has to stand for all of it, by its id. */
export function woundColumns(strips: readonly UsbStripPlacement[], config: RoomMapConfig): Map<string, number> {
  const tops = new Map<string, number>();
  for (const strip of strips) {
    const coil = stripCoil(config, strip);
    if (coil?.pole.column != null) tops.set(coil.pole.column, Math.max(tops.get(coil.pole.column) ?? 0, coil.start + coil.climb + WALL_OVER_STRIP));
  }
  return tops;
}

function dashes(length: number, lying: boolean): LedTape {
  const count = Math.max(1, Math.floor((length + DASH_GAP) / (DASH + DASH_GAP)));
  const dash = Math.min(DASH, length);
  const geometry = lying ? new BoxGeometry(dash, TAPE_DEPTH / 2, BARE_WIDTH) : new BoxGeometry(dash, BARE_WIDTH, TAPE_DEPTH / 2);
  const mesh = new InstancedMesh(geometry, new MeshBasicMaterial({ color: BARE_COLOUR }), count);
  const at = new Matrix4();
  // From the tape's end on, so one short of a dash still shows where it stops.
  for (let i = 0; i < count; i++) mesh.setMatrixAt(i, at.makeTranslation(-length / 2 + dash / 2 + i * (DASH + DASH_GAP), 0, 0));
  mesh.instanceMatrix.needsUpdate = true;
  const group = new Group();
  group.add(mesh);
  return {
    group,
    setPixelsPerMetre(ppm) {
      mesh.scale[lying ? "z" : "y"] = ppm > 0 ? Math.max(1, BARE_MIN_PX / ppm / BARE_WIDTH) : 1;
      return false;
    },
  };
}

export const stripPaint = () => new MeshBasicMaterial({ color: STRIP_GLOW, toneMapped: false });

/** The strip as its tape, or null with less than 5 cm of run to draw. `lit` paints it where it is drawn anew in place of
 *  one, all but the last `spare` of its LEDs. */
export function drawStrip(
  strip: UsbStripPlacement,
  config: RoomMapConfig,
  models: ReadonlyMap<string, FurnitureModel> = classifyFurniture(config),
  lit = stripPaint(),
  lambert = false,
  spare = 0,
): DrawnStrip | null {
  const lighted = strip.ledCount - spare;
  const dims = config.dimensions;
  const coil = stripCoil(config, strip);
  if (coil) {
    const { tape, pole, pick, pivot } = drawCoil(coil, strip.ledCount, lighted, dims, lit, lambert);
    return { lit, objects: [tape.group, ...pole], tapes: [tape], pick, pivot, onWalls: [] };
  }
  const path = drawnStripPath(config, strip);
  const shaped = resolveStripRises(strip) !== null;
  // A leg under a millimetre is a corner dragged onto its neighbour: nothing to draw, and no LEDs
  // lost to it.
  const legs = legsThrough(path).filter((leg) => leg.length >= 1e-3);
  if (legs.reduce((sum, leg) => sum + leg.length, 0) < 0.05) return null;
  // Away from a wall a strip lies taped flat to the floor; on one it stands flat against it.
  const lies = ({ a, b }: StripLeg) => a.z < TAPE_WIDTH && b.z < TAPE_WIDTH;
  const at = (x: number, y: number, height: number, lying: boolean) => roomToScene(x, y, lying ? TAPE_DEPTH / 2 + 0.001 : height, dims);
  const objects: Object3D[] = [];
  const tapes: LedTape[] = [];
  const walls = legs.map((leg) => wallOf(leg, config));
  const onPiece = onAnyPiece(config, models);
  const carried = legs.map((leg, i) => walls[i] !== null && isCarried(leg, onPiece));
  // One on a desk's edge lies where the desk is, whatever its wall has there.
  const off = offWall(legs, walls.map((wall, i) => (carried[i] ? null : wall)), lies, config);
  const drawnOn: Object3D[][] = legs.map(() => []);
  const place = (leg: StripLeg, i: number) => ({
    centre: at((leg.a.x + leg.b.x) / 2 + off[i]!.x, (leg.a.y + leg.b.y) / 2 + off[i]!.y, (leg.a.z + leg.b.z) / 2, lies(leg)),
    angle: planeOf(legs[i]!, i, legs, config),
    tilt: lies(leg) ? 0 : Math.atan2(leg.b.z - leg.a.z, upright(leg) ? 0 : across(leg)),
  });
  // Up its slope first, then round: a run straight up keeps the side it is turned to.
  const turn = (group: Group, { angle, tilt }: { angle: number; tilt: number }) => group.rotation.set(0, -angle, tilt, "YZX");
  const put = (tape: LedTape, leg: StripLeg, i: number) => {
    const placed = place(leg, i);
    tape.group.position.set(placed.centre.x, placed.centre.y, placed.centre.z);
    turn(tape.group, placed);
    objects.push(tape.group);
    drawnOn[i]!.push(tape.group);
    tapes.push(tape);
  };

  // A bent strip is a tape per leg, its LEDs shared out by length so the pitch holds round a corner. A
  // straight level one is spread over its run whatever its density says: its run is fitted to its tape.
  const lay = layTape(legs, strip.ledCount, isShapedStrip(strip) ? resolveStripDensity(strip) : undefined);
  const picked: PickLeg[] = [];
  const onWalls: DrawnStrip["onWalls"] = [];
  let before = 0;
  /** The next `leds` of the strip on `length` metres along local x, `back` against it. */
  const next = (length: number, leds: number, lying: boolean, back = false) => {
    const tape = partlyLit(leds, lighted, before, (from, count, run, paint = lit) => {
      const part = ledTape((length * count) / leds, count, lying, paint, undefined, back && run ? [run[1], run[0]] : run);
      part.group.position.x = (back ? -1 : 1) * length * ((from + count / 2) / leds - 0.5);
      return part;
    });
    before += leds;
    return tape;
  };
  lay.taped.forEach(({ leg, leds }, i) => {
    if (leds >= 1) put(next(leg.length, leds, lies(leg)), leg, i);
  });
  lay.bare.forEach((leg, i) => put(dashes(leg.length, lies(leg)), leg, legs.length - lay.bare.length + i));
  legs.forEach((leg, i) => {
    if ((lay.taped[i]?.leds ?? 1) < 1) return;
    const half: [number, number, number] = lies(leg) ? [leg.length / 2, TAPE_DEPTH / 2, TAPE_WIDTH / 2] : [leg.length / 2, TAPE_WIDTH / 2, TAPE_DEPTH / 2];
    const { centre, angle, tilt } = place(leg, i);
    const wall = walls[i]!;
    if (wall && !carried[i]) onWalls.push({ wall, leg: picked.length, top: Math.max(leg.a.z, leg.b.z), objects: drawnOn[i]! });
    picked.push({ centre, half, angle, ...(tilt !== 0 && { tilt }) });
  });
  if (picked.length === 0) return null;

  // Folded to and fro beside its end, away from the rest of the strip, and lit as far as the strip is.
  if (lay.spare && lay.spare.leds > 0) {
    const last = legs.length - 1;
    const leg = legs[last]!;
    const pitch = lay.spare.metres / lay.spare.leds;
    const row = Math.min(Math.max(lay.spare.metres / FOLD_ROWS, FOLD_MIN), FOLD_MAX, Math.max(leg.length, FOLD_MIN));
    const perRow = Math.max(1, Math.round(row / pitch));
    const rows = Math.ceil(lay.spare.leds / perRow);
    const lying = lies(leg);
    const fold = new Group();
    const end = at(leg.b.x + off[last]!.x, leg.b.y + off[last]!.y, leg.b.z, lying);
    const placed = place(leg, last);
    const { angle, tilt } = placed;
    fold.position.set(end.x, end.y, end.z);
    turn(fold, placed);
    objects.push(fold);
    drawnOn[last]!.push(fold);
    const middle = stripCentre(strip);
    const heights = path.map((p) => p.z);
    const [low, high] = [Math.min(...heights), Math.max(...heights)];
    // The rows' own way in the room: across the floor for a tape that lies, else in its plane.
    const way = lying ? { x: -Math.sin(angle), y: Math.cos(angle), z: 0 } : { x: -Math.cos(angle) * Math.sin(tilt), y: -Math.sin(angle) * Math.sin(tilt), z: Math.cos(tilt) };
    const out = (leg.b.x - middle.x) * way.x + (leg.b.y - middle.y) * way.y + (leg.b.z - (low + high) / 2) * way.z;
    // How far the rows on that side go out of sight: into the ceiling, the floor or the skirting, or for
    // a tape on the floor through the wall it lies along.
    const outline = resolveRoomFootprint(config);
    const back = { x: -Math.cos(angle) * Math.cos(tilt), y: -Math.sin(angle) * Math.cos(tilt), z: -Math.sin(tilt) };
    const floor = (walls[last] ? SKIRTING_HEIGHT : 0) + TAPE_WIDTH / 2;
    const lost = (side: 1 | -1) =>
      Math.max(
        ...[0, Math.min(row, lay.spare!.metres)].flatMap((along) =>
          [1, rows].map((n) => {
            const by = side * n * FOLD_STEP;
            const [x, y, z] = [leg.b.x + back.x * along + way.x * by, leg.b.y + back.y * along + way.y * by, leg.b.z + back.z * along + way.z * by];
            if (lying) return Math.max(0, -x, x - dims.widthMeters, -y, y - dims.depthMeters, outsideOutline(x, y, outline) ? 1 : 0);
            return Math.max(0, floor - z, z - dims.heightMeters);
          }),
        ),
      );
    const [away, toward] = out < -1e-6 ? ([-1, 1] as const) : ([1, -1] as const);
    const side = lost(away) > lost(toward) + 1e-6 ? toward : away;
    for (let r = 0; r < rows; r++) {
      const leds = Math.min(perRow, lay.spare.leds - r * perRow);
      // To and fro: the first row comes back from the strip's end.
      const tape = next(leds * pitch, leds, lying, r % 2 === 0);
      tape.group.position.set((-leds * pitch) / 2, lying ? 0 : side * (r + 1) * FOLD_STEP, lying ? side * (r + 1) * FOLD_STEP : 0);
      fold.add(tape.group);
      tapes.push(tape);
    }
  }

  const middle = stripCentre(strip);
  const pivot = at(middle.x, middle.y, 0, false);
  // A bent strip is carried from the middle of the box round its points, as the plan moves it.
  if (picked.length === 1 && path.length === 2 && !shaped) return { lit, objects, tapes, pick: picked[0]!, pivot, onWalls };
  const span = (values: number[]) => (Math.max(...values) - Math.min(...values)) / 2;
  const heights = path.map((p) => p.z);
  const lying = legs.every(lies);
  const half: [number, number, number] = [span(path.map((p) => p.x)), Math.max(span(heights), lying ? TAPE_DEPTH / 2 : TAPE_WIDTH / 2), span(path.map((p) => p.y))];
  return { lit, objects, tapes, pick: { centre: at(middle.x, middle.y, Math.min(...heights) + span(heights), lying), half, angle: 0, legs: picked }, pivot, onWalls };
}
