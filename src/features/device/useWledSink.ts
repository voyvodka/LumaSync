/** The WLED device the lights use and the saved one behind it, for App and the WLED strip's page. Rust binds the saved one at launch; see docs/architecture/device-output.md. */
import { useCallback, useEffect, useRef, useState } from "react";

import {
  WLED_DEFAULT_DDP_PORT,
  WLED_STATUS,
  type DrivenOutputRef,
  type WledCommandStatus,
  type WledDeviceInfo,
  type WledRestoreStatus,
  type WledUdpSinkConfig,
} from "@/shared/contracts/device";
import { parseCommandError } from "@/shared/contracts/status";
import type { ShellState } from "@/shared/contracts/shell";
import { shellStore } from "../persistence/shellStore";
import { forgetWledDevice } from "./wledApi";
import { wledOutput } from "./model/localOutputs";
import { localOutputs as defaultLocalOutputs, type LocalOutputs } from "./state/localOutputsStore";
import { releaseOthersInApp } from "./state/releaseOthers";
import { useStoreSelector } from "@/shared/lib/store";
import { persistWledSink, type ShellStateUpdater } from "./outputChannelPersistence";
import { savedWledSink } from "@/features/strips/model/stripSelectors";

export interface ActiveWledSink {
  /** IP Rust actually has bound, or null, from the local-output registry. Drives the picker's active-card highlight. */
  activeWledIp: string | null;
  /** `false` while the bound device leaves its probe unanswered; it stays bound, since UDP never fails. */
  activeWledReachable: boolean;
  /** The device a launch binds, whether or not this one could. */
  savedSink: WledUdpSinkConfig | null;
  /** How the launch's bind of the saved device stands, from the registry. */
  restore: WledRestoreStatus | null;
  /** True once both the registry and the persisted record have resolved. */
  ready: boolean;
  /** Record a successful manual connect and re-read the registry. */
  markConnected: (device: WledDeviceInfo) => Promise<void>;
  /** Stop sending to the device, unbind it and drop it from the saved state.
   *  Never throws; check `code`. */
  forget: (ip: string) => Promise<WledCommandStatus>;
}

export interface UseActiveWledSinkDeps {
  localOutputs?: LocalOutputs;
  forgetDevice?: typeof forgetWledDevice;
  /** The one-output-at-a-time switch, after the user's own connect. */
  releaseOthers?: (kept: DrivenOutputRef) => Promise<void>;
  loadShellState?: () => Promise<ShellState>;
  updateShellState?: ShellStateUpdater;
  /** After the user's own connect, never the launch's bind: like pairing a strip, it is the "use it" intent. */
  onUserConnected?: () => void;
}

// Stable across renders: `refresh` depends on them, and a fresh arrow per render
// re-ran its effect on every App render — two IPC reads each time.
const loadShell = () => shellStore.load();
const updateShell: ShellStateUpdater = (update) => shellStore.update(update);

export function useActiveWledSink(
  deps: UseActiveWledSinkDeps = {},
): ActiveWledSink {
  const outputs = deps.localOutputs ?? defaultLocalOutputs;
  const forgetDevice = deps.forgetDevice ?? forgetWledDevice;
  const releaseOthers = deps.releaseOthers ?? releaseOthersInApp;
  const loadShellState = deps.loadShellState ?? loadShell;
  const updateShellState = deps.updateShellState ?? updateShell;
  const onUserConnectedRef = useRef(deps.onUserConnected);
  onUserConnectedRef.current = deps.onUserConnected;

  useEffect(() => outputs.start(), [outputs]);
  const activeWledIp = useStoreSelector(outputs.store, (state) => wledOutput(state.snapshot)?.ip ?? null);
  const activeWledReachable = useStoreSelector(outputs.store, (state) => wledOutput(state.snapshot)?.reachable !== false);
  const restore = useStoreSelector(outputs.store, (state) => state.snapshot?.wledRestore ?? null);
  const [savedSink, setSavedSink] = useState<WledUdpSinkConfig | null>(null);
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [, stored] = await Promise.all([outputs.refresh(), loadShellState()]);
      setSavedSink(savedWledSink(stored) ?? null);
    } catch (err) {
      console.error("[LumaSync] useActiveWledSink refresh failed:", err);
    } finally {
      setReady(true);
    }
  }, [outputs, loadShellState]);

  useEffect(() => {
    void refresh();
    // Rust writes it too: a launch heals the LED count, a forget drops the device.
    // A save names only the keys it wrote. A file not yet migrated holds the device under `lastWledSink`.
    return shellStore.onSaved((saved) => {
      if ("ledStrips" in saved || "lastWledSink" in saved) setSavedSink(savedWledSink(saved) ?? null);
    });
  }, [refresh]);

  const markConnected = useCallback(
    async (device: WledDeviceInfo) => {
      try {
        // Rust defaults an omitted port/protocol to DDP:4048; the picker has
        // no transport UI yet, so a prior choice is the only other source.
        const sink = await persistWledSink(updateShellState, (previous) => ({
          ip: device.ip,
          port: previous?.ip === device.ip ? previous.port : WLED_DEFAULT_DDP_PORT,
          ledCount: device.ledCount,
          protocol: previous?.ip === device.ip ? previous.protocol : "ddp",
        }));
        setSavedSink(sink);
        // Once saved: a launch would bind this device, so the strip it replaces goes now too.
        await releaseOthers({ kind: "wled", ip: device.ip });
      } catch (err) {
        console.error("[LumaSync] persisting the connected WLED sink failed:", err);
      }
      // Even after a failed save: the device is bound.
      onUserConnectedRef.current?.();
      await refresh();
    },
    [updateShellState, releaseOthers, refresh],
  );

  const forget = useCallback(
    async (ip: string): Promise<WledCommandStatus> => {
      let status: WledCommandStatus;
      try {
        status = (await forgetDevice(ip)).status;
      } catch (err) {
        console.error("[LumaSync] forgetting the WLED device failed:", err);
        status = {
          code: WLED_STATUS.FORGET_FAILED,
          message: "The WLED device was not forgotten.",
          details: parseCommandError(err).message,
        };
      }
      await refresh();
      return status;
    },
    [forgetDevice, refresh],
  );

  return { activeWledIp, activeWledReachable, savedSink, restore, ready, markConnected, forget };
}
