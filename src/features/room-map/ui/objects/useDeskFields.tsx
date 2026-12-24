import { useState } from "react";
import { useTranslation } from "react-i18next";

import { drawnShape } from "@/features/room-view/model/deskPlan";
import { deskHangs } from "@/features/room-view/model/deskWall";
import { type FurnitureModel, furnitureColours } from "@/features/room-view/model/furnitureModel";
import { DESK_LEGS, DESK_SHAPES, type DeskLegs, type DeskShape, FURNITURE_VARIANTS, type FurniturePlacement, resolveDeskStyle, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { type Reshaped, reshapeDesk } from "../../model/deskEdit";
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
 *  size it had, the desk a corner took in and what stood on either. Dropped by any other change of its place, an
 *  undo included. */
interface Looking {
  before: FurniturePlacement;
  /** Each as it was: the desk taken in, and what was slid along. */
  beside: readonly FurniturePlacement[];
  /** The screen's place, where it was slid too. */
  screen?: { x: number; y: number };
  after: FurniturePlacement;
}

/** A desk's Shape and Legs. `model` null: the piece is no desk, and has neither. */
export function useDeskFields(item: FurniturePlacement, model: Extract<FurnitureModel, { kind: "desk" }> | null, { config, actions }: CardSource): Field[] {
  const { t } = useTranslation();
  const [looking, setLooking] = useState<Looking | null>(null);
  // The height the desk had before its legs lifted, which other legs put it back to.
  const [stood, setStood] = useState<number | undefined>(undefined);
  if (!model) return [];

  const locked = !!item.locked;
  // As it is drawn: a corner an older build made too small for its wing is a straight desk until it is picked again.
  const shape = drawnShape(item);
  const legs = resolveDeskStyle(item)?.legs ?? DESK_LEGS.FRAME;
  const kept = looking && samePlace(looking.after, item) ? looking : null;
  const before: FurniturePlacement = kept ? { ...item, ...placeOf(kept.before) } : item;
  const was = kept?.beside ?? [];
  // The room as it was before the first of them, which every shape is worked out from.
  const from: RoomMapConfig = kept ? { ...config, ...(kept.screen && config.tvAnchor && { tvAnchor: { ...config.tvAnchor, ...kept.screen } }), furniture: [...config.furniture.filter((f) => !was.some((w) => w.id === f.id)).map((f) => (f.id === item.id ? before : f)), ...was] } : config;
  const beforeShape = drawnShape(before);

  const back: Reshaped = { patch: { variant: FURNITURE_VARIANTS.DESK, ...placeOf(before) }, joined: null, moved: [], screen: null, strands: false };
  const made = new Map(SHAPES.map((value) => [value, value === beforeShape || value === shape ? back : reshapeDesk(from, before, value)]));

  const reshape = (next: DeskShape) => {
    const one = made.get(next);
    if (!one) return;
    const { patch, joined, moved, screen } = one;
    const changed = new Set([...moved.map((f) => f.id), joined?.id]);
    actions.onUpdateDesk(item.id, patch, { remove: joined?.id, put: [...was.filter((f) => !changed.has(f.id)), ...moved], screen: screen ?? kept?.screen });
    const { tvAnchor: tv } = from;
    setLooking({ before, beside: from.furniture.filter((f) => changed.has(f.id)), screen: screen && tv ? { x: tv.x, y: tv.y } : undefined, after: { ...item, ...patch } });
  };

  const relegged = (next: DeskLegs) => {
    if (next === DESK_LEGS.LIFT) setStood(item.topMeters);
    const lowered = legs === DESK_LEGS.LIFT && item.topMeters !== stood ? { topMeters: stood } : {};
    actions.onUpdateDesk(item.id, { variant: FURNITURE_VARIANTS.DESK, deskLegs: next === DESK_LEGS.FRAME ? undefined : next, ...lowered });
  };

  const shapeName = (value: DeskShape) => t(`roomMap:inspector.deskShape.${value}`);
  /** What a pick takes in, has no room for or leaves without a top is said before it is made. */
  const optionName = (value: DeskShape) => {
    const [one, shape] = [made.get(value), shapeName(value)];
    if (!one) return t("roomMap:inspector.deskNoRoom", { shape });
    if (one.joined) return t("roomMap:inspector.deskJoins", { shape });
    return one.strands ? t("roomMap:inspector.deskStrandsLight", { shape }) : shape;
  };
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
        label: optionName(value),
        disabled: !made.get(value),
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
      onChange: (next) => relegged(next as DeskLegs),
    },
  ];
}
