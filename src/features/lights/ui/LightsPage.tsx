import { useTranslation } from "react-i18next";

import type { LocalSink } from "@/features/device/localSink";
import type { HueProbeVerdict } from "@/features/hue/state/useHueBridgeReachability";
import { MODE_KINDS } from "@/features/mode/model/modeKinds";
import { usePreference } from "@/features/persistence/preferences";
import { outputAvailability } from "@/features/mode/model/outputAvailability";
import { MODE_GUARD_REASONS, type ModeGuardReason } from "@/features/mode/state/modeGuard";
import { ModeStrip } from "@/features/mode/ui/ModeStrip";
import { usePlayingPicture } from "@/features/preview/state/previewSessionStore";
import { PictureCard } from "@/features/preview/ui/PictureCard";
import { roomAwareStatus } from "@/features/room-map/model/roomAware";
import { Scenes } from "@/features/scenes/ui/Scenes";
import { useRuntimeHealth } from "@/features/telemetry/runtimeHealthSource";
import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import { DEFAULT_SERIAL_BAUD } from "@/shared/contracts/device";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";
import type { ScenePlay } from "@/shared/contracts/lightingRuntime";
import {
  DEFAULT_SOLID_COLOR,
  LIGHTING_MODE_KIND,
  normalizeAmbilightPayload,
  normalizeEffectPayload,
  normalizeLightingModeConfig,
  type LightingModeConfig,
} from "@/shared/contracts/mode";
import { hasSerialLinkBudget, type RuntimeHealth } from "@/shared/contracts/telemetry";
import { rgbToHex } from "@/shared/lib/color";
import { shallowEqual } from "@/shared/lib/store";
import { ModeStage } from "@/features/mode/ui/ModeStage";
import { CapturedScreenRow } from "./CapturedScreenRow";
import { lightName, lightStateView, lightToFix, type Light } from "../model/lights";
import { useStageChange } from "../state/useStageChange";
import { OutputsRail } from "./OutputsRail";
import { useTvAnchor } from "./useTvAnchor";
import styles from "./LightsPage.module.css";

const selectLinkBudget = (health: RuntimeHealth) => ({
  linkConstrained: health.linkConstrained,
  linkMaxFps: health.linkMaxFps,
  linkBaud: health.linkBaud,
});

export interface LightsPageProps {
  mode: LightingModeConfig;
  /** The user's lights and how each is; the outputs column shows them. */
  lights: readonly Light[];
  outputTargets: HueRuntimeTarget[];
  /** Any local output — serial strip or WLED panel — is bound. */
  localOutputConnected: boolean;
  /** Which one, so the row can name it rather than always saying USB. */
  localSink: LocalSink | null;
  hueConfigured: boolean;
  /** The shell boot has settled; until then `hueConfigured: false` is not yet known. */
  bootstrapDone?: boolean;
  hueReachable?: boolean;
  /** What the last bridge probe found; picks the unavailable row's wording. */
  hueProbeVerdict?: HueProbeVerdict | null;
  calibration?: LedCalibrationConfig;
  modeLockReason: ModeGuardReason | null;
  isModeTransitioning?: boolean;
  onModeChange: (nextMode: LightingModeConfig, scene?: ScenePlay) => void;
  onOutputTargetsChange: (targets: HueRuntimeTarget[]) => void;
  /** The rail's "+": lights are added on Devices. */
  onAddOutput?: () => void;
  onOpenLight?: (light: Light) => void;
}

/**
 * Lights: the modes, the scenes, the running mode's stage, and where the light goes. The stage
 * column is capped and centred so a wide window does not stretch it.
 */
