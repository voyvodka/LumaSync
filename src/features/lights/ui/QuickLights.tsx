import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";

import { useHueShellStatus, type HueShellStatus } from "@/features/hue/state/hueShellStatus";
import { useMissingHueArea } from "@/features/hue/state/missingHueArea";
import { modeKind } from "@/features/mode/model/modeKinds";
import { outputAvailability } from "@/features/mode/model/outputAvailability";
import {
  useLightingActions,
  useLightingControlState,
  type LightingControlState,
} from "@/features/mode/state/lightingControl";
import { MODE_GUARD_REASONS } from "@/features/mode/state/modeGuard";
import { ModeStrip } from "@/features/mode/ui/ModeStrip";
import { usePlayingPicture } from "@/features/preview/state/previewSessionStore";
import { PictureCard } from "@/features/preview/ui/PictureCard";
import { usePreference } from "@/features/persistence/preferences";
import { useNavigationActions } from "@/features/shell/navigationStore";
import { CompactScenes } from "@/features/scenes/ui/CompactScenes";
import type { ScenePlay } from "@/shared/contracts/lightingRuntime";
import { SECTION_IDS } from "@/shared/contracts/shell";
import {
  LIGHTING_MODE_KIND,
  normalizeLightingModeConfig,
  type LightingModeConfig,
  type LightingModeKind,
} from "@/shared/contracts/mode";
import { shallowEqual } from "@/shared/lib/store";
import { ModeStage } from "@/features/mode/ui/ModeStage";
import { needsLeds } from "../model/lightState";
import { isWithoutArea, lightName, lightToFix } from "../model/lights";
import { useLights, useOpenLight } from "../state/lights";

const selectCompactHue = (status: HueShellStatus) => ({
  hueConfigured: status.configured,
  hueReachable: status.reachable,
  // What the last bridge probe found; `null` while the first one is in flight.
  hueProbeVerdict: status.probeVerdict,
});

const selectCompactLighting = (state: LightingControlState) => ({
  lightingMode: state.lightingMode,
  outputTargets: state.outputTargets,
  localOutputConnected: state.localSink !== null,
  bootstrapDone: state.bootstrapDone,
  isModeTransitioning: state.isModeTransitioning,
  modeLockReason: state.modeLockReason,
});

/** A fragment, so the tray window and the 3D room's popover each lay it out in their own column. */
export const QuickLights = memo(function QuickLights({ scenes = true }: { scenes?: boolean }) {
  const { t } = useTranslation();
  const { hueConfigured, hueReachable, hueProbeVerdict } = useHueShellStatus(selectCompactHue, shallowEqual);
  const { lightingMode, outputTargets, localOutputConnected, bootstrapDone, isModeTransitioning, modeLockReason } =
    useLightingControlState(selectCompactLighting, shallowEqual);
  const { changeMode } = useLightingActions();
  const lastLit = usePreference("lastLitKind");
  const picture = usePlayingPicture();
  const { goToSection } = useNavigationActions();
  // Devices is a full-window section: going there opens the full window.
  const missingArea = useMissingHueArea();
  const addLight = useCallback(
    () => void goToSection(SECTION_IDS.DEVICES, missingArea === null ? undefined : "hue"),
    [goToSection, missingArea],
  );

  // Without this gate the worker starts with nowhere to send frames. A bridge still being checked
  // blocks activation too, but is not reported as missing.
  const availability = outputAvailability({
    localOutputConnected,
    hueConfigured,
    hueReachable,
    hueProbeVerdict,
    bootstrapDone,
  });
  const calibrationLocked = modeLockReason === MODE_GUARD_REASONS.CALIBRATION_REQUIRED;
  // A choice in flight is not a lock: the strip and scenes ignore presses then, without dimming.
  const nonOffLocked = availability !== "ready" || calibrationLocked;
  // Nothing lights until a chosen strip has its layout, so that is the one step the stage offers.
  const lights = useLights();
  const openLight = useOpenLight();
  const unlaid = calibrationLocked && availability !== "none" ? lights.find(needsLeds) : undefined;
  const mode = normalizeLightingModeConfig(lightingMode);

  // The kind alone: Rust keeps each mode's last settings, and a payload here would be taken as a
  // new choice of them. Solid carries the saved targets; the other kinds apply to whatever is live.
  const pickMode = useCallback(
    (kind: LightingModeKind) => {
      const config = modeKind(kind).config({});
      changeMode(kind === LIGHTING_MODE_KIND.SOLID ? { ...config, targets: outputTargets } : config);
    },
    [changeMode, outputTargets],
  );
  const change = useCallback(
    (next: LightingModeConfig, scene?: ScenePlay) =>
      changeMode(next.kind === LIGHTING_MODE_KIND.SOLID ? { ...next, targets: outputTargets } : next, scene),
    [changeMode, outputTargets],
  );
  const fix = availability === "none" ? lightToFix(lights) : null;

  return (
    <>
      <ModeStrip
        variant="compact"
        value={picture === null ? mode.kind : null}
        isDisabled={(kind) => kind !== LIGHTING_MODE_KIND.OFF && nonOffLocked}
        busy={isModeTransitioning}
        lastLit={lastLit}
        onSelect={pickMode}
      />
      {scenes && <CompactScenes mode={mode} showsMode={picture === null} disabled={nonOffLocked} busy={isModeTransitioning} onApply={change} />}
      {picture !== null ? (
        <PictureCard dense kind={picture} />
      ) : (
        <ModeStage
          dense
          mode={mode}
          disabled={nonOffLocked}
          // Always the user's: an edit left open in the full window is out of sight here, and its bar with it.
          onModeChange={change}
          lastLit={lastLit}
          onTurnOn={nonOffLocked || isModeTransitioning ? undefined : () => change({ kind: lastLit })}
          onAddLight={availability === "none" ? addLight : undefined}
          missingArea={missingArea}
          trouble={fix && !isWithoutArea(fix) ? { name: lightName(fix, t), word: t(fix.word), onOpen: () => openLight(fix) } : undefined}
          onSetUpLeds={unlaid ? () => openLight(unlaid) : undefined}
        />
      )}
    </>
  );
});
