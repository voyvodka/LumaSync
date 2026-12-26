import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { IconPlus, IconPower } from "@/shared/ui/icons";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { StageSwap } from "@/shared/ui/StageSwap/StageSwap";

import type { MissingHueArea } from "@/features/hue/state/missingHueArea";
import type { TranslationKey } from "@/features/i18n/catalogue";
import { useRunsForApp } from "@/features/mode/state/lightingControl";
import { useSceneEdit } from "@/features/scenes/state/scenesStore";

import { AmbilightStage } from "@/features/mode/ui/ambilight/AmbilightStage";
import { EffectControls } from "@/features/mode/ui/effects/EffectControls";
import { SolidStage, type SolidStageProps } from "@/features/mode/ui/solid/SolidStage";
import { MODE_KIND_ORDER, modeKind } from "@/features/mode/model/modeKinds";
import {
  DEFAULT_SOLID_COLOR,
  LIGHTING_MODE_KIND,
  normalizeAmbilightPayload,
  normalizeEffectPayload,
  type LightingModeConfig,
  type LitModeKind,
} from "@/shared/contracts/mode";
import styles from "./ModeStage.module.css";

const NOTHING_TO_LIGHT = {
  none: { text: "lights:stage.noLights", button: "lights:stage.addLight" },
  create: { text: "lights:stage.noArea", button: "lights:stage.createArea" },
  choose: { text: "lights:stage.noAreaChosen", button: "lights:stage.chooseArea" },
} as const satisfies Record<MissingHueArea | "none", { text: TranslationKey; button: TranslationKey }>;

interface ModeStageProps {
  mode: LightingModeConfig;
  /** The compact window's stages: fewer settings, a denser surface. */
  dense?: boolean;
  disabled?: boolean;
  linkNote?: string | null;
  onModeChange: (next: LightingModeConfig) => void;
  /** What the power button brings back while the lights are off. */
  lastLit: LitModeKind;
  /** "Turn on" while the lights are off; absent where turning on is locked. */
  onTurnOn?: () => void;
  /**
   * Nothing is connected to light: a light is offered to add instead of a turn-on that cannot, which on a fresh install was an amber button that did nothing.
   */
  onAddLight?: () => void;
  /** A Hue Bridge is paired and has no area to light: that is said, and made or chosen by the same button. */
  missingArea?: MissingHueArea | null;
  /** Nothing is connected to light and one of the user's lights is why: it is named, and opened. */
  trouble?: { name: string; word: string; onOpen: () => void };
  /** Every light is switched off, which their switches beside the stage put right: there is nothing to press here. */
  noneIsOn?: boolean;
  /** For Solid, on the page the lights are on. */
  ownColours?: SolidStageProps["own"];
  /** For Ambilight, there too: what is opened over the screen. */
  screenRows?: ReactNode;
}

/**
 * The running mode's stage, passed on to the next one when the mode changes. While the lights are off there is none:
 * one line says so, with what would turn them on, or what keeps them from it.
 */
export function ModeStage({
  mode,
  dense = false,
  disabled = false,
  linkNote = null,
  onModeChange,
  lastLit,
  onTurnOn,
  onAddLight,
  missingArea = null,
  trouble,
  noneIsOn = false,
  ownColours,
  screenRows,
}: ModeStageProps) {
  const { t } = useTranslation();
  // A scene being made or edited is shaped with its settings, not its choice of effect.
  const editingScene = useSceneEdit() !== null;
  const LitIcon = modeKind(lastLit).Icon;
  const forApp = useRunsForApp();
  const why = onAddLight
    ? NOTHING_TO_LIGHT[missingArea ?? "none"].text
    : noneIsOn
      ? "lights:stage.noneOn"
      : "lights:stage.dormant";

  const stage = (() => {
    switch (mode.kind) {
      case LIGHTING_MODE_KIND.OFF:
        return null;
      case LIGHTING_MODE_KIND.AMBILIGHT:
        return (
          <AmbilightStage
            disabled={disabled}
            dense={dense}
            ambilight={normalizeAmbilightPayload(mode.ambilight)}
            linkNote={linkNote}
            screenRows={screenRows}
            onChange={(ambilight) => onModeChange({ kind: LIGHTING_MODE_KIND.AMBILIGHT, ambilight })}
          />
        );
      case LIGHTING_MODE_KIND.SOLID:
        return (
          <SolidStage
            disabled={disabled}
            dense={dense}
            solid={mode.solid ?? DEFAULT_SOLID_COLOR}
            own={ownColours}
            onCommit={(solid) => onModeChange({ kind: LIGHTING_MODE_KIND.SOLID, solid })}
          />
        );
      default:
        return (
          <EffectControls
            disabled={disabled}
            variant={dense ? "compact" : "full"}
            galleryRow={editingScene}
            effect={normalizeEffectPayload(mode.effect)}
            onChange={(effect) => onModeChange({ kind: LIGHTING_MODE_KIND.EFFECT, effect })}
          />
        );
    }
  })();

  const lightsOff = (
    <div className={styles.off} data-dense={dense || undefined} data-testid="off-stage">
      <span className={styles.powerMark} aria-hidden>
        <IconPower />
      </span>
      <span className={styles.offText}>{trouble ? t("lights:stage.trouble", { name: trouble.name, word: trouble.word }) : t(why)}</span>
      {trouble ? (
        <button type="button" className={styles.turnOn} data-plain="" onClick={trouble.onOpen} data-testid="stage-open-light">
          {t("lights:stage.openLight")}
        </button>
      ) : onAddLight ? (
        <button type="button" className={styles.turnOn} onClick={onAddLight} data-plain={missingArea === "choose" ? "" : undefined} data-testid="stage-add-light">
          {missingArea !== "choose" && <IconPlus />}
          {t(NOTHING_TO_LIGHT[missingArea ?? "none"].button)}
        </button>
      ) : noneIsOn ? null : (
        /* There with a light on, disabled while it cannot: a button that went away mid-press read as
           a stall and moved what was under the pointer. */
        <button
          type="button"
          className={styles.turnOn}
          disabled={!onTurnOn}
          onClick={(event) => {
            // The row goes as the lights come on: focus moves to the power switch, which now says on.
            event.currentTarget
              .closest("[data-lights]")
              ?.querySelector<HTMLElement>("[data-power]")
              ?.focus({ preventScroll: true });
            onTurnOn?.();
          }}
          data-testid="stage-turn-on"
        >
          <LitIcon />
          {t("lights:power.turnOn", { mode: t(modeKind(lastLit).labelKey) })}
        </button>
      )}
    </div>
  );
  return (
    <div>
      <StageSwap stageKey={mode.kind} order={MODE_KIND_ORDER.indexOf(mode.kind)}>
        {stage ?? lightsOff}
      </StageSwap>
      {/* Not beside an edit: Save keeps what is changed there. */}
      <Reveal open={forApp && !editingScene}>
        <p className={styles.forApp} data-dense={dense || undefined} data-testid="stage-for-app">
          {t("lights:stage.forApp")}
        </p>
      </Reveal>
    </div>
  );
}
