import { type CSSProperties, Fragment, type MouseEvent, useRef } from "react";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";
import { useSideScroll } from "@/shared/lib/useSideScroll";
import { IconLed, IconTv } from "@/shared/ui/icons";

import type { ViewLight } from "../../model/viewLights";
import { TYPE_DOT_COLOR } from "../../model/zoneColor";
import { usePaletteKeys } from "../../state/usePaletteKeys";
import { HueAreaNote, type PaletteHueArea } from "../dock/HueAreaNote";
import { Disc } from "../dock/DockParts";
import { DecorGlyph } from "../objects/DecorGlyph";
import styles from "./ViewLightRow.module.css";
import { useViewLightLabel } from "./viewLightLabel";

export interface LitLamps {
  colour: string;
  brightness: number;
  /** An effect's colours in the disc: their mean is a grey that read as off. */
  fill?: string;
}

export interface ViewLightRowProps {
  lights: readonly ViewLight[];
  /** null while the lights are off. */
  lit?: LitLamps | null;
  /** The Hue side of the room; an area not ready says why in place of the lights. */
  hue: PaletteHueArea | null;
  onSelect: (id: string, event: MouseEvent<HTMLButtonElement>) => void;
}

/** The room's lights in one row that scrolls sideways: the Hue lights, the house's own, then the
 *  strips and the screen. One tab stop; the arrows walk the chips. */
export function ViewLightRow({ lights, hue: hueArea, lit = null, onSelect }: ViewLightRowProps) {
  const { t } = useTranslation();
  const hue = lights.filter((light) => light.kind === "hue");
  const decor = lights.filter((light) => light.kind === "decor");
  const rest = lights.filter((light) => light.kind === "usb" || light.kind === "tv");
  const order = [...hue, ...decor, ...rest].map((light) => light.id);
  const { tileProps } = usePaletteKeys([order]);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const noteRef = useRef<HTMLSpanElement | null>(null);
  const more = useSideScroll(stripRef, order.join(","), undefined);
  // Said only to someone with Hue: without a bridge there is no area to be empty.
  const without =
    hue.length > 0 ? null : hueArea === null ? (
      order.length === 0 ? <span className={styles.hint}>{t("roomMap:view.lights.empty")}</span> : null
    ) : hueArea.state.kind === "ready" ? (
      <span className={styles.hint}>{t("roomMap:view.lights.noHue")}</span>
    ) : (
      <HueAreaNote hue={hueArea} noteRef={noteRef} />
    );
  const groups = [hue, decor, rest].filter((group) => group.length > 0);

  return (
    <div ref={stripRef} className={styles.row} data-more={more} role="toolbar" aria-label={t("roomMap:view.lights.label")} data-testid="view-lights">
      {without}
      {groups.map((group, i) => (
        <Fragment key={group[0]!.kind}>
          {(i > 0 || without) && <span className={styles.sep} aria-hidden="true" />}
          {group.map((light) => (
            <Chip
              key={light.id}
              light={light}
              lit={light.kind === "hue" && !light.ghost ? lit : null}
              {...tileProps(light.id)}
              onClick={(event) => onSelect(light.id, event)}
            />
          ))}
        </Fragment>
      ))}
    </div>
  );
}

function Chip({
  light,
  lit = null,
  onClick,
  ...roving
}: {
  light: ViewLight;
  lit?: LitLamps | null;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
} & ReturnType<ReturnType<typeof usePaletteKeys>["tileProps"]>) {
  const describe = useViewLightLabel();
  const label = describe(light);
  return (
    <button
      type="button"
      className={cx(styles.chip, light.ghost && styles.ghost, light.kind === "decor" && styles.decor)}
      data-lit={lit ? "" : undefined}
      style={lit ? ({ "--chip-glow": lit.colour, "--chip-level": lit.brightness } as CSSProperties) : undefined}
      aria-label={label}
      title={label}
      data-testid={`view-light-${light.id}`}
      data-light-id={light.id}
      onClick={onClick}
      onFocus={(event) => {
        roving.onFocus();
        event.currentTarget.scrollIntoView?.({ inline: "nearest", block: "nearest", behavior: "auto" });
      }}
      tabIndex={roving.tabIndex}
      ref={roving.ref}
      onKeyDown={roving.onKeyDown}
    >
      <span className={styles.mark} aria-hidden="true">
        {light.kind === "decor" ? (
          <span style={{ color: "var(--lm-ink-dim)", display: "grid" }}>
            <DecorGlyph />
          </span>
        ) : light.kind === "hue" ? (
          // Filled with the colour its lamp glows in the room, so the chip and the lamp read as one.
          <Disc ghost={light.ghost} fill={lit?.fill ?? lit?.colour ?? light.glow ?? undefined} />
        ) : (
          <span style={{ color: light.kind === "tv" ? TYPE_DOT_COLOR.tv : TYPE_DOT_COLOR.usb, display: "grid" }}>
            {light.kind === "tv" ? <IconTv /> : <IconLed />}
          </span>
        )}
      </span>
      {light.zone && <span className={styles.zone} style={{ background: light.zone.colour }} aria-hidden="true" />}
      <span className={styles.name}>{light.name}</span>
    </button>
  );
}
