import { DEFAULT_STATE } from "./connectionStateHelpers";
import { createConnectionStore } from "./connectionStore";
import { runInitialScan } from "./portDiscovery";
import { createConnectionLifecycle } from "./connectionLifecycle";
import { createHealthCheck } from "./healthCheck";
import { createAutoReconnectOnInit } from "./autoReconnectOnInit";
import { createRegistryFollower } from "./registryFollower";
import { createSerialWatchFollower } from "./serialWatch";
import type { DeviceConnectionController, DeviceConnectionControllerDeps } from "./connectionTypes";

export function createDeviceConnectionController(
  deps: DeviceConnectionControllerDeps,
): DeviceConnectionController {
  const autoReconnectOnInit = deps.autoReconnectOnInit ?? false;
  const connectionEventsBus = deps.connectionEvents ?? null;
  const firmwareProfileEventsBus = deps.firmwareProfileEvents ?? null;

  // Connect PINGs the firmware too, so every connect path — manual, the boot
  // auto-reconnect, the replug one — tells the pickers what it found, and a silent
  // device clears what an earlier one reported.
  const connectDeps: DeviceConnectionControllerDeps = {
    ...deps,
    connectSerialPort: async (portName) => {
      const status = await deps.connectSerialPort(portName);
      if (status.connected) {
        firmwareProfileEventsBus?.emit({
          advertisedFirmwareProfile: status.firmware?.profile,
          advertisedPixelLayout: status.firmware?.pixelLayout,
        });
      }
      return status;
    },
  };

  const store = createConnectionStore({
    ...DEFAULT_STATE,
    lastSuccessfulPort: deps.initialLastSuccessfulPort,
  });

  const follower = createRegistryFollower(store, deps.localOutputs);
  const sync = follower.sync;

  const lifecycle = createConnectionLifecycle(store, connectDeps, connectionEventsBus, sync);

  const healthCheck = createHealthCheck(store, deps, firmwareProfileEventsBus);
  const autoReconnect = createAutoReconnectOnInit(store, connectDeps, connectionEventsBus, sync);
  const serialWatch = createSerialWatchFollower(store, deps, autoReconnect, {
    replugDelayMs: deps.replugDelayMs ?? 500,
    replugRetryMs: deps.replugRetryMs ?? 2_000,
  });

  const initialize = async () => {
    if (store.isDisposed()) return;
    follower.start();
    await runInitialScan(store, deps);

    await sync();

    // Bug 10A — one attempt to bring a remembered port back. Must run after the
    // initial scan, or the visibility check consults a stale ports list.
    const state = store.getState();
    if (
      autoReconnectOnInit &&
      state.connectedPort === null &&
      typeof state.lastSuccessfulPort === "string" &&
      state.lastSuccessfulPort.length > 0
    ) {
      await autoReconnect.tryAutoReconnect(state.lastSuccessfulPort);
    }

    // Disposed during the awaits above (StrictMode's rehearsal unmount, a
    // section left mid-scan): `dispose()` already ran its unsubscribe, so a
    // listener added now would never be removed.
    if (store.isDisposed()) return;
    serialWatch.subscribe();
  };

  const dispose = () => {
    store.dispose();
    follower.stop();
    serialWatch.unsubscribe();
  };

  return {
    getState: () => store.getState(),
    subscribe: (listener) => store.subscribe(listener),
    initialize,
    selectPort: lifecycle.selectPort,
    connectSelectedPort: lifecycle.connectSelectedPort,
    runHealthCheck: healthCheck.runHealthCheck,
    dispose,
  };
}
