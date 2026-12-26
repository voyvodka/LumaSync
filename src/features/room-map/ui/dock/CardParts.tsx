import { type CSSProperties, type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";
import { formatNumber } from "@/shared/lib/formatNumber";
import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import { PickerList } from "@/shared/ui/PickerList/PickerList";

import { DecimalField } from "../DecimalField";
import type { Card, Field, HeightField, LeadVerb, Main, StickField, Verb } from "./card";
import styles from "./CardParts.module.css";
import { IconChevronUp } from "./dockIcons";
import { NameField } from "./DockParts";
import { DockPicker } from "./DockPicker";

/** A light or a strip as a card's mark: its icon a step up from the 16 px it is drawn at. */
export function IconMark({ colour = "var(--lm-ink-dim)", children }: { colour?: string; children: ReactNode }) {
  return (
    <span className={styles.iconMark} style={{ color: colour }}>
      {children}
    </span>
  );
}

/** A height as a number: typed whole, or dragged across. Empty goes back to the app's own, where it has one. */
export function HeightNumber({ field, describedBy, className }: { field: StickField; describedBy?: string; className?: string }) {
  const stepped = useRef(false);
  const commit = (metres: number | undefined, scrubbed = false) => {
    if (metres === undefined) {
      field.fallback?.onRestore();
      return;
    }
    field.onChange(metres, { stop: false, held: scrubbed && stepped.current, typed: !scrubbed });
    if (scrubbed) stepped.current = true;
  };
  const onScrubEnd = () => {
    stepped.current = false;
    field.onRelease?.();
  };
  const shared = { label: field.label, unit: "m", min: field.min, max: field.max, disabled: field.disabled, describedBy, boxed: true, className, onScrubEnd, onCommit: commit };
  return field.fallback ? (
    <DecimalField {...shared} optional value={field.fallback.inUse ? undefined : field.value} placeholder={formatNumber(field.value, 2)} />
  ) : (
    <DecimalField {...shared} value={field.value} />
  );
}

function HeightControl({ field, describedBy }: { field: HeightField; describedBy?: string }) {
  const { t } = useTranslation();
  const stepped = useRef(false);
  const share = ((field.value - field.min) / Math.max(1e-6, field.max - field.min)) * 100;
  const release = () => {
    stepped.current = false;
    field.onRelease?.();
  };
  return (
    <>
      <HeightNumber field={field} describedBy={describedBy} className={styles.heightNumber} />
      <input
        type="range"
        className={styles.range}
        style={{ "--fill": `${Math.min(100, Math.max(0, share))}%` } as CSSProperties}
        aria-label={t("roomMap:inspector.hueHeightAriaLabel")}
        aria-valuetext={field.valueText ?? `${formatNumber(field.value, 2)} m`}
        aria-describedby={describedBy}
        min={field.min}
        max={field.max}
        step={0.01}
        value={field.value}
        disabled={field.disabled}
        onChange={(event) => {
          field.onChange(Number(event.target.value), { stop: false, held: stepped.current, typed: false });
          stepped.current = true;
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onKeyUp={release}
        onBlur={release}
      />
    </>
  );
}

function Control({ field, describedBy }: { field: Field; describedBy?: string }) {
  switch (field.kind) {
    case "number": {
      const { value, onCommit, optional, placeholder = "" } = field;
      const shared = {
        label: field.label,
        unit: field.unit,
        prefix: field.prefix,
        unitSwitch: field.unitSwitch,
        action: field.action,
        min: field.min,
        max: field.max,
        step: field.step,
        decimals: field.decimals,
        normalize: field.normalize,
        disabled: field.disabled,
        testId: field.testId,
        describedBy,
        boxed: true,
        className: styles.number,
        onScrubEnd: field.onScrubEnd,
      };
      return (
        <span className={styles.box}>
          {optional || value === undefined ? (
            <DecimalField {...shared} optional value={value} placeholder={placeholder} onCommit={onCommit} />
          ) : (
            <DecimalField {...shared} value={value} onCommit={onCommit} />
          )}
        </span>
      );
    }
    case "height":
      return (
        <span className={cx(styles.box, field.disabled && styles.off)}>
          <HeightControl field={field} describedBy={describedBy} />
        </span>
      );
    case "pick":
      return (
        <span className={styles.box}>
          <DockPicker
            label={field.label}
            value={field.value}
            shown={field.shown}
            options={field.options}
            disabled={field.disabled}
            describedBy={describedBy}
            testId={field.testId}
            panel={field.panel}
            panelWidth={field.panelWidth}
            onChange={field.onChange}
          />
        </span>
      );
    case "node":
      return <span className={styles.node}>{field.node}</span>;
  }
}

/** A value under its name. `width` fixes it to the bar's grid; in the sheet under "More" it fills half a row or the
 *  whole of one, and says its hint behind an ⓘ. */
export function Cell({ field, width, sheet }: { field: Field; width?: number; sheet?: "half" | "whole" }) {
  const { t } = useTranslation();
  const hintId = useId();
  const described = field.hint ? hintId : undefined;
  return (
    <span className={cx(styles.cell, sheet ? styles.inSheet : field.span === 1 && styles.tight, sheet === "whole" && styles.whole)} style={{ width }} title={sheet ? undefined : field.hint}>
      {field.label && (
        <span className={styles.label}>
          <span className={styles.labelText}>{field.caption ?? field.label}</span>
          {sheet && field.hint && (
            <span className={styles.tip}>
              <InfoTip label={t("common:hintFor", { label: field.label })}>{field.hint}</InfoTip>
            </span>
          )}
        </span>
      )}
      <Control field={field} describedBy={described} />
      {field.hint && (
        <span id={hintId} hidden>
          {field.hint}
        </span>
      )}
    </span>
  );
}

/** Who it is, on the cells' own two lines: how it stands over its name, which is pressed to rename. */
export function Identity({ card }: { card: Pick<Card, "mark" | "wideMark" | "name" | "shortName" | "onRename" | "status" | "roomy"> }) {
  const { t } = useTranslation();
  const { status } = card;
  return (
    <div className={cx(styles.identity, card.roomy && styles.roomy)}>
      <span className={cx(styles.mark, card.wideMark && styles.markWide)} aria-hidden="true">
        {card.mark}
      </span>
      <span className={styles.names}>
        <span className={cx(styles.status, status?.warn && styles.warn)} title={status ? (status.title ?? status.text) : undefined}>
          {status?.tone && <span className={cx(styles.dot, status.tone === "live" && styles.dotLive)} aria-hidden="true" />}
          {status && <span className={cx(styles.statusText, status.short !== undefined && styles.long)}>{status.text}</span>}
          {status?.short !== undefined && <span className={cx(styles.statusText, styles.short)}>{status.short}</span>}
        </span>
        {card.onRename ? (
          <span className={styles.name}>
            <NameField value={card.name} label={t("roomMap:inspector.furnitureNameLabel")} first onCommit={card.onRename} />
          </span>
        ) : (
          <span className={styles.nameFixed} title={card.name} data-testid="dock-card-name">
            {card.shortName === undefined ? (
              card.name
            ) : (
              <>
                <span className={styles.long}>{card.name}</span>
                <span className={styles.short}>{card.shortName}</span>
              </>
            )}
          </span>
        )}
      </span>
    </div>
  );
}

export function MainButton({ main }: { main: Main }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  const { list } = main;
  const press = list ? () => setOpen((was) => !was) : main.busy ? undefined : main.onPress;
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={cx(styles.button, styles.main, main.last && styles.last, main.accent && styles.accent)}
        // Not `disabled`: the reason is its tooltip, which a disabled button does not show everywhere.
        aria-disabled={main.disabled || undefined}
        aria-busy={main.busy || undefined}
        aria-haspopup={list ? "listbox" : undefined}
        aria-expanded={list ? open : undefined}
        aria-controls={open ? id : undefined}
        title={main.title}
        data-testid={main.testId}
        onClick={main.disabled ? undefined : press}
      >
        {main.icon}
        <span className={styles.word}>
          <span>{main.label}</span>
          {main.otherLabel && <span aria-hidden="true">{main.otherLabel}</span>}
        </span>
        {list && (
          <span className={cx(styles.chevron, open && styles.chevronOpen)}>
            <IconChevronUp />
          </span>
        )}
      </button>
      {list && (
        <PickerList
          open={open}
          onClose={() => setOpen(false)}
          anchorRef={ref}
          id={id}
          label={main.label}
          width={240}
          items={list.options}
          itemKey={(option) => option.value}
          selectedIndex={-1}
          renderItem={(option) => (
            <>
              {option.mark}
              <span>{option.label}</span>
            </>
          )}
          onPick={(index) => {
            const picked = list.options[index];
            setOpen(false);
            // Back out of the list before it goes, and with it the option that has the focus.
            ref.current?.focus();
            if (picked) list.onPick(picked.value);
          }}
        />
      )}
    </>
  );
}

/** The icon, the gap to the word and the button's sides. */
const LEAD_BESIDE_WORD_PX = 38;

/** Its word stands beside the icon only where `free` px hold both: what else is in the row stays where it is. */
export function LeadButton({ verb: { word, label, title, icon, disabled, onPress }, free }: { verb: LeadVerb; free: number }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [wordWidth, setWordWidth] = useState(0);
  // Again with each word: another language has another width.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the word is what is measured
  useLayoutEffect(() => setWordWidth(ref.current?.offsetWidth ?? 0), [word]);
  const hasRoom = wordWidth + LEAD_BESIDE_WORD_PX <= free;
  return (
    <button
      type="button"
      className={cx(styles.lead, hasRoom ? styles.button : styles.icon)}
      // The word on it comes first, so that it can be called by what is seen.
      aria-label={hasRoom ? `${word}: ${label}` : label}
      title={title ?? label}
      disabled={disabled}
      onClick={onPress}
    >
      {icon}
      <span ref={ref} className={hasRoom ? undefined : styles.unseen} aria-hidden="true">
        {word}
      </span>
    </button>
  );
}

export function VerbIcon({ verb }: { verb: Verb }) {
  return (
    <IconButton
      className={cx(styles.icon, verb.danger && styles.danger)}
      label={verb.label}
      title={verb.title ?? verb.label}
      icon={verb.icon}
      disabled={verb.disabled}
      onClick={verb.onPress}
    />
  );
}
