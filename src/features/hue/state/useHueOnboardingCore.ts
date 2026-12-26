import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  HUE_CREDENTIAL_BACKENDS,
  HUE_CREDENTIAL_STATUS,
  HUE_FORGET_STATUS,
  HUE_RUNTIME_STATUS,
  HUE_STATUS,
  type HueForgetStatus,
} from "@/shared/contracts/hue";
import { HUE_BRIDGE_VERDICT, type HueBridgeVerdict } from "@/shared/contracts/hueHealth";
import type { ShellState } from "@/shared/contracts/shell";
import { parseCommandError } from "@/shared/contracts/status";
import { shellStore } from "../../persistence/shellStore";
import { hueCredentialEvents } from "../hueCredentialEvents";
import {
  applyAreaReadinessSnapshot,
  flattenAreaGroups,
  normalizeAreas,
  readinessOf,
} from "../model/areaGrouping";
import {
  dedupeBridges,
  normalizeIpValue,
  relocatedBridge,
  resolveManualIpError,
  sameBridgeId,
} from "../model/bridgeIdentity";
import {
  HUE_ONBOARDING_TRANSPORT_CODES as CODE,
  HUE_PAIRING_PENDING_LINK_BUTTON,
  type HueOnboardingStatus,
} from "../model/onboardingStatusCodes";
import {
  DEFAULT_STATE,
  type HueAreaAnswer,
  type HueAreaReadiness,
  type HueAreaRow,
  type HueOnboardingState,
  type UseHueOnboardingResult,
} from "../model/onboardingTypes";
import {
  HUE_PAIRING_POLL_INTERVAL_MS,
  HUE_PAIRING_POLL_WINDOW_MS,
  READINESS_STALE_MS,
} from "../model/pollingCadence";
import {
  checkHueStreamReadiness,
  discoverHueBridges,
  forgetHueBridge,
  listHueEntertainmentAreas,
  migrateHueCredentials,
  pairHueBridge,
  type HueBridgeSummary,
  type HuePairingCredentials,
  validateHueCredentials,
  verifyHueBridgeIp,
} from "../hueOnboardingApi";
import { getHueHealthState, retryHueHealthProbe } from "./hueHealthStore";
import { noteHueAreas } from "./missingHueArea";

export interface UseHueOnboardingCoreResult {
  state: HueOnboardingState;
  selectedBridge: HueBridgeSummary | null;
  selectedArea: HueAreaRow | null;
  isReadinessStale: boolean;
  canStartHue: boolean;
  publishStatus: (status: HueOnboardingStatus) => void;
  applyBackgroundReadiness: (
    areaId: string,
    response: Awaited<ReturnType<typeof checkHueStreamReadiness>>,
    checkedAt: number,
  ) => void;
  /** What the health monitor's last probe of the saved bridge found. */
  applyBridgeVerdict: (verdict: HueBridgeVerdict) => void;
  discover: UseHueOnboardingResult["discover"];
  selectBridge: (bridgeId: string | null) => void;
  forgetBridge: () => Promise<HueForgetStatus | null>;
  setManualIp: (value: string) => void;
  submitManualIp: UseHueOnboardingResult["submitManualIp"];
  recheckBridge: () => Promise<void>;
  pair: (bridgeId?: string) => Promise<void>;
  refreshAreas: () => Promise<void>;
  takeAreaAnswer: (answer: HueAreaAnswer) => void;
  selectArea: (areaId: string | null) => void;
  revalidateArea: () => Promise<void>;
}

function isPairingStatus(status: HueOnboardingStatus | null): boolean {
  return status?.code.startsWith("HUE_PAIRING_") ?? false;
}

/** For a save nobody awaits. The store already raised its write notice; this
 * keeps the rejection, and which save it was, out of the unhandled pile. */
function logSaveFailure(what: string): (error: unknown) => void {
  return (error) => {
    console.error(`[LumaSync] Hue onboarding: saving ${what} failed:`, error);
  };
}

type AreaListResponse = Awaited<ReturnType<typeof listHueEntertainmentAreas>>;

/** `null` when the bridge answered. A failure comes back with the same empty list as a bridge with
 *  no areas; applying it drops the saved area and turns Start off. */
function areaListFailure(response: AreaListResponse) {
  const { code } = response.status;
  if (code === HUE_STATUS.AREA_LIST_OK || code === HUE_STATUS.AREA_LIST_EMPTY) return null;
  return (prev: HueOnboardingState): HueOnboardingState => ({
    ...prev,
    isLoadingAreas: false,
    credentialState:
      code === HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED
        ? HUE_CREDENTIAL_STATUS.NEEDS_REPAIR
        : prev.credentialState,
    status: response.status,
  });
}

type HeldPairing = Pick<
  HueOnboardingState,
  "selectedBridgeId" | "credentials" | "credentialState" | "bridgeUnreachable"
>;

/** No answer says nothing about the key: only a refusal does (docs/architecture/hue.md). */
const BRIDGE_SILENT = {
  credentialState: HUE_CREDENTIAL_STATUS.UNKNOWN,
  bridgeUnreachable: true,
} as const satisfies Partial<HueOnboardingState>;

