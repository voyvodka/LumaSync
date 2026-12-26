import { useTranslation } from "react-i18next";

import { classifyFurniture, MONITOR_LOWEST, MONITOR_STAND, type MonitorModel } from "@/features/room-view/model/furnitureModel";
import { monitorHold, screenStyleUnseen } from "@/features/room-view/model/screenHold";
import { type FurniturePlacement, MAX_FURNITURE_TOP_METRES, resolveFurnitureTop, resolveRoomFootprint, SCREEN_STYLES_OF, type ScreenStyle } from "@/shared/contracts/roomMap";
import { formatNumber } from "@/shared/lib/formatNumber";
import { IconTv } from "@/shared/ui/icons";

import { canFollow } from "../../model/followedScreen";
import { furnitureObjectId } from "../../model/objectId";
import { pieceNames } from "../../model/objectList";
import { outsideOutline } from "../../model/roomFootprint";
import { sharesStand } from "@/features/room-view/model/sharedStand";
import { standPicked } from "../../model/standEdit";
import type { CardRender } from "../dock/card";
import { angleField, deleteVerb, duplicateVerb, lockParts, positionFields } from "../dock/cardFields";
import { IconMark } from "../dock/CardParts";
import type { CardSource } from "../dock/DockCard";
import { otherArm, standPanel, STYLE_UNSEEN, useScreenFields } from "./screenFields";

const STYLES = SCREEN_STYLES_OF.monitor;
const mm = (v: number) => Math.round(v * 1000) / 1000;

/** A monitor the lights do not follow: its size, its shape, where it faces and how high it hangs. */
export function MonitorCard({ item, source, children }: { item: FurniturePlacement; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { config, actions } = source;
  const id = furnitureObjectId(item.id);
  const locked = !!item.locked;
  const model = classifyFurniture(config).get(item.id) as MonitorModel;
  const { base, tall } = model;
  const update = (patch: Partial<FurniturePlacement>, held?: boolean) => actions.onUpdateFurniture(item.id, patch, held);
  const { size, shape, bend, lean } = useScreenFields({ width: item.width, aspect: model.aspect, kind: "monitor", curve: item.screenCurve, tilt: model.tilt ?? 0, locked, testId: "monitor-size", update });
  const lock = lockParts(t, locked, () => actions.onToggleLock(id));
  const outside = outsideOutline(item.x + item.width / 2, item.y + item.height / 2, resolveRoomFootprint(config));
  const unseen = screenStyleUnseen(monitorHold(model));
  // Said as the followed one's is: its middle over the floor. Stored is its upper edge over what it stands on.
  const middle = (under: number) => base + under + tall / 2;
  const lowest = middle(MONITOR_LOWEST);

  return children({
    id,
    mark: (
      <IconMark>
        <IconTv />
      </IconMark>
    ),
    name: pieceNames(config, t).get(item.id)!,
    onRename: locked ? undefined : (label) => actions.onRename(id, label),
    status: outside
      ? { text: t("roomMap:inspector.outsideShape"), warn: true, title: t("roomMap:inspector.outsideShapeHint") }
      : { text: `${formatNumber(item.width, 2)} × ${formatNumber(tall, 2)} m` },
    note: unseen ? t(STYLE_UNSEEN[unseen]) : undefined,
    // In a room with no screen the lights go by one made up on the front wall: there it is what to do next.
    main: lock.main ?? (canFollow(config) ? { label: t("roomMap:inspector.followScreen"), accent: !config.tvAnchor, testId: "follow-monitor", onPress: () => actions.onFollowMonitor(item.id) } : undefined),
    stick: {
      key: "height",
      label: t("roomMap:inspector.heightLabel"),
      hint: model.part ? t("roomMap:inspector.tvMountHeightDeskHint", { metres: formatNumber(middle(MONITOR_STAND), 2) }) : undefined,
      kind: "height",
      value: base + model.mount,
      min: lowest,
      max: Math.max(Math.min(config.dimensions.heightMeters, base + MAX_FURNITURE_TOP_METRES - tall / 2), lowest),
      fallback: { inUse: resolveFurnitureTop(item) === undefined, onRestore: (held) => update({ topMeters: undefined }, held) },
      disabled: locked,
      onChange: (height, { held }) => update({ topMeters: mm(height - base + tall / 2) }, held),
    },
    quick: [
      size,
      { ...shape, rank: 1 },
      angleField(t, item.rotation ?? 0, locked, (rotation, held) => update({ rotation }, held), actions.onRotate),
    ],
    more: [
      {
        key: "style",
        label: t("roomMap:inspector.screenStyleLabel"),
        kind: "pick",
        span: 3,
        rank: 3,
        value: model.style,
        disabled: locked,
        testId: "monitor-style",
        options: STYLES.map((value) => ({ value, label: t(`roomMap:inspector.screenStyle.${value}`) })),
        ...standPanel(t, STYLES, model.style),
        onChange: (next) => {
          const screenStyle = next === STYLES[0] ? undefined : (next as ScreenStyle);
          // From the clamp to the foot the one it shares with goes too.
          if (sharesStand(model.style) && sharesStand(screenStyle)) actions.onUpdateStands(standPicked(config, item.id, screenStyle));
          else update({ screenStyle });
        },
      },
      ...otherArm(t, source, item.id, model.style, locked),
      bend,
      lean,
      ...positionFields(t, item, locked, (to, held) => actions.onMoveObject(id, to.x ?? item.x, to.y ?? item.y, held)),
    ],
    verbs: [duplicateVerb(t, () => actions.onDuplicate(id)), deleteVerb(t, () => actions.onDelete(id), locked)],
    moreVerbs: lock.verbs,
  });
}
