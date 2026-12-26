import { useMemo } from "react";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { modeKind } from "@/features/mode/model/modeKinds";
import { useOptionalLightingActions, useRunningLightingMode } from "@/features/mode/state/lightingControl";
import { useSolidColorDraft } from "@/features/mode/ui/solid/useSolidColorDraft";
import { DEFAULT_SOLID_COLOR, LIGHTING_MODE_KIND, type LightingModeKind } from "@/shared/contracts/mode";
import type { PaintLook } from "@/shared/contracts/painting";
import { kelvinToRgb, type Rgb, rgbToHex } from "@/shared/lib/color";

import { colourLights, dimLights, likeTheOthers, ownBackground, ownLook } from "../../model/lightColours";
import type { ListedLight } from "../../model/lightList";

export interface LightPaint {
  /** Solid runs: a colour is seen, and can be chosen. */
  isOn: boolean;
  /** Another mode runs, or none: what is said in the wheel's place, and the way to Solid. */
  elsewhere: { mode: LightingModeKind; onSolid: () => void } | null;
  /** The colour of all, as CSS. */
  all: string;
  backgroundOf: (one: ListedLight) => { css: string; isWhole: boolean } | null;
  /** What is picked, to start the wheel anew for. */
  of: string;
  /** The colour of what is picked, and what a change of it does; null where none of it can have a colour of its own. */
  look: {
    now: PaintLook;
    /** 0–100: of all the lights, or of those picked beside the rest. */
    level: number;
    onColour: (rgb: Rgb) => void;
    onKelvin: (kelvin: number) => void;
    onLevel: (percent: number) => void;
  } | null;
  /** Those of them that can have none, and are lit as the rest. */
  without: readonly ListedLight[];
  /** The way back: to the colour of all for what is picked, to the colours before for all of them. */
  takeBack: { label: TranslationKey; onPress: () => void } | null;
}

/** Solid's colour as the list has it: of everybody with nothing picked, which takes back what single lights had, else
 *  of the lights that are picked alone. */
export function useLightPaint(picked: readonly ListedLight[]): LightPaint {
  const running = useRunningLightingMode();
  const actions = useOptionalLightingActions();
  const isOn = running?.kind === LIGHTING_MODE_KIND.SOLID && actions !== null;
  const solid = running?.solid ?? DEFAULT_SOLID_COLOR;
  const { draft, setColor, setKelvin, setBrightness, setPainted, putBack } = useSolidColorDraft({
    incoming: solid,
    isRunning: isOn,
    onCommit: (next) => actions?.changeMode({ kind: LIGHTING_MODE_KIND.SOLID, solid: next }),
  });
  const { painted } = draft;
  const keys = useMemo(() => [...new Set(picked.flatMap(({ paintKey }) => paintKey ?? []))], [picked]);
  const everybody: PaintLook = { r: draft.r, g: draft.g, b: draft.b, ...(draft.kelvin != null && { kelvin: draft.kelvin }) };

  const look = (): LightPaint["look"] => {
    if (!isOn) return null;
    if (picked.length === 0) return { now: everybody, level: Math.round(draft.brightness * 100), onColour: setColor, onKelvin: setKelvin, onLevel: (percent) => setBrightness(percent / 100) };
    if (keys.length === 0) return null;
    const now = ownLook(painted, keys[keys.length - 1]!) ?? everybody;
    return {
      now,
      level: now.share ?? 100,
      onColour: ({ r, g, b }) => setPainted(colourLights(painted, keys, { r, g, b })),
      onKelvin: (kelvin) => setPainted(colourLights(painted, keys, { ...kelvinToRgb(kelvin), kelvin })),
      onLevel: (percent) => setPainted(dimLights(painted, keys, percent, everybody)),
    };
  };
  const takeBack = (): LightPaint["takeBack"] => {
    if (!isOn) return null;
    if (picked.length === 0) return putBack && { label: "lights:solid.previousColours", onPress: putBack };
    return keys.some((key) => painted?.[key]) ? { label: "roomMap:view.list.likeTheOthers", onPress: () => setPainted(likeTheOthers(painted, keys)) } : null;
  };

  return {
    isOn,
    elsewhere: running && actions && !isOn ? { mode: running.kind, onSolid: () => actions.changeMode(modeKind(LIGHTING_MODE_KIND.SOLID).config({})) } : null,
    all: rgbToHex(draft),
    backgroundOf: ({ paintKey }) => ownBackground(painted, paintKey, draft),
    of: picked.map(({ id }) => id).join(),
    look: look(),
    without: isOn ? picked.filter(({ paintKey }) => paintKey === null) : [],
    takeBack: takeBack(),
  };
}
