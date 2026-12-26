import { useTranslation } from "react-i18next";

import { DESK_MIN, LEGS_LEAST } from "@/features/room-view/model/deskPlan";
import { autoVariant, classifyFurniture, furnitureColours, modelTop, ownLegs, ownLook } from "@/features/room-view/model/furnitureModel";
import {
  DESK_LEG_TONES,
  DESK_LEGS,
  type DeskLegTone,
  FURNITURE_CATALOGUE,
  FURNITURE_TYPES,
  FURNITURE_VARIANTS,
  type FurniturePlacement,
  type FurnitureType,
  type FurnitureVariant,
  MAX_FURNITURE_TOP_METRES,
  resolveDeskStyle,
  resolveFurnitureTone,
  resolveFurnitureTop,
  resolveFurnitureType,
  resolveFurnitureVariant,
  resolveRoomFootprint,
} from "@/shared/contracts/roomMap";
import { formatNumber } from "@/shared/lib/formatNumber";

import { isExtra, remodelFurniture, retypeFurniture } from "../../model/furnitureKinds";
import { furnitureName, furnitureOwnName } from "../../model/furnitureName";
import { furnitureObjectId } from "../../model/objectId";
import { furnitureTile } from "../../model/paletteTiles";
import { LEAST_TYPED_M, LIFT_TOP_M } from "../../model/pieceSizing";
import { outsideOutline } from "../../model/roomFootprint";
import type { CardRender, Field } from "../dock/card";
import { angleField, deleteVerb, duplicateVerb, lockParts, positionFields, rotateVerb } from "../dock/cardFields";
import type { CardSource } from "../dock/DockCard";
import { TonePicker } from "../dock/DockSwatches";
import { FurnitureGlyph } from "./FurnitureGlyph";
import { ModelGrid, modelGridWidth } from "./ModelGrid";
import { modelPicture } from "./pictures";
import { useDeskFields } from "./useDeskFields";

const AUTO = "auto";
const TYPES = Object.values(FURNITURE_TYPES);

function TypeMark({ type }: { type: FurnitureType }) {
  const tile = furnitureTile(type);
  return (
    <span style={{ display: "block", width: 22, height: 16 }}>
      <FurnitureGlyph model={tile.model} colours={furnitureColours(tile.piece, tile.model)} width={tile.piece.width} depth={tile.piece.height} fit />
    </span>
  );
}

