// Which monitor the lights follow. That is `tvAnchor`, always: following another one puts its body in the anchor and
// the one that was there in the piece, so both stay where they stand and only the role goes over.
import { classifyFurniture, type FurnitureModel, type MonitorModel, screenKindOf } from "@/features/room-view/model/furnitureModel";
import { type ScreenHold, screenHold } from "@/features/room-view/model/screenHold";
import {
  type FurniturePlacement,
  FURNITURE_VARIANTS,
  resolveFurnitureVariant,
  resolveStripMountHeight,
  type RoomMapConfig,
  SCREEN_KINDS,
  translateStrip,
  type TvAnchorPlacement,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import { backlightOf, heldInPlace, liesBehind, tvEdited } from "./backlight";
import { MONITOR_SIZE } from "./furnitureKinds";
import { SCREEN_FOOTPRINT } from "./libraryDrop";
import { keepStripInside, roomBoxOf } from "./pieceGeometry";

/** The tallest a piece is stored, from what it stands on: a monitor hung higher over a bare floor comes down to it. */
const MOST_TOP = 3;
/** How far over and under its panel a strip with a height of its own is still the one behind a monitor. */
const BEHIND_REACH = 0.15;

const mm = (v: number) => Math.round(v * 1000) / 1000;
const middleOf = (f: { x: number; y: number; width: number; height: number }) => ({ x: f.x + f.width / 2, y: f.y + f.height / 2 });

/** While a TV is followed no monitor takes its place: a TV has no piece to become. In a room with no screen one does. */
export const canFollow = (config: RoomMapConfig): boolean => !config.tvAnchor || screenKindOf(config) === SCREEN_KINDS.MONITOR;

interface Standing {
  item: FurniturePlacement;
  model: MonitorModel;
}

function standingAs(models: ReadonlyMap<string, FurnitureModel>, item: FurniturePlacement | undefined): Standing | null {
  const model = item && models.get(item.id);
  return item && model?.kind === "monitor" ? { item, model } : null;
}

/** That monitor as the screen the lights follow, in `role`, what the anchor keeps: its strip, and what a later build
 *  wrote there. Middle to middle, since the two are not as deep and Rust reads the anchor's own edge. The height stays
 *  unsaid only where both it and the screen before it stand on a desk: unsaid, it is 40% of the room off one. */
function asScreen(config: RoomMapConfig, role: Partial<TvAnchorPlacement>, { item, model }: Standing, wasOnDesk: boolean): TvAnchorPlacement {
  const { x, y } = middleOf(item);
  const { depth } = SCREEN_FOOTPRINT.monitor;
  const unsaid = item.topMeters === undefined && model.part !== null && wasOnDesk;
  const anchor: TvAnchorPlacement = {
    ...role,
    x: mm(x - item.width / 2),
    y: mm(y - depth / 2),
    width: item.width,
    height: depth,
    screenKind: SCREEN_KINDS.MONITOR,
    // As stored: a shape or a stand of a later build goes along.
    screenAspect: item.screenAspect,
    screenStyle: item.screenStyle,
    label: item.label,
    locked: item.locked,
    // Past the ceiling the worker takes no geometry at all, and every light falls back to the bridge's place for it.
    mountHeightMeters: unsaid ? undefined : mm(Math.min(model.base + model.mount, config.dimensions.heightMeters)),
  };
  return tvEdited({ ...config, tvAnchor: anchor }, {}).tvAnchor ?? anchor;
}

/** The screen that was followed as `item`'s body, facing the room as it did. */
function asPiece(after: RoomMapConfig, item: FurniturePlacement, tv: TvAnchorPlacement, hold: ScreenHold, bothOnDesk: boolean): FurniturePlacement {
  const { width } = hold;
  const { depth } = MONITOR_SIZE;
  const piece: FurniturePlacement = {
    ...item,
    x: mm(hold.x - width / 2),
    y: mm(hold.y - depth / 2),
    width,
    height: depth,
    rotation: 180,
    screenAspect: tv.screenAspect,
    screenStyle: tv.screenStyle,
    label: tv.label,
    locked: tv.locked,
    topMeters: undefined,
  };
  if (tv.mountHeightMeters == null && bothOnDesk) return piece;
  const now = standingAs(classifyFurniture({ ...after, furniture: after.furniture.map((f) => (f.id === item.id ? piece : f)) }), piece);
  return now ? { ...piece, topMeters: Math.min(mm(Math.max(hold.mount + hold.height / 2 - now.model.base, now.model.tall)), MOST_TOP) } : piece;
}

/** The strips behind `to`, where the followed screen's own is about to go, put behind the place that one leaves: two
 *  behind one screen, neither is its light. One that runs behind both stays, and so does one far over it or under it. */
function strungOver(config: RoomMapConfig, own: UsbStripPlacement | undefined, to: { tv: TvAnchorPlacement; model: MonitorModel }, from: { tv: TvAnchorPlacement; hold: ScreenHold }): UsbStripPlacement[] {
  const { tv, model } = to;
  const [low, high] = [model.base + model.mount - model.tall / 2 - BEHIND_REACH, model.base + model.mount + model.tall / 2 + BEHIND_REACH];
  const room = roomBoxOf(config);
  return config.usbStrips.map((strip) => {
    const height = resolveStripMountHeight(strip);
    if (strip.stripId === own?.stripId || !liesBehind(strip, tv) || liesBehind(strip, from.tv) || (height !== undefined && (height < low || height > high))) return strip;
    const middle = middleOf(tv);
    return keepStripInside(translateStrip(strip, from.hold.x - middle.x, from.hold.y - middle.y), room);
  });
}

/**
 * The room with the lights following the monitor `furnitureId`; the one they followed is the piece in its place. A strip
 * that lights the followed screen stays with that role, named, guessed or none, and one behind the other monitor stays
 * behind whichever is not followed, so there and back is the first room. With no screen before, the piece becomes it.
 */
export function followMonitor(config: RoomMapConfig, furnitureId: string): Partial<RoomMapConfig> | null {
  const next = standingAs(classifyFurniture(config), config.furniture.find((f) => f.id === furnitureId));
  if (!next || !canFollow(config)) return null;
  const { tvAnchor: tv } = config;
  const hold = screenHold(config);
  if (!tv || !hold) return { tvAnchor: asScreen(config, {}, next, true), furniture: config.furniture.filter((f) => f !== next.item) };
  const tvAnchor = asScreen(config, tv, next, hold.desk !== null);
  const piece = asPiece({ ...config, tvAnchor }, next.item, tv, hold, hold.desk !== null && next.model.part !== null);
  return {
    tvAnchor,
    furniture: config.furniture.map((f) => (f === next.item ? piece : f)),
    usbStrips: strungOver(config, backlightOf(config)?.strip, { tv: tvAnchor, model: next.model }, { tv, hold }),
  };
}

/** Whether the monitor that is left took over in `patch`, for the line that says so. */
export function tookOver(config: RoomMapConfig, patch: Partial<RoomMapConfig>): boolean {
  const { tvAnchor: now, furniture } = patch;
  if (!config.tvAnchor || !now || !furniture) return false;
  // One that stays may be rewritten too, as its strip goes.
  const { backlightStripId: _was, ...before } = config.tvAnchor;
  const { backlightStripId: _is, ...after } = now;
  return JSON.stringify(before) !== JSON.stringify(after) && config.furniture.some((f) => resolveFurnitureVariant(f) === FURNITURE_VARIANTS.MONITOR && !furniture.includes(f));
}

/**
 * `patch`, a removal from `config`, with the nearest monitor that is left taking over from the followed screen where that
 * went: left alone, the lights went by a screen made up on the front wall while a monitor stood on the desk. Asked of the
 * whole removal, since a monitor picked along with the screen goes too and a locked one stays. A TV's strip is no
 * monitor's: it stays on its wall (`seatBacklight`), and the monitor names none unless none was the user's word.
 */
export function takenOver(config: RoomMapConfig, patch: Partial<RoomMapConfig>): Partial<RoomMapConfig> {
  const { tvAnchor: tv } = config;
  const hold = tv && "tvAnchor" in patch && !patch.tvAnchor ? screenHold(config) : null;
  if (!tv || !hold) return patch;
  const left: RoomMapConfig = { ...config, ...patch };
  const models = classifyFurniture(left);
  const away = ({ item }: Standing) => Math.hypot(middleOf(item).x - hold.x, middleOf(item).y - hold.y);
  const next = left.furniture.flatMap((f) => standingAs(models, f) ?? []).sort((a, b) => away(a) - away(b))[0];
  if (!next) return patch;
  const own = backlightOf(config)?.strip;
  const furniture = left.furniture.filter((f) => f !== next.item);
  if (hold.kind === SCREEN_KINDS.TV) {
    const role = { ...tv, backlightStripId: tv.backlightStripId === null ? null : undefined };
    return { ...patch, furniture, tvAnchor: asScreen(left, role, next, false), usbStrips: left.usbStrips.map((s) => (s.stripId === own?.stripId ? heldInPlace(s, undefined) : s)) };
  }
  const tvAnchor = asScreen(left, tv, next, hold.desk !== null);
  const stays = own && left.usbStrips.some((s) => s.stripId === own.stripId);
  return { ...patch, furniture, tvAnchor, usbStrips: stays ? strungOver(left, own, { tv: tvAnchor, model: next.model }, { tv, hold }) : left.usbStrips };
}
