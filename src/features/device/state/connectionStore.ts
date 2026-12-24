import { DEVICE_OPERATION, DEVICE_STATUS, type DeviceOperation } from "@/shared/contracts/device";
import type { DeviceConnectionControllerState, Listener } from "./connectionTypes";

// Shared gate: only one of {manual connect, health check, boot or replug
// reconnect} may run at a time.
export interface ConnectionStore {
  getState(): DeviceConnectionControllerState;
  subscribe(listener: Listener): () => void;
  setState(updater: (prev: DeviceConnectionControllerState) => DeviceConnectionControllerState): void;
  beginOperation(operation: DeviceOperation): number | null;
  finishOperation(token: number): void;
  isCurrentToken(token: number): boolean;
  isDisposed(): boolean;
  dispose(): void;
}

export function createConnectionStore(initial: DeviceConnectionControllerState): ConnectionStore {
  const listeners = new Set<Listener>();
  let state: DeviceConnectionControllerState = initial;
  let operationToken = 0;
  let disposed = false;

  const notify = () => {
    const snapshot = state;
    listeners.forEach((listener) => {
      listener(snapshot);
    });
  };

  const setState = (updater: (prev: DeviceConnectionControllerState) => DeviceConnectionControllerState) => {
    state = updater(state);
    notify();
  };

  const beginOperation = (operation: DeviceOperation): number | null => {
    if (state.activeOperation !== DEVICE_OPERATION.IDLE) {
      return null;
    }

    operationToken += 1;
    const token = operationToken;

    setState((prev) => ({
      ...prev,
      activeOperation: operation,
      isConnecting: operation === DEVICE_OPERATION.MANUAL_CONNECT,
      isHealthChecking: operation === DEVICE_OPERATION.HEALTH_CHECK,
      healthCheckingPort: operation === DEVICE_OPERATION.HEALTH_CHECK ? prev.selectedPort : null,
      status:
        operation === DEVICE_OPERATION.MANUAL_CONNECT
          ? DEVICE_STATUS.CONNECTING
          : operation === DEVICE_OPERATION.HEALTH_CHECK
            ? DEVICE_STATUS.HEALTH_CHECKING
            : prev.status,
    }));

    return token;
  };

  const finishOperation = (token: number) => {
    if (token !== operationToken) {
      return;
    }

    setState((prev) => ({
      ...prev,
      activeOperation: DEVICE_OPERATION.IDLE,
      isConnecting: false,
      isHealthChecking: false,
      healthCheckingPort: null,
    }));
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setState,
    beginOperation,
    finishOperation,
    isCurrentToken: (token) => token === operationToken,
    isDisposed: () => disposed,
    dispose: () => {
      disposed = true;
      listeners.clear();
    },
  };
}
