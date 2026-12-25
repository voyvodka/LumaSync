import { createContext, useContext, useMemo, type ReactNode } from "react";

import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import type { LocalSink } from "@/features/device/localSink";
import type { HueRuntimeTarget, HueRuntimeTriggerSource } from "@/shared/contracts/hue";
import type { HueLeftOutReason } from "@/shared/contracts/lighting";
import type { LightingOutputsStatusCode, ScenePlay } from "@/shared/contracts/lightingRuntime";
import type { LightingModeConfig } from "@/shared/contracts/mode";
import { useMirroredStore, useStoreSelector, type Store } from "@/shared/lib/store";
import { useStableHandlers } from "@/shared/lib/useStableCallback";

import type { ModeGuardReason } from "./modeGuard";

/**
 * What the mode controls read: the runtime snapshot as the orchestrator
 * shows it, and the non-Hue inputs that decide whether a mode may start.
 * The Hue ones still travel as props until the Hue health store replaces them.
 */
export interface LightingControlState {
  /** What runs, with each mode's last settings kept through Off. */
  lightingMode: LightingModeConfig;
  /** The outputs the user chose, running or not. */
  outputTargets: HueRuntimeTarget[];
  /** This window's own choices in flight; see `useLightingModeOrchestrator`. */
  isModeTransitioning: boolean;
  modeLockReason: ModeGuardReason | null;
  /** Why the running mode goes on without Hue; `null` while Hue is in it, was not asked for, or Off. */
  hueHeldOutReason: HueLeftOutReason | null;
  /** What runs is an app's light, so what is changed under it lasts for that run alone. */
  forApp: boolean;
  /** Every test pattern run up to and including this one has ended; see `useEndedTestRun`. */
  endedTestRun: number;
  calibration: LedCalibrationConfig | undefined;
  /** The bound local output — serial strip or WLED panel — or `null` for none. */
  localSink: LocalSink | null;
  /** The shell boot has settled. Before it the saved pairing is unread, so the
   *  output gate reports checking rather than "no reachable output". */
  bootstrapDone: boolean;
  /** The launch restore has set the selection; a write before it would save over the stored one. */
  lightingRestored: boolean;
}

/** Apply, retune and release all go through the orchestrator's transaction. */
export interface LightingControlActions {
  /** A kind change is one `apply_outputs`; a nudge within the running kind is a coalesced retune.
   *  `scene` says `next` is a scene's look, whose brightness is not the user's. */
  changeMode: (next: LightingModeConfig, scene?: ScenePlay) => void;
  changeOutputTargets: (targets: HueRuntimeTarget[]) => void;
  /** The Devices Hue card's stop, routed through the mode orchestrator. */
  stopHueOutput: (triggerSource: HueRuntimeTriggerSource) => Promise<void>;
  /** The Devices Hue page's Start again and Reconnect; `null` when the request itself failed. */
  restartHueOutput: () => Promise<LightingOutputsStatusCode | null>;
}

interface LightingControl {
  store: Store<LightingControlState>;
  actions: LightingControlActions;
}

const LightingControlContext = createContext<LightingControl | null>(null);

/** Publishes `state` to the subscribers below; `actions` may be fresh closures every render. */
export function LightingControlProvider({
  state,
  actions,
  children,
}: {
  state: LightingControlState;
  actions: LightingControlActions;
  children: ReactNode;
}) {
  const store = useMirroredStore(state);
  const stableActions = useStableHandlers(actions);
  const value = useMemo(() => ({ store, actions: stableActions }), [store, stableActions]);
  return <LightingControlContext.Provider value={value}>{children}</LightingControlContext.Provider>;
}

function useLightingControl(): LightingControl {
  const control = useContext(LightingControlContext);
  if (control === null) throw new Error("LightingControl used outside LightingControlProvider");
  return control;
}

/** The slice `selector` picks; the caller re-renders only when that slice changes. */
export function useLightingControlState<S>(
  selector: (state: LightingControlState) => S,
  isEqual?: (a: S, b: S) => boolean,
): S {
  return useStoreSelector(useLightingControl().store, selector, isEqual);
}

const NO_STORE: Store<LightingControlState | null> = { get: () => null, set: () => {}, subscribe: () => () => {} };
const litForApp = (state: LightingControlState | null) => state !== null && state.forApp && state.lightingMode.kind !== "off";
const heldForApp = (state: LightingControlState | null) => state?.forApp ?? false;
const runningMode = (state: LightingControlState | null) => state?.lightingMode ?? null;

/** For a leaf that also renders outside the provider, where the other hooks throw: the state is `null` there. */
export function useOptionalLightingState<S>(selector: (state: LightingControlState | null) => S): S {
  const control = useContext(LightingControlContext);
  // Read-only here, so the wider type is safe: nothing below calls `set`.
  const store = (control?.store as Store<LightingControlState | null> | undefined) ?? NO_STORE;
  return useStoreSelector(store, selector);
}

const endedTestRun = (state: LightingControlState | null) => state?.endedTestRun ?? 0;

/** The newest test pattern run Rust has ended. A surface whose own `runId` it reaches lights nothing any more. */
export function useEndedTestRun(): number {
  return useOptionalLightingState(endedTestRun);
}

/** Whether what is lit is the light of an app. */
export function useRunsForApp(): boolean {
  return useOptionalLightingState(litForApp);
}

/** The same with the lights an app holds off among them. */
export function useAppHasLights(): boolean {
  return useOptionalLightingState(heldForApp);
}

export function useRunningLightingMode(): LightingModeConfig | null {
  return useOptionalLightingState(runningMode);
}

/** The whole state as it is now, for a one-off read (a copy at a press); subscribes to nothing. */
export function useLightingControlReader(): () => LightingControlState {
  return useLightingControl().store.get;
}

/** Identity-stable for the provider's lifetime. */
export function useLightingActions(): LightingControlActions {
  return useLightingControl().actions;
}
