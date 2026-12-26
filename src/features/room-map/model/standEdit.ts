// What holds a monitor, and which two share a stand: that is read from both naming one (`sharedStand.ts`), so a pick at
// one of them is written on both.
import { standsIn } from "@/features/room-view/model/screenHold";
import { FOLLOWED, sharesStand } from "@/features/room-view/model/sharedStand";
import type { RoomMapConfig, ScreenStyle } from "@/shared/contracts/roomMap";

function heldAs(config: RoomMapConfig, styles: ReadonlyMap<string, ScreenStyle | undefined>): Partial<RoomMapConfig> {
  return {
    ...(config.tvAnchor && styles.has(FOLLOWED) && { tvAnchor: { ...config.tvAnchor, screenStyle: styles.get(FOLLOWED) } }),
    ...(config.furniture.some((f) => styles.has(f.id)) && { furniture: config.furniture.map((f) => (styles.has(f.id) ? { ...f, screenStyle: styles.get(f.id) } : f)) }),
  };
}

/** `key`'s monitor held as `style`. The one it shares its stand with goes from the clamp to the foot with it, and
 *  keeps the stand when it leaves. */
export function standPicked(config: RoomMapConfig, key: string, style: ScreenStyle | undefined): Partial<RoomMapConfig> {
  const other = sharesStand(style) ? standsIn(config).get(key)?.other : null;
  return heldAs(config, new Map([[key, style], ...(other ? ([[other, style]] as const) : [])]));
}

/** `mate` on the other arm of `key`'s stand; the one that was there goes back to a stand of its own. */
export function standSharedWith(config: RoomMapConfig, key: string, mate: string | null): Partial<RoomMapConfig> {
  const style = key === FOLLOWED ? config.tvAnchor?.screenStyle : config.furniture.find((f) => f.id === key)?.screenStyle;
  const stands = standsIn(config);
  const styles = new Map<string, ScreenStyle | undefined>();
  const was = stands.get(key)?.other;
  if (was && was !== mate) styles.set(was, undefined);
  if (mate) {
    const left = stands.get(mate)?.other;
    if (left && left !== key) styles.set(left, undefined);
    styles.set(mate, style);
  }
  return heldAs(config, styles);
}
