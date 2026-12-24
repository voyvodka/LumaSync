import { useState } from "react";
import { useTranslation } from "react-i18next";

import { deskHangs } from "@/features/room-view/model/deskWall";
import { type FurnitureModel, furnitureColours } from "@/features/room-view/model/furnitureModel";
import { DESK_LEGS, DESK_SHAPES, type DeskLegs, type DeskShape, FURNITURE_VARIANTS, type FurniturePlacement, resolveDeskStyle } from "@/shared/contracts/roomMap";

import { joinedDesk, reshapeDesk } from "../../model/deskEdit";
import type { Field } from "../dock/card";
import type { CardSource } from "../dock/DockCard";
import { DeskLegsMark } from "./DeskLegsMark";
import { FurnitureGlyph } from "./FurnitureGlyph";

const SHAPES = Object.values(DESK_SHAPES);
const LEGS = Object.values(DESK_LEGS);
/** Each shape at a size that tells it from the others in a 22 px mark. */
const MARK_SIZE = {
  straight: { width: 1.6, depth: 0.75 },
  curved: { width: 1.5, depth: 0.85 },
  cornerLeft: { width: 1.8, depth: 1.4 },
  cornerRight: { width: 1.8, depth: 1.4 },
} as const satisfies Record<DeskShape, { width: number; depth: number }>;

const PLACE = ["x", "y", "width", "height", "rotation", "deskShape"] as const;
const placeOf = (desk: FurniturePlacement) => Object.fromEntries(PLACE.map((key) => [key, desk[key]])) as Pick<FurniturePlacement, (typeof PLACE)[number]>;
const samePlace = (a: FurniturePlacement, b: FurniturePlacement) => PLACE.every((key) => a[key] === b[key]);

/** The desk before its first new shape, for as long as its card is up: looking through the shapes gives back the
 *  size it had, and the desk a corner took in. Dropped by any other change of its place, an undo included. */
interface Looking {
  before: FurniturePlacement;
  joined: FurniturePlacement | null;
  after: FurniturePlacement;
}

/** A desk's Shape and Legs. `model` null: the piece is no desk, and has neither. */
export function useDeskFields(item: FurniturePlacement, model: Extract<FurnitureModel, { kind: "desk" }> | null, { config, actions }: CardSource): Field[] {
  const { t } = useTranslation();
  const [looking, setLooking] = useState<Looking | null>(null);
  if (!model) return [];

  const locked = !!item.locked;
  const { shape, legs } = resolveDeskStyle(item) ?? { shape: DESK_SHAPES.STRAIGHT, legs: DESK_LEGS.FRAME };
  const kept = looking && samePlace(looking.after, item) ? looking : null;
  const before: FurniturePlacement = kept ? { ...item, ...placeOf(kept.before) } : item;
  const taken = kept?.joined ?? null;
  // The room as it was before the first of them, which every shape is worked out from.
  const from = kept ? { ...config, furniture: [...config.furniture.map((f) => (f.id === item.id ? before : f)), ...(taken ? [taken] : [])] } : config;
  const beforeShape = resolveDeskStyle(before)?.shape ?? DESK_SHAPES.STRAIGHT;

  const reshape = (next: DeskShape) => {
    const back = next === beforeShape;
    const { patch, joined } = back ? { patch: { variant: FURNITURE_VARIANTS.DESK, ...placeOf(before) }, joined: null } : reshapeDesk(from, before, next);
    actions.onUpdateDesk(item.id, patch, { remove: joined?.id, add: taken && taken.id !== joined?.id ? taken : undefined });
    setLooking({ before, joined, after: { ...item, ...patch } });
  };

  const shapeName = (value: DeskShape) => t(`roomMap:inspector.deskShape.${value}`);
  // A corner is hung only where its wing has a wall as well as its run.
  const offered = LEGS.filter((value) => value !== DESK_LEGS.WALL || value === legs || shape === DESK_SHAPES.STRAIGHT || shape === DESK_SHAPES.CURVED || deskHangs(item, shape, config) !== null);

  return [
    {
      key: "deskShape",
      label: t("roomMap:inspector.deskShapeLabel"),
      kind: "pick",
      span: 3,
      rank: 1,
      value: shape,
      shown: shapeName(shape),
      disabled: locked,
      testId: "desk-shape",
      options: SHAPES.map((value) => ({
        value,
        // It takes in the desk beside it: said before it is picked.
        label: value !== shape && value !== beforeShape && joinedDesk(from, before, value) ? t("roomMap:inspector.deskJoins", { shape: shapeName(value) }) : shapeName(value),
        mark: (
          <span style={{ display: "block", width: 22, height: 16 }}>
            <FurnitureGlyph model={{ kind: "desk", screenX: null, look: { shape: value, legs: DESK_LEGS.FRAME } }} colours={furnitureColours(item, model)} {...MARK_SIZE[value]} fit />
          </span>
        ),
      })),
      onChange: (next) => reshape(next as DeskShape),
    },
    {
      key: "deskLegs",
      label: t("roomMap:inspector.deskLegsLabel"),
      kind: "pick",
      span: 3,
      rank: 1,
      value: legs,
      shown: t(`roomMap:inspector.deskLegsShort.${legs}`),
      disabled: locked,
      testId: "desk-legs",
      options: offered.map((value) => ({ value, label: t(`roomMap:inspector.deskLegs.${value}`), mark: <DeskLegsMark legs={value} /> })),
      onChange: (next) => actions.onUpdateDesk(item.id, { variant: FURNITURE_VARIANTS.DESK, deskLegs: next === DESK_LEGS.FRAME ? undefined : (next as DeskLegs) }),
    },
  ];
}
