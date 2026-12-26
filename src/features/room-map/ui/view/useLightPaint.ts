import { useMemo, useState } from "react";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { modeKind } from "@/features/mode/model/modeKinds";
import { useOptionalLightingActions, useRunningLightingMode } from "@/features/mode/state/lightingControl";
import { useSolidColorDraft } from "@/features/mode/ui/solid/useSolidColorDraft";
import { DEFAULT_SOLID_COLOR, LIGHTING_MODE_KIND, type LightingModeKind } from "@/shared/contracts/mode";
import type { Painted, PaintLook, Stretch } from "@/shared/contracts/painting";
import { kelvinToRgb, type Rgb, rgbToHex } from "@/shared/lib/color";

import { colourLights, dimLights, likeTheOthers, ownBackground, ownLook } from "../../model/lightColours";
import type { ListedLight } from "../../model/lightList";
import type { LightParts, Reach } from "../../model/lightParts";
import { useLightParts } from "../../state/useLightParts";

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
  /** The colour of all, which what is not painted has. */
  everybody: PaintLook;
  /** The one light that is picked, end to end, and the stretch of it that is meant; null where it has one colour alone. */
  along: {
    parts: LightParts;
    own: readonly Stretch[];
    /** Null for the whole light. */
    chosen: Reach | null;
    onChoose: (reach: Reach | null) => void;
  } | null;
  /** Those of them that can have none, and are lit as the rest. */
  without: readonly ListedLight[];
  /** The way back: to the colour of all for what is picked, to the colours before for all of them. */
  takeBack: { label: TranslationKey; onPress: () => void } | null;
  /** The last change was one colour too many (`PAINT_LIMITS`), and was not made. */
  isFull: boolean;
}

/** Solid's colour as the list has it: of everybody with nothing picked, which takes back what single lights had, else
 *  of the lights that are picked alone, or of a stretch of the one. */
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
  const only = picked.length === 1 ? picked[0]! : null;
  const parts = useLightParts(only);
  const [chosen, setChosen] = useState<{ of: string; reach: Reach } | null>(null);
  // Of the light it was chosen on: another one is picked whole, and so is that one when it is picked again.
  if (chosen && chosen.of !== only?.id) setChosen(null);
  const reach = parts && chosen && chosen.of === only?.id ? chosen.reach : undefined;
  const meant = [...picked.map(({ id }) => id), reach?.from, reach?.to].join();
  const [refusedOn, setRefusedOn] = useState<string | null>(null);
  if (refusedOn !== null && refusedOn !== meant) setRefusedOn(null);
  const lay = (next: Painted | null) => {
    setRefusedOn(next ? null : meant);
    if (next) setPainted(next);
  };
  const everybody: PaintLook = { r: draft.r, g: draft.g, b: draft.b, ...(draft.kelvin != null && { kelvin: draft.kelvin }) };

  const look = (): LightPaint["look"] => {
    if (!isOn) return null;
    if (picked.length === 0) return { now: everybody, level: Math.round(draft.brightness * 100), onColour: setColor, onKelvin: setKelvin, onLevel: (percent) => setBrightness(percent / 100) };
    if (keys.length === 0) return null;
    const now = ownLook(painted, keys[keys.length - 1]!, reach) ?? everybody;
    return {
      now,
      level: now.share ?? 100,
      onColour: ({ r, g, b }) => lay(colourLights(painted, keys, { r, g, b }, reach)),
      onKelvin: (kelvin) => lay(colourLights(painted, keys, { ...kelvinToRgb(kelvin), kelvin }, reach)),
      onLevel: (percent) => lay(dimLights(painted, keys, percent, everybody, reach)),
    };
  };
  const takeBack = (): LightPaint["takeBack"] => {
    if (!isOn) return null;
    if (picked.length === 0) return putBack && { label: "lights:solid.previousColours", onPress: putBack };
    return keys.some((key) => ownLook(painted, key, reach)) ? { label: "roomMap:view.list.likeTheOthers", onPress: () => lay(likeTheOthers(painted, keys, reach)) } : null;
  };

  return {
    isOn,
    elsewhere: running && actions && !isOn ? { mode: running.kind, onSolid: () => actions.changeMode(modeKind(LIGHTING_MODE_KIND.SOLID).config({})) } : null,
    all: rgbToHex(draft),
    backgroundOf: ({ paintKey }) => ownBackground(painted, paintKey, draft),
    of: picked.map(({ id }) => id).join(),
    look: look(),
    along:
      isOn && parts && only && keys.length === 1
        ? { parts, own: painted?.[keys[0]!] ?? [], chosen: reach ?? null, onChoose: (next) => setChosen(next && { of: only.id, reach: next }) }
        : null,
    everybody,
    without: isOn ? picked.filter(({ paintKey }) => paintKey === null) : [],
    takeBack: takeBack(),
    isFull: refusedOn === meant,
  };
}
