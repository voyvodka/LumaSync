import type { ComponentPropsWithRef, PointerEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";
import { IconOpenExternal } from "@/shared/ui/icons";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import styles from "./SettingRow.module.css";

interface SettingRowProps {
  label: string;
  /** What the setting does, behind an ⓘ beside its name. */
  hint?: string;
  /** Before the name. */
  lead?: ReactNode;
  /** The row is one of several to choose from, by its name. */
  pick?: { picked: boolean; onPick: () => void };
  /** What it is set to, beside the name, when the control on the right does not show it. */
  value?: ReactNode;
  control?: ReactNode;
  /** The control takes the rest of the line, for one whose content changes width. */
  controlFills?: boolean;
  /** A result or a failure that belongs to this row, under it. */
  children?: ReactNode;
  testId?: string;
}

/** A value cut by its ellipsis says the whole of it on hover, as a cut notice does. */
function titleWhenCut({ currentTarget: value }: PointerEvent<HTMLElement>) {
  if (value.scrollWidth > value.clientWidth) value.title = value.textContent ?? "";
  else value.removeAttribute("title");
}

/** One setting: its name, its control on the right, and whatever it has to say under it. */
export function SettingRow({ label, hint, lead, pick, value, control, controlFills = false, children, testId }: SettingRowProps) {
  const { t } = useTranslation();
  return (
    <div className={styles.row} data-testid={testId}>
      <div className={styles.line}>
        <span className={styles.label}>
          <span className={styles.labelLine}>
            {pick ? (
              <button type="button" className={styles.pick} aria-pressed={pick.picked} onClick={pick.onPick}>
                {lead}
                <span className={styles.name}>{label}</span>
              </button>
            ) : (
              <>
                {lead}
                <span className={styles.name}>{label}</span>
              </>
            )}
            {hint && <InfoTip label={t("common:hintFor", { label })}>{hint}</InfoTip>}
          </span>
        </span>
        {value !== undefined && (
          <span className={styles.value} data-selectable onPointerEnter={titleWhenCut}>
            {value}
          </span>
        )}
        <span className={cx(styles.control, controlFills && styles.fills)}>{control}</span>
      </div>
      {children}
    </div>
  );
}

/** A quiet secondary action: grey at rest, warm on hover. `primary` is the page's one amber
 *  action, the thing to do next. */
export function RowButton({
  className,
  type = "button",
  primary = false,
  ...rest
}: ComponentPropsWithRef<"button"> & { primary?: boolean }) {
  return <button type={type} className={cx(styles.action, primary && styles.primary, className)} {...rest} />;
}

interface RowLinkProps {
  href: string;
  label: string;
  testId: string;
}

/** Opens in the system browser through the opener plugin's link handler. */
export function RowLink({ href, label, testId }: RowLinkProps) {
  const { t } = useTranslation();
  return (
    <a className={styles.action} href={href} target="_blank" rel="noreferrer noopener" data-testid={testId}>
      {label}
      <IconOpenExternal />
      <span className="sr-only"> ({t("common:opensInBrowser")})</span>
    </a>
  );
}

/** A line under the row: a result read once (`status`) or a failure (`error`). */
export function RowNote({ tone, children, testId }: { tone: "status" | "error"; children: ReactNode; testId?: string }) {
  return (
    <p
      className={cx(styles.note, tone === "error" && styles.error)}
      role={tone === "error" ? "alert" : "status"}
      aria-live={tone === "error" ? undefined : "polite"}
      data-testid={testId}
      data-selectable={tone === "error" || undefined}
    >
      {children}
    </p>
  );
}

export const rowStyles = styles;
