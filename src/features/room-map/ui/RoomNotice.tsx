import type { CSSProperties, ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Callout } from "@/shared/ui/Callout/Callout";
import { Reveal } from "@/shared/ui/Reveal/Reveal";

import type { RoomNoticeControls } from "../state/useRoomNotice";
import { DOCK_BOTTOM_PX, DOCK_HEIGHT_PX } from "./dock/dockGeometry";
import styles from "./RoomNotice.module.css";

const SLOT = { "--room-notice-bottom": `${DOCK_BOTTOM_PX + DOCK_HEIGHT_PX + 8}px` } as CSSProperties;

/** The room as it is now did not reach the file. */
export function NotSaved({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <Callout tone="error" action={{ label: t("roomMap:persistRetry"), onClick: onRetry }}>
      {t("roomMap:persistError")}
    </Callout>
  );
}

/** What just happened, over the dock where the key hints stand, with at most one press. Read out by the
 *  surface, whose live region outlives the face this one is in. `children` is what goes wrong, under it. */
export function RoomNotice({ notice, hidden = false, onLeave, children }: { notice: RoomNoticeControls; hidden?: boolean; onLeave: () => void; children?: ReactNode }) {
  const { line } = notice;
  return (
    <div className={styles.slot} style={SLOT} data-room-foot="">
      <Reveal open={line !== null && !hidden} appear className={styles.reveal}>
        {line && (
          <div className={styles.line} data-testid="room-notice">
            <span className={styles.text}>{line.text}</span>
            {line.action && (
              <button
                type="button"
                className={styles.press}
                onClick={() => {
                  // The button goes with the line; the keys go back to the room.
                  onLeave();
                  notice.press();
                }}
              >
                {line.action.label}
              </button>
            )}
          </div>
        )}
      </Reveal>
      {children}
    </div>
  );
}
