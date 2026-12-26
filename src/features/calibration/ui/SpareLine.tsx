import { useTranslation } from "react-i18next";

import { usePreference } from "@/features/persistence/preferences";
import { screenDiagonal } from "@/features/room-map/model/screenSize";
import type { Zigzag } from "@/features/strips/model/stripLaps";
import { MAX_ROWS, MIN_ROWS } from "@/features/strips/model/stripTape";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";

import type { ScreenSize, SpareOffer } from "../model/stripLength";
import styles from "./SpareLine.module.css";

interface SpareLineProps {
  /** What does not fit round the screen of the room; null where nothing is offered. */
  offer: SpareOffer | null;
  screen: ScreenSize | null;
  lit: number;
  /** Past the layout, once it was set aside. */
  spare: number;
  /** Of the strip on its second lap. */
  second: number;
  /** It lies to and fro. */
  zigzag: Zigzag | null;
  onSetAside: (fits: number) => void;
  onSpread: () => void;
  onRows: (rows: number) => void;
}

/** Over the dock: how many LEDs each row or lap has, that some of the strip does not fit round the screen, and once it is
 *  set aside, how much of it is. */
export function SpareLine({ offer, screen, lit, spare, second, zigzag, onSetAside, onSpread, onRows }: SpareLineProps) {
  const { t } = useTranslation();
  if (zigzag) return <Rows zigzag={zigzag} onRows={onRows} />;
  if (spare > 0 || second > 0) {
    const laps = second > 0 && t("calibration:setup.lapsValue", { first: lit, second });
    const rest = spare > 0 && (second > 0 ? t("calibration:setup.dark", { count: spare }) : t("calibration:setup.spareValue", { lit, spare }));
    return (
      <div className={styles.line} role="status" data-testid="strip-spare">
        <span className={styles.text}>{[laps, rest].filter(Boolean).join(" · ")}</span>
        {second === 0 && (
          <button type="button" onClick={onSpread} className={styles.quiet}>
            {t("calibration:setup.spread")}
          </button>
        )}
        {spare > 0 && <InfoTip label={t("calibration:setup.spareAbout")}>{t("calibration:setup.spareHint")}</InfoTip>}
      </div>
    );
  }
  return offer && screen ? <Offer offer={offer} screen={screen} onSetAside={onSetAside} /> : null;
}

/** By the lines there are, which can be fewer than were asked for: each press changes what is seen. */
function Rows({ zigzag, onRows }: { zigzag: Zigzag; onRows: (rows: number) => void }) {
  const { t } = useTranslation();
  const { lines, perLine, leds } = zigzag;
  const step = (by: 1 | -1) => {
    for (let rows = lines + by; rows >= MIN_ROWS && rows <= Math.min(MAX_ROWS, leds); rows += by) {
      if (Math.ceil(leds / Math.ceil(leds / rows)) !== lines) return rows;
    }
    return null;
  };
  const [fewer, more] = [step(-1), step(1)];
  return (
    <div className={styles.line} role="group" aria-label={t("calibration:setup.laidRows")} data-testid="strip-rows">
      <button type="button" className={styles.step} disabled={fewer === null} onClick={() => fewer !== null && onRows(fewer)} aria-label={t("calibration:setup.rowsFewer")}>
        −
      </button>
      <span className={styles.text} role="status">
        {t("calibration:setup.rowsValue", { rows: lines, leds: perLine })}
      </span>
      <button type="button" className={styles.step} disabled={more === null} onClick={() => more !== null && onRows(more)} aria-label={t("calibration:setup.rowsMore")}>
        +
      </button>
    </div>
  );
}

function Offer({ offer, screen, onSetAside }: { offer: SpareOffer; screen: ScreenSize; onSetAside: (fits: number) => void }) {
  const { t } = useTranslation();
  const unit = usePreference("roomMapScreenUnit");
  const diagonal = Math.round(screenDiagonal(screen.width, screen.height / screen.width, unit));
  const size = unit === "inch" ? `${diagonal}″` : `${diagonal} cm`;
  return (
    <div className={styles.line} role="status" data-testid="strip-spare-offer">
      <span className={styles.text}>{t("calibration:setup.spareOffer", { size, fits: offer.fits, spare: offer.spare })}</span>
      <button type="button" onClick={() => onSetAside(offer.fits)} className={styles.act}>
        {t("calibration:setup.setAside")}
      </button>
    </div>
  );
}
