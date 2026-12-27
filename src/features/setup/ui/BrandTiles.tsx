import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { tileName, type BrandTile, type BrandTileList } from "../model/brandCatalogue";
import styles from "./AddLight.module.css";
import { BrandDrawing } from "./brandDrawings";

interface BrandTilesProps {
  tiles: BrandTileList;
  isWhole: boolean;
  onWhole: () => void;
  onPick: (tile: BrandTile) => void;
}

/** The brands there are to add, by their name and what their light looks like. */
export function BrandTiles({ tiles: { first, rest }, isWhole, onWhole, onPick }: BrandTilesProps) {
  const { t } = useTranslation();
  // The button that was pressed goes, and focus with it.
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const seen = useRef(isWhole);
  useEffect(() => {
    if (isWhole && !seen.current) nextRef.current?.focus();
    seen.current = isWhole;
  }, [isWhole]);
  const shown = isWhole ? [...first, ...rest] : first;
  return (
    <>
      <ul className={styles.tiles} data-testid="brand-tiles">
        {shown.map((tile) => (
          <li key={tile}>
            <button ref={tile === rest[0] ? nextRef : undefined} type="button" className={styles.tile} onClick={() => onPick(tile)} data-testid={`brand-${tile}`}>
              <BrandDrawing tile={tile} />
              <span>{tileName(tile, t)}</span>
            </button>
          </li>
        ))}
      </ul>
      {!isWhole && rest.length > 0 ? (
        <button type="button" className={styles.link} onClick={onWhole} data-testid="brands-more">
          {t("setup:brands.more")} <span aria-hidden="true">›</span>
        </button>
      ) : null}
    </>
  );
}
