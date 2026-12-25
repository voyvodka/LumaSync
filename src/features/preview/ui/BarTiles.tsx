import { useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { SCENE_KINDS, type SceneKind } from "@/shared/contracts/preview";
import { cx } from "@/shared/lib/cx";
import { IconLedScreen } from "@/shared/ui/icons";

import styles from "./BarTiles.module.css";
import { PICTURE_NAMES, PictureSwatch } from "./PictureSwatch";

/** The first tile: the user's own screen, with nothing over it but the LEDs. */
export const OWN_SCREEN = "own";
export type BarChoice = SceneKind | typeof OWN_SCREEN;

const CHOICES: readonly BarChoice[] = [OWN_SCREEN, ...SCENE_KINDS];

const STEP_BY_KEY: Record<string, 1 | -1> = { ArrowRight: 1, ArrowLeft: -1 };

interface BarTilesProps {
  /** What is on the screen now. */
  value: BarChoice;
  /** What was pressed and is on its way. */
  pending: BarChoice | null;
  narrow: boolean;
  onPick: (choice: BarChoice) => void;
}

/**
 * The seven choices as one tab stop: the arrows move the focus and Enter picks, so an arrow alone
 * never throws a picture over the screen. A press on the playing one is a press on the first.
 */
export function BarTiles({ value, pending, narrow, onPick }: BarTilesProps) {
  const { t } = useTranslation();
  const rowRef = useRef<HTMLDivElement | null>(null);

  const moveFocus = (event: KeyboardEvent<HTMLElement>) => {
    const tiles = Array.from(rowRef.current?.querySelectorAll<HTMLElement>("button") ?? []);
    const at = tiles.indexOf(document.activeElement as HTMLElement);
    const step = STEP_BY_KEY[event.key];
    const next =
      at === -1
        ? undefined
        : step !== undefined
          ? tiles[(at + step + tiles.length) % tiles.length]
          : event.key === "Home"
            ? tiles[0]
            : event.key === "End"
              ? tiles[tiles.length - 1]
              : undefined;
    if (!next) return;
    event.preventDefault();
    next.focus();
  };

  return (
    <div
      ref={rowRef}
      className={styles.tiles}
      role="group"
      aria-label={t("preview:pictures.label")}
      data-narrow={narrow || undefined}
      onKeyDown={moveFocus}
    >
      {CHOICES.map((choice) => {
        const picked = value === choice;
        const own = choice === OWN_SCREEN;
        const name = t(own ? "preview:pictures.own" : PICTURE_NAMES[choice]);
        return (
          <button
            key={choice}
            type="button"
            className={styles.tile}
            aria-pressed={picked}
            data-pending={(pending === choice && !picked) || undefined}
            tabIndex={picked ? 0 : -1}
            title={picked && !own ? t("preview:pictures.stop", { name }) : undefined}
            onClick={() => onPick(picked ? OWN_SCREEN : choice)}
            data-testid={`bar-${choice}`}
          >
            {own ? (
              <span className={cx(styles.swatch, styles.own)} aria-hidden>
                <IconLedScreen />
              </span>
            ) : (
              <PictureSwatch kind={choice} className={styles.swatch} />
            )}
            <span className={styles.name}>{name}</span>
          </button>
        );
      })}
    </div>
  );
}
