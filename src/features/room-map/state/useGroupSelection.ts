import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { HueChannelPlacement, RoomMapConfig } from "@/shared/contracts/roomMap";
import { stripCentre } from "@/shared/contracts/roomMap";

import { moveGroup } from "../model/groupMove";
import { hueToPlanMetres, resolveHueChannelWorld } from "../model/hueChannelPosition";
import { furnitureObjectId, hueChannelObjectId, parseObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "../model/objectId";
import { roomObjectAdapter } from "../model/roomObjectKinds";
import type { RoomMapDocument } from "./useRoomMapDocument";

/** Several objects at once — furniture, the TV, Hue lights, strips: ⇧-click adds or takes one away,
 *  a box on the floor takes what it covers. The one last pressed is what the inspector shows;
 *  dragging a piece or the TV moves them all, so a desk carries its monitor and its lamps. */
export function useGroupSelection({
  config,
  docSelectedId,
  selectedId,
  visibleHueChannels,
  hueAreaId,
  apply,
  select,
  handleDelete,
  rootRef,
  pxPerMeter,
}: {
  /** What is drawn: the map, or a template's preview of it. */
  config: RoomMapConfig;
  docSelectedId: string | null;
  /** `docSelectedId`, or `null` while a preview is up. */
  selectedId: string | null;
  visibleHueChannels: readonly HueChannelPlacement[];
  hueAreaId: RoomMapDocument["hueAreaId"];
  apply: RoomMapDocument["apply"];
  select: RoomMapDocument["select"];
  handleDelete: () => void;
  /** Holds the drawn objects the followers of a group drag are found in. */
  rootRef: RefObject<HTMLElement | null>;
  pxPerMeter: number;
}) {
  const { widthMeters, depthMeters } = config.dimensions;
  const [group, setGroup] = useState<readonly string[]>([]);
  const groupSet = useMemo(() => new Set(group), [group]);
  // Read before scheduling a reset, so a plain click with no group schedules no update at all.
  const groupRef = useRef(group);
  groupRef.current = group;
  const clearGroup = useCallback(() => {
    if (groupRef.current.length > 0) setGroup([]);
  }, []);
  const grouped = group.length > 1;
  const shiftHeld = useRef(false);
  useEffect(() => {
    const track = (e: KeyboardEvent) => {
      shiftHeld.current = e.shiftKey;
    };
    // A key let go in another window sends no keyup here.
    const blur = () => {
      shiftHeld.current = false;
    };
    window.addEventListener("keydown", track);
    window.addEventListener("keyup", track);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", track);
      window.removeEventListener("keyup", track);
      window.removeEventListener("blur", blur);
    };
  }, []);
  useEffect(() => {
    if (docSelectedId === null || (grouped && !groupSet.has(docSelectedId))) clearGroup();
  }, [docSelectedId, grouped, groupSet, clearGroup]);
  const pick = useCallback(
    (objectId: string, additive: boolean) => {
      if (additive) {
        setGroup((current) => {
          const base = current.length > 0 ? current : selectedId && selectedId !== objectId ? [selectedId] : [];
          return base.includes(objectId) ? base.filter((member) => member !== objectId) : [...base, objectId];
        });
      } else if (!groupSet.has(objectId)) {
        clearGroup();
      }
      select(objectId);
    },
    [select, selectedId, groupSet, clearGroup],
  );
  const handleMarquee = useCallback(
    (box: { x0: number; y0: number; x1: number; y1: number }, additive: boolean) => {
      const within = (x: number, y: number) => x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1;
      const inside = [
        ...config.furniture.filter((f) => within(f.x + f.width / 2, f.y + f.height / 2)).map((f) => furnitureObjectId(f.id)),
        ...(config.tvAnchor && within(config.tvAnchor.x + config.tvAnchor.width / 2, config.tvAnchor.y + config.tvAnchor.height / 2)
          ? [TV_ANCHOR_OBJECT_ID]
          : []),
        ...visibleHueChannels
          .filter((ch) => {
            const at = hueToPlanMetres(resolveHueChannelWorld(ch, config.zones), widthMeters, depthMeters);
            return within(at.x, at.y);
          })
          .map((ch) => hueChannelObjectId(ch.channelIndex)),
        ...config.usbStrips
          .filter((st) => {
            const centre = stripCentre(st);
            return within(centre.x, centre.y);
          })
          .map((st) => usbStripObjectId(st.stripId)),
      ];
      const next = additive ? [...new Set([...group, ...inside])] : inside;
      setGroup(next);
      select(next[next.length - 1] ?? null);
    },
    [config.furniture, config.tvAnchor, config.usbStrips, config.zones, visibleHueChannels, widthMeters, depthMeters, group, select],
  );
  // Followers move with the drag by a CSS `translate` on their own element, which composes with
  // their placement and rotation and costs no render per move; the drop writes them all at once.
  const followers = useCallback(
    (except: string) =>
      group
        .filter((id) => id !== except)
        .map((id) => rootRef.current?.querySelector<HTMLElement>(`[data-object-id="${CSS.escape(id)}"]`))
        .filter((el): el is HTMLElement => !!el),
    [group, rootRef],
  );
  const handleGroupDragMove = useCallback(
    (dragger: string, dx: number, dy: number) => {
      for (const el of followers(dragger)) el.style.translate = `${dx * pxPerMeter}px ${dy * pxPerMeter}px`;
    },
    [followers, pxPerMeter],
  );
  const handleGroupDragEnd = useCallback(
    (dragger: string, dx: number, dy: number) => {
      for (const el of followers(dragger)) el.style.translate = "";
      if (dx === 0 && dy === 0) return;
      apply((cfg) => moveGroup(cfg, groupSet, hueAreaId, dx, dy));
    },
    [apply, followers, groupSet, hueAreaId],
  );
  const handleDeleteSelection = useCallback(() => {
    if (!grouped) {
      handleDelete();
      return;
    }
    // One patch folded over every member: removing them one by one wrote each from the same stale
    // map, so only the last removal stuck. Hue lights are the bridge's and are only deselected.
    apply((cfg) => {
      let next = cfg;
      for (const id of group) {
        const ref = parseObjectId(id);
        const adapter = ref ? roomObjectAdapter(ref) : null;
        if (!ref || !adapter?.remove || adapter.isLocked(next, ref, { hueAreaId })) continue;
        next = { ...next, ...adapter.remove(next, ref) };
      }
      return { furniture: next.furniture, usbStrips: next.usbStrips, tvAnchor: next.tvAnchor, imageLayers: next.imageLayers };
    });
    setGroup([]);
    select(null);
  }, [grouped, group, handleDelete, apply, hueAreaId, select]);

  return { groupSet, grouped, pick, shiftHeld, handleMarquee, handleGroupDragMove, handleGroupDragEnd, handleDeleteSelection };
}
