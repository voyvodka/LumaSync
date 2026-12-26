import { type ReactNode, type Ref, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";
import { withoutHalves } from "@/shared/lib/wholeText";
import { Callout, type CalloutAction, type CalloutTone } from "@/shared/ui/Callout/Callout";

import { leaveField } from "../leaveField";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import styles from "./DockParts.module.css";

/** A name that reads as text at rest and edits in place: Enter or leaving keeps it, Esc puts it
 *  back and leaves, and an empty one returns to what it was. */
export function NameField({
  value: shown,
  label,
  first = false,
  onCommit,
}: {
  value: string;
  label: string;
  /** Takes focus when the card opens from the keyboard. */
  first?: boolean;
  onCommit: (name: string) => void;
}) {
  const [draft, setDraft] = useState(shown);
  const [editing, setEditing] = useState(false);
  // Leaving on Esc blurs, and a blur keeps what was typed.
  const givenUp = useRef(false);
  if (!editing && draft !== shown) setDraft(shown);

  const commit = () => {
    setEditing(false);
    if (givenUp.current) return;
    const trimmed = draft.trim();
    if (!trimmed) {
      setDraft(shown);
      return;
    }
    if (trimmed !== shown) onCommit(trimmed);
  };

  // The box and line arrive as the number fields' do: a tint, and an amber line opening from the middle.
  return (
    <span className={cx(styles.nameBox, editing && styles.nameEditing)}>
    <input
      type="text"
      className={styles.name}
      aria-label={label}
      title={shown}
      value={draft}
      spellCheck={false}
      data-dock-first={first || undefined}
      onFocus={(e) => {
        givenUp.current = false;
        setEditing(true);
        // Typing replaces the name, as it replaces a number.
        e.currentTarget.select();
      }}
      onChange={(e) => {
        setEditing(true);
        setDraft(withoutHalves(e.target.value));
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        } else if (e.key === "Escape") {
          givenUp.current = true;
          setDraft(shown);
          setEditing(false);
          leaveField(e.currentTarget);
        }
      }}
    />
    </span>
  );
}

/** A Hue light or zone as a disc: a light as it is drawn from above, a zone filled with its colour,
 *  and a light the bridge no longer reports as a dashed ring. */
export function Disc({ fill, ring, ghost = false, children }: { fill?: string; ring?: string; ghost?: boolean; children?: ReactNode }) {
  return (
    <span
      className={cx(styles.disc, ghost && styles.discGhost)}
      style={{ background: ghost ? undefined : fill, boxShadow: ring ? `0 0 0 2px ${ring}` : undefined }}
    >
      {children}
    </span>
  );
}

/** A one-line note in a row: the short word on the line, the full sentence as its tooltip. */
export function Note({
  tone,
  title,
  action,
  ref,
  children,
}: {
  tone: CalloutTone;
  title?: string;
  action?: CalloutAction;
  ref?: Ref<HTMLSpanElement>;
  children: ReactNode;
}) {
  return (
    <span ref={ref} className={styles.note} title={title}>
      <Callout tone={tone} announce={false} action={action} className={styles.noteCallout}>
        {children}
      </Callout>
    </span>
  );
}

/** What a field does, behind an ⓘ beside its name; `id` is where the field finds it to be described by. */
export function Tip({ about, id, children }: { about: string; id?: string; children: string }) {
  const { t } = useTranslation();
  return (
    <>
      <InfoTip label={t("common:hintFor", { label: about })}>{children}</InfoTip>
      {id && (
        <span id={id} hidden>
          {children}
        </span>
      )}
    </>
  );
}
