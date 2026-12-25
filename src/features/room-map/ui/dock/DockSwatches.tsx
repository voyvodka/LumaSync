import { Fragment, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { toneCss } from "@/features/room-view/model/furnitureModel";
import type { FurnitureTone } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";
import { Popover } from "@/shared/ui/Popover/Popover";
import { Segmented } from "@/shared/ui/Segmented/Segmented";

import { ZONE_SWATCH_NAMES, ZONE_TOKENS, type ZoneSwatchName, zoneSwatchIndex } from "../../model/zoneColor";
import { IconChevronUp } from "./dockIcons";
import styles from "./DockSwatches.module.css";

const DEFAULT_TONE = "default";

/** One part's colour, for a piece that has more than one. */
export interface TonePart {
  name: string;
  value: FurnitureTone | undefined;
  tones: readonly FurnitureTone[];
  onChange: (tone: FurnitureTone | undefined) => void;
}

/** A piece's tone as one disc that opens its swatches above it. The list stays open while you try
 *  them — each pick lands at once — and closes on Esc or a press elsewhere. With `other`, a second row in it
 *  colours another part, and `name` says what the first one colours. */
export function TonePicker({
  value,
  tones,
  onChange,
  disabled = false,
  name: partName,
  other,
}: {
  value: FurnitureTone | undefined;
  tones: readonly FurnitureTone[];
  onChange: (tone: FurnitureTone | undefined) => void;
  disabled?: boolean;
  name?: string;
  other?: TonePart;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const popoverId = useId();
  const label = t("roomMap:inspector.toneLabel");
  const toneName = (tone: FurnitureTone | undefined) => (tone ? t(`roomMap:furniture.tone.${tone}`) : t("roomMap:inspector.toneDefault"));
  const name = other ? `${partName} ${toneName(value)}, ${other.name} ${toneName(other.value)}` : toneName(value);
  const row = (part: TonePart) => (
    <Segmented
      className={styles.row}
      ariaLabel={part.name}
      value={part.value ?? DEFAULT_TONE}
      options={[
        {
          value: DEFAULT_TONE,
          label: <span className={cx(styles.disc, styles.discDefault)} aria-hidden="true" />,
          ariaLabel: t("roomMap:inspector.toneDefault"),
          title: t("roomMap:inspector.toneDefault"),
          className: styles.swatch,
        },
        ...part.tones.map((tone) => ({
          value: tone,
          label: <span className={styles.disc} style={{ background: toneCss(tone) }} aria-hidden="true" />,
          ariaLabel: toneName(tone),
          title: toneName(tone),
          className: styles.swatch,
        })),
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
        <span className={cx(styles.disc, !value && styles.discDefault)} style={value ? { background: toneCss(value) } : undefined} />
        <span className={styles.chevron}>
          <IconChevronUp />
        </span>
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} side="above" width="fit" id={popoverId} label={label} role="dialog">
        {other ? (
          <div className={styles.parts}>
            {[{ name: partName ?? label, value, tones, onChange }, other].map((part) => (
              <Fragment key={part.name}>
                <span className={styles.part}>{part.name}</span>
                {row(part)}
              </Fragment>
            ))}
          </div>
        ) : (
          row({ name: label, value, tones, onChange })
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
        <Segmented
          className={styles.row}
          ariaLabel={label}
          value={index >= 0 ? ZONE_TOKENS[index]! : null}
          options={ZONE_SWATCH_NAMES.map((swatch, i) => ({
            value: ZONE_TOKENS[i]!,
            label: <span className={styles.disc} style={{ background: ZONE_TOKENS[i] }} aria-hidden="true" />,
            ariaLabel: t(SWATCH_LABEL[swatch]),
            title: t(SWATCH_LABEL[swatch]),
            className: styles.swatch,
          }))}
          onChange={onChange}
        />
      </Popover>
    </>
  );
}
