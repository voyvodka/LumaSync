/** The health Rust publishes, for the event and for `get_runtime_telemetry` alike. */

import { primaryStripOf, serialBaudOf } from "../src/features/strips/model/stripSelectors";
import { LINK_MAX_FPS_ABSENT, type RuntimeHealth } from "../src/shared/contracts/telemetry";
import { getWorld } from "./state";

/** `CAPTURE_FAILURE_ONGOING_MAX_AGE_SECS` in `runtime_telemetry.rs`. */
const FAILING_NOW_SECS = 3;

export function runtimeHealth(): RuntimeHealth {
  const { telemetry: t, serial, shellState } = getWorld();
  const failingNow = (code: string | null, age: number | null) => (age !== null && age <= FAILING_NOW_SECS ? code : null);
  const linked = serial.connectedPort !== null;
  return {
    captureFailureCode: failingNow(t.lastCaptureErrorCode, t.lastCaptureErrorAtSecs),
    linkConstrained: t.linkConstrained,
    linkMaxFps: linked ? t.linkMaxFps : LINK_MAX_FPS_ABSENT,
    outputFailureCode: failingNow(t.lastOutputErrorCode, t.lastOutputErrorAtSecs),
    workerStopped: t.workerStopped,
    captureRecovery: t.captureRecovery ?? null,
    pictureBlack: t.pictureBlack ?? false,
    linkBaud: linked ? serialBaudOf(primaryStripOf(shellState)?.hardware ?? {}) : null,
  };
}
