import { useState } from "react";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";
import { IconLedScreen } from "@/shared/ui/icons";

import { closePreview, openPreview } from "../previewApi";
import { previewOpenFailure, type PreviewOpenFailure } from "../previewOpenFailure";
import { adoptPreviewSession, usePreviewOn } from "../state/previewSessionStore";
import styles from "./ScreenSwitch.module.css";

interface ScreenSwitchProps {
  /** The compact title bar has room for the icon alone. */
  compact: boolean;
  /** LED Setup is open: what the switch turned on waits until it closes. */
  held: boolean;
  onOpenFailed: (failure: PreviewOpenFailure) => void;
}

/** "Show on screen": the LEDs and the test pictures on the lit screen. Off at every launch. */
export function ScreenSwitch({ compact, held, onOpenFailed }: ScreenSwitchProps) {
  const { t } = useTranslation();
  const on = usePreviewOn();
  const [busy, setBusy] = useState(false);
  const label = t("preview:switch.label");

  const press = async (fromKeyboard: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      if (on) {
        adoptPreviewSession((await closePreview()).session);
        return;
      }
      const result = await openPreview({ focusPopup: fromKeyboard });
      adoptPreviewSession(result.session);
      const failure = previewOpenFailure(result);
      if (failure !== null) onOpenFailed(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={held ? t("preview:switch.held") : compact ? label : t("preview:switch.hint")}
      data-tauri-drag-region="false"
      className={cx(styles.button, compact && styles.compact)}
      // A press of Enter or Space is a click with no detail.
      onClick={(event) => void press(event.detail === 0)}
      data-testid="screen-switch"
    >
      <IconLedScreen />
      {compact ? null : <span aria-hidden>{label}</span>}
    </button>
  );
}
