import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { huePairingErrorDescriptionKey } from "@/features/hue/model/hueBridgeCardState";
import type { UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";
import { HUE_STATUS, type HueBridgeSummary } from "@/shared/contracts/hue";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";

import { isShown, pairingOf } from "../model/bridgePairing";
import styles from "./AddLight.module.css";
import { BridgeDrawing } from "./drawings";

interface BridgeButtonProps {
  hue: UseHueOnboardingResult;
  bridge: HueBridgeSummary;
  /** It is paired, and its areas are read. */
  onPaired: () => void;
  /** Another bridge is shown now, or none. */
  onGone: () => void;
}

/** What Signify's terms ask for has to be there long enough to be read, also where the button was pressed at once. */
const READ_FOR_MS = 2_000;

/** The bridge and the button on it. The app sees the press by itself, for a minute. */
export function BridgeButton({ hue, bridge, onPaired, onGone }: BridgeButtonProps) {
  const { t } = useTranslation();
  const pairing = pairingOf(hue, bridge);
  const paired = pairing === "paired";
  const openedAt = useRef(Date.now());
  const latest = useRef({ onPaired, onGone });
  latest.current = { onPaired, onGone };
  useEffect(() => {
    if (!paired) return;
    const timer = setTimeout(() => latest.current.onPaired(), Math.max(0, READ_FOR_MS - (Date.now() - openedAt.current)));
    return () => clearTimeout(timer);
  }, [paired]);

  const shown = isShown(hue, bridge);
  const wasShown = useRef(false);
  useEffect(() => {
    if (shown) wasShown.current = true;
    else if (wasShown.current) latest.current.onGone();
  }, [shown]);

  const code = hue.status?.code;
  const isOver = pairing === "over";
  let says: ReactNode = t("setup:bridge.press");
  let why: string | null = null;
  if (isOver) {
    const timedOut = code === HUE_STATUS.PAIRING_LINK_BUTTON_NOT_PRESSED;
    const described = huePairingErrorDescriptionKey(code);
    says = t(timedOut ? "hue:state.pairingTimedOut" : "hue:state.pairingFailed");
    if (!timedOut) why = described === null ? t("hue:channelMap.state.unreachableBody") : t(described);
  }
  return (
    <div className={styles.bridge} data-testid="bridge-button" data-over={isOver || undefined}>
      <span className={styles.bridgePicture}>
        <BridgeDrawing size={132} />
        {isOver ? null : <BridgeRing />}
      </span>
      <p className={styles.bridgeSays} role="status" data-testid="bridge-says">
        {says}
      </p>
      {why === null ? null : <p className={styles.bridgeWhy}>{why}</p>}
      {isOver ? (
        <RowButton primary onClick={() => void hue.pair(bridge.id)} data-testid="bridge-again">
          {t("hue:pair.tryAgain")}
        </RowButton>
      ) : null}
      <p className={styles.safety}>{t("hue:pair.safetyNote")}</p>
    </div>
  );
}

/** Round the button, and shorter as the minute goes. */
function BridgeRing() {
  return (
    <svg className={styles.ring} viewBox="0 0 80 80" width={132} height={132} aria-hidden="true">
      <circle cx="40" cy="44" r="19" pathLength="1" />
    </svg>
  );
}
