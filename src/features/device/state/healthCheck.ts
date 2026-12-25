import {
  DEVICE_OPERATION,
  DEVICE_STATUS,
  HEALTH_CHECK_NOT_AVAILABLE,
  type HealthCheckView,
  type SerialBaud,
} from "@/shared/contracts/device";
import type { FirmwareProfileEventBus } from "../firmwareProfileEvents";
import type { ConnectionStore } from "./connectionStore";
import type { DeviceConnectionControllerDeps } from "./connectionTypes";
import { isSpeedUnconfirmed } from "../deviceStatusCard";
import { parseCommandError } from "@/shared/contracts/status";

export interface HealthCheck {
  runHealthCheck(madeWith: string, baudRate?: SerialBaud): Promise<void>;
}

export function createHealthCheck(
  store: ConnectionStore,
  deps: DeviceConnectionControllerDeps,
  firmwareProfileEventsBus: FirmwareProfileEventBus | null,
): HealthCheck {
  const now = deps.now ?? (() => Date.now());
  const runHealthCheckRequest: (portName: string, baudRate?: SerialBaud) => Promise<HealthCheckView> =
    deps.runSerialHealthCheck ??
    (async () => ({
      pass: false,
      checkedAtUnixMs: now(),
      roundTripMs: null,
      firmwareVersion: null,
      advertisedFirmwareProfile: null,
      steps: [
        {
          step: "PORT_VISIBLE",
          pass: false,
          code: HEALTH_CHECK_NOT_AVAILABLE,
          message: "Health check bridge is not configured.",
          details: "Missing runSerialHealthCheck dependency.",
        },
      ],
    }));

  const runHealthCheck = async (madeWith: string, baudRate?: SerialBaud) => {
    const state = store.getState();
    if (!state.selectedPort || state.isScanning || state.isConnecting) {
      return;
    }

    const token = store.beginOperation(DEVICE_OPERATION.HEALTH_CHECK);
    if (!token) {
      return;
    }

    const targetPort = state.selectedPort;
    store.setState((prev) => ({
      ...prev,
      statusCard: {
        variant: "info",
        code: "HEALTH_CHECK_IN_PROGRESS",
        message: "Running health check...",
      },
    }));

    // Health check runs the same DTR-reset + settle window as connect
    // (BOOTLOADER_SETTLE_DELAY_MS, device_connection.rs) — no client-side timeout.
    try {
      const result = await (baudRate === undefined
        ? runHealthCheckRequest(targetPort)
        : runHealthCheckRequest(targetPort, baudRate));
      if (!store.isCurrentToken(token)) {
        return;
      }

      store.finishOperation(token);
      const firstFailedStep = result.steps.find((step) => !step.pass);
      store.setState((prev) => ({
        ...prev,
        status: result.pass ? prev.status : DEVICE_STATUS.ERROR,
        healthChecks: { ...prev.healthChecks, [targetPort]: { ...result, madeWith } },
        statusCard: isSpeedUnconfirmed(result)
          ? {
              variant: "info",
              code: "HEALTH_CHECK_UNCONFIRMED",
              message: "Nothing was heard from the strip at this speed.",
            }
          : result.pass
            ? {
                variant: "success",
                code: "HEALTH_CHECK_PASS",
                message: "Health check passed.",
              }
            : {
                variant: "error",
                code: "HEALTH_CHECK_FAIL",
                message: "Health check failed.",
                details: firstFailedStep?.message,
              },
      }));

      // Lets the strip page's firmware row read the advertised profile without
      // mounting its own controller (and running its own health check).
      firmwareProfileEventsBus?.emit({
        portName: targetPort,
        advertisedFirmwareProfile: result.advertisedFirmwareProfile ?? undefined,
        advertisedPixelLayout: result.firmware?.pixelLayout,
      });
    } catch (error) {
      if (!store.isCurrentToken(token)) {
        return;
      }

      store.finishOperation(token);
      store.setState((prev) => ({
        ...prev,
        status: DEVICE_STATUS.ERROR,
        statusCard: {
          variant: "error",
          code: "HEALTH_CHECK_FAILED",
          message: "Health check could not be completed.",
          details: parseCommandError(error).message,
        },
      }));
    }
  };

  return { runHealthCheck };
}
