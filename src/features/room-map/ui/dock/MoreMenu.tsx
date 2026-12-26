import { Fragment, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";
import { IconCheck } from "@/shared/ui/icons";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import { Popover } from "@/shared/ui/Popover/Popover";

import type { Card, Field, MenuVerb } from "./card";
import bar from "./CardParts.module.css";
import { Cell } from "./CardParts";
import { IconChevronUp } from "./dockIcons";
import { IconHang } from "./menuIcons";
import styles from "./MoreMenu.module.css";

/** The fields two to a row: what belongs together side by side, the rest in the order they came. An odd one has a
 *  row of its own and fills it. */
export function fieldRows(fields: readonly Field[]): Field[][] {
  const rows: Field[][] = [];
  let open: Field[] | null = null;
  for (const field of fields) {
    const beside = field.pair ? fields.filter((other) => other.pair === field.pair) : [];
    if (beside.length === 2) {
      if (beside[0] === field) rows.push(beside);
      continue;
    }
    if (open) {
      open.push(field);
      open = null;
    } else rows.push((open = [field]));
  }
  return rows;
}

const GROUPS = ["piece", "away", "lock"] as const satisfies readonly NonNullable<MenuVerb["group"]>[];

const rowsOf = (sheet: HTMLElement | null) => [...(sheet?.querySelectorAll<HTMLButtonElement>("[data-more-row]:not(:disabled)") ?? [])];

/** Everything the bar has no place for, each named; the same button and the same list on every card. */
export function MoreMenu({ card, extra, stopToo }: { card: Card; extra: readonly Field[]; stopToo: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement | null>(null);
  const sheet = useRef<HTMLDivElement | null>(null);
  const byKeys = useRef(false);
  const id = useId();

  // The sheet is at the end of the page, a long way by Tab from the button that opened it.
  useEffect(() => {
    if (!open || !byKeys.current) return;
    const first = rowsOf(sheet.current)[0] ?? sheet.current?.querySelector<HTMLElement>("input:not(:disabled), button:not(:disabled)");
    first?.focus({ preventScroll: true });
  }, [open]);

  const fields = fieldRows([...extra, ...card.more]);
  // A narrow bar has no room for the height's stop, so its words are here.
  const height = stopToo ? card.quick.find((field) => field.kind === "height") : undefined;
  const stop: MenuVerb[] = height?.stop && !height.stop.on ? [{ key: "stop", label: height.stop.title, icon: <IconHang />, disabled: height.disabled, onPress: height.stop.onPress }] : [];
  const verbs = [...stop, ...card.moreVerbs];
  if (fields.length === 0 && verbs.length === 0) return null;
  const groups = GROUPS.map((group) => ({ group, rows: verbs.filter((verb) => (verb.group ?? "piece") === group) })).filter(({ rows }) => rows.length > 0);

  /** Between the rows; from the button, into them. */
  const onRowKeys = (event: KeyboardEvent<HTMLElement>) => {
    const rows = rowsOf(sheet.current);
    const at = rows.indexOf(event.target as HTMLButtonElement);
    if (!open || rows.length === 0 || (at < 0 && event.target !== ref.current)) return;
    const last = rows.length - 1;
    const next = { ArrowDown: at < 0 ? 0 : Math.min(at + 1, last), ArrowUp: at < 0 ? last : Math.max(at - 1, 0), Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    rows[next]!.focus();
  };

  return (
    <>
      <button
        ref={ref}
        type="button"
        className={cx(bar.button, bar.more, open && bar.buttonOpen)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-dock-more=""
        data-testid="dock-more"
        onKeyDown={onRowKeys}
        onClick={(event) => {
          byKeys.current = event.detail === 0;
          setOpen((was) => !was);
        }}
      >
        {t("roomMap:dock.more")}
        <span className={cx(bar.chevron, open && bar.chevronOpen)}>
          <IconChevronUp />
        </span>
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={ref} side="above" width={296} id={id} label={t("roomMap:dock.more")} role="dialog">
        <div ref={sheet} className={styles.sheet} onKeyDown={onRowKeys}>
          {card.note && <p className={styles.note}>{card.note}</p>}
          {card.main && card.mainHint && (
            <span className={styles.about}>
              {card.main.label}
              <InfoTip label={t("common:hintFor", { label: card.main.label })}>{card.mainHint}</InfoTip>
            </span>
          )}
          {fields.length > 0 && (
            <div className={styles.fields}>
              {fields.map((row) => (
                <Fragment key={row[0]!.key}>
                  {row.map((field) => (
                    <Cell key={field.key} field={field} sheet={row.length === 1 ? "whole" : "half"} />
                  ))}
                </Fragment>
              ))}
            </div>
          )}
          {groups.map(({ group, rows }) => (
            <div key={group} className={styles.group} data-group={group}>
              {rows.map((verb) => (
                <button
                  key={verb.key}
                  type="button"
                  className={styles.row}
                  title={verb.title}
                  disabled={verb.disabled}
                  aria-pressed={verb.pressed}
                  data-more-row=""
                  onClick={verb.onPress}
                >
                  <span className={styles.icon} aria-hidden="true">
                    {verb.icon}
                  </span>
                  <span className={styles.word}>{verb.label}</span>
                  {verb.pressed && (
                    <span className={styles.check} aria-hidden="true">
                      <IconCheck />
                    </span>
                  )}
                </button>
              ))}
            </div>
          ))}
        </div>
      </Popover>
    </>
  );
}
