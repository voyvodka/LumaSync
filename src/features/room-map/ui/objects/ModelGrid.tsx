import { useEffect, useRef } from "react";

import { cx } from "@/shared/lib/cx";

import { usePaletteKeys } from "../../state/usePaletteKeys";
import styles from "./ModelGrid.module.css";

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

/** The models of a thing, each as a picture of it over its name. With `auto` the first goes back to what its size and
 *  what stands round it say. */
export function ModelGrid<T extends string>({ models, picked, auto, onPick }: { models: readonly { value: T; name: string; picture: string | undefined }[]; picked: T | undefined; auto?: string; onPick: (value: T | undefined) => void }) {
  const gridRef = useRef<HTMLDivElement | null>(null);
  const columns = columnsOf(models.length);
  const ids = models.map(({ value }) => value as string);
  const { tileProps } = usePaletteKeys([...(auto === undefined ? [] : [[AUTO]]), ...Array.from({ length: Math.ceil(ids.length / columns) }, (_, row) => ids.slice(row * columns, (row + 1) * columns))]);
  // As a list opens: on what is picked, so the arrows go on from there.
  useEffect(() => gridRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true }), []);

  return (
    <div ref={gridRef} className={styles.grid} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }} data-testid="model-grid">
      {auto !== undefined && (
        <button type="button" {...tileProps(AUTO)} className={cx(styles.tile, styles.auto)} aria-pressed={picked === undefined} onClick={() => onPick(undefined)}>
          {auto}
        </button>
      )}
      {models.map(({ value, name, picture }) => (
        <button key={value} type="button" {...tileProps(value)} className={styles.tile} aria-pressed={picked === value} onClick={() => onPick(value)}>
          <img className={styles.picture} src={picture} alt="" width={72} height={49} draggable={false} />
          {name}
        </button>
      ))}
    </div>
  );
}