export function LightsPage({
  mode,
  lights,
  outputTargets,
  localOutputConnected,
  localSink,
  hueConfigured,
  bootstrapDone = true,
  hueReachable = true,
  hueProbeVerdict = null,
  calibration,
  modeLockReason,
  isModeTransitioning = false,
  onModeChange,
  onOutputTargetsChange,
  onAddOutput,
  onOpenLight,
}: LightsPageProps) {
  const { t, i18n } = useTranslation();
  const tvAnchor = useTvAnchor();
  const changeStage = useStageChange(onModeChange);
  const lastLit = usePreference("lastLitKind");
  const picture = usePlayingPicture();
  // Why the mode buttons are dim — calibration, no output, still checking — is said by the shell
  // notice queue, not here (docs/architecture/ui-and-shell.md).
  const calibrationLocked = modeLockReason === MODE_GUARD_REASONS.CALIBRATION_REQUIRED;
  // Without a reachable sink an activated mode starts a worker with nowhere to send frames; a
  // bridge still being checked is not one yet either, but it is not "missing".
  const availability = outputAvailability({
    localOutputConnected,
    hueConfigured,
    hueReachable,
    hueProbeVerdict,
    bootstrapDone,
  });
  // A choice in flight is not a lock: the strip and scenes ignore presses then, without dimming.
  const nonOffLocked = calibrationLocked || availability !== "ready";
  const fix = availability === "none" ? lightToFix(lights) : null;
  const normalized = normalizeLightingModeConfig(mode);
  const kind = normalized.kind;
  const solid = normalized.solid ?? DEFAULT_SOLID_COLOR;
  const effect = normalizeEffectPayload(normalized.effect);
  const ambilight = normalizeAmbilightPayload(normalized.ambilight);
  const brightnessPct = (v: number) => Math.round(v * 100);
  const totalLeds = calibration?.totalLeds;

  // Pushed by the worker, not polled. Gated on the flag, never on `linkMaxFps < 30`: the 0
  // sentinel means "no serial link this session".
  const linkBudget = useRuntimeHealth(selectLinkBudget, shallowEqual);
  const linkNote =
    kind === LIGHTING_MODE_KIND.AMBILIGHT &&
    outputTargets.includes("usb") &&
    hasSerialLinkBudget(linkBudget) &&
    linkBudget.linkConstrained
      ? `${t("lights:signal.linkBudget.constrained", {
          fps: Math.round(linkBudget.linkMaxFps),
          baud: new Intl.NumberFormat(i18n?.language).format(linkBudget.linkBaud ?? DEFAULT_SERIAL_BAUD),
        })} ${t("lights:signal.linkBudget.hint")}`
      : null;

  const roomAware = roomAwareStatus(tvAnchor, outputTargets, {
    configured: hueConfigured,
    reachable: hueReachable,
    verdict: hueProbeVerdict,
  });

  return (
    <div className={styles.page} data-lights>
      <div className={styles.scroll}>
        <div className={styles.column}>
          {/* No visible title: the mode strip already says what the page is. The rail's "Outputs"
              is an h2, so the page needs its h1 for a screen reader's outline. */}
          <h1 className="sr-only">{t("settings:nav.sections.lights")}</h1>
          <ModeStrip
            variant="full"
            value={picture === null ? kind : null}
            // Off is never locked by the calibration: lights left running behind a lock could not
            // be switched off otherwise.
            isDisabled={(k) => k !== LIGHTING_MODE_KIND.OFF && nonOffLocked}
            busy={isModeTransitioning}
            lastLit={lastLit}
            subtitles={{
              [LIGHTING_MODE_KIND.AMBILIGHT]: {
                key: "screen",
                text: t("lights:mode.ambilight.subtitle", { brightness: brightnessPct(ambilight.brightness) }),
              },
              [LIGHTING_MODE_KIND.SOLID]:
                solid.kelvin != null
                  ? {
                      key: "white",
                      text: t("lights:mode.solid.subtitleWhite", {
                        kelvin: solid.kelvin,
                        brightness: brightnessPct(solid.brightness),
                      }),
                    }
                  : {
                      key: "colour",
                      text: t("lights:mode.solid.subtitle", {
                        hex: rgbToHex(solid).toUpperCase(),
                        brightness: brightnessPct(solid.brightness),
                      }),
                    },
              [LIGHTING_MODE_KIND.EFFECT]: {
                key: effect.id,
                text: t("lights:mode.effect.subtitle", {
                  name: t(`lights:effect.names.${effect.id}`),
                  brightness: brightnessPct(effect.brightness),
                }),
              },
            }}
            // The kind alone: Rust keeps each mode's last settings.
            onSelect={(next) => onModeChange(MODE_KINDS[next].config({}))}
          />
          <Scenes mode={normalized} showsMode={picture === null} disabled={nonOffLocked} busy={isModeTransitioning} onApply={onModeChange} />
          {picture !== null ? (
            <PictureCard kind={picture} />
          ) : (
            <ModeStage
              mode={normalized}
              disabled={calibrationLocked}
              linkNote={linkNote}
              screenRow={<CapturedScreenRow />}
              onModeChange={changeStage}
              lastLit={lastLit}
              // Kind only: Rust brings back that mode's saved settings, the ones the dimmed stage shows.
              onTurnOn={nonOffLocked || isModeTransitioning ? undefined : () => onModeChange({ kind: lastLit })}
              onAddLight={availability === "none" ? onAddOutput : undefined}
              trouble={
                fix && onOpenLight ? { name: lightName(fix, t), word: t(lightStateView(fix).word), onOpen: () => onOpenLight(fix) } : undefined
              }
            />
          )}
        </div>
      </div>
      <OutputsRail
        lights={lights}
        outputTargets={outputTargets}
        localSink={localSink}
        totalLeds={totalLeds}
        roomAware={roomAware}
        isModeTransitioning={isModeTransitioning}
        onOutputTargetsChange={onOutputTargetsChange}
        onOpenLight={onOpenLight}
        onAddOutput={onAddOutput}
      />
    </div>
  );
}
