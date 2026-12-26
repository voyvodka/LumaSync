import type { ReactNode } from "react";

import type { StepPicture } from "../model/brandCatalogue";
import styles from "./AddLight.module.css";

/** `over`: what was waited for did not come. */
export type StepLook = "waits" | "done" | "over";

/** Words that stand in the other program just so, in every language. */
const LAN_CONTROL = "LAN Control";
const SDK_SERVER = "SDK Server";
const START_SERVER = "Start Server";

/** A maker's app, with the switch that lets us in. */
const phone = (setting: ReactNode) => (
  <>
    <path d="M48 130V16A12 12 0 0 1 60 4h100a12 12 0 0 1 12 12v114M100 13h20" />
    <path className={styles.quiet} d="M62 36h40M146 36h12M62 56h56M146 56h12M62 116h48M146 116h12" />
    <rect className={styles.plate} x="55" y="70" width="110" height="30" rx="7" />
    {setting}
    <rect className={styles.hot} x="135" y="78" width="24" height="14" rx="7" />
    <circle className={styles.hotFill} cx="152" cy="85" r="4" />
  </>
);

const PICTURES: Record<StepPicture, ReactNode> = {
  phone: phone(
    <text x="63" y="89">
      {LAN_CONTROL}
    </text>,
  ),
  setting: phone(<path className={styles.ink} d="M64 85h48" />),
  button: (
    <>
      <path d="M110 6l52 30v60l-52 30-52-30V36z" />
      <circle className={styles.track} cx="110" cy="66" r="25" />
      <circle className={styles.minute} cx="110" cy="66" r="25" pathLength="1" />
      <path className={styles.ink} d="M110 54v11M102.5 59a10.5 10.5 0 1 0 15 0" />
    </>
  ),
  program: (
    <>
      <rect x="14" y="8" width="192" height="116" rx="9" />
      <path d="M14 30h192" />
      <path className={styles.quiet} d="M14 57h192M26 20h34M26 45h34" />
      <text x="82" y="49">
        {SDK_SERVER}
      </text>
      <path className={styles.hot} d="M82 57h60" />
      <rect className={styles.hot} x="62" y="76" width="96" height="28" rx="7" />
      <text x="110" y="94" textAnchor="middle">
        {START_SERVER}
      </text>
    </>
  ),
  cable: (
    <>
      <path d="M8 82c22 0 18-24 40-24h14M212 22h-52a10 10 0 0 0-10 10v66a10 10 0 0 0 10 10h52" />
      <path className={styles.ink} d="M67 44h28a5 5 0 0 1 5 5v18a5 5 0 0 1-5 5H67a5 5 0 0 1-5-5V49a5 5 0 0 1 5-5zM100 50h15v16h-15" />
      <path className={styles.hot} d="M122 58h.01M129 58h.01M136 58h.01" />
      <rect className={styles.port} x="146" y="47" width="10" height="22" rx="3" />
    </>
  ),
  plug: (
    <>
      <rect x="20" y="28" width="72" height="76" rx="12" />
      <path className={styles.hot} d="M46 60v12M66 60v12" />
      <path className={styles.ink} d="M128 48h26a14 14 0 0 1 14 14v8a14 14 0 0 1-14 14h-26zM128 58h-14M128 74h-14" />
      <path d="M168 66h40" />
    </>
  ),
  computer: (
    <>
      <rect x="70" y="8" width="80" height="116" rx="9" />
      <path className={styles.quiet} d="M86 28h48M86 42h48" />
      <circle className={styles.hot} cx="110" cy="86" r="18" />
    </>
  ),
  count: (
    <>
      <rect x="14" y="52" width="192" height="28" rx="5" />
      <path d="M46 52v28M78 52v28M110 52v28M142 52v28M174 52v28" className={styles.quiet} />
      <path className={styles.lamps} d="M30 66h.01M62 66h.01M94 66h.01M126 66h.01M158 66h.01M190 66h.01" />
    </>
  ),
  chip: (
    <>
      <rect x="82" y="38" width="56" height="56" rx="7" />
      <path d="M82 52H70M82 66H70M82 80H70M138 52h12M138 66h12M138 80h12" />
      <path className={styles.hot} d="M98 65a17 17 0 0 1 24 0M104 72a8.6 8.6 0 0 1 12 0M110 79h.01" />
    </>
  ),
};

interface StepPageProps {
  picture: StepPicture;
  look: StepLook;
  /** One sentence. */
  says: string;
  why?: string | null;
  /** Another way, for whom the first led nowhere. */
  or?: string | null;
  /** The one thing to do, or that it is waited for. */
  children?: ReactNode;
}

/** What a light wants before it can be lit, whatever its brand asks: a drawing, a sentence, and what comes of it. */
export function StepPage({ picture, look, says, why, or, children }: StepPageProps) {
  return (
    <div className={styles.bridge} data-testid="step" data-look={look} data-picture={picture}>
      <svg className={styles.picture} viewBox="0 0 220 132" width="220" height="132" aria-hidden="true">
        {PICTURES[picture]}
        {look === "done" ? (
          <>
            <circle className={styles.doneDisc} cx="166" cy="108" r="17" />
            <path className={styles.doneTick} d="M158.5 108.5l5 5 9.5-10" />
          </>
        ) : null}
      </svg>
      <p className={styles.bridgeSays} role="status" data-testid="step-says">
        {says}
      </p>
      {why ? (
        <p className={styles.bridgeWhy} aria-live="polite">
          {why}
        </p>
      ) : null}
      {or ? (
        <p className={styles.bridgeWhy} aria-live="polite" data-testid="step-or">
          {or}
        </p>
      ) : null}
      {children ? <div className={styles.stepActs}>{children}</div> : null}
    </div>
  );
}
