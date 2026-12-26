import { useTranslation } from "react-i18next";

import { tileName, type BrandTile } from "../model/brandCatalogue";
import styles from "./AddLight.module.css";
import { BrandDrawing } from "./brandDrawings";

/** Every brand there is to add, by its name and what its light looks like. */
export function BrandTiles({ tiles, onPick }: { tiles: readonly BrandTile[]; onPick: (tile: BrandTile) => void }) {
  const { t } = useTranslation();
  return (
    <ul className={styles.tiles} data-testid="brand-tiles">
      {tiles.map((tile) => (
        <li key={tile}>
          <button type="button" className={styles.tile} onClick={() => onPick(tile)} data-testid={`brand-${tile}`}>
            <BrandDrawing tile={tile} />
            <span>{tileName(tile, t)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
