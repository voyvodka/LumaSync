import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { SceneKind } from "@/shared/contracts/preview";
import { Stage } from "@/shared/ui/Stage/Stage";

import { stopPreviewScene } from "../previewApi";
import styles from "./PictureCard.module.css";
import { PICTURE_NAMES, PictureSwatch } from "./PictureSwatch";

/** In the mode's stage's place while a test picture has the lights: its sliders would do nothing. */
export function PictureCard({ kind, dense = false }: { kind: SceneKind; dense?: boolean }) {
  const { t } = useTranslation();
  const [stopping, setStopping] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);

  // The card goes with the picture; a focus on its button moves to the mode that is back.
  useLayoutEffect(() => {
    const card = cardRef.current;
    return () => {
      if (!card?.contains(document.activeElement)) return;
      const page = card.closest("[data-lights]");
      requestAnimationFrame(() => {
        const back = page?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ?? page?.querySelector<HTMLElement>("[data-power]");
        back?.focus({ preventScroll: true });
      });
    };
  }, []);

  const stop = () => {
    if (stopping) return;
    setStopping(true);
    void stopPreviewScene().finally(() => setStopping(false));
  };

  return (
    <Stage dense={dense} testId="picture-card">
      <div ref={cardRef} className={styles.card} data-dense={dense || undefined}>
        <PictureSwatch kind={kind} className={styles.swatch} />
        <span className={styles.text} role="status">
          <span className={styles.name}>{t(PICTURE_NAMES[kind])}</span>
          <span className={styles.about}>{t("preview:pictures.playing")}</span>
        </span>
        <button type="button" className={styles.stop} onClick={stop} aria-busy={stopping || undefined} data-testid="picture-card-stop">
          {t("preview:pictures.stopPlaying")}
        </button>
      </div>
    </Stage>
  );
}
