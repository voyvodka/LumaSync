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
 * A quiet arrow in the title bar instead of a prompt over the window; pressing it opens the prompt.
 */
export function UpdateStatusItem() {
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
      className={cx(styles.item, leaving && styles.leaving)}
      data-tauri-drag-region="false"
      onClick={showUpdate}
      aria-label={t("updater:statusItem.aria", { version: shown })}
      title={t("updater:statusItem.aria", { version: shown })}
      data-testid="update-status-item"
    >
      <IconDownload />
    </button>
  );
}
