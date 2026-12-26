import { useTranslation } from "react-i18next";

import { classifyFurniture, type MonitorModel } from "@/features/room-view/model/furnitureModel";
import { monitorHold, screenStyleUnseen } from "@/features/room-view/model/screenHold";
import { type FurniturePlacement, resolveFurnitureTop, resolveRoomFootprint, SCREEN_STYLES_OF, type ScreenStyle } from "@/shared/contracts/roomMap";
import { formatNumber } from "@/shared/lib/formatNumber";
import { IconTv } from "@/shared/ui/icons";

import { canFollow } from "../../model/followedScreen";
import { furnitureObjectId } from "../../model/objectId";
import { pieceNames } from "../../model/objectList";
import { outsideOutline } from "../../model/roomFootprint";
import type { CardRender } from "../dock/card";
import { deleteVerb, duplicateVerb, lockParts, positionFields, rotateVerb } from "../dock/cardFields";
import { IconMark } from "../dock/CardParts";
import type { CardSource } from "../dock/DockCard";
import { STYLE_UNSEEN, useScreenFields } from "./screenFields";

const STYLES = SCREEN_STYLES_OF.monitor;
/** The tallest a piece is stored, from what it stands on. */
const MOST_TOP = 3;
/** Between its panel and the top: at its stand's own height, and set as low as it goes. */
const [STAND, LOWEST] = [0.1, 0.02];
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
  const { size, shape } = useScreenFields({ width: item.width, aspect: model.aspect, locked, testId: "monitor-size", update });
  const lock = lockParts(t, locked, () => actions.onToggleLock(id));
  const outside = outsideOutline(item.x + item.width / 2, item.y + item.height / 2, resolveRoomFootprint(config));
  const unseen = screenStyleUnseen(monitorHold(model));
  // Said as the followed one's is: its middle over the floor. Stored is its upper edge over what it stands on.
  const middle = (under: number) => base + under + tall / 2;
  const lowest = middle(LOWEST);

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
    quick: [
      size,
      { ...shape, rank: 1 },
      {
        key: "angle",
        label: t("roomMap:inspector.furnitureRotationLabel"),
        kind: "number",
        span: 2,
        rank: 1,
        unit: "°",
        decimals: 0,
        step: 1,
        min: 0,
        max: 359,
        normalize: (degrees) => ((degrees % 360) + 360) % 360,
        value: item.rotation ?? 0,
        disabled: locked,
        onCommit: (rotation, held) => update({ rotation }, held),
      },
      {
        key: "height",
        label: t("roomMap:inspector.heightLabel"),
        hint: model.part ? t("roomMap:inspector.tvMountHeightDeskHint", { metres: formatNumber(middle(STAND), 2) }) : undefined,
        kind: "height",
        span: 4,
        narrow: 3,
        rank: 2,
        value: base + model.mount,
        min: lowest,
        max: Math.max(Math.min(config.dimensions.heightMeters, base + MOST_TOP - tall / 2), lowest),
        fallback: { inUse: resolveFurnitureTop(item) === undefined, onRestore: (held) => update({ topMeters: undefined }, held) },
        disabled: locked,
        onChange: (height, { held }) => update({ topMeters: mm(height - base + tall / 2) }, held),
      },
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
        onChange: (next) => update({ screenStyle: next === STYLES[0] ? undefined : (next as ScreenStyle) }),
      },
      ...positionFields(t, item, locked, (to, held) => actions.onMoveObject(id, to.x ?? item.x, to.y ?? item.y, held)),
    ],
    verbs: [rotateVerb(t, actions.onRotate, locked), duplicateVerb(t, () => actions.onDuplicate(id)), deleteVerb(t, () => actions.onDelete(id), locked)],
    moreVerbs: lock.verbs,
  });
}