/** The answers that refuse the key, as the health monitor reads them (`verdict_for`). */
function refusesKey(code: string): boolean {
  return code === HUE_STATUS.CREDENTIAL_INVALID || code === HUE_STATUS.BRIDGE_IDENTITY_MISMATCH;
}

function monitorFindsBridgeSilent(): boolean {
  return getHueHealthState().snapshot?.bridge.verdict === HUE_BRIDGE_VERDICT.UNREACHABLE;
}

/** Its probe left before the page's own answer came, so it may still find the bridge silent. */
function monitorIsProbing(): boolean {
  return getHueHealthState().snapshot?.bridge.probing ?? false;
}

/** One-shot cleanup for pre-keychain installs; deliberately not a store
 * migration — see docs/architecture/hue.md. */
async function migrateStoredCredentialsToKeychain(storedState: ShellState): Promise<void> {
  if (storedState.credentialStorageBackend === HUE_CREDENTIAL_BACKENDS.KEYCHAIN) {
    return;
  }

  const username = storedState.hueAppKey;
  const clientKey = storedState.hueClientKey;
  if (!username || !clientKey) {
    return;
  }

  try {
    const response = await migrateHueCredentials(username, clientKey);
    if (response.backend !== HUE_CREDENTIAL_BACKENDS.KEYCHAIN) {
      return;
    }

    await shellStore.save({
      hueAppKey: undefined,
      hueClientKey: undefined,
      credentialStorageBackend: HUE_CREDENTIAL_BACKENDS.KEYCHAIN,
    });
    hueCredentialEvents.emit({ reason: "credentials-migrated" });
  } catch (error) {
    console.warn("[LumaSync] Hue credential keychain migration failed", error);
  }
}

/** Discovery, pairing, area listing and foreground readiness share one
 * state object and one patchState, so they are not split further. */
