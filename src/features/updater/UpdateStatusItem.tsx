import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";
import { usePresence } from "@/shared/lib/usePresence";
import { IconDownload } from "@/shared/ui/icons";
import { useUpdaterActions, useUpdaterState, type UpdaterSnapshot } from "./UpdaterProvider";
import styles from "./UpdateStatusItem.module.css";

// A primitive, so a download's progress ticks never re-render it.
const selectOffered = (snapshot: UpdaterSnapshot) =>
  snapshot.state.status === "available" && !snapshot.isModalOpen ? snapshot.state.update.version : null;

/**
 * An update that is ready but not on screen — found in the background, or put off with "Later".
 * A quiet item instead of a prompt over the window; pressing it opens the prompt. It says so in the
 * full window's status bar; compact has none, so there it is an arrow in the title bar.
 */
export function UpdateStatusItem({ look }: { look: "statusBar" | "titleBar" }) {
  const { t } = useTranslation();
  const version = useUpdaterState(selectOffered);
  const { showUpdate } = useUpdaterActions();
  // Kept while it fades out, so it leaves saying what it said.
  const lastRef = useRef(version);
  if (version !== null) lastRef.current = version;
  const { mounted, leaving } = usePresence(version !== null, 300);
  if (!mounted || lastRef.current === null) return null;
  const shown = lastRef.current;
  return (
    <button
      type="button"
      className={cx(styles.item, look === "titleBar" && styles.arrow, leaving && styles.leaving)}
      data-tauri-drag-region="false"
      onClick={showUpdate}
      aria-label={t("updater:statusItem.aria", { version: shown })}
      title={t("updater:statusItem.aria", { version: shown })}
      data-testid="update-status-item"
    >
      {look === "titleBar" ? (
        <IconDownload />
      ) : (
        <>
          <span aria-hidden="true">●</span>
          {t("updater:statusItem.label", { version: shown })}
        </>
      )}
    </button>
  );
}
