import {
  CAPTURE_RECOVERY,
  LINK_MAX_FPS_ABSENT,
  type CaptureRecovery,
  type RuntimeHealth,
} from "@/shared/contracts/telemetry";

const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);
const positive = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;

/** The health as it arrives, polled or pushed; a field that is missing or unreadable says nothing. */
export function mapRuntimeHealth(raw: { [K in keyof RuntimeHealth]?: unknown } | null | undefined): RuntimeHealth {
  return {
    captureFailureCode: text(raw?.captureFailureCode),
    linkConstrained: raw?.linkConstrained === true,
    linkMaxFps: positive(raw?.linkMaxFps) ?? LINK_MAX_FPS_ABSENT,
    outputFailureCode: text(raw?.outputFailureCode),
    workerStopped: raw?.workerStopped === true,
    captureRecovery:
      Object.values(CAPTURE_RECOVERY).find((state): state is CaptureRecovery => state === raw?.captureRecovery) ?? null,
    pictureBlack: raw?.pictureBlack === true,
    linkBaud: positive(raw?.linkBaud),
  };
}
