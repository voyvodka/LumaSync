import { Fragment, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { type OwnLook, ownCss, toneCss } from "@/features/room-view/model/furnitureModel";
import type { FurnitureTone } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";
import { Popover } from "@/shared/ui/Popover/Popover";
import { SwatchRow } from "@/shared/ui/SwatchRow/SwatchRow";

import { ZONE_SWATCH_NAMES, ZONE_TOKENS, type ZoneSwatchName, zoneSwatchIndex } from "../../model/zoneColor";
import { IconChevronUp } from "./dockIcons";
import styles from "./DockSwatches.module.css";

const DEFAULT_TONE = "default";

/** One part's colour, for a piece that has more than one. */
export interface TonePart {
  name: string;
  value: FurnitureTone | undefined;
  tones: readonly FurnitureTone[];
  /** What it is with no tone picked. Its colours are the first disc, and a tone that is the same is not offered
   *  beside it: the bookcase had "Default" and "Oak", and nobody could tell which was which. */
  own: OwnLook;
  onChange: (tone: FurnitureTone | undefined) => void;
}

/** A piece's tone as one disc that opens its swatches above it. The list stays open while you try
 *  them — each pick lands at once — and closes on Esc or a press elsewhere. With `other`, a second row in it
 *  colours another part, and `name` says what the first one colours. */
export function TonePicker({
  name: partName,
  other,
  disabled = false,
  ...first
}: Omit<TonePart, "name"> & {
  disabled?: boolean;
  name?: string;
  other?: TonePart;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const popoverId = useId();
  const label = t("roomMap:inspector.toneLabel");
  const toneName = (tone: FurnitureTone) => t(`roomMap:furniture.tone.${tone}`);
  const ownName = ({ tone }: OwnLook) => (tone ? `${t("roomMap:inspector.toneDefault")} · ${toneName(tone)}` : t("roomMap:inspector.toneDefault"));
  /** The tone that is told apart from its own; one stored that is the same reads as that. */
  const picked = ({ value, own }: Pick<TonePart, "value" | "own">) => (value === own.tone ? undefined : value);
  const nameOf = (part: Pick<TonePart, "value" | "own">) => {
    const tone = picked(part);
    return tone ? toneName(tone) : ownName(part.own);
  };
  const fillOf = ({ value, own }: Pick<TonePart, "value" | "own">) => {
    const tone = picked({ value, own });
    return tone ? toneCss(tone, own) : ownCss(own);
  };
  const name = other ? `${partName} ${nameOf(first)}, ${other.name} ${nameOf(other)}` : nameOf(first);
  const row = (part: TonePart) => (
    <SwatchRow
      className={styles.row}
      label={part.name}
      check
      value={picked(part) ?? DEFAULT_TONE}
      swatches={[
        { value: DEFAULT_TONE, name: ownName(part.own), fill: ownCss(part.own) },
        ...part.tones.filter((tone) => tone !== part.own.tone).map((tone) => ({ value: tone, name: toneName(tone), fill: toneCss(tone, part.own) })),
      ]}
      onChange={(next) => part.onChange(next === DEFAULT_TONE ? undefined : (next as FurnitureTone))}
    />
  );

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={cx(styles.button, open && styles.open)}
        aria-label={`${label}: ${name}`}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        title={name}
        disabled={disabled}
        onClick={() => setOpen((was) => !was)}
      >
        <span className={styles.disc} style={{ background: fillOf(first) }} />
        <span className={styles.chevron}>
          <IconChevronUp />
        </span>
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} side="above" width="fit" id={popoverId} label={label} role="dialog">
        {other ? (
          <div className={styles.parts}>
            {[{ name: partName ?? label, ...first }, other].map((part) => (
              <Fragment key={part.name}>
                <span className={styles.part}>{part.name}</span>
                {row(part)}
              </Fragment>
            ))}
          </div>
        ) : (
          row({ name: label, ...first })
        )}
      </Popover>
    </>
  );
}

const SWATCH_LABEL = {
  blue: "roomMap:zoneProperties.swatch.blue",
  emerald: "roomMap:zoneProperties.swatch.emerald",
  purple: "roomMap:zoneProperties.swatch.purple",
  amber: "roomMap:zoneProperties.swatch.amber",
  rose: "roomMap:zoneProperties.swatch.rose",
  cyan: "roomMap:zoneProperties.swatch.cyan",
} as const satisfies Record<ZoneSwatchName, TranslationKey>;

/** A zone's colour as one disc that opens the palette's six. A colour of the user's own marks none
 *  and is kept until a disc is pressed. */
export function ZoneColourPicker({ value, colour, onChange }: { value: string | null | undefined; colour: string; onChange: (token: string) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const popoverId = useId();
  const index = zoneSwatchIndex(value);
  const name = ZONE_SWATCH_NAMES[index];
  const label = t("roomMap:zoneProperties.color");
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={cx(styles.button, open && styles.open)}
        aria-label={name ? `${label}: ${t(SWATCH_LABEL[name])}` : label}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        title={name ? t(SWATCH_LABEL[name]) : label}
        onClick={() => setOpen((was) => !was)}
      >
        <span className={styles.disc} style={{ background: colour }} />
        <span className={styles.chevron}>
          <IconChevronUp />
        </span>
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} side="above" width="fit" id={popoverId} label={label} role="dialog">
        <SwatchRow
          className={styles.row}
          label={label}
          check
          value={index >= 0 ? ZONE_TOKENS[index]! : null}
          swatches={ZONE_SWATCH_NAMES.map((swatch, i) => ({ value: ZONE_TOKENS[i]!, name: t(SWATCH_LABEL[swatch]), fill: ZONE_TOKENS[i]! }))}
          onChange={onChange}
        />
      </Popover>
    </>
  );
}
