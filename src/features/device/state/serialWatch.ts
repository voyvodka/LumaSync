import type { SerialPortsChangedEvent } from "@/shared/contracts/device";
import type { ConnectionStore } from "./connectionStore";
import { toDevicePort } from "./connectionStateHelpers";
import { resolveSelectionAfterRefresh } from "../portSelection";
import type { DeviceConnectionControllerDeps } from "./connectionTypes";

export interface SerialWatchFollower {
  subscribe(): void;
  unsubscribe(): void;
}

/**
 * Follows the Rust serial port watcher for the port list alone. A lost strip is the registry's to say
 * (the follower applies it), and Rust brings a saved one back itself (`local_reconnect.rs`).
 */
export function createSerialWatchFollower(store: ConnectionStore, deps: DeviceConnectionControllerDeps): SerialWatchFollower {
  let unlisten: (() => void) | null = null;
  let disposed = false;

  const apply = (event: SerialPortsChangedEvent) => {
    if (store.isDisposed()) return;
    const ports = event.ports.map(toDevicePort);
    store.setState((prev) => ({
      ...prev,
      ports,
      selectedPort: resolveSelectionAfterRefresh(ports, prev.selectedPort, prev.lastSuccessfulPort).selectedPort,
    }));
  };

  return {
    subscribe() {
      if (!deps.listenSerialPortsChanged || unlisten) return;
      deps
        .listenSerialPortsChanged(apply)
        .then((stop) => {
          if (disposed) stop();
          else unlisten = stop;
        })
        // Without the listener an unplug is still noticed on a failed write.
        .catch((error: unknown) => {
          console.error("[LumaSync] listening for serial port changes failed:", error);
        });
    },
    unsubscribe() {
      disposed = true;
      unlisten?.();
      unlisten = null;
    },
  };
}
