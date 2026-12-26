import { looksWith } from "../model/lookStep";
import { AreaVeil } from "./AreaVeil";
import { type LampHeld, LookPad } from "./LookPad";
import styles from "./ScreenDrawing.module.css";

interface Props extends LampHeld {
  aspect: number;
  shareByHand: number;
  label: string;
  /** Where the real screen cannot be drawn on, the drawing is dragged. */
  onStep?: (step: NonNullable<LampHeld["step"]>, isLetGo: boolean) => void;
}

/** The followed screen with a picture on it, bright where the lamp takes its colour from. */
export function ScreenDrawing({ onStep, ...lamp }: Props) {
  const { areas, step, aspect, shareByHand, label } = lamp;
  const film = (
    <>
      <div className={styles.sky} />
      <svg className={styles.hills} viewBox="0 0 160 90" preserveAspectRatio="none" aria-hidden>
        <path className={styles.far} d="M0 66 32 40 53 62 88 41 118 60 160 47V90H0Z" />
        <path className={styles.near} d="M0 78 40 68 84 76 126 66 160 74V90H0Z" />
      </svg>
    </>
  );
  if (onStep) {
    return (
      <div className={styles.screen} style={{ aspectRatio: aspect }} data-testid="light-area-drawing">
        <LookPad {...lamp} onStep={onStep} isControl>
          {film}
        </LookPad>
      </div>
    );
  }
  return (
    <div className={styles.screen} style={{ aspectRatio: aspect }} role="img" aria-label={label} data-testid="light-area-drawing">
      {film}
      <AreaVeil looks={looksWith(areas, step, shareByHand)} aspect={aspect} />
    </div>
  );
}
