import type { LightLook } from "@/shared/contracts/lightAreas";

import { AreaVeil } from "./AreaVeil";
import styles from "./ScreenDrawing.module.css";

interface Props {
  /** Of the picked lamp, one for each of its parts. */
  looks: readonly LightLook[];
  aspect: number;
  label: string;
}

/** The followed screen with a picture on it, bright where the lamp takes its colour from. */
export function ScreenDrawing({ looks, aspect, label }: Props) {
  return (
    <div className={styles.screen} style={{ aspectRatio: aspect }} role="img" aria-label={label} data-testid="light-area-drawing">
      <div className={styles.sky} />
      <svg className={styles.hills} viewBox="0 0 160 90" preserveAspectRatio="none" aria-hidden>
        <path className={styles.far} d="M0 66 32 40 53 62 88 41 118 60 160 47V90H0Z" />
        <path className={styles.near} d="M0 78 40 68 84 76 126 66 160 74V90H0Z" />
      </svg>
      <AreaVeil looks={looks} aspect={aspect} />
    </div>
  );
}
