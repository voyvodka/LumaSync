import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { FIXTURE_ORDER, type LampFamily } from "@/features/room-view/model/lampFamily";
import { findLooks } from "@/features/room-view/model/lampModels";
import { cx } from "@/shared/lib/cx";

import { usePaletteKeys } from "../../state/usePaletteKeys";
import { FAMILY_KEY } from "../view/viewLightLabel";
import { modelGridWidth } from "./ModelGrid";
import styles from "./LampGrid.module.css";
import { LampGlyph } from "./LampGlyph";
import { lampPicture } from "./pictures";

const COLUMNS = 4;
const DEVICES_FROM = FIXTURE_ORDER.indexOf("headset");
const DEVICES_FIRST = [...FIXTURE_ORDER.slice(DEVICES_FROM), ...FIXTURE_ORDER.slice(0, DEVICES_FROM)];
const AUTO = "auto";

/** The width that has its tiles as wide as the furniture's, the scrollbar beside them. */
export const LAMP_GRID_PX = modelGridWidth(COLUMNS) + 8;

/** Its model lit, or its drawing until there is one. */
function LampPicture({ look }: { look: LampFamily }) {
  const picture = lampPicture(look);
  if (!picture) return <LampGlyph look={look} />;
  return <img className={styles.picture} src={picture} alt="" width={72} height={49} draggable={false} />;
}

/** The looks a lamp can have, each lit in a small picture, with a field that finds one by its name or by the lamp's model. The
 *  first goes back to what the bridge says. */
export function LampGrid({ picked, said, isSaid = true, isDevice = false, onPick }: { picked: LampFamily | null; said: LampFamily | null; /** Something else than the user can say what it is. */ isSaid?: boolean; /** Of a light that is most often no lamp: what stands on a desk comes first. */ isDevice?: boolean; onPick: (look: LampFamily | null) => void }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const gridRef = useRef<HTMLDivElement | null>(null);
  const noneId = useId();
  const found = findLooks(query, isDevice ? DEVICES_FIRST : FIXTURE_ORDER, (look) => t(FAMILY_KEY[look]));
  const hasAuto = isSaid && query.trim() === "";
  const looks = found.map(({ look }) => look);
  const rows = [...(hasAuto ? [[AUTO]] : []), ...Array.from({ length: Math.ceil(looks.length / COLUMNS) }, (_, i) => looks.slice(i * COLUMNS, (i + 1) * COLUMNS))];
  const { tileProps } = usePaletteKeys(rows);

  return (
    <div className={styles.body}>
      <input
        className={styles.search}
        type="text"
        autoFocus
        value={query}
        placeholder={t("roomMap:inspector.lampSearch")}
        aria-label={t("roomMap:inspector.lampSearch")}
        aria-describedby={found.length === 0 ? noneId : undefined}
        spellCheck={false}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            gridRef.current?.querySelector<HTMLElement>('button[tabindex="0"]')?.focus();
          } else if (event.key === "Enter" && query.trim() !== "" && looks[0]) {
            // Picking hands focus to the button that opened this, which the same press would open again.
            event.preventDefault();
            onPick(looks[0]);
          }
        }}
      />
      <div ref={gridRef} className={styles.grid} data-testid="lamp-grid">
        {hasAuto && (
          <button type="button" {...tileProps(AUTO)} className={cx(styles.tile, styles.auto)} aria-pressed={picked === null} onClick={() => onPick(null)}>
            {said && <LampPicture look={said} />}
            <span className={styles.name}>{said ? t("roomMap:inspector.modelAuto", { model: t(FAMILY_KEY[said]) }) : t("roomMap:inspector.hueModelAutoUnknown")}</span>
          </button>
        )}
        {found.map(({ look, models }) => {
          const model = models[0] && `${models[0].brand} ${models[0].name}`;
          return (
            <button key={look} type="button" {...tileProps(look)} className={styles.tile} aria-pressed={picked === look} title={models.map(({ brand, name }) => `${brand} ${name}`).join("\n") || undefined} onClick={() => onPick(look)}>
              <LampPicture look={look} />
              <span className={styles.name}>{t(FAMILY_KEY[look])}</span>
              {model && <span className={styles.model}>{model}</span>}
            </button>
          );
        })}
        {found.length === 0 && (
          <p id={noneId} className={styles.none} role="status">
            {t("roomMap:inspector.lampSearchNone")}
          </p>
        )}
      </div>
    </div>
  );
}
