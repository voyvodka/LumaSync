import { DEFAULT_STATE } from "./connectionStateHelpers";
import { createConnectionStore } from "./connectionStore";
import { runInitialScan } from "./portDiscovery";
import { createConnectionLifecycle } from "./connectionLifecycle";
import { createHealthCheck } from "./healthCheck";
import { createRegistryFollower } from "./registryFollower";
import { createSerialWatchFollower } from "./serialWatch";
import type { DeviceConnectionController, DeviceConnectionControllerDeps } from "./connectionTypes";

export function createDeviceConnectionController(
  deps: DeviceConnectionControllerDeps,
): DeviceConnectionController {
  const connectionEventsBus = deps.connectionEvents ?? null;
  const firmwareProfileEventsBus = deps.firmwareProfileEvents ?? null;

  const store = createConnectionStore({
    ...DEFAULT_STATE,
    lastSuccessfulPort: deps.initialLastSuccessfulPort,
  });

  const follower = createRegistryFollower(store, deps.localOutputs);
  const sync = follower.sync;

  const lifecycle = createConnectionLifecycle(store, deps, connectionEventsBus, sync);

  const healthCheck = createHealthCheck(store, deps, firmwareProfileEventsBus);
  const serialWatch = createSerialWatchFollower(store, deps);

  const initialize = async () => {
    if (store.isDisposed()) return;
    follower.start();
    await runInitialScan(store, deps);

    await sync();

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
