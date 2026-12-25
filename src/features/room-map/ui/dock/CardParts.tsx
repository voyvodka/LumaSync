import { type CSSProperties, type ReactNode, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";
import { formatNumber } from "@/shared/lib/formatNumber";
import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import { PickerList } from "@/shared/ui/PickerList/PickerList";
import { Popover } from "@/shared/ui/Popover/Popover";

import { DecimalField } from "../DecimalField";
import type { Card, Field, HeightField, Main, Verb } from "./card";
import { STOP_REACH_M } from "./card";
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

/** Takes a drag to the stop beside it. A key's steps are left as they are: 1 cm off the stop, each
 *  one would have been taken back to it. */
export function takenToStop(field: HeightField, metres: number): { metres: number; stop: boolean } {
  const near = field.stop !== undefined && Math.abs(metres - field.stop.at) < STOP_REACH_M;
  return { metres: near ? field.stop!.at : metres, stop: near };
}

function HeightControl({ field, compact, describedBy }: { field: HeightField; compact: boolean; describedBy?: string }) {
  const { t } = useTranslation();
  const dragging = useRef(false);
  const stepped = useRef(false);
  const share = ((field.value - field.min) / Math.max(1e-6, field.max - field.min)) * 100;
  const type = (metres: number | undefined, scrubbed = false) => {
    if (metres === undefined) {
      field.fallback?.onRestore();
      return;
    }
    field.onChange(metres, { stop: false, held: scrubbed && stepped.current, typed: !scrubbed });
    if (scrubbed) stepped.current = true;
  };
  const release = () => {
    dragging.current = false;
    stepped.current = false;
    field.onRelease?.();
  };
  const typed = { label: field.label, unit: "m", min: field.min, max: field.max, disabled: field.disabled, describedBy, boxed: true, className: styles.heightNumber, onScrubEnd: release };
  return (
    <>
      {field.fallback ? (
        <DecimalField {...typed} optional value={field.fallback.inUse ? undefined : field.value} placeholder={formatNumber(field.value, 2)} onCommit={type} />
      ) : (
        <DecimalField {...typed} value={field.value} onCommit={type} />
      )}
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
        onPointerDown={() => {
          dragging.current = true;
        }}
        onChange={(event) => {
          const next = Number(event.target.value);
          const { metres, stop } = dragging.current ? takenToStop(field, next) : { metres: next, stop: false };
          field.onChange(metres, { stop, held: stepped.current, typed: false });
          stepped.current = true;
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onKeyUp={release}
        onBlur={release}
      />
      {field.stop && !compact && (
        <button
          type="button"
          className={styles.stop}
          aria-pressed={field.stop.on}
          aria-label={field.stop.title}
          title={field.stop.title}
          disabled={field.disabled}
          onClick={field.stop.onPress}
        >
          {field.stop.label}
        </button>
      )}
    </>
  );
}

function Control({ field, compact, describedBy }: { field: Field; compact: boolean; describedBy?: string }) {
  switch (field.kind) {
    case "number": {
      const { value, onCommit, optional, placeholder = "" } = field;
      const shared = {
        label: field.label,
        unit: field.unit,
        prefix: field.prefix,
        unitSwitch: field.unitSwitch,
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
          <HeightControl field={field} compact={compact} describedBy={describedBy} />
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
            onChange={field.onChange}
          />
        </span>
      );
    case "node":
      return <span className={styles.node}>{field.node}</span>;
  }
}

/** A value under its name. `width` fixes it to the bar's grid; without one it fills its cell. */
export function Cell({ field, width, compact = false, tip = false }: { field: Field; width?: number; compact?: boolean; tip?: boolean }) {
  const { t } = useTranslation();
  const hintId = useId();
  const described = field.hint ? hintId : undefined;
  return (
    <span className={cx(styles.cell, field.span === 1 && styles.tight, tip && field.key === "x" && styles.newLine)} style={{ width }} title={tip ? undefined : field.hint}>
      {field.label && (
        <span className={styles.label}>
          <span className={styles.labelText}>{field.caption ?? field.label}</span>
          {tip && field.hint && (
            <span className={styles.tip}>
              <InfoTip label={t("common:hintFor", { label: field.label })}>{field.hint}</InfoTip>
            </span>
          )}
        </span>
      )}
      <Control field={field} compact={compact} describedBy={described} />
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
        className={cx(styles.button, styles.main, main.accent && styles.accent)}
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

/** Everything the bar has no place for, each named; the same button on every card. */
export function MoreButton({ card, extra, stopToo }: { card: Card; extra: readonly Field[]; stopToo: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  const fields = [...extra, ...card.more];
  // A narrow bar has no room for the height's stop, so its words are here.
  const height = stopToo ? card.quick.find((field) => field.kind === "height") : undefined;
  const stop: Verb[] = height?.stop && !height.stop.on ? [{ key: "stop", label: height.stop.title, disabled: height.disabled, onPress: height.stop.onPress }] : [];
  const verbs = [...stop, ...card.moreVerbs];
  if (fields.length === 0 && verbs.length === 0) return null;
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={cx(styles.button, styles.more, open && styles.buttonOpen)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-dock-more=""
        data-testid="dock-more"
        onClick={() => setOpen((was) => !was)}
      >
        {t("roomMap:dock.more")}
        <span className={cx(styles.chevron, open && styles.chevronOpen)}>
          <IconChevronUp />
        </span>
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={ref} side="above" width={296} id={id} label={t("roomMap:dock.more")} role="dialog">
        <div className={styles.sheet}>
          {card.note && <p className={styles.note}>{card.note}</p>}
          {fields.length > 0 && (
            <div className={styles.grid}>
              {fields.map((field) => (
                <Cell key={field.key} field={field} tip />
              ))}
            </div>
          )}
          {verbs.length > 0 && (
            <div className={styles.verbs}>
              {verbs.map((verb) => (
                <button
                  key={verb.key}
                  type="button"
                  className={styles.verb}
                  title={verb.title}
                  disabled={verb.disabled}
                  aria-pressed={verb.pressed}
                  onClick={verb.onPress}
                >
                  {verb.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </Popover>
    </>
  );
}
