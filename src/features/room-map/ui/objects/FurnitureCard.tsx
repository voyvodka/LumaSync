import { useTranslation } from "react-i18next";

import { autoVariant, classifyFurniture, furnitureColours, modelTop } from "@/features/room-view/model/furnitureModel";
import {
  FURNITURE_CATALOGUE,
  FURNITURE_TYPES,
  type FurniturePlacement,
  type FurnitureType,
  type FurnitureVariant,
  resolveFurnitureTone,
  resolveFurnitureTop,
  resolveFurnitureType,
  resolveFurnitureVariant,
  resolveRoomFootprint,
} from "@/shared/contracts/roomMap";

import { retypeFurniture } from "../../model/furnitureKinds";
import { furnitureName, furnitureOwnName } from "../../model/furnitureName";
import { furnitureObjectId } from "../../model/objectId";
import { furnitureTile } from "../../model/paletteTiles";
import { outsideOutline } from "../../model/roomFootprint";
import type { CardRender, Field } from "../dock/card";
import { deleteVerb, duplicateVerb, lockParts, positionFields } from "../dock/cardFields";
import type { CardSource } from "../dock/DockCard";
import { IconRotate } from "../dock/dockIcons";
import { TonePicker } from "../dock/DockSwatches";
import { FurnitureGlyph } from "./FurnitureGlyph";

const AUTO = "auto";
const MAX_TOP_METRES = 3;
const MIN_SIDE_METRES = 0.1;
const wrapDegrees = (degrees: number) => ((degrees % 360) + 360) % 360;
const TYPES = Object.values(FURNITURE_TYPES);

function TypeMark({ type }: { type: FurnitureType }) {
  const tile = furnitureTile(type);
  return (
    <span style={{ display: "block", width: 22, height: 16 }}>
      <FurnitureGlyph model={tile.model} colours={furnitureColours(tile.piece, tile.model)} width={tile.piece.width} depth={tile.piece.height} fit />
    </span>
  );
}

/** A piece of furniture: its model, colour, size and angle. Model, colour and height are drawn only
 *  by the 3D room; a build without it does not offer them, so nothing is stored that nothing shows. */
export function FurnitureCard({ item, source, children }: { item: FurniturePlacement; source: CardSource; children: CardRender }) {
  const { t } = useTranslation();
  const { config, modelChoices, actions } = source;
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
  const typeName = t(`roomMap:furniture.type.${type}`);
  const autoName = reading ? t(`roomMap:furniture.variant.${reading}`) : typeName;
  const drawn = model ?? autoModel ?? furnitureTile(type).model;
  const outside = outsideOutline(item.x + item.width / 2, item.y + item.height / 2, resolveRoomFootprint(config));
  const update = (patch: Partial<FurniturePlacement>) => actions.onUpdateFurniture(item.id, patch);
  const lock = lockParts(t, locked, () => actions.onToggleLock(id));
  const side = (key: "width" | "height", label: string): Field => ({
    key,
    label,
    kind: "number",
    span: 2,
    rank: 2,
    pair: "size",
    unit: "m",
    min: MIN_SIDE_METRES,
    value: item[key],
    disabled: locked,
    onCommit: (next) => next !== undefined && update({ [key]: next }),
  });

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
      : { text: furnitureOwnName(item) ? typeName : `${item.width.toFixed(2)} × ${item.height.toFixed(2)} m` },
    main: lock.main,
    quick: [
      ...(modelChoices && spec.variants.length > 0
        ? ([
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
                ...spec.variants.map((v) => ({ value: v, label: t(`roomMap:furniture.variant.${v}`) })),
              ],
              onChange: (next) => update({ variant: next === AUTO ? undefined : (next as FurnitureVariant) }),
            },
          ] satisfies Field[])
        : []),
      ...(modelChoices
        ? ([
            {
              key: "tone",
              label: t("roomMap:inspector.toneLabel"),
              kind: "node",
              span: 1,
              rank: 1,
              node: <TonePicker value={resolveFurnitureTone(item)} tones={spec.tones} disabled={locked} onChange={(tone) => update({ tone })} />,
            },
          ] satisfies Field[])
        : []),
      side("width", t("roomMap:inspector.widthLabel")),
      side("height", t("roomMap:inspector.depthLabel")),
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
        normalize: wrapDegrees,
        value: item.rotation ?? 0,
        disabled: locked,
        onCommit: (rotation) => update({ rotation }),
      },
    ],
    more: [
      ...(modelChoices && type !== "rug" && model
        ? ([
            {
              key: "top",
              label: t("roomMap:inspector.heightLabel"),
              hint: t("roomMap:inspector.topHint", { metres: modelTop(model).toFixed(2) }),
              kind: "number",
              span: 2,
              rank: 3,
              unit: "m",
              min: MIN_SIDE_METRES,
              max: MAX_TOP_METRES,
              optional: true,
              value: resolveFurnitureTop(item),
              placeholder: modelTop(model).toFixed(2),
              disabled: locked,
              onCommit: (topMeters) => update({ topMeters }),
            },
          ] satisfies Field[])
        : []),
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
      ...positionFields(t, item, locked, update),
    ],
    verbs: [
      { key: "rotate", label: t("roomMap:contextMenu.rotate"), title: `${t("roomMap:contextMenu.rotate")} (R)`, icon: <IconRotate />, disabled: locked, onPress: actions.onRotate },
      duplicateVerb(t, () => actions.onDuplicate(id)),
      deleteVerb(t, () => actions.onDelete(id), locked),
    ],
    moreVerbs: lock.verbs,
  });
}
