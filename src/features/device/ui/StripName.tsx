import { useId, useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { changeLight } from "@/features/lights/state/lightCommands";
import { UPDATE_LIGHT_STATUS } from "@/shared/contracts/lights";
import { useNameDraft } from "@/shared/lib/useNameDraft";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowNote } from "@/shared/ui/SettingRow/SettingRow";

import styles from "./StripPage.module.css";

/** Longest name a strip keeps, in characters as the user sees them; Rust cuts it there. */
const STRIP_NAME_MAX = 40;

interface StripNameProps {
  stripId: string;
  /** The name as shown: the user's, or the device's until renamed. */
  name: string;
  /** Whether `name` is the user's; a device's name opens the field empty for a new one. */
  renamed: boolean;
  headingId: string;
  /** For a page that puts focus back on its heading. */
  headingRef?: Ref<HTMLHeadingElement>;
  /** What the light is, before its name. */
  mark?: ReactNode;
}

/**
 * The strip's name as the page heading, renamed in place: pressing it turns it into a field, Enter
 * or leaving the field keeps what was typed, Esc puts the name back. The field holds the heading's
 * size so the row below never moves.
 */
export function StripName({ stripId, name, renamed, headingId, headingRef, mark }: StripNameProps) {
  const { t } = useTranslation();
  const hintId = useId();
  const [failed, setFailed] = useState(false);
  const { editing, open, buttonRef, field } = useNameDraft(renamed ? name : "", STRIP_NAME_MAX, (draft) => {
    // A blank name clears it, back to the name of its device.
    changeLight(stripId, { name: draft }).then(
      (code) => setFailed(code !== UPDATE_LIGHT_STATUS.UPDATED),
      (error: unknown) => {
        console.error("[LumaSync] renaming the strip failed:", error);
        setFailed(true);
      },
    );
  });

  return (
    <div className={styles.nameBlock}>
      <div className={styles.nameLine}>
        {mark}
        <h1 ref={headingRef} id={headingId} tabIndex={headingRef ? -1 : undefined} className={styles.title}>
          {editing ? (
            <input
              {...field}
              className={styles.nameInput}
              placeholder={name}
              aria-label={t("device:strip.name.rename", { name })}
              aria-describedby={hintId}
              data-testid="strip-name-input"
            />
          ) : (
            name
          )}
        </h1>
        {editing ? null : (
          <button
            ref={buttonRef}
            type="button"
            className={styles.rename}
            aria-label={t("device:strip.name.rename", { name })}
            aria-describedby={hintId}
            onClick={() => {
              setFailed(false);
              open();
            }}
            data-testid="strip-rename"
          >
            <svg viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4">
              <path d="M10.5 2.5l3 3L6 13H3v-3z" strokeLinejoin="round" />
            </svg>
          </button>
        )}
        <span id={hintId} className="sr-only">
          {t("device:strip.name.renameHint")}
        </span>
      </div>
      <Reveal open={failed}>
        <RowNote tone="error" testId="strip-name-failed">
          {t("device:strip.name.saveFailed")}
        </RowNote>
      </Reveal>
    </div>
  );
}