/** A piece of furniture: its model, colour, size and angle. */
export function FurnitureCard({ item, source, children }: { item: FurniturePlacement; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { config, actions } = source;
  const id = furnitureObjectId(item.id);
  const locked = !!item.locked;
  const type = resolveFurnitureType(item.type);
  const spec = FURNITURE_CATALOGUE[type];
  const variant = resolveFurnitureVariant(item);
  const model = classifyFurniture(config).get(item.id);
  // What it would read as with no pick: the name the Auto choice carries.
  const autoModel = variant
    ? classifyFurniture({ ...config, furniture: config.furniture.map((f) => (f.id === item.id ? { ...f, variant: undefined } : f)) }).get(item.id)
    : model;
  const reading = autoModel ? autoVariant(autoModel) : null;
  const typeName = isExtra(variant) ? t(`roomMap:furniture.variant.${variant}`) : t(`roomMap:furniture.type.${type}`);
  const autoName = t(reading ? `roomMap:furniture.variant.${reading}` : `roomMap:furniture.type.${type}`);
  const drawn = model ?? autoModel ?? furnitureTile(type).model;
  const outside = outsideOutline(item.x + item.width / 2, item.y + item.height / 2, resolveRoomFootprint(config));
  const update = (patch: Partial<FurniturePlacement>, held?: boolean) => actions.onUpdateFurniture(item.id, patch, held);
  const lock = lockParts(t, locked, () => actions.onToggleLock(id));
  const desk = model?.kind === "desk" ? model : null;
  const deskFields = useDeskFields(item, desk, source);
  const style = desk && resolveDeskStyle(item);
  const lifts = style?.legs === DESK_LEGS.LIFT;
  const { loose, cramped } = desk?.look ?? {};
  const least = cramped && LEGS_LEAST[cramped];
  // Why it stands on the steel frame and not on the legs picked.
  const onFrame = loose
    ? { text: t(loose === "wing" ? "roomMap:inspector.deskWingOffWall" : "roomMap:inspector.deskOffWall"), note: t(loose === "wing" ? "roomMap:inspector.deskWingNeedsWall" : "roomMap:inspector.deskNeedsWall") }
    : least
      ? { text: t("roomMap:inspector.deskTooSmall"), note: t("roomMap:inspector.deskNeedsSize", { width: formatNumber(least[0], 2), depth: formatNumber(least[1], 2) }) }
      : null;
  // One an older build made too small for its shape is a straight one, and is typed as that.
  const [leastWidth, leastDepth] = desk?.look ? DESK_MIN[desk.look.shape] : [LEAST_TYPED_M, LEAST_TYPED_M];
  const side = (key: "width" | "height", label: string): Field => ({
    key,
    label,
    kind: "number",
    span: 2,
    rank: 2,
    pair: "size",
    unit: "m",
    min: key === "width" ? leastWidth : leastDepth,
    value: item[key],
    disabled: locked,
    onCommit: (next, held) => next !== undefined && update({ [key]: next }, held),
  });

  const models = spec.variants.filter((v) => v !== FURNITURE_VARIANTS.MONITOR);
  const modelFields: Field[] =
    spec.variants.length === 0
      ? []
      : [
          {
            key: "model",
            label: t("roomMap:inspector.modelLabel"),
            caption: variant ? undefined : t("roomMap:inspector.modelAutoLabel"),
            hint: t("roomMap:inspector.modelInfo"),
            kind: "pick",
            span: 3,
            rank: 1,
            value: variant ?? AUTO,
            shown: variant ? undefined : autoName,
            disabled: locked,
            options: [
              { value: AUTO, label: t("roomMap:inspector.modelAuto", { model: autoName }) },
              ...models.map((v) => ({ value: v, label: t(`roomMap:furniture.variant.${v}`) })),
            ],
            panel: (pick) => (
              <ModelGrid
                models={models.map((v) => ({ value: v, name: t(`roomMap:furniture.variant.${v}`), picture: modelPicture(type, v) }))}
                picked={variant}
                auto={t("roomMap:inspector.modelAuto", { model: autoName })}
                onPick={(next) => pick(next ?? AUTO)}
              />
            ),
            panelWidth: modelGridWidth(models.length),
            onChange: (next) => update(remodelFurniture(item, next === AUTO ? undefined : (next as FurnitureVariant), config)),
          },
        ];
  // Told to be on the desk, or under it, and not where neither is a choice.
  const fits = model?.kind === "computer" && classifyFurniture({ ...config, furniture: config.furniture.map((f) => (f.id === item.id ? { ...f, onTop: undefined } : f)) }).get(item.id);
  const standFields: Field[] =
    fits && fits.kind === "computer" && fits.under
      ? [
          {
            key: "stands",
            label: t("roomMap:inspector.computerStandsLabel"),
            kind: "pick",
            span: 3,
            rank: 1,
            value: item.onTop ? "on" : "under",
            disabled: locked,
            testId: "computer-stands",
            options: [
              { value: "under", label: t("roomMap:inspector.computerStands.under") },
              { value: "on", label: t("roomMap:inspector.computerStands.on") },
            ],
            onChange: (next) => update({ onTop: next === "on" ? true : undefined }),
          },
        ]
      : [];
  const topFields: Field[] =
    type === "rug" || !model || model.kind === "laptop" || model.kind === "wallShelf"
      ? []
      : [
          {
            key: "top",
            label: t("roomMap:inspector.heightLabel"),
            hint: t("roomMap:inspector.topHint", { metres: formatNumber(modelTop(model), 2) }),
            kind: "number",
            span: 2,
            rank: lifts ? 1 : 3,
            unit: "m",
            min: lifts ? LIFT_TOP_M[0] : LEAST_TYPED_M,
            max: lifts ? LIFT_TOP_M[1] : MAX_FURNITURE_TOP_METRES,
            optional: true,
            value: resolveFurnitureTop(item),
            placeholder: formatNumber(modelTop(model), 2),
            disabled: locked,
            onCommit: (topMeters, held) => update({ topMeters }, held),
          },
        ];
  const depthField = side("height", t("roomMap:inspector.depthLabel"));
  const angle = angleField(t, item.rotation ?? 0, locked, (rotation, held) => update({ rotation }, held), desk ? undefined : actions.onRotate);

  return children({
    id,
    mark: (
      <span style={{ display: "block", width: 23, height: 20 }}>
        <FurnitureGlyph model={drawn} colours={furnitureColours(item, drawn)} width={item.width} depth={item.height} fit />
      </span>
    ),
    name: furnitureName(item, t),
    onRename: locked ? undefined : (label) => actions.onRename(id, label),
    status: outside
      ? { text: t("roomMap:inspector.outsideShape"), warn: true, title: t("roomMap:inspector.outsideShapeHint") }
      : onFrame
        ? { text: onFrame.text, warn: true, title: onFrame.note }
        : { text: furnitureOwnName(item) ? typeName : `${formatNumber(item.width, 2)} × ${formatNumber(item.height, 2)} m` },
    note: onFrame?.note,
    main: lock.main,
    stick:
      model?.kind === "wallShelf"
        ? {
            key: "height",
            label: t("roomMap:inspector.heightLabel"),
            kind: "height",
            value: model.base,
            min: LEAST_TYPED_M,
            max: Math.max(config.dimensions.heightMeters - modelTop(model), LEAST_TYPED_M),
            fallback: { inUse: resolveFurnitureTop(item) === undefined, onRestore: (held) => update({ topMeters: undefined }, held) },
            disabled: locked,
            onChange: (height, { held }) => update({ topMeters: Math.round(height * 1000) / 1000 }, held),
          }
        : undefined,
    // A desk's shape, legs and size are changed more often than its model and its angle, which leave the bar to
    // them; the height of one that lifts is what it was bought for, and its depth leaves the bar to that.
    quick: [
      ...(desk ? deskFields : modelFields),
      ...standFields,
      ...(lifts ? topFields : []),
      {
        key: "tone",
        label: t("roomMap:inspector.toneLabel"),
        kind: "node",
        span: 1,
        rank: 1,
        node: (
          <TonePicker
            value={resolveFurnitureTone(item)}
            tones={spec.tones}
            own={ownLook(item, drawn)}
            disabled={locked}
            onChange={(tone) => update({ tone })}
            name={desk ? t("roomMap:inspector.deskTopTone") : undefined}
            other={
              desk
                ? {
                    name: t("roomMap:inspector.deskLegsLabel"),
                    value: style?.legTone,
                    tones: DESK_LEG_TONES,
                    own: ownLegs(desk.look?.legs ?? DESK_LEGS.FRAME, furnitureColours(item, desk).wood),
                    onChange: (tone) => update({ variant: FURNITURE_VARIANTS.DESK, deskLegTone: tone as DeskLegTone | undefined }),
                  }
                : undefined
            }
          />
        ),
      },
      side("width", t("roomMap:inspector.widthLabel")),
      ...(lifts ? [] : [depthField]),
      ...(desk ? [] : [angle]),
    ],
    more: [
      // First, so that it follows the width where that is here too.
      ...(lifts ? [depthField] : []),
      ...(desk ? [angle, ...modelFields] : []),
      ...(lifts ? [] : topFields),
      {
        key: "type",
        label: t("roomMap:inspector.furnitureTypeLabel"),
        kind: "pick",
        span: 3,
        rank: 3,
        value: type,
        disabled: locked,
        options: TYPES.map((tp) => ({ value: tp, label: t(`roomMap:furniture.type.${tp}`), mark: <TypeMark type={tp} /> })),
        onChange: (next) => update(retypeFurniture(item, next as FurnitureType)),
      },
      ...positionFields(t, item, locked, (to, held) => actions.onMoveObject(id, to.x ?? item.x, to.y ?? item.y, held)),
    ],
    verbs: [
      // A desk's angle is under More, and its turn stays at hand.
      ...(desk ? [rotateVerb(t, actions.onRotate, locked)] : []),
      duplicateVerb(t, () => actions.onDuplicate(id)),
      deleteVerb(t, () => actions.onDelete(id), locked),
    ],
    moreVerbs: lock.verbs,
  });
}
