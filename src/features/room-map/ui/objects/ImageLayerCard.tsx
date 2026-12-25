import { useTranslation } from "react-i18next";

import type { ImageLayer } from "@/shared/contracts/roomMap";
import { IconImage } from "@/shared/ui/icons";

import { imageLayerObjectId } from "../../model/objectId";
import { TYPE_DOT_COLOR } from "../../model/zoneColor";
import { useDragStart } from "../../state/useDragStart";
import { PLAN_PX_PER_METRE } from "../../model/floorPlan";
import type { CardRender, NumberField } from "../dock/card";
import { deleteVerb, lockParts, positionFields } from "../dock/cardFields";
import { IconMark } from "../dock/CardParts";
import type { CardSource } from "../dock/DockCard";
import { IconProportions, IconReset } from "../dock/menuIcons";

const MIN_SCALE = 0.05;
const MAX_SCALE = 20;

/** A floor plan or photo under the room. */
export function ImageLayerCard({ layer, source, children }: { layer: ImageLayer; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { actions } = source;
  const id = imageLayerObjectId(layer.id);
  const locked = !!layer.locked;
  const update = (patch: Partial<ImageLayer>, held?: boolean) => actions.onUpdateImageLayer(layer.id, patch, held);
  const sx = layer.scaleX ?? layer.scale;
  const sy = layer.scaleY ?? layer.scale;
  const drag = useDragStart({ sx, sy });
  const aspectLocked = layer.aspectLocked !== false;
  const lock = lockParts(t, locked, () => actions.onToggleLock(id));
  const scale = (key: string, label: string, value: number, to: (next: number, held?: boolean) => void): NumberField => ({
    key,
    label,
    kind: "number",
    span: 2,
    rank: 1,
    unit: "×",
    min: MIN_SCALE,
    max: MAX_SCALE,
    value,
    disabled: locked,
    onScrubEnd: drag.end,
    onCommit: (next, held) => next !== undefined && to(next, held),
  });

  return children({
    id,
    mark: (
      <IconMark colour={TYPE_DOT_COLOR.image}>
        <IconImage />
      </IconMark>
    ),
    name: layer.label,
    onRename: locked ? undefined : (label) => actions.onRename(id, label),
    status: { text: t("roomMap:inspector.typeImage") },
    main: lock.main,
    quick: [
      ...(aspectLocked
        ? // Keeps the current proportions, as the canvas handles do.
          [
            scale("scale", t("roomMap:inspector.imageScaleLabel"), sx, (next, held) => {
              const from = drag.from(held);
              update({ scaleX: next, scaleY: Math.max(MIN_SCALE, next * (from.sx > 0 ? from.sy / from.sx : 1)) }, held);
            }),
          ]
        : [
            scale("scaleX", t("roomMap:inspector.imageScaleXLabel"), sx, (next, held) => update({ scaleX: next, scaleY: sy }, held)),
            scale("scaleY", t("roomMap:inspector.imageScaleYLabel"), sy, (next, held) => update({ scaleX: sx, scaleY: next }, held)),
          ]),
      {
        key: "opacity",
        label: t("roomMap:inspector.imageOpacityLabel"),
        kind: "number",
        span: 2,
        rank: 1,
        ...(t("common:percent", { value: 0 }).startsWith("%") ? { prefix: "%" } : { unit: "%" }),
        decimals: 0,
        step: 1,
        min: 0,
        max: 100,
        value: layer.opacity ?? 100,
        disabled: locked,
        onCommit: (opacity, held) => opacity !== undefined && update({ opacity }, held),
      },
    ],
    // The layer is placed in canvas pixels at zoom 1; the card speaks the map's metres.
    more: positionFields(t, { x: layer.offsetX / PLAN_PX_PER_METRE, y: layer.offsetY / PLAN_PX_PER_METRE }, locked, (to, held) =>
      update(
        {
          ...(to.x !== undefined && { offsetX: to.x * PLAN_PX_PER_METRE }),
          ...(to.y !== undefined && { offsetY: to.y * PLAN_PX_PER_METRE }),
        },
        held,
      ),
    ),
    verbs: [deleteVerb(t, () => actions.onDelete(id), locked)],
    moreVerbs: [
      { key: "ratio", label: t("roomMap:inspector.imageAspectLock"), icon: <IconProportions />, pressed: aspectLocked, disabled: locked, onPress: () => update({ aspectLocked: !aspectLocked }) },
      // Equal proportions at the current width; nothing to do when they already are.
      { key: "reset", label: t("roomMap:inspector.imageAspectReset"), icon: <IconReset />, disabled: locked || sx === sy, onPress: () => update({ scaleX: sx, scaleY: sx }) },
      ...lock.verbs,
    ],
  });
}
