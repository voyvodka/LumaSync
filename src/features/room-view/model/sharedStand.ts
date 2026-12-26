// A stand of one pole whose two arms hold two monitors of a desk. Nothing is stored of who shares with whom: two that
// stand on it over one desk are held together, the nearest first, and the pole is between them.
import { furnitureObjectId } from "@/features/room-map/model/objectId";
import { type FurniturePlacement, type RoomMapConfig, resolveScreenStyle, SCREEN_KINDS, SCREEN_STYLES, screenTurn } from "@/shared/contracts/roomMap";

import { deskPartUnder, type FurnitureModel } from "./furnitureModel";
import type { ScreenHold } from "./screenHold";

/** The followed screen's key here: it is no piece and has no id. */
export const FOLLOWED = "followed";

export interface StandPole {
  /** From the monitor's middle on the plan, with the monitor facing the plan's foot. */
  dx: number;
  dy: number;
  /** The desk edge's angle as the monitor lies, in degrees. */
  turn: number;
  foot: boolean;
  /** How high it is over the desk. */
  top: number;
  /** It is drawn with the first of the two, and the other brings its arm alone. */
  draws: boolean;
  /** Which of the two arms, from the top. */
  arm: 0 | 1;
  /** The one on the other arm, by its key; null for one alone. */
  other: string | null;
}

interface Held {
  key: string;
  deskId: string;
  /** The desk, or the run or wing of a corner one that it stands on. */
  desk: FurniturePlacement;
  x: number;
  y: number;
  turn: number;
  over: number;
  foot: boolean;
}

/** The clamp's middle in from the desk's edge, and a foot's behind the monitors. */
const POLE_IN = 0.03;
const FOOT_BACK = 0.17;
/** Two further apart than two arms reach have a stand each. */
const REACH = 1.6;
const radians = (degrees: number) => (degrees * Math.PI) / 180;
const turnBy = (x: number, y: number, degrees: number) => {
  const [c, s] = [Math.cos(radians(degrees)), Math.sin(radians(degrees))];
  return { x: x * c - y * s, y: x * s + y * c };
};
export const sharesStand = (style: unknown): boolean => style === SCREEN_STYLES.TWO_ARMS || style === SCREEN_STYLES.TWO_ARMS_FOOT;

/** Every monitor on a desk, whatever holds it. */
function onDesks(config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>, hold: ScreenHold | null): (Held & { shares: boolean })[] {
  const held: (Held & { shares: boolean })[] = [];
  if (hold?.desk && hold.part) held.push({ key: FOLLOWED, shares: sharesStand(hold.style), deskId: hold.desk.id, desk: hold.part, x: hold.x, y: hold.y, turn: screenTurn(config.tvAnchor!), over: hold.mount - hold.support, foot: hold.style === SCREEN_STYLES.TWO_ARMS_FOOT });
  for (const item of config.furniture) {
    const model = models.get(item.id);
    if (model?.kind !== "monitor" || !model.part) continue;
    const [x, y] = [item.x + item.width / 2, item.y + item.height / 2];
    const on = config.furniture.find((f) => furnitureObjectId(f.id) === model.on);
    const desk = on && deskPartUnder(on, x, y);
    if (on && desk) held.push({ key: item.id, shares: sharesStand(resolveScreenStyle(item.screenStyle, SCREEN_KINDS.MONITOR)), deskId: on.id, desk, x, y, turn: (item.rotation ?? 0) - 180, over: model.mount, foot: model.style === SCREEN_STYLES.TWO_ARMS_FOOT });
  }
  return held;
}

const apart = (a: Held, b: Held) => (a.deskId === b.deskId ? Math.hypot(a.x - b.x, a.y - b.y) : Number.POSITIVE_INFINITY);

/** The monitors that could take the other arm of `key`'s stand, by their keys. */
export function withinArms(config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>, hold: ScreenHold | null, key: string): string[] {
  const all = onDesks(config, models, hold);
  const own = all.find((one) => one.key === key);
  return own ? all.filter((one) => one !== own && apart(own, one) <= REACH).map((one) => one.key) : [];
}

export function sharedStands(config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>, hold: ScreenHold | null): ReadonlyMap<string, StandPole> {
  const held = onDesks(config, models, hold).filter(({ shares }) => shares);
  const pairs = held
    .flatMap((a, i) => held.slice(i + 1).map((b) => ({ a, b, far: apart(a, b) })))
    .filter(({ far }) => far <= REACH)
    .sort((p, q) => p.far - q.far);
  const stands = new Map<string, StandPole>();
  const taken = new Set<Held>();
  const stand = (group: readonly Held[]) => {
    const { desk, foot } = group[0]!;
    const mid = { x: group.reduce((sum, { x }) => sum + x, 0) / group.length, y: group.reduce((sum, { y }) => sum + y, 0) / group.length };
    const angle = desk.rotation ?? 0;
    const [cx, cy] = [desk.x + desk.width / 2, desk.y + desk.height / 2];
    const at = turnBy(mid.x - cx, mid.y - cy, -angle);
    // Behind them is where they face away from, in the desk's own frame.
    const facing = group.reduce((sum, { turn }) => sum + Math.cos(radians(turn - angle)), 0);
    const back = facing >= 0 ? -1 : 1;
    const edge = back * (desk.height / 2 - POLE_IN);
    const local = { x: Math.min(Math.max(at.x, -desk.width / 2 + 0.06), desk.width / 2 - 0.06), y: foot ? back * Math.min(back * at.y + FOOT_BACK, desk.height / 2 - 0.1) : edge };
    const out = turnBy(local.x, local.y, angle);
    const pole = { x: cx + out.x, y: cy + out.y };
    const top = Math.max(...group.map(({ over }) => over)) + 0.07;
    const byHeight = [...group].sort((a, b) => b.over - a.over);
    for (const one of group) {
      const d = turnBy(pole.x - one.x, pole.y - one.y, -one.turn);
      stands.set(one.key, { dx: d.x, dy: d.y, turn: angle - one.turn + (back < 0 ? 0 : 180), foot, top, draws: one === group[0], arm: byHeight.indexOf(one) as 0 | 1, other: group.find((each) => each !== one)?.key ?? null });
    }
  };
  for (const { a, b } of pairs) {
    if (taken.has(a) || taken.has(b)) continue;
    taken.add(a).add(b);
    stand([a, b]);
  }
  for (const one of held) if (!taken.has(one)) stand([one]);
  return stands;
}
