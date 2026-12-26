import { useTranslation } from "react-i18next";

import { usePreference } from "@/features/persistence/preferences";
import { screenDiagonal } from "@/features/room-map/model/screenSize";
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
  onSetAside: (fits: number) => void;
  onSpread: () => void;
}

/** Over the dock: that some of the strip does not fit round the screen, and once it is set aside, how much of it is. */
export function SpareLine({ offer, screen, lit, spare, onSetAside, onSpread }: SpareLineProps) {
  const { t } = useTranslation();
  if (spare > 0) {
    return (
      <div className={styles.line} role="status" data-testid="strip-spare">
        <span className={styles.text}>{t("calibration:setup.spareValue", { lit, spare })}</span>
        <button type="button" onClick={onSpread} className={styles.quiet}>
          {t("calibration:setup.spread")}
        </button>
        <InfoTip label={t("calibration:setup.spareAbout")}>{t("calibration:setup.spareHint")}</InfoTip>
      </div>
    );
  }
  return offer && screen ? <Offer offer={offer} screen={screen} onSetAside={onSetAside} /> : null;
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