export function useHueOnboardingCore(): UseHueOnboardingCoreResult {
  const [state, setState] = useState<HueOnboardingState>(DEFAULT_STATE);
  // Read by the async flows after an await, where the render's `state` is stale. `patchState` is the
  // only writer, so it is current before the render that shows the change.
  const stateRef = useRef(state);
  const [readinessById, setReadinessById] = useState<Map<string, HueAreaReadiness>>(new Map());
  const [readinessCheckedAtById, setReadinessCheckedAtById] = useState<Map<string, number>>(new Map());

  const selectedBridge = useMemo(
    () => state.bridges.find((bridge) => bridge.id === state.selectedBridgeId) ?? null,
    [state.bridges, state.selectedBridgeId],
  );

  const selectedArea = useMemo(() => {
    return flattenAreaGroups(state.areaGroups).find((area) => area.id === state.selectedAreaId) ?? null;
  }, [state.areaGroups, state.selectedAreaId]);

  const isReadinessStale = useMemo(() => {
    if (!selectedArea?.readiness?.ready || !state.selectedAreaId) {
      return false;
    }

    const checkedAt = readinessCheckedAtById.get(state.selectedAreaId);
    if (!checkedAt) {
      return true;
    }

    return Date.now() - checkedAt > READINESS_STALE_MS;
  }, [readinessCheckedAtById, selectedArea?.readiness?.ready, state.selectedAreaId]);

  const canStartHue = useMemo(() => {
    return Boolean(
      selectedBridge &&
        state.credentials &&
        state.credentialState === HUE_CREDENTIAL_STATUS.VALID &&
        selectedArea &&
        selectedArea.readiness?.ready &&
        !isReadinessStale &&
        !state.isValidatingCredential,
    );
  }, [selectedBridge, selectedArea, state.credentials, state.credentialState, isReadinessStale, state.isValidatingCredential]);

  // The saved pairing while the card shows something else: another bridge, or a pairing run that has
  // not brought a new key. Letting go of that brings it back (docs/architecture/hue.md).
  const setAsideRef = useRef<HeldPairing | null>(null);

  const setPairingAside = useCallback(
    ({ selectedBridgeId, credentials, credentialState, bridgeUnreachable }: HeldPairing) => {
      if (credentials === null) return;
      setAsideRef.current = { selectedBridgeId, credentials, credentialState, bridgeUnreachable };
    },
    [],
  );

  /** What the card holds once it shows `bridgeId`: a key stays with the bridge that issued it. */
  const holdBridge = useCallback(
    (bridgeId: string): Partial<HueOnboardingState> => {
      const current = stateRef.current;
      if (current.selectedBridgeId === null || sameBridgeId(current.selectedBridgeId, bridgeId)) {
        return { selectedBridgeId: bridgeId };
      }
      setPairingAside(current);
      const setAside = setAsideRef.current;
      const comesBack = setAside?.selectedBridgeId != null && sameBridgeId(setAside.selectedBridgeId, bridgeId);
      if (comesBack) setAsideRef.current = null;
      return {
        selectedBridgeId: bridgeId,
        areasRead: false,
        credentials: comesBack ? setAside.credentials : null,
        credentialState: comesBack ? setAside.credentialState : HUE_CREDENTIAL_STATUS.UNKNOWN,
        bridgeUnreachable: comesBack && setAside.bridgeUnreachable,
        isValidatingCredential: false,
      };
    },
    [setPairingAside],
  );

  const patchState = useCallback((updater: (prev: HueOnboardingState) => HueOnboardingState) => {
    stateRef.current = updater(stateRef.current);
    setState(stateRef.current);
  }, []);

  const publishStatus = useCallback(
    (status: HueOnboardingStatus) => {
      patchState((prev) => ({ ...prev, status }));
    },
    [patchState],
  );

  const applyReadinessResult = useCallback(
    (
      areaId: string,
      response: Awaited<ReturnType<typeof checkHueStreamReadiness>>,
      options?: {
        publishStatus?: boolean;
        /** When the bridge answered; defaults to now. */
        checkedAt?: number;
      },
    ) => {
      const readiness: HueAreaReadiness = {
        ready: response.readiness.ready,
        reasons: response.readiness.reasons,
        code: response.status.code,
        message: response.status.message,
        details: response.status.details,
      };

      setReadinessById((prev) => {
        const next = new Map(prev);
        next.set(areaId, readiness);
        return next;
      });

      setReadinessCheckedAtById((prev) => {
        const next = new Map(prev);
        next.set(areaId, options?.checkedAt ?? Date.now());
        return next;
      });

      patchState((prev) => {
        const areaGroups = applyAreaReadinessSnapshot(prev.areaGroups, areaId, readiness);

        return {
          ...prev,
          areaGroups,
          // The bridge refused the key mid-session: without this the card kept
          // reading "paired" until the next boot validation.
          credentialState:
            response.status.code === HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED
              ? HUE_CREDENTIAL_STATUS.NEEDS_REPAIR
              : prev.credentialState,
          status: options?.publishStatus === false ? prev.status : response.status,
        };
      });
    },
    [patchState],
  );

  const savedAreaIdRef = useRef<string | null>(null);
  // A new pairing's first area is chosen for the user, who has none; nothing after it is, or the lamps of
  // another room light up. Off again as soon as there has been one.
  const firstAreaRef = useRef(false);

  const areaSavesRef = useRef(0);
  const saveArea = useCallback((areaId: string | null, what: string) => {
    firstAreaRef.current = false;
    areaSavesRef.current += 1;
    // Emit only once the write has landed: the subscriber re-reads the
    // store, so firing early hands it the value this call replaced.
    void shellStore
      .save({ lastHueAreaId: areaId ?? undefined })
      .then(() => {
        savedAreaIdRef.current = areaId;
        hueCredentialEvents.emit({ reason: "area-selected" });
      })
      .catch(logSaveFailure(what))
      .finally(() => {
        areaSavesRef.current -= 1;
      });
  }, []);

  // Rust writes the choice too: a deleted area is none any more, and an undone delete is one again.
  // While a choice made here is on its way to the file, that one is the newer.
  useEffect(
    () =>
      shellStore.onSaved((saved) => {
        if (!("lastHueAreaId" in saved) || areaSavesRef.current > 0) return;
        const areaId = saved.lastHueAreaId ?? null;
        savedAreaIdRef.current = areaId;
        if (areaId !== null) firstAreaRef.current = false;
        if (stateRef.current.selectedAreaId !== areaId) patchState((prev) => ({ ...prev, selectedAreaId: areaId }));
      }),
    [patchState],
  );

  // Credentials come in as an argument because `pair()` calls this before its
  // captured `state.credentials` has caught up — still null on a first pairing,
  // still the superseded key on a re-pair.
  // The bridge is an argument too: a pairing started from "+ Pair" or finished
  // by a timer-driven retry runs before `selectedBridge` has re-rendered.
  const refreshAreasWith = useCallback(async (
    credentials: HuePairingCredentials | null,
    bridge: HueBridgeSummary | null = selectedBridge,
  ) => {
    if (!bridge || !credentials) {
      return;
    }

    patchState((prev) => ({
      ...prev,
      isLoadingAreas: true,
    }));

    try {
      const response = await listHueEntertainmentAreas(bridge.ip, credentials.username);
      const failed = areaListFailure(response);
      if (failed) {
        patchState(failed);
        return;
      }
      const normalizedGroups = normalizeAreas(response.areas, readinessById);

      const flattened = flattenAreaGroups(normalizedGroups);
      const stored = stateRef.current.selectedAreaId;
      const first = stored === null && firstAreaRef.current ? (flattened[0]?.id ?? null) : null;
      const nextSelectedAreaId = flattened.some((area) => area.id === stored) ? stored : first;
      if (stored !== null || first !== null) firstAreaRef.current = false;

      patchState((prev) => ({
        ...prev,
        areaGroups: normalizedGroups,
        areasRead: true,
        selectedAreaId: nextSelectedAreaId,
        isLoadingAreas: false,
        status: response.status,
      }));

      // Rust re-applies the running mode on a save that names the area, changed or not.
      if (nextSelectedAreaId === savedAreaIdRef.current) hueCredentialEvents.emit({ reason: "area-selected" });
      else saveArea(nextSelectedAreaId, "the listed area");
    } catch (error) {
      patchState((prev) => ({
        ...prev,
        isLoadingAreas: false,
        status: {
          code: CODE.AREA_LIST_FAILED,
          message: "Could not list Hue entertainment areas.",
          details: parseCommandError(error).message,
        },
      }));
    }
  }, [patchState, readinessById, saveArea, selectedBridge]);

  const refreshAreas = useCallback(async () => {
    await refreshAreasWith(state.credentials);
  }, [refreshAreasWith, state.credentials]);

  const areaCount = state.areasRead ? flattenAreaGroups(state.areaGroups).length : null;
  useEffect(() => {
    if (areaCount !== null) noteHueAreas(areaCount);
  }, [areaCount]);

  const takeAreaAnswer = useCallback(({ code, message, details, areas }: HueAreaAnswer) => {
    if (code === HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED) {
      patchState((prev) => ({ ...prev, credentialState: HUE_CREDENTIAL_STATUS.NEEDS_REPAIR, status: { code, message, details } }));
    }
    if (areas === null) return;
    patchState((prev) => ({ ...prev, areaGroups: normalizeAreas(areas, readinessOf(prev.areaGroups)), areasRead: true }));
  }, [patchState]);

  // Asks the bridge whether the saved key still works, then lists its areas.
  // Boot runs it, and so does anything that has just learned where the
  // bridge is now: Retry, a rediscovery, a new address typed in.
  const validateBridge = useCallback(async (
    bridge: HueBridgeSummary,
    credentials: HuePairingCredentials,
    isCancelled: () => boolean = () => false,
  ) => {
    // An answer about a key the card no longer holds is not about what it shows.
    const patchIfHeld = (patch: (prev: HueOnboardingState) => HueOnboardingState) =>
      patchState((prev) => (prev.credentials === credentials ? patch(prev) : prev));

    if (stateRef.current.credentials !== credentials) return;
    patchState((prev) => ({
      ...prev,
      credentialState: HUE_CREDENTIAL_STATUS.UNKNOWN,
      isValidatingCredential: true,
    }));

    try {
      const validation = await validateHueCredentials(bridge.ip, credentials.username, credentials.clientKey);
      if (isCancelled()) {
        return;
      }

      if (!validation.valid && !refusesKey(validation.status.code)) {
        patchIfHeld((prev) => ({
          ...prev,
          ...BRIDGE_SILENT,
          isValidatingCredential: false,
          status: validation.status,
        }));
        return;
      }

      const credentialState = validation.valid ? HUE_CREDENTIAL_STATUS.VALID : HUE_CREDENTIAL_STATUS.NEEDS_REPAIR;
      patchIfHeld((prev) => ({
        ...prev,
        credentialState,
        bridgeUnreachable: false,
        isValidatingCredential: false,
        status: validation.status,
      }));
      if (stateRef.current.credentials !== credentials) return;
      // Lights shows the monitor's verdict, and a probe that gave up looks again only when asked.
      if (monitorFindsBridgeSilent() || monitorIsProbing()) retryHueHealthProbe();

      await shellStore.save({ hueCredentialStatus: credentialState });

      if (!validation.valid) {
        return;
      }

      const areas = await listHueEntertainmentAreas(bridge.ip, credentials.username);
      if (isCancelled()) {
        return;
      }

      const failed = areaListFailure(areas);
      if (failed) {
        patchIfHeld(failed);
        return;
      }

      const { selectedAreaId } = stateRef.current;
      const areaGone = selectedAreaId !== null && !areas.areas.some((area) => area.id === selectedAreaId);
      patchIfHeld((prev) => ({
        ...prev,
        // A re-check must not wipe the readiness the rows already carry:
        // Start stays disabled until an area reads ready again.
        areaGroups: normalizeAreas(areas.areas, readinessOf(prev.areaGroups)),
        areasRead: true,
        ...(areaGone ? { selectedAreaId: null } : {}),
        status: areas.status,
      }));
      if (areaGone && stateRef.current.credentials === credentials) saveArea(null, "that the area is gone");
    } catch (error) {
      if (isCancelled()) {
        return;
      }

      patchIfHeld((prev) => ({
        ...prev,
        ...BRIDGE_SILENT,
        isValidatingCredential: false,
        status: {
          code: CODE.CREDENTIAL_CHECK_FAILED,
          message: "Could not validate saved Hue credentials.",
          details: parseCommandError(error).message,
        },
      }));
    }
  }, [patchState, saveArea]);

  // A bridge DHCP moved keeps its id, so a rediscovery or a typed address is
  // the moment to learn where it went: remember the new address — saving
  // `lastHueBridge` also re-arms the health monitor — and ask it again.
  const adoptBridgeAddress = useCallback(async (
    bridge: HueBridgeSummary,
    moved: boolean,
    current: HueOnboardingState,
  ) => {
    // An unpaired bridge on show must not replace the saved one, whose key is set aside.
    const pairedId = setAsideRef.current?.selectedBridgeId ?? bridge.id;
    if (moved && sameBridgeId(pairedId, bridge.id)) {
      await shellStore.save({ lastHueBridge: bridge });
    }
    const unsettled = current.credentialState === HUE_CREDENTIAL_STATUS.UNKNOWN && !current.isValidatingCredential;
    if (current.credentials && (moved || current.bridgeUnreachable || unsettled)) {
      await validateBridge(bridge, current.credentials);
    }
  }, [validateBridge]);

  const recheckBridge = useCallback(async () => {
    const current = stateRef.current;
    const bridge = current.bridges.find((candidate) => candidate.id === current.selectedBridgeId);
    if (!bridge || !current.credentials) {
      return;
    }
    await validateBridge(bridge, current.credentials);
  }, [validateBridge]);

  const applyBridgeVerdict = useCallback((verdict: HueBridgeVerdict) => {
    const current = stateRef.current;
    const { credentials } = current;
    const bridge = current.bridges.find((candidate) => candidate.id === current.selectedBridgeId);
    // The probe asks the saved bridge, which is the one on show only while its key is held.
    if (!bridge || !credentials || current.isPairing) return;
    if (verdict === HUE_BRIDGE_VERDICT.UNREACHABLE) {
      patchState((prev) => (prev.credentials === credentials ? { ...prev, ...BRIDGE_SILENT } : prev));
      return;
    }
    // Asked again rather than taken over: that also lists the areas, and names why a key is refused.
    const keyRefused =
      verdict === HUE_BRIDGE_VERDICT.CREDENTIAL_REJECTED && current.credentialState === HUE_CREDENTIAL_STATUS.VALID;
    if ((current.bridgeUnreachable || keyRefused) && !current.isValidatingCredential) {
      void validateBridge(bridge, credentials);
    }
  }, [patchState, validateBridge]);

  const discover = useCallback(async ({ localOnly = false }: { localOnly?: boolean } = {}) => {
    patchState((prev) => ({
      ...prev,
      isDiscovering: true,
    }));

    try {
      const response = await discoverHueBridges({ localOnly });
      const current = stateRef.current;
      const selected = current.bridges.find((bridge) => bridge.id === current.selectedBridgeId) ?? null;
      const moved = selected ? relocatedBridge(selected, response.bridges) : null;
      const found = moved ?? (selected && response.bridges.some((bridge) => sameBridgeId(bridge.id, selected.id))
        ? selected
        : null);
      const fresh = dedupeBridges(response.bridges);
      // The paired bridge may have moved while another one is on show; its key comes back at Cancel.
      const pairedId = setAsideRef.current?.selectedBridgeId ?? null;
      const paired = pairedId === null || (selected && sameBridgeId(selected.id, pairedId))
        ? null
        : current.bridges.find((bridge) => sameBridgeId(bridge.id, pairedId)) ?? null;
      const pairedMoved = paired ? relocatedBridge(paired, response.bridges) : null;

      patchState((prev) => {
        // The selected bridge first: the scan may spell its id in the other case.
        const kept = [found, pairedMoved].filter((bridge) => bridge !== null);
        const merged = dedupeBridges([...kept, ...fresh, ...prev.bridges]);
        const selectedExists = prev.selectedBridgeId && merged.some((bridge) => bridge.id === prev.selectedBridgeId);
        // Selecting a bridge hides the list of found ones, so a scan only
        // picks one for the user when there is nothing to choose between.
        const selectedBridgeId = selectedExists
          ? prev.selectedBridgeId
          : fresh.length === 1
            ? fresh[0]?.id ?? null
            : null;
        return {
          ...prev,
          bridges: merged,
          selectedBridgeId,
          isDiscovering: false,
          status: localOnly ? prev.status : response.status,
        };
      });

      if (pairedMoved) await shellStore.save({ lastHueBridge: pairedMoved });
      if (found) {
        await adoptBridgeAddress(found, moved !== null, current);
      }
    } catch (error) {
      patchState((prev) => ({
        ...prev,
        isDiscovering: false,
        status: localOnly
          ? prev.status
          : {
              code: CODE.DISCOVERY_FAILED,
              message: "Could not discover Hue bridges.",
              details: parseCommandError(error).message,
            },
      }));
      if (localOnly) console.warn("[LumaSync] looking for Hue bridges failed:", error);
    }
  }, [adoptBridgeAddress, patchState]);

  const setManualIp = useCallback(
    (value: string) => {
      patchState((prev) => ({
        ...prev,
        manualIp: value,
        manualIpError: resolveManualIpError(value),
      }));
    },
    [patchState],
  );

  const pairingRunRef = useRef(0);
  const pairingBridgeIdRef = useRef<string | null>(null);
  const pairingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Bumping the run id orphans any request still in flight: its answer is
  // dropped instead of resurrecting a pairing the user walked away from.
  const stopPairingPoll = useCallback(() => {
    pairingRunRef.current += 1;
    pairingBridgeIdRef.current = null;
    if (pairingTimerRef.current !== null) {
      clearTimeout(pairingTimerRef.current);
      pairingTimerRef.current = null;
    }
  }, []);

  useEffect(() => stopPairingPoll, [stopPairingPoll]);

  const selectBridge = useCallback(
    (bridgeId: string | null) => {
      const stopsPairing = pairingBridgeIdRef.current !== null && pairingBridgeIdRef.current !== bridgeId;
      if (stopsPairing) {
        stopPairingPoll();
      }
      const setAside = setAsideRef.current;
      if (bridgeId === null && setAside !== null) {
        setAsideRef.current = null;
        // A scan since may list it under the other spelling of its id.
        const { selectedBridgeId, credentials } = setAside;
        const bridge = selectedBridgeId === null
          ? undefined
          : stateRef.current.bridges.find(({ id }) => sameBridgeId(id, selectedBridgeId));
        patchState((prev) => ({
          ...prev,
          ...setAside,
          selectedBridgeId: bridge?.id ?? selectedBridgeId,
          isValidatingCredential: false,
          isPairing: false,
          status: isPairingStatus(prev.status) ? null : prev.status,
        }));
        // What was known when it was set aside may be out of date, or never have been settled.
        if (
          bridge && credentials
          && (setAside.credentialState !== HUE_CREDENTIAL_STATUS.VALID || monitorFindsBridgeSilent())
        ) {
          void validateBridge(bridge, credentials);
        }
        return;
      }
      const held = bridgeId === null ? { selectedBridgeId: null } : holdBridge(bridgeId);
      patchState((prev) => {
        const bridgeChanged = bridgeId === null || bridgeId !== prev.selectedBridgeId;
        return {
          ...prev,
          ...held,
          // Clear unreachable flag when bridge is removed or a different bridge is selected.
          bridgeUnreachable: bridgeChanged ? false : prev.bridgeUnreachable,
          isPairing: stopsPairing ? false : prev.isPairing,
          // A pairing verdict belongs to the bridge it came from; carried over, it
          // lands a reselected bridge straight back on the stale pairing card.
          status: bridgeChanged && isPairingStatus(prev.status) ? null : prev.status,
        };
      });
    },
    [holdBridge, patchState, stopPairingPoll, validateBridge],
  );

  // Rust clears the saved pairing and the keychain pair; this clears what the
  // hook holds, unless nothing was forgotten.
  const forgetBridge = useCallback(async (): Promise<HueForgetStatus | null> => {
    const bridgeId = stateRef.current.selectedBridgeId;
    if (bridgeId === null) return null;
    stopPairingPoll();
    let response: HueForgetStatus;
    try {
      response = await forgetHueBridge(bridgeId);
    } catch (error) {
      console.error("[LumaSync] Forgetting the Hue bridge failed:", error);
      return {
        code: HUE_FORGET_STATUS.FAILED,
        message: "The Hue bridge was not forgotten.",
        details: parseCommandError(error).message,
      };
    }
    if (response.code === HUE_FORGET_STATUS.FAILED) {
      console.warn(`[LumaSync] Hue bridge not forgotten: ${response.details ?? response.message}`);
      return response;
    }
    setAsideRef.current = null;
    savedAreaIdRef.current = null;
    setReadinessById(new Map());
    setReadinessCheckedAtById(new Map());
    patchState((prev) => ({
      ...prev,
      bridges: prev.bridges.filter((bridge) => !sameBridgeId(bridge.id, bridgeId)),
      selectedBridgeId: null,
      credentials: null,
      credentialState: HUE_CREDENTIAL_STATUS.UNKNOWN,
      isValidatingCredential: false,
      bridgeUnreachable: false,
      areaGroups: [],
      areasRead: false,
      selectedAreaId: null,
      isPairing: false,
      status: null,
    }));
    hueCredentialEvents.emit({ reason: "forgotten" });
    return response;
  }, [patchState, stopPairingPoll]);

  const submitManualIp = useCallback(async (address?: string): Promise<HueBridgeSummary | null> => {
    const manualIp = normalizeIpValue(address ?? state.manualIp);
    const ipError = resolveManualIpError(manualIp);
    if (ipError) {
      patchState((prev) => ({
        ...prev,
        manualIp: manualIp,
        manualIpError: ipError,
      }));
      return null;
    }

    patchState((prev) => ({
      ...prev,
      isDiscovering: true,
      manualIp: manualIp,
      manualIpError: null,
    }));

    try {
      const response = await verifyHueBridgeIp(manualIp);
      const current = stateRef.current;
      const bridge = response.bridge;
      // The bridge on show, or the paired one set aside: either may have moved to this address.
      const isKnown =
        bridge !== null
        && [current.selectedBridgeId, setAsideRef.current?.selectedBridgeId].some((id) => id && sameBridgeId(id, bridge.id));
      const known = isKnown ? (current.bridges.find(({ id }) => sameBridgeId(id, bridge.id)) ?? null) : null;
      const moved = known && bridge ? relocatedBridge(known, [bridge]) : null;
      const kept = moved ?? known ?? bridge;
      const held = kept ? holdBridge(kept.id) : {};

      patchState((prev) => ({
        ...prev,
        ...held,
        bridges: kept ? dedupeBridges([kept, ...prev.bridges]) : prev.bridges,
        isDiscovering: false,
        status: response.status,
      }));

      if (kept && known) {
        await adoptBridgeAddress(kept, moved !== null, { ...current, ...held });
      } else if (bridge && current.selectedBridgeId === null) {
        await shellStore.save({ lastHueBridge: bridge });
      }
      return kept;
    } catch (error) {
      patchState((prev) => ({
        ...prev,
        isDiscovering: false,
        status: {
          code: CODE.IP_UNREACHABLE,
          message: "Could not verify Hue bridge IP.",
          details: parseCommandError(error).message,
        },
      }));
      return null;
    }
  }, [adoptBridgeAddress, holdBridge, patchState, state.manualIp]);

  const pair = useCallback(async (bridgeId?: string) => {
    // By the state as it is: one a typed address has just found is paired in the same step.
    const bridge = bridgeId === undefined
      ? selectedBridge
      : stateRef.current.bridges.find((candidate) => candidate.id === bridgeId) ?? null;
    if (!bridge) {
      return;
    }

    stopPairingPoll();
    const run = pairingRunRef.current;
    pairingBridgeIdRef.current = bridge.id;
    const deadline = Date.now() + HUE_PAIRING_POLL_WINDOW_MS;

    // Until a new key arrives the old pairing is the saved one, a re-pair of the same bridge included.
    const current = stateRef.current;
    setPairingAside(current);
    const held = holdBridge(bridge.id);
    if (held.credentials) setPairingAside({ ...current, ...held });
    patchState((prev) => ({
      ...prev,
      ...held,
      isPairing: true,
      status: isPairingStatus(prev.status) ? null : prev.status,
    }));

    const attempt = async (): Promise<void> => {
      try {
        const response = await pairHueBridge(bridge.ip);
        if (run !== pairingRunRef.current) {
          return;
        }

        const waitingForLinkButton =
          response.status.code === HUE_STATUS.PAIRING_LINK_BUTTON_NOT_PRESSED
          && Date.now() + HUE_PAIRING_POLL_INTERVAL_MS <= deadline;

        if (waitingForLinkButton) {
          patchState((prev) => ({
            ...prev,
            credentialState: HUE_CREDENTIAL_STATUS.NEEDS_REPAIR,
            bridgeUnreachable: false,
            isPairing: true,
            status: {
              code: HUE_PAIRING_PENDING_LINK_BUTTON,
              message: "Waiting for the bridge link button to be pressed.",
              details: null,
            },
          }));
          pairingTimerRef.current = setTimeout(() => {
            pairingTimerRef.current = null;
            void attempt();
          }, HUE_PAIRING_POLL_INTERVAL_MS);
          return;
        }

        // Anything else ends the run, including a 101 past the deadline, which
        // the card shows as timed out. Rate-limited and busy answers stop here
        // too: retrying into a throttling bridge only extends the throttle.
        pairingBridgeIdRef.current = null;
        patchState((prev) => ({
          ...prev,
          credentials: response.credentials ?? prev.credentials,
          isValidatingCredential: response.credentials ? false : prev.isValidatingCredential,
          credentialState: response.credentials
            ? HUE_CREDENTIAL_STATUS.VALID
            : HUE_CREDENTIAL_STATUS.NEEDS_REPAIR,
          // HUE_PAIRING_FAILED is used for both network errors and bridge rejections.
          // If the bridge actually responded (link button, ok, etc.) we know it's reachable.
          // For HUE_PAIRING_FAILED we can't tell, so preserve existing state.
          bridgeUnreachable: response.status.code === "HUE_PAIRING_FAILED" ? prev.bridgeUnreachable : false,
          isPairing: false,
          // Contract status omits `details`; this hook's state nulls it.
          status: { ...response.status, details: response.status.details ?? null },
        }));

        if (response.credentials) {
          // The same bridge paired again has none because its area was let go.
          const pairedBefore = setAsideRef.current?.selectedBridgeId;
          setAsideRef.current = null;
          if (stateRef.current.selectedAreaId === null && !(pairedBefore && sameBridgeId(pairedBefore, bridge.id))) firstAreaRef.current = true;
          // Only the literal `"keychain"` licenses the delete — see docs/architecture/hue.md.
          const keychainOwnsCredentials =
            response.credentialStorageBackend === HUE_CREDENTIAL_BACKENDS.KEYCHAIN;

          await shellStore.save({
            lastHueBridge: bridge,
            // `undefined` is dropped by the IPC JSON serialisation, so this
            // removes the key rather than writing an empty value over it.
            hueAppKey: keychainOwnsCredentials ? undefined : response.credentials.username,
            hueClientKey: keychainOwnsCredentials ? undefined : response.credentials.clientKey,
            credentialStorageBackend: keychainOwnsCredentials
              ? HUE_CREDENTIAL_BACKENDS.KEYCHAIN
              : HUE_CREDENTIAL_BACKENDS.PLAINTEXT_LEGACY,
            hueCredentialStatus: HUE_CREDENTIAL_STATUS.VALID,
          });
          hueCredentialEvents.emit({ reason: "paired" });
          await refreshAreasWith(response.credentials, bridge);
        }
      } catch (error) {
        if (run !== pairingRunRef.current) {
          return;
        }
        pairingBridgeIdRef.current = null;
        patchState((prev) => ({
          ...prev,
          credentialState: HUE_CREDENTIAL_STATUS.NEEDS_REPAIR,
          isPairing: false,
          status: {
            code: CODE.PAIRING_FAILED,
            message: "Pairing request failed.",
            details: parseCommandError(error).message,
          },
        }));
      }
    };

    await attempt();
  }, [holdBridge, patchState, refreshAreasWith, selectedBridge, setPairingAside, stopPairingPoll]);

  const selectArea = useCallback(
    (areaId: string | null) => {
      patchState((prev) => ({
        ...prev,
        selectedAreaId: areaId,
      }));

      saveArea(areaId, "the selected area");
    },
    [patchState, saveArea],
  );

  const revalidateArea = useCallback(async () => {
    if (!selectedBridge || !state.credentials || !state.selectedAreaId) {
      return;
    }

    patchState((prev) => ({
      ...prev,
      isCheckingReadiness: true,
    }));

    try {
      const response = await checkHueStreamReadiness(
        selectedBridge.ip,
        state.credentials.username,
        state.selectedAreaId,
      );

      applyReadinessResult(state.selectedAreaId, response, {
        publishStatus: true,
      });

      patchState((prev) => ({
        ...prev,
        isCheckingReadiness: false,
      }));
    } catch (error) {
      patchState((prev) => ({
        ...prev,
        isCheckingReadiness: false,
        status: {
          code: CODE.STREAM_READINESS_FAILED,
          message: "Could not evaluate Hue stream readiness.",
          details: parseCommandError(error).message,
        },
      }));
    }
  }, [applyReadinessResult, patchState, selectedBridge, state.credentials, state.selectedAreaId]);

  const applyBackgroundReadiness = useCallback(
    (
      areaId: string,
      response: Awaited<ReturnType<typeof checkHueStreamReadiness>>,
      checkedAt: number,
    ) => {
      applyReadinessResult(areaId, response, {
        publishStatus: false,
        checkedAt,
      });
    },
    [applyReadinessResult],
  );

  useEffect(() => {
    let cancelled = false;

    const initialize = async () => {
      let storedState;
      try {
        storedState = await shellStore.load();
      } catch (err) {
        console.error("[LumaSync] Hue onboarding init: shell store load failed:", err);
        return;
      }

      if (cancelled) {
        return;
      }

      savedAreaIdRef.current = storedState.lastHueAreaId ?? null;
      const savedBridge = storedState.lastHueBridge ?? null;
      // An empty app key is the keychain signal, not "unpaired" — keying off it
      // would skip boot validation entirely. See docs/architecture/hue.md.
      const isPaired =
        !!storedState.hueAppKey ||
        storedState.credentialStorageBackend === HUE_CREDENTIAL_BACKENDS.KEYCHAIN;
      const savedCredentials = isPaired
        ? {
            username: storedState.hueAppKey ?? "",
            clientKey: storedState.hueClientKey ?? "",
          }
        : null;

      patchState((prev) => ({
        ...prev,
        bridges: savedBridge ? dedupeBridges([savedBridge, ...prev.bridges]) : prev.bridges,
        selectedBridgeId: savedBridge?.id ?? prev.selectedBridgeId,
        selectedAreaId: storedState.lastHueAreaId ?? prev.selectedAreaId,
        // Nothing stored is "not paired yet", never "needs re-pair": the
        // latter showed a first-time user expired credentials before pairing.
        credentialState: savedCredentials
          ? storedState.hueCredentialStatus ?? HUE_CREDENTIAL_STATUS.UNKNOWN
          : HUE_CREDENTIAL_STATUS.UNKNOWN,
        credentials: savedCredentials,
      }));

      await migrateStoredCredentialsToKeychain(storedState);

      if (!savedBridge || !savedCredentials) {
        return;
      }

      await validateBridge(savedBridge, savedCredentials, () => cancelled);
    };

    void initialize();

    return () => {
      cancelled = true;
    };
  }, [patchState, validateBridge]);

  return {
    state,
    selectedBridge,
    selectedArea,
    isReadinessStale,
    canStartHue,
    publishStatus,
    applyBackgroundReadiness,
    applyBridgeVerdict,
    discover,
    selectBridge,
    forgetBridge,
    setManualIp,
    submitManualIp,
    recheckBridge,
    pair,
    refreshAreas,
    takeAreaAnswer,
    selectArea,
    revalidateArea,
  };
}
