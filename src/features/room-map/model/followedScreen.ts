// Which monitor the lights follow. That is `tvAnchor`, always: following another one puts its body in the anchor and
// the one that was there in the piece, so both stay where they stand and only the role goes over.
import { classifyFurniture, type FurnitureModel, type MonitorModel, screenKindOf } from "@/features/room-view/model/furnitureModel";
import { type ScreenHold, screenHold } from "@/features/room-view/model/screenHold";
import {
  type FurniturePlacement,
  FURNITURE_VARIANTS,
  MAX_FURNITURE_TOP_METRES,
  resolveFurnitureVariant,
  resolveScreenRotation,
  type RoomMapConfig,
  SCREEN_KINDS,
  type TvAnchorPlacement,
  withScreenRotation,
} from "@/shared/contracts/roomMap";

import { anotherScreen, handedTo, tvEdited } from "./backlight";
import { MONITOR_SIZE } from "./furnitureKinds";
import { SCREEN_FOOTPRINT } from "./libraryDrop";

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

const hungAs = ({ item, model }: Standing) => ({ ...middleOf(item), mount: model.base + model.mount, height: model.tall });

/** That monitor as the screen the lights follow, in `role`, what a later build wrote on the anchor. Middle to middle, since the two are not as deep and Rust reads the anchor's own edge. The height stays
 *  unsaid only where both it and the screen before it stand on a desk: unsaid, it is 40% of the room off one. */
function asScreen(config: RoomMapConfig, role: Partial<TvAnchorPlacement>, { item, model }: Standing, wasOnDesk: boolean): TvAnchorPlacement {
  const { x, y } = middleOf(item);
  const { depth } = SCREEN_FOOTPRINT.monitor;
  const unsaid = item.topMeters === undefined && model.part !== null && wasOnDesk;
  // A piece with no angle faces the TV wall, where a screen with none faces away from it.
  const anchor = withScreenRotation({
    ...role,
    x: mm(x - item.width / 2),
    y: mm(y - depth / 2),
    width: item.width,
    height: depth,
    screenKind: SCREEN_KINDS.MONITOR,
    // As stored: a shape, a bend or a stand of a later build goes along.
    screenAspect: item.screenAspect,
    screenStyle: item.screenStyle,
    screenCurve: item.screenCurve,
    screenTilt: item.screenTilt,
    label: item.label,
    locked: item.locked,
    // Past the ceiling the worker takes no geometry at all, and every light falls back to the bridge's place for it.
    mountHeightMeters: unsaid ? undefined : mm(Math.min(model.base + model.mount, config.dimensions.heightMeters)),
  }, item.rotation ?? 0);
  return tvEdited({ ...config, tvAnchor: anchor }, {}).tvAnchor ?? anchor;
}

/** The screen that was followed as `item`'s body, facing where it did. */
function asPiece(after: RoomMapConfig, item: FurniturePlacement, tv: TvAnchorPlacement, hold: ScreenHold, bothOnDesk: boolean): FurniturePlacement {
  const { width } = hold;
  const { depth } = MONITOR_SIZE;
  const piece: FurniturePlacement = {
    ...item,
    x: mm(hold.x - width / 2),
    y: mm(hold.y - depth / 2),
    width,
    height: depth,
    rotation: resolveScreenRotation(tv),
    screenAspect: tv.screenAspect,
    screenStyle: tv.screenStyle,
    screenCurve: tv.screenCurve,
    screenTilt: tv.screenTilt,
    label: tv.label,
    locked: tv.locked,
    topMeters: undefined,
  };
  if (tv.mountHeightMeters == null && bothOnDesk) return piece;
  const now = standingAs(classifyFurniture({ ...after, furniture: after.furniture.map((f) => (f.id === item.id ? piece : f)) }), piece);
  // One hung higher over a bare floor comes down to what a piece can be.
  return now ? { ...piece, topMeters: Math.min(mm(Math.max(hold.mount + hold.height / 2 - now.model.base, now.model.tall)), MAX_FURNITURE_TOP_METRES) } : piece;
}

/**
 * The room with the lights following the monitor `furnitureId`; the one they followed is the piece in its place, and
 * every strip hangs where it hung (`handedTo`). With no screen before, the piece becomes it.
 */
export function followMonitor(config: RoomMapConfig, furnitureId: string): Partial<RoomMapConfig> | null {
  const next = standingAs(classifyFurniture(config), config.furniture.find((f) => f.id === furnitureId));
  if (!next || !canFollow(config)) return null;
  const { tvAnchor: tv } = config;
  const hold = screenHold(config);
  if (!tv || !hold) return { ...handedTo(config, asScreen(config, {}, next, true), hungAs(next), null), furniture: config.furniture.filter((f) => f !== next.item) };
  const handed = handedTo(config, asScreen(config, tv, next, hold.desk !== null), hungAs(next), hold);
  const piece = asPiece({ ...config, ...handed }, next.item, tv, hold, hold.desk !== null && next.model.part !== null);
  return { ...handed, furniture: config.furniture.map((f) => (f === next.item ? piece : f)) };
}

/** The monitor to follow in a room with no screen: the nearest the TV wall, where a first one is put. */
export const monitorToFollow = (config: RoomMapConfig): string | undefined =>
  config.furniture.filter((f) => resolveFurnitureVariant(f) === FURNITURE_VARIANTS.MONITOR).sort((a, b) => middleOf(a).y - middleOf(b).y)[0]?.id;

/** Whether the monitor that is left took over in `patch`, for the line that says so. */
export const tookOver = (config: RoomMapConfig, patch: Partial<RoomMapConfig>): boolean => anotherScreen(config, { ...config, ...patch });

/**
 * `patch`, a removal from `config`, with the nearest monitor that is left taking over from the followed screen where that
 * went: left alone, the lights went by a screen made up on the front wall while a monitor stood on the desk. Asked of the
 * whole removal, since a monitor picked along with the screen goes too and a locked one stays. The strips stay as they
 * do in `followMonitor`.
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
  const handed = handedTo({ ...left, tvAnchor: tv }, asScreen(left, tv, next, hold.kind === SCREEN_KINDS.MONITOR && hold.desk !== null), hungAs(next), hold);
  return { ...patch, ...handed, furniture: left.furniture.filter((f) => f !== next.item) };
}
