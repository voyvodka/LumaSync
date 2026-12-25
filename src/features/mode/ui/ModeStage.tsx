import { useTranslation } from "react-i18next";

import { usePresence } from "@/shared/lib/usePresence";
import { IconPlus, IconPower } from "@/shared/ui/icons";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { StageSwap } from "@/shared/ui/StageSwap/StageSwap";

import type { MissingHueArea } from "@/features/hue/state/missingHueArea";
import type { TranslationKey } from "@/features/i18n/catalogue";
import { useRunsForApp } from "@/features/mode/state/lightingControl";
import { useSceneEdit } from "@/features/scenes/state/scenesStore";

import { AmbilightStage } from "@/features/mode/ui/ambilight/AmbilightStage";
import { EffectControls } from "@/features/mode/ui/effects/EffectControls";
import { SolidStage } from "@/features/mode/ui/solid/SolidStage";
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
  disabled: boolean;
  linkNote?: string | null;
  onModeChange: (next: LightingModeConfig) => void;
  /** The mode shown, dimmed, while the lights are off: what the power button brings back. */
  lastLit: LitModeKind;
  /** "Turn on" on the dimmed stage; absent where turning on is locked. */
  onTurnOn?: () => void;
  /**
   * Nothing is connected to light: the dimmed stage offers to add a light instead of a turn-on that
   * cannot, which on a fresh install was an amber button that did nothing.
   */
  onAddLight?: () => void;
  /** A Hue Bridge is paired and has no area to light: that is said, and made or chosen by the same button. */
  missingArea?: MissingHueArea | null;
  /** Nothing is connected to light and one of the user's lights is why: it is named, and opened. */
  trouble?: { name: string; word: string; onOpen: () => void };
  /** A strip has no layout and holds every mode back: laying it out is offered instead of a turn-on. */
  onSetUpLeds?: () => void;
  /** Every light is switched off, which their switches beside the stage put right: there is nothing to press here. */
  noneIsOn?: boolean;
}

/**
 * The running mode's stage, passed on to the next one when the mode changes. While the lights are
 * off it stays: the last lit mode's stage, dimmed and out of reach, with a way to turn them on — so
 * turning the lights off and on moves nothing on the page.
 */
export function ModeStage({
  mode,
  dense = false,
  disabled,
  linkNote = null,
  onModeChange,
  lastLit,
  onTurnOn,
  onAddLight,
  missingArea = null,
  trouble,
  onSetUpLeds,
  noneIsOn = false,
}: ModeStageProps) {
  const { t } = useTranslation();
  const off = mode.kind === LIGHTING_MODE_KIND.OFF;
  const kind: LitModeKind = mode.kind === LIGHTING_MODE_KIND.OFF ? lastLit : mode.kind;
  // The veil over the dimmed stage fades in and, when the lights come back on, out with the dimming.
  const veil = usePresence(off, 200);
  // A scene being made or edited is shaped with its settings, not its choice of effect.
  const editingScene = useSceneEdit() !== null;
  const LitIcon = modeKind(lastLit).Icon;
  const forApp = useRunsForApp();
  const why = onAddLight
    ? NOTHING_TO_LIGHT[missingArea ?? "none"].text
    : onSetUpLeds
      ? "lights:stage.noLeds"
      : noneIsOn
        ? "lights:stage.noneOn"
        : "lights:stage.dormant";

  const stage = (() => {
    switch (kind) {
      case LIGHTING_MODE_KIND.AMBILIGHT:
        return (
          <AmbilightStage
            disabled={disabled}
            dense={dense}
            ambilight={normalizeAmbilightPayload(mode.ambilight)}
            linkNote={linkNote}
            onChange={(ambilight) => onModeChange({ kind: LIGHTING_MODE_KIND.AMBILIGHT, ambilight })}
          />
        );
      case LIGHTING_MODE_KIND.SOLID:
        return (
          <SolidStage
            disabled={disabled}
            dense={dense}
            solid={mode.solid ?? DEFAULT_SOLID_COLOR}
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

  const swap = (
    <StageSwap stageKey={kind} order={MODE_KIND_ORDER.indexOf(kind)}>
      <div className={styles.holder} data-dormant={off || undefined} data-testid={off ? "off-stage" : undefined}>
        <div className={styles.stage} inert={off || undefined}>
          {stage}
        </div>
        {veil.mounted ? (
          <div
            className={styles.veil}
            data-leaving={veil.leaving || undefined}
            data-ghost-skip
            inert={veil.leaving || undefined}
          >
            <div className={styles.dormant}>
              <span className={styles.powerMark} aria-hidden>
                <IconPower />
              </span>
              <span className={styles.dormantText}>
                {trouble ? t("lights:stage.trouble", { name: trouble.name, word: trouble.word }) : t(why)}
              </span>
              {trouble ? (
                <button type="button" className={styles.turnOn} data-plain="" onClick={trouble.onOpen} data-testid="stage-open-light">
                  {t("lights:stage.openLight")}
                </button>
              ) : onAddLight ? (
                <button type="button" className={styles.turnOn} onClick={onAddLight} data-plain={missingArea === "choose" ? "" : undefined} data-testid="stage-add-light">
                  {missingArea !== "choose" && <IconPlus />}
                  {t(NOTHING_TO_LIGHT[missingArea ?? "none"].button)}
                </button>
              ) : onSetUpLeds ? (
                <button type="button" className={styles.turnOn} data-plain="" onClick={onSetUpLeds} data-testid="stage-set-up-leds">
                  {t("lights:stage.setUpLeds")}
                </button>
              ) : noneIsOn ? null : (
                /* There with a light on, disabled while it cannot: a button that went away mid-press read as
                   a stall and moved what was under the pointer. */
                <button
                  type="button"
                  className={styles.turnOn}
                  disabled={!onTurnOn}
                  onClick={(event) => {
                    // The veil goes with the dimming: focus moves to the power switch, which now says on.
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
          </div>
        ) : null}
      </div>
    </StageSwap>
  );
  return (
    <div>
      {swap}
      {/* Not beside an edit: Save keeps what is changed there. */}
      <Reveal open={forApp && !editingScene}>
        <p className={styles.forApp} data-dense={dense || undefined} data-testid="stage-for-app">
          {t("lights:stage.forApp")}
        </p>
      </Reveal>
    </div>
  );
}
