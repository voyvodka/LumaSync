import { useEffect, useRef } from "react";

import type { FurnitureType, FurnitureVariant } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";

import { usePaletteKeys } from "../../state/usePaletteKeys";
import styles from "./ModelGrid.module.css";

/** Drawn from the 3D models by `scripts/build/model-pictures.mjs`. Files of their own: inlined, all of them were text
 *  in the card's chunk. */
const PICTURES = import.meta.glob<string>("./modelPictures/*.webp", { eager: true, query: "?no-inline", import: "default" });
export const modelPicture = (type: FurnitureType, variant: FurnitureVariant): string | undefined => PICTURES[`./modelPictures/${type}-${variant}.webp`];

const AUTO = "auto";
const TILE_PX = 88;
const GAP_PX = 4;
/** One row for a few, and four in a row for more. */
const columnsOf = (count: number) => (count <= 3 ? count : 4);

/** The popover's width round so many models: its padding and its border on both sides. */
export const modelGridWidth = (count: number) => {
  const columns = Math.max(columnsOf(count), 3);
  return columns * TILE_PX + (columns - 1) * GAP_PX + 18;
};

/** The models of a kind of furniture, each as a picture of it over its name. The first goes back to what the piece's
 *  size and what stands round it say. */
export function ModelGrid({ type, models, picked, auto, onPick }: { type: FurnitureType; models: readonly { variant: FurnitureVariant; name: string }[]; picked: FurnitureVariant | undefined; auto: string; onPick: (variant: FurnitureVariant | undefined) => void }) {
  const gridRef = useRef<HTMLDivElement | null>(null);
  const columns = columnsOf(models.length);
  const ids = models.map(({ variant }) => variant as string);
  const { tileProps } = usePaletteKeys([[AUTO], ...Array.from({ length: Math.ceil(ids.length / columns) }, (_, row) => ids.slice(row * columns, (row + 1) * columns))]);
  // As a list opens: on what is picked, so the arrows go on from there.
  useEffect(() => gridRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true }), []);

  return (
    <div ref={gridRef} className={styles.grid} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }} data-testid="model-grid">
      <button type="button" {...tileProps(AUTO)} className={cx(styles.tile, styles.auto)} aria-pressed={picked === undefined} onClick={() => onPick(undefined)}>
        {auto}
      </button>
      {models.map(({ variant, name }) => (
        <button key={variant} type="button" {...tileProps(variant)} className={styles.tile} aria-pressed={picked === variant} onClick={() => onPick(variant)}>
          <img className={styles.picture} src={modelPicture(type, variant)} alt="" width={72} height={49} draggable={false} />
          {name}
        </button>
      ))}
    </div>
  );
}
