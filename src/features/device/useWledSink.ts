/** The WLED device the lights use and the saved one behind it, for the WLED strip's page. Rust binds the saved one at launch; see docs/architecture/device-output.md. */
import { useCallback, useEffect, useState } from "react";

import {
  WLED_DEFAULT_DDP_PORT,
  type DrivenOutputRef,
  type WledDeviceInfo,
  type WledUdpSinkConfig,
} from "@/shared/contracts/device";
import type { ShellState } from "@/shared/contracts/shell";
import { shellStore } from "../persistence/shellStore";
import { type WledConnectionEventBus, wledConnectionEvents } from "./connectionEvents";
import { wledOutput } from "./model/localOutputs";
import { localOutputs as defaultLocalOutputs, type LocalOutputs } from "./state/localOutputsStore";
import { releaseOthersInApp } from "./state/releaseOthers";
import { useStoreSelector } from "@/shared/lib/store";
import { persistWledSink, type ShellStateUpdater } from "./outputChannelPersistence";
import { savedWledSink } from "@/features/strips/model/stripSelectors";

export interface ActiveWledSink {
  /** IP Rust actually has bound, or null, from the local-output registry. Drives the picker's active-card highlight. */
  activeWledIp: string | null;
  /** The device a launch binds, whether or not this one could. */
  savedSink: WledUdpSinkConfig | null;
  /** Record a successful manual connect and re-read the registry. */
  markConnected: (device: WledDeviceInfo) => Promise<void>;
}

export interface UseActiveWledSinkDeps {
  localOutputs?: LocalOutputs;
  /** The one-output-at-a-time switch, after the user's own connect. */
  releaseOthers?: (kept: DrivenOutputRef) => Promise<void>;
  loadShellState?: () => Promise<ShellState>;
  updateShellState?: ShellStateUpdater;
  connectionEvents?: WledConnectionEventBus;
}

// Stable across renders: `refresh` depends on them, and a fresh arrow per render
// re-ran its effect on every App render — two IPC reads each time.
const loadShell = () => shellStore.load();
const updateShell: ShellStateUpdater = (update) => shellStore.update(update);

export function useActiveWledSink(
  deps: UseActiveWledSinkDeps = {},
): ActiveWledSink {
  const outputs = deps.localOutputs ?? defaultLocalOutputs;
  const releaseOthers = deps.releaseOthers ?? releaseOthersInApp;
  const loadShellState = deps.loadShellState ?? loadShell;
  const updateShellState = deps.updateShellState ?? updateShell;
  const connectionEvents = deps.connectionEvents ?? wledConnectionEvents;

  useEffect(() => outputs.start(), [outputs]);
  const activeWledIp = useStoreSelector(outputs.store, (state) => wledOutput(state.snapshot)?.ip ?? null);
  const [savedSink, setSavedSink] = useState<WledUdpSinkConfig | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [, stored] = await Promise.all([outputs.refresh(), loadShellState()]);
      setSavedSink(savedWledSink(stored) ?? null);
    } catch (err) {
      console.error("[LumaSync] useActiveWledSink refresh failed:", err);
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
      connectionEvents.emit({ ip: device.ip });
      await refresh();
    },
    [updateShellState, releaseOthers, connectionEvents, refresh],
  );

  return { activeWledIp, savedSink, markConnected };
}
