import { useCallback, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import {
  HUE_FORGET_STATUS,
  type HueChannelPlacementOverride,
  type HueForgetStatus,
  type HueOffBehavior,
} from "@/shared/contracts/hue";
import type { HueLeftOutReason } from "@/shared/contracts/lighting";
import type { HueChannelPlacement, HueZone } from "@/shared/contracts/roomMap";
import { isAreaHeldByAnotherApp } from "@/features/hue/model/areaGrouping";
import { bridgeDisplayName } from "@/features/hue/model/bridgeIdentity";
import {
  deriveHueBridgeCardState,
  huePairingErrorDescriptionKey,
} from "@/features/hue/model/hueBridgeCardState";
import { buildHueRuntimeStatusCard } from "@/features/hue/model/hueRuntimeStatusCard";
import { HUE_ONBOARDING_TRANSPORT_CODES } from "@/features/hue/model/onboardingStatusCodes";
import { useHueAreaEditor } from "@/features/hue/state/useHueAreaEditor";
import type { UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";
import { useBridgePlaces } from "@/features/hue/state/useBridgePlaces";
import { useLampLooks } from "@/features/light-area/state/useLampLooks";
import { LIGHT_VIEW, type LightView } from "@/features/lights/model/lightState";
import { pickAtOpening } from "@/features/room-map/state/pickAtOpening";
import { Reveal } from "@/shared/ui/Reveal/Reveal";

import { HueAddressRow } from "./HueAddressRow";
import { HueAreaLights } from "./HueAreaLights";
import { HueAreaRow } from "./HueAreaRow";
import { HueBridgePlaces } from "./HueBridgePlaces";
import { HueBridgeRow, HueNoteLine } from "./HueBridgeRow";
import { HueLamps } from "./HueLamps";
import { HueOffBehaviorRow } from "./HueOffBehaviorRow";
import { HUE_ACTIONS, HUE_STATE_VIEW, hueWordOf, resolveActions, type HueContext } from "./hueStateView";
import { useHueAreaChoice } from "./useHueAreaChoice";
import { useHueRestart } from "./useHueRestart";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";

export interface HuePageProps {
  isActive: boolean;
  /** Mounted once by the parent. Calling `useHueOnboarding()` here would open a second polling
   *  loop; the bridge throttles and drops the stream under two. */
  hue: UseHueOnboardingResult;
  /** The bridge was forgotten, and this page goes with it: what became of that is said elsewhere. */
  onForgotten?: (result: HueForgetStatus) => void;
  channelPlacements: HueChannelPlacement[];
  onPositionChange: (updated: HueChannelPlacement[]) => Promise<void>;
  /** What was last written to the bridge for the selected area. */
  syncedPositions?: HueChannelPlacementOverride[];
  onNavigateToRoomMap?: () => void;
  onSyncedPositionsChange?: (snapshot: HueChannelPlacementOverride[]) => Promise<void>;
  persistError: boolean;
  /** Room-map zones: a lamp bound to one stands where its zone has it, not where its own pair says. */
  zones: readonly HueZone[];
  /** Stop retrying and Stop Hue: its switch, off. A running mode lets go of it before the stream stops. */
  onStopHue: () => Promise<void>;
  /** Start again and Reconnect: one more try at the light, in the running mode. Rejects when the request
   *  itself failed; what comes of it the light's word says. */
  onRestartHue: () => Promise<void>;
  /** No mode runs, so there is nothing for a restarted Hue to join. */
  lightingOff: boolean;
  /** Why the running mode goes on without Hue, if it does. */
  leftOutReason: HueLeftOutReason | null;
  /** How Lights says the area is. */
  light?: LightView | null;
  /** The colour correction, which drives Hue as it drives the strips. */
  colorRow?: ReactNode;
  /** What Off does to the Hue lights; `null` until the saved value is read. */
  offBehavior?: HueOffBehavior | null;
  /** Saves the choice. Absent ⇒ the choice is not shown. */
  onOffBehaviorChange?: (next: HueOffBehavior) => void;
}

/** The Hue bridge: its state in a word, one amber action, the area and what Off does. */
export function HuePage({
  isActive,
  hue,
  onForgotten,
  channelPlacements,
  onPositionChange,
  syncedPositions,
  onSyncedPositionsChange,
  onNavigateToRoomMap,
  persistError,
  zones,
  onStopHue,
  onRestartHue,
  lightingOff,
  leftOutReason,
  light = null,
  colorRow,
  offBehavior = null,
  onOffBehaviorChange,
}: HuePageProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const {
    selectedBridgeId,
    selectedBridge,
    credentialState,
    selectedAreaId,
    selectedArea,
    credentials,
    runtimeStatus,
  } = hue;

  const derivedState = deriveHueBridgeCardState({
    selectedBridgeId,
    runtimeStatus,
    runtimeStatusUnavailable: hue.runtimeStatusReadFailure !== null,
    hueStatus: hue.status,
    credentialState,
    hasCredentials: credentials !== null,
    bridgeUnreachable: hue.bridgeUnreachable,
    isPairing: hue.isPairing,
    selectedAreaId,
    isReadinessStale: hue.isReadinessStale,
    readinessPassed: hue.canStartHue && !hue.isReadinessStale,
    areaHeldByAnotherApp: isAreaHeldByAnotherApp(selectedArea),
    leftOutReason,
  });

  const { state, isRestarting, failed: restartFailed, restart } = useHueRestart(derivedState, light, onRestartHue, hue.refreshRuntimeStatus);
  const isStreaming = runtimeStatus?.state === "Running";
  const lampLooks = useLampLooks(selectedAreaId ?? undefined, hue.areaChannels);

  const areaChoice = useHueAreaChoice(hue, state !== null && HUE_STATE_VIEW[state].area === "change");
  const isChoosing = state === "areaSelect";
  const editor = useHueAreaEditor({ hue, isChoosing, pick: areaChoice.pick, nameless: t("hue:areaEdit.nameless") });
  // While Hue is off the area for a change of its lights the runtime reads idle: the page stays the lit one,
  // and its word is that Hue is on its way back.
  const isPausing = editor.isPausing && !isStreaming;
  const shownState = isPausing ? "streaming" : state;
  const view = shownState ? HUE_STATE_VIEW[shownState] : null;
  // A bridge that went silent or refuses the key has its own way back first; what was typed waits for it.
  const isEditing =
    editor.open !== null &&
    (isPausing || (credentialState === "valid" && !hue.bridgeUnreachable && (isChoosing || !editor.open.isFirst)));

  /** The open area is the chosen one, whose lamps are read. */
  const showsPlaces = isEditing && selectedAreaId !== null && editor.open?.areaId === selectedAreaId;
  const places = useBridgePlaces({
    channels: hue.areaChannels,
    channelsAreaId: hue.channelsAreaId,
    isLoading: hue.isLoadingChannels,
    isOpen: showsPlaces,
    channelsStatus: hue.channelsStatus,
    channelsFromBridge: hue.channelsFromBridge,
    placements: channelPlacements,
    zones,
    onPositionChange,
    bridgeIp: selectedBridge?.ip,
    username: credentials?.username,
    areaId: selectedArea?.id,
    syncedPositions,
    onSyncedPositionsChange,
    onRefreshChannels: hue.refreshChannels,
  });
  const isHeld = places.isSaving || places.isPulling || editor.isReading;

  const [isForgetting, setIsForgetting] = useState(false);
  const [forgetFailure, setForgetFailure] = useState<HueForgetStatus | null>(null);
  const { forgetBridge, selectBridge } = hue;
  // A bridge with no key has nothing saved to forget: letting go of the selection is the whole of
  // it, and asking first would overstate it.
  const forget = useCallback(async () => {
    setForgetFailure(null);
    if (credentials === null) {
      selectBridge(null);
      return;
    }
    setIsForgetting(true);
    try {
      const result = await forgetBridge();
      if (result?.code === HUE_FORGET_STATUS.FAILED) setForgetFailure(result);
      else if (result !== null) onForgotten?.(result);
    } finally {
      setIsForgetting(false);
    }
  }, [credentials, selectBridge, forgetBridge, onForgotten]);
  const ctx: HueContext = {
    t,
    hue,
    runtimeModel: buildHueRuntimeStatusCard({ status: runtimeStatus }),
    pairingErrorKey: huePairingErrorDescriptionKey(hue.status?.code),
    gates: {
      areasDisabled: !selectedBridge || credentialState !== "valid" || hue.isLoadingAreas,
      readinessDisabled: !selectedBridge || !selectedAreaId || credentialState !== "valid" || hue.isCheckingReadiness,
    },
    onStopHue,
    restart,
    isRestarting,
    lightingOff,
    leftOutReason,
    light,
    areaChoice,
    forget: () => void forget(),
    forgetConfirm:
      credentials === null
        ? undefined
        : {
            title: t("hue:page.forgetConfirm.title"),
            text: t("hue:page.forgetConfirm.body"),
            confirmLabel: t("hue:page.forgetConfirm.confirm"),
            cancelLabel: t("hue:page.cancel"),
            testId: "hue-forget-confirm",
            confirmTestId: "hue-forget-confirm-yes",
          },
    isForgetting,
  };

  const title = selectedBridge ? bridgeDisplayName(selectedBridge.name) : t("hue:page.title");

  let body: ReactNode;
  if (selectedBridge && view) {
    const primary = view.primary === null ? null : (resolveActions([view.primary], ctx)[0] ?? null);
    const change = view.area === "change" ? HUE_ACTIONS.changeArea(ctx) : null;
    const { word, tone } = hueWordOf(isPausing ? HUE_STATE_VIEW.reconnecting : view, ctx);
    const showsArea = isEditing || view.area === "change" || (view.area === "show" && selectedArea !== null);
    const bridgeAction = primary?.id === "changeArea" ? null : primary;
    const beside = resolveActions(view.secondary, ctx);
    body = (
      <>
        <div className={pageStyles.rows}>
          <Reveal open>
            <HueBridgeRow
              stateKey={isPausing ? "reconnecting" : (state ?? "none")}
              address={selectedBridge.ip}
          word={t(word)}
          tone={tone}
          note={view.note?.(ctx) ?? null}
          // One amber action on the page, and an open area has it.
          primary={isEditing ? null : bridgeAction}
          secondary={isEditing && bridgeAction ? [...beside, bridgeAction] : beside}
          more={resolveActions(view.more, ctx)}
              moreLabel={t("hue:page.more", { name: title })}
            >
              <Reveal open={restartFailed && !isStreaming}>
                {restartFailed && !isStreaming ? <RestartFailureNote /> : null}
              </Reveal>
              <Reveal open={forgetFailure !== null}>
                {forgetFailure ? (
                  <HueNoteLine
                    error
                    note={{ lines: [t("hue:page.forgetResult.failed")], code: forgetFailure.code, testId: "hue-forget-result" }}
                  />
                ) : null}
              </Reveal>
            </HueBridgeRow>
          </Reveal>
          <Reveal open={showsArea}>
            <HueAreaRow
              hue={hue}
              editor={editor}
              choice={areaChoice}
              change={change}
              isHeld={isHeld}
              primary={view.primary === "changeArea"}
            />
          </Reveal>
          <Reveal open={isEditing}>{isEditing ? (
              <HueAreaLights editor={editor} isHeld={isHeld} onIdentify={hue.identifyLights}>
                {places.canSave && showsPlaces ? (
                  <HueBridgePlaces
                    places={places}
                    bridgeIp={selectedBridge.ip}
                    isStreaming={isStreaming}
                    isBusy={editor.busy !== null || editor.isReading}
                    persistError={persistError}
                    onChanged={editor.refresh}
                    onRepair={() => void hue.pair()}
                    onNavigateToRoomMap={onNavigateToRoomMap}
                  />
                ) : null}
              </HueAreaLights>
            ) : null}
          </Reveal>
          <Reveal open={shownState === "offline"}>
            {shownState === "offline" ? <HueAddressRow hue={hue} hint={t("hue:manualIp.movedDescription")} /> : null}
          </Reveal>
          {colorRow ? <Reveal open={!isEditing}>{colorRow}</Reveal> : null}
          {onOffBehaviorChange ? (
            <Reveal open={!isEditing}>
              <HueOffBehaviorRow value={offBehavior} onChange={onOffBehaviorChange} />
            </Reveal>
          ) : null}
        </div>

        {selectedAreaId && credentialState === "valid" && !isEditing ? (
          <HueLamps
            lampLooks={lampLooks}
            areaId={selectedAreaId}
            canLight={light === null || (light.word !== LIGHT_VIEW.off.word && (light.tone === "lit" || light.tone === "rest"))}
            channels={hue.areaChannels}
            isLoading={hue.isLoadingChannels}
            channelsStatus={hue.channelsStatus}
            placements={channelPlacements}
            syncedPositions={syncedPositions}
            zones={zones}
            onPositionChange={onPositionChange}
            persistError={persistError}
            lightNames={hue.lightNames}
            onIdentify={hue.identifyLights}
            onRefresh={() => void hue.refreshChannels()}
            onRepair={() => void hue.pair()}
            onShowInRoom={
              onNavigateToRoomMap &&
              ((channelId) => {
                pickAtOpening({ areaId: selectedAreaId, channelId });
                onNavigateToRoomMap();
              })
            }
          />
        ) : null}
      </>
    );
  } else {
    body = null;
  }

  return (
    <section className={pageStyles.page} hidden={!isActive} aria-labelledby={headingId} data-testid="hue-page">
      <h1 id={headingId} className={pageStyles.title}>
        {title}
      </h1>
      {body}
    </section>
  );
}

function RestartFailureNote() {
  const { t } = useTranslation();
  return (
    <HueNoteLine
      error
      note={{
        lines: [t("hue:page.restartFailed")],
        code: HUE_ONBOARDING_TRANSPORT_CODES.STREAM_RECOVERY_FAILED,
        testId: "hue-restart-failed",
      }}
    />
  );
}
