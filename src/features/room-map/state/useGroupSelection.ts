import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ridersOf } from "@/features/room-view/model/riders";
import type { HueChannelPlacement, RoomMapConfig } from "@/shared/contracts/roomMap";
import { stripCentre } from "@/shared/contracts/roomMap";

import type { Arrow } from "../model/cameraArrows";
import { carryGroup, groupStep, moveGroup } from "../model/groupMove";
import { removeGroup } from "../model/groupRemove";
import { hueToPlanMetres, resolveHueChannelWorld } from "../model/hueChannelPosition";
import { furnitureObjectId, hueChannelObjectId, parseObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "../model/objectId";
import { roomObjectAdapter, worldStep } from "../model/roomObjectKinds";
import { anchorWallItem } from "../model/roomStructures";
import { findWallItem } from "../model/wallItems";
import type { RoomMapDocument } from "./useRoomMapDocument";

/** Picked alone, never with others: a window and a floor plan stay where they are. */
const ALONE: ReadonlySet<string | undefined> = new Set(["image", "window"]);

const NONE: readonly string[] = [];

function isThere(map: RoomMapConfig, id: string): boolean {
  const ref = parseObjectId(id);
  return ref !== null && roomObjectAdapter(ref).exists(map, ref);
}

const withRiders = (map: RoomMapConfig, members: ReadonlySet<string>): ReadonlySet<string> => new Set([...members, ...ridersOf(map, members)]);

/** Several objects at once — furniture, the TV, lights, strips, pictures: ⇧ and a click, in the room or
 *  the objects list, adds or takes one away, and on the plan a box on the floor takes what it covers. The
 *  one last pressed is what the inspector shows; a drag of a piece or the TV and the arrows move them
 *  all, with what rides on one of them. */
export function useGroupSelection({
  config,
  docConfig,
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
  /** The map alone, which says what is still there. */
  docConfig: RoomMapConfig;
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
  const [picked, setGroup] = useState<readonly string[]>([]);
  const left = useMemo(() => picked.filter((id) => isThere(docConfig, id)), [picked, docConfig]);
  // An undo or the bridge took one away: it was still counted, by its id. Told while it renders, so it is never drawn.
  const group = left.length === picked.length ? picked : left.length > 1 ? left : NONE;
  if (group !== picked) setGroup(group);
  const groupSet = useMemo(() => new Set(group), [group]);
  // Read before scheduling a reset, so a plain click with no group schedules no update at all.
  const groupRef = useRef(group);
  groupRef.current = group;
  const clearGroup = useCallback(() => {
    if (groupRef.current.length > 0) setGroup([]);
  }, []);
  const grouped = group.length > 1;
  const goers = useMemo(() => (grouped ? withRiders(config, groupSet) : groupSet), [grouped, config, groupSet]);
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
      if (additive && !ALONE.has(parseObjectId(objectId)?.kind)) {
        const held = groupRef.current.length > 1 ? groupRef.current : selectedId && selectedId !== objectId ? [selectedId] : [];
        const next = held.includes(objectId) ? held.filter((member) => member !== objectId) : [...held, objectId];
        groupRef.current = next;
        setGroup(next);
        // The one taken away was selected all the same, which let the rest of the group go.
        select(next[next.length - 1]!);
        return;
      }
      if (!groupSet.has(objectId)) clearGroup();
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
      [...goers].flatMap((id) => {
        const ref = parseObjectId(id);
        const el = id === except || !ref || roomObjectAdapter(ref).isLocked(config, ref, { hueAreaId }) ? null : rootRef.current?.querySelector<HTMLElement>(`[data-object-id="${CSS.escape(id)}"]`);
        return el ? [{ id, el }] : [];
      }),
    [config, goers, hueAreaId, rootRef],
  );
  const handleGroupDragMove = useCallback(
    (dragger: string, dx: number, dy: number) => {
      const by = groupStep(config, goers, hueAreaId, dx, dy);
      for (const { id, el } of followers(dragger)) {
        const ref = parseObjectId(id);
        const picture = ref?.kind === "picture" ? findWallItem(config, ref.structureId, "picture") : null;
        const wall = picture && anchorWallItem(picture, config);
        el.style.translate = `${wall && !wall.alongX ? 0 : by.dx * pxPerMeter}px ${wall?.alongX ? 0 : by.dy * pxPerMeter}px`;
      }
    },
    [config, goers, hueAreaId, followers, pxPerMeter],
  );
  const handleGroupDragEnd = useCallback(
    (dragger: string, dx: number, dy: number) => {
      for (const { el } of followers(dragger)) el.style.translate = "";
      if (dx === 0 && dy === 0) return;
      apply((cfg) => carryGroup(cfg, goers, hueAreaId, dx, dy));
    },
    [apply, followers, goers, hueAreaId],
  );
  /** A key's step of them all, keyed by who they are: held it is one undo step, and another group's is its own. What
   *  rides on them is read as the key found it, or a desk held over a speaker on the floor took that along. */
  const nudgeGroup = useCallback(
    (arrow: Arrow, coarse: boolean, held: boolean) => {
      const { dx, dy } = worldStep({ ...arrow, coarse });
      apply((cfg, base) => moveGroup(cfg, withRiders(base, groupSet), hueAreaId, dx, dy, base), { gesture: `nudge:${[...groupSet].sort().join()}`, continued: held });
    },
    [apply, groupSet, hueAreaId],
  );
  const handleDeleteSelection = useCallback(() => {
    if (!grouped) {
      handleDelete();
      return;
    }
    // Hue lights are the bridge's and are only deselected.
    apply((cfg) => removeGroup(cfg, group, { hueAreaId }));
    setGroup([]);
    select(null);
  }, [grouped, group, handleDelete, apply, hueAreaId, select]);

  return { groupSet, grouped, pick, shiftHeld, nudgeGroup, handleMarquee, handleGroupDragMove, handleGroupDragEnd, handleDeleteSelection };
}
