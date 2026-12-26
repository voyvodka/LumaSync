import { useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { SolidColorPayload } from "@/shared/contracts/mode";
import type { Painted } from "@/shared/contracts/painting";
import { parseHex, rgbToHex } from "@/shared/lib/color";
import { useArrivals } from "@/shared/lib/useArrivals";
import { useFlip } from "@/shared/lib/useFlip";
import { HexField } from "@/shared/ui/HsvColorPicker/HexField";
import { useRecentColors } from "@/shared/ui/HsvColorPicker/recentColors";
import { HsvColorPicker } from "@/shared/ui/HsvColorPicker/HsvColorPicker";
import { Popover } from "@/shared/ui/Popover/Popover";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RangeRow } from "@/shared/ui/RangeRow/RangeRow";
import { ChoiceStrip } from "@/shared/ui/ChoiceStrip/ChoiceStrip";
import { Stage, StageGrid, StageRow } from "@/shared/ui/Stage/Stage";
import { DEFAULT_WHITE_KELVIN, KelvinSlider, type SolidTone } from "./SolidWhite";
import { useSolidColorDraft, type SolidDraft } from "./useSolidColorDraft";
import styles from "./SolidStage.module.css";

export interface SolidStageProps {
  solid: SolidColorPayload;
  /** The compact window: the colour opens in a popover from its swatch. */
  dense?: boolean;
  disabled?: boolean;
  /** False while the stage stands dimmed under an Off. */
  isRunning?: boolean;
  onCommit: (solid: SolidDraft) => void;
  /** Lights that have colours of their own: how many of a painting are there, and where they are chosen. */
  own?: { countOf: (painted: Painted | null | undefined) => number; onOpen: () => void };
}

/** Solid's stage: how bright, then a colour or a white. */
export function SolidStage({
  solid,
  dense = false,
  disabled = false,
  isRunning = true,
  onCommit,
  own,
}: SolidStageProps) {
  const { t } = useTranslation();
  const { draft, setColor, setKelvin, setBrightness, putBack } = useSolidColorDraft({ incoming: solid, isRunning, onCommit });
  const tone: SolidTone = draft.kelvin != null ? "white" : "colour";
  // White reopens at the temperature it last had, Colour on the colour it had; a solid first seen
  // as White has only its white.
  const lastKelvin = useRef(solid.kelvin ?? DEFAULT_WHITE_KELVIN);
  if (draft.kelvin != null) lastKelvin.current = draft.kelvin;
  const lastColor = useRef({ r: draft.r, g: draft.g, b: draft.b });
  if (tone === "colour") lastColor.current = { r: draft.r, g: draft.g, b: draft.b };

  // Colour and White differ in height: the stage follows to the new one and the new control fades in,
  // rather than the page jumping.
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useFlip(bodyRef, [tone], { resize: true });
  const { arrived, settled } = useArrivals([tone]);

  const painted = own?.countOf(draft.painted) ?? 0;
  const hex = rgbToHex(draft);
  const pickColour = (next: string) => {
    const rgb = parseHex(next);
    if (rgb) setColor(rgb);
  };
  const [, rememberColour] = useRecentColors();
  const hexId = useId();

  const brightness = (
    <RangeRow
      label={t("common:mode.brightness")}
      valueLabel={(v) => t("common:percent", { value: Math.round(v) })}
      min={0}
      max={100}
      step={1}
      value={Math.round(draft.brightness * 100)}
      disabled={disabled}
      onChange={(v) => setBrightness(v / 100)}
      testId="solid-brightness"
    />
  );
  const tones = (
    <ChoiceStrip
      look="stage"
      className={styles.tone}
      label={t("lights:solid.tone")}
      value={tone}
      disabled={disabled}
      onChange={(next) => (next === "white" ? setKelvin(lastKelvin.current) : setColor(lastColor.current))}
      options={[
        { value: "colour", label: t("lights:solid.colour"), testId: "solid-tone-colour" },
        { value: "white", label: t("lights:solid.white"), testId: "solid-tone-white" },
      ]}
    />
  );
  const kelvin = <KelvinSlider kelvin={draft.kelvin ?? lastKelvin.current} disabled={disabled} onChange={setKelvin} />;
  const toneBody = (children: ReactNode) => (
    <div
      key={tone}
      className={styles.toneBody}
      data-entering={arrived.has(tone) || undefined}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) settled(tone);
      }}
      data-testid="solid-tone-body"
    >
      {children}
    </div>
  );

  if (dense) {
    return (
      <Stage dense testId="solid-stage">
        {brightness}
        {/* The choice stays mounted beside what it changes, so it keeps the focus. */}
        <div ref={bodyRef} className={styles.body}>
          <div className={styles.pick} data-tone={tone}>
            {tones}
            {toneBody(tone === "white" ? kelvin : <SwatchPicker hex={hex} disabled={disabled} onChange={pickColour} />)}
          </div>
        </div>
      </Stage>
    );
  }

  return (
    <Stage testId="solid-stage">
      <StageGrid>
        {brightness}
        <div className={styles.beside}>{tones}</div>
      </StageGrid>
      <div ref={bodyRef} className={styles.body}>
        {toneBody(
          tone === "white" ? (
            <StageGrid>{kelvin}</StageGrid>
          ) : (
            // The wheel with its hex beside it, rather than the hex alone on a line under it.
            <StageGrid lead>
              <div className={styles.colour}>
                <HsvColorPicker hideHex value={hex} onChange={pickColour} disabled={disabled} ariaLabel={t("common:mode.solidColor")} />
              </div>
              <StageRow label={<label htmlFor={hexId}>{t("common:ui.colorPicker.hexLabel")}</label>}>
                <HexField
                  id={hexId}
                  value={hex}
                  disabled={disabled}
                  className={styles.hexField}
                  onCommit={(next) => {
                    rememberColour(next);
                    pickColour(next);
                  }}
                />
              </StageRow>
            </StageGrid>
          ),
        )}
      </div>
      <Reveal open={own !== undefined && !disabled && (painted > 0 || putBack !== null)}>
        {painted > 0 ? (
          <button type="button" className={styles.own} onClick={own?.onOpen} data-testid="solid-own-colours">
            {t("lights:solid.ownColours", { count: painted })}
            <span aria-hidden="true"> ›</span>
          </button>
        ) : (
          <button type="button" className={styles.own} onClick={putBack ?? undefined} data-testid="solid-previous-colours">
            {t("lights:solid.previousColours")}
          </button>
        )}
      </Reveal>
    </Stage>
  );
}

/** Compact's colour: the swatch and its hex; the picker floats over the window from it. */
function SwatchPicker({ hex, disabled, onChange }: { hex: string; disabled: boolean; onChange: (hex: string) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={styles.swatch}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={t("common:mode.solidColor")}
        onClick={() => setOpen((v) => !v)}
        data-testid="solid-swatch"
      >
        <span className={styles.chip} style={{ background: hex }} />
        <span className={styles.hex}>{hex.toUpperCase()}</span>
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchor}
        side="below"
        width="fit"
        id={id}
        role="dialog"
        label={t("common:mode.solidColor")}
      >
        <div className={styles.popover}>
          <HsvColorPicker compact value={hex} onChange={onChange} ariaLabel={t("common:mode.solidColor")} />
        </div>
      </Popover>
    </>
  );
}
