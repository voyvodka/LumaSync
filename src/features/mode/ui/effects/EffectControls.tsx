import { useEffect, useRef, useState } from "react";

import type { EffectId } from "@/shared/contracts/effects";
import type { EffectPayload } from "@/shared/contracts/mode";
import { useArrivals } from "@/shared/lib/useArrivals";
import { useFlip } from "@/shared/lib/useFlip";
import { Stage } from "@/shared/ui/Stage/Stage";
import { takesPalette, withEffect, withPalette } from "../../model/effectEdits";
import { EffectGallery, EffectPicker } from "./EffectGallery";
import { EffectParams, effectSettingIds, type EffectParamGroup } from "./EffectParams";
import { PaletteStrip } from "./PaletteStrip";
import styles from "./EffectControls.module.css";

interface EffectControlsProps {
  effect: EffectPayload;
  /** Full: every setting and the gallery. Compact: brightness, a picker, the palettes and speed. */
  variant: "full" | "compact";
  disabled?: boolean;
  /** Every change, drags included: the running effect retunes in place. */
  onChange: (next: EffectPayload) => void;
  /** The gallery as one sideways row, so the settings sit near the top. Full variant only. */
  galleryRow?: boolean;
}

/** The Effect mode's controls: which effect, in which colours, and how it moves. */
export function EffectControls({
  effect,
  variant,
  disabled = false,
  onChange,
  galleryRow = false,
}: EffectControlsProps) {
  const [draft, setDraft] = useState(effect);
  const dragging = useRef(false);

  // What runs wins, except under a drag: the snapshot trails the pointer.
  useEffect(() => {
    if (!dragging.current) setDraft(effect);
  }, [effect]);

  const commit = (next: EffectPayload) => {
    setDraft(next);
    onChange(next);
  };
  const compact = variant === "compact";

  // The effect's own settings change with it: the block grows or folds to fit, a setting both
  // effects share slides to its new place, and one that is new fades in.
  const settingsRef = useRef<HTMLDivElement | null>(null);
  const palette = takesPalette(draft.id);
  const settingIds = [...(palette ? ["palettes"] : []), ...effectSettingIds(draft.id, compact, "more")];
  useFlip(settingsRef, settingIds, { resize: true, exits: true });
  const { arrived, settled } = useArrivals([...effectSettingIds(draft.id, compact, "lead"), ...settingIds]);

  const pick = (id: EffectId) => commit(withEffect(draft, id));
  const params = (group: EffectParamGroup) => (
    <EffectParams
      effect={draft}
      group={group}
      compact={compact}
      disabled={disabled}
      onChange={commit}
      onDragStart={() => {
        dragging.current = true;
      }}
      onDragEnd={() => {
        dragging.current = false;
      }}
      entering={arrived}
      onEntered={settled}
    />
  );

  return (
    <Stage dense={compact} className={styles.effect} testId="effect-controls">
      {params("lead")}
      {/* The choice of effect before its palettes: they come and go with the effect, and would
          otherwise move the gallery under the pointer. */}
      {compact ? (
        <EffectPicker effect={draft} disabled={disabled} onPick={pick} />
      ) : (
        <EffectGallery effect={draft} disabled={disabled} onPick={pick} row={galleryRow} />
      )}
      <div ref={settingsRef} className={styles.settings}>
        {palette ? (
          <div
            className={styles.setting}
            data-flip-id="palettes"
            data-entering={arrived.has("palettes") || undefined}
            onAnimationEnd={(event) => {
              if (event.target === event.currentTarget) settled("palettes");
            }}
          >
            <PaletteStrip
              effect={draft}
              disabled={disabled}
              onPick={(next, colors) => commit(withPalette(draft, next, colors))}
            />
          </div>
        ) : null}
        {params("more")}
      </div>
    </Stage>
  );
}
