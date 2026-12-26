import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { LIGHTING_MODE_KIND, type LightingModeKind, type LitModeKind } from "@/shared/contracts/mode";
import {
  getKeybindDefinition,
  resolveKeybindPlatform,
  type KeybindAction,
} from "@/shared/contracts/shell";
import { usePlaced } from "@/shared/lib/usePlaced";
import { IconPower } from "@/shared/ui/icons";
import { Segmented, type SegmentedOption } from "@/shared/ui/Segmented/Segmented";

import { LIT_MODE_ORDER, modeKind } from "../model/modeKinds";
import styles from "./ModeStrip.module.css";

export type ModeStripVariant = "full" | "compact";

/** Badge text comes from `KEYBIND_REGISTRY`, the same table `useGlobalKeybinds` reads. */
function useKeybindBadge(action: KeybindAction): string {
  const platform = useMemo(() => resolveKeybindPlatform(), []);
  return useMemo(() => getKeybindDefinition(action, platform).badge.join(""), [action, platform]);
}

function ModeKeybindBadge({ action }: { action: KeybindAction }) {
  const badge = useKeybindBadge(action);
  return (
    <span className={styles.badge} data-part="keybind">
      {badge}
    </span>
  );
}

interface ModeStripProps {
  variant: ModeStripVariant;
  /** `null` checks nothing: a test picture has the lights. */
  value: LightingModeKind | null;
  onSelect: (kind: LightingModeKind) => void;
  isDisabled?: (kind: LightingModeKind) => boolean;
  /**
   * A choice is in flight: a press is ignored until it lands, but nothing dims. Ambilight takes a
   * few hundred milliseconds to start capture, and a strip that greyed out for it read as a stall.
   * Off is taken all the same: a Hue start can wait many seconds on the bridge, with the lights on.
   */
  busy?: boolean;
  /**
   * What each mode is set to, under its name where the strip has room. `key` names its form — Solid's
   * colour or white, the effect — and a new one fades in; a number moving within it just updates.
   */
  subtitles?: Partial<Record<LightingModeKind, { text: string; key: string }>>;
  /** What the power button turns back on while the lights are off. */
  lastLit?: LitModeKind;
}

/**
 * The modes. Lights and the compact window share one strip: a power button, then the modes that
 * light something as one radio group, shedding their second line and shortcut as it narrows; one
 * amber mark slides to the chosen mode. While the lights are off nothing is marked, since nothing runs.
 */
export function ModeStrip({
  variant,
  value,
  onSelect,
  isDisabled,
  busy = false,
  subtitles,
  lastLit = LIGHTING_MODE_KIND.AMBILIGHT,
}: ModeStripProps) {
  const { t } = useTranslation();
  // The mark lands in place first and travels only after that, so opening a page moves nothing.
  const placed = usePlaced();

  // Off's ⌥1, said in the power button's tooltip where the tiles show theirs as badges.
  const powerShortcut = useKeybindBadge(modeKind(LIGHTING_MODE_KIND.OFF).keybind);
  // Per mode, the subtitle's form and whether it has changed since the strip opened: only a span
  // mounted for a new form carries the flag, so opening the page animates nothing.
  const forms = useRef(new Map<LightingModeKind, { key: string; changed: boolean }>());
  const subtitleOf = (kind: LightingModeKind) => {
    const sub = subtitles?.[kind];
    if (!sub) return undefined;
    const seen = forms.current.get(kind);
    if (!seen) forms.current.set(kind, { key: sub.key, changed: false });
    else if (seen.key !== sub.key) forms.current.set(kind, { key: sub.key, changed: true });
    return { ...sub, changed: forms.current.get(kind)!.changed };
  };
  const select = (kind: LightingModeKind) => {
    if (!busy || kind === LIGHTING_MODE_KIND.OFF) onSelect(kind);
  };

  const off = value === LIGHTING_MODE_KIND.OFF;
  // Fading out it stays where it was. Coming on it is a new mark, already on the mode chosen: the old one slid
  // there from a mode nobody had just left.
  const [mark, setMark] = useState({ off, lit: 0 });
  if (mark.off !== off) setMark({ off, lit: mark.lit + (off ? 0 : 1) });
  const shownKind = off ? lastLit : value;
  const index = shownKind === null ? -1 : LIT_MODE_ORDER.indexOf(shownKind);
  const options = LIT_MODE_ORDER.map((kind): SegmentedOption<LightingModeKind> => {
    const { Icon, labelLang, keybind, labelKey } = modeKind(kind);
    const subtitle = variant === "full" ? subtitleOf(kind) : undefined;
    const content: ReactNode = (
      <>
        <span className={styles.icon} aria-hidden>
          <Icon />
        </span>
        <span className={styles.text}>
          <span className={styles.name} lang={labelLang}>
            {t(labelKey)}
          </span>
          {subtitle !== undefined && (
            <span key={subtitle.key} className={styles.sub} data-swapped={subtitle.changed || undefined}>
              {subtitle.text}
            </span>
          )}
        </span>
        {variant === "full" && <ModeKeybindBadge action={keybind} />}
      </>
    );
    return {
      value: kind,
      label: content,
      disabled: isDisabled?.(kind),
      testId: `mode-button-${kind}`,
    };
  });

  // Off turns the lights off; pressed while off, it brings back the last lit mode.
  const powerTarget = off ? lastLit : LIGHTING_MODE_KIND.OFF;
  const powerLabel = off
    ? t("lights:power.turnOn", { mode: t(modeKind(lastLit).labelKey) })
    : t("lights:power.turnOff");

  return (
    <div
      className={styles.strip}
      data-variant={variant}
      data-placed={placed || undefined}
      data-off={off || undefined}
      data-busy={busy || undefined}
    >
      <button
        type="button"
        role="switch"
        aria-checked={!off}
        aria-label={t("lights:power.label")}
        // ⌥1 is Off: it is said only where the button turns the lights off.
        title={variant === "full" && !off ? `${powerLabel} (${powerShortcut})` : powerLabel}
        className={styles.power}
        data-power
        disabled={isDisabled?.(powerTarget)}
        onClick={() => select(powerTarget)}
        data-testid="mode-button-off"
      >
        <IconPower />
      </button>
      <div
        className={styles.track}
        style={{ "--n": LIT_MODE_ORDER.length, "--i": Math.max(index, 0) } as CSSProperties}
      >
        <span key={mark.lit} className={styles.mark} aria-hidden data-none={off || index < 0 || undefined} data-lands={mark.lit > 0 || undefined} />
        <Segmented
          options={options}
          value={off ? null : value}
          onChange={select}
          ariaLabel={t("common:mode.title")}
          className={styles.group}
          itemClassName={styles.tile}
        />
      </div>
    </div>
  );
}
