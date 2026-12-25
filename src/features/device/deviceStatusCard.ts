import type { TranslationKey } from "@/features/i18n/catalogue";
import { SERIAL_SPEED_STATUS, type HealthCheckView, type SerialHealthStepCode } from "@/shared/contracts/device";

const HEALTH_STEP_ORDER = ["PORT_VISIBLE", "PORT_SUPPORTED", "CONNECT_AND_VERIFY"] as const;

type HealthStep = HealthCheckView["steps"][number];

interface HealthCodeCopy {
  labelKey: TranslationKey;
  hintKey: TranslationKey;
  /** Rust's `details` for this code is data (an OS error, VID/PID, a latency)
   *  rather than English advice, so it is shown verbatim under the text. */
  showDetails: boolean;
}

/** Rust's step `message` is English, so a known code renders from the
 *  catalogue and only an unknown one falls back to it. Literal keys, never a
 *  template: the orphan ratchet scans source text. */
const HEALTH_CODE_COPY: Partial<Record<SerialHealthStepCode, HealthCodeCopy>> = {
  SERIAL_HEALTH_OK: {
    labelKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_OK.label",
    hintKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_OK.hint",
    showDetails: true,
  },
  SERIAL_HEALTH_HANDSHAKE_TIMEOUT: {
    labelKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_HANDSHAKE_TIMEOUT.label",
    hintKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_HANDSHAKE_TIMEOUT.hint",
    showDetails: false,
  },
  SERIAL_HEALTH_IO_ERROR: {
    labelKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_IO_ERROR.label",
    hintKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_IO_ERROR.hint",
    showDetails: true,
  },
  SERIAL_HEALTH_VERSION_MISMATCH: {
    labelKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_VERSION_MISMATCH.label",
    hintKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_VERSION_MISMATCH.hint",
    showDetails: false,
  },
  SERIAL_HEALTH_FIRMWARE_MISMATCH: {
    labelKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_FIRMWARE_MISMATCH.label",
    hintKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_FIRMWARE_MISMATCH.hint",
    showDetails: false,
  },
  SERIAL_HEALTH_PROTOCOL_ERROR: {
    labelKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_PROTOCOL_ERROR.label",
    hintKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_PROTOCOL_ERROR.hint",
    showDetails: false,
  },
  SERIAL_HEALTH_WORKER_PANIC: {
    labelKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_WORKER_PANIC.label",
    hintKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_WORKER_PANIC.hint",
    showDetails: true,
  },
  LIST_PORTS_FAILED: {
    labelKey: "device:healthCheck.serialHealthCodes.LIST_PORTS_FAILED.label",
    hintKey: "device:healthCheck.serialHealthCodes.LIST_PORTS_FAILED.hint",
    showDetails: true,
  },
  PORT_VISIBLE: {
    labelKey: "device:healthCheck.serialHealthCodes.PORT_VISIBLE.label",
    hintKey: "device:healthCheck.serialHealthCodes.PORT_VISIBLE.hint",
    showDetails: false,
  },
  // English advice on PORT_VISIBLE, an OS error on CONNECT_AND_VERIFY; the
  // label covers both.
  PORT_NOT_FOUND: {
    labelKey: "device:healthCheck.serialHealthCodes.PORT_NOT_FOUND.label",
    hintKey: "device:healthCheck.serialHealthCodes.PORT_NOT_FOUND.hint",
    showDetails: false,
  },
  PORT_SUPPORTED: {
    labelKey: "device:healthCheck.serialHealthCodes.PORT_SUPPORTED.label",
    hintKey: "device:healthCheck.serialHealthCodes.PORT_SUPPORTED.hint",
    showDetails: true,
  },
  PORT_UNSUPPORTED: {
    labelKey: "device:healthCheck.serialHealthCodes.PORT_UNSUPPORTED.label",
    hintKey: "device:healthCheck.serialHealthCodes.PORT_UNSUPPORTED.hint",
    showDetails: true,
  },
  CONNECT_OK: {
    labelKey: "device:healthCheck.serialHealthCodes.CONNECT_OK.label",
    hintKey: "device:healthCheck.serialHealthCodes.CONNECT_OK.hint",
    showDetails: false,
  },
  SERIAL_SPEED_CONFIRMED: {
    labelKey: "device:healthCheck.serialHealthCodes.SERIAL_SPEED_CONFIRMED.label",
    hintKey: "device:healthCheck.serialHealthCodes.SERIAL_SPEED_CONFIRMED.hint",
    showDetails: false,
  },
  SERIAL_SPEED_UNCONFIRMED: {
    labelKey: "device:healthCheck.serialHealthCodes.SERIAL_SPEED_UNCONFIRMED.label",
    hintKey: "device:healthCheck.serialHealthCodes.SERIAL_SPEED_UNCONFIRMED.hint",
    showDetails: false,
  },
  CONNECT_FAILED: {
    labelKey: "device:healthCheck.serialHealthCodes.CONNECT_FAILED.label",
    hintKey: "device:healthCheck.serialHealthCodes.CONNECT_FAILED.hint",
    showDetails: true,
  },
  CONNECT_INVALID_INPUT: {
    labelKey: "device:healthCheck.serialHealthCodes.CONNECT_INVALID_INPUT.label",
    hintKey: "device:healthCheck.serialHealthCodes.CONNECT_INVALID_INPUT.hint",
    showDetails: true,
  },
  CONNECT_PERMISSION_DENIED: {
    labelKey: "device:healthCheck.serialHealthCodes.CONNECT_PERMISSION_DENIED.label",
    hintKey: "device:healthCheck.serialHealthCodes.CONNECT_PERMISSION_DENIED.hint",
    showDetails: true,
  },
  CONNECT_TIMEOUT: {
    labelKey: "device:healthCheck.serialHealthCodes.CONNECT_TIMEOUT.label",
    hintKey: "device:healthCheck.serialHealthCodes.CONNECT_TIMEOUT.hint",
    showDetails: true,
  },
  CONNECT_IO_ERROR: {
    labelKey: "device:healthCheck.serialHealthCodes.CONNECT_IO_ERROR.label",
    hintKey: "device:healthCheck.serialHealthCodes.CONNECT_IO_ERROR.hint",
    showDetails: true,
  },
  CONNECT_REPLUG_REQUIRED: {
    labelKey: "device:healthCheck.serialHealthCodes.CONNECT_REPLUG_REQUIRED.label",
    hintKey: "device:healthCheck.serialHealthCodes.CONNECT_REPLUG_REQUIRED.hint",
    showDetails: true,
  },
};

function healthCodeCopy(code: string): HealthCodeCopy | null {
  return Object.prototype.hasOwnProperty.call(HEALTH_CODE_COPY, code)
    ? HEALTH_CODE_COPY[code as SerialHealthStepCode] ?? null
    : null;
}

export interface DeviceStatusHealthStepText {
  labelKey: TranslationKey;
  hintKey: TranslationKey;
  /** Safe to show untranslated; null when Rust's details are English prose. */
  details: string | null;
}

export interface DeviceStatusHealthStepModel {
  step: HealthStep["step"];
  pass: boolean;
  code: HealthStep["code"];
  /** Localized text for a known code; null means fall back to `message`/`details`. */
  text: DeviceStatusHealthStepText | null;
  message: string;
  details: string | null;
}

export function mapHealthSteps(healthCheck: HealthCheckView): DeviceStatusHealthStepModel[] {
  const rank = new Map<string, number>(HEALTH_STEP_ORDER.map((step, index) => [step, index]));
  return [...healthCheck.steps]
    .sort((left, right) => {
      const leftRank = rank.get(left.step) ?? Number.MAX_SAFE_INTEGER;
      const rightRank = rank.get(right.step) ?? Number.MAX_SAFE_INTEGER;

      if (leftRank !== rightRank) {
        return leftRank - rightRank;
      }

      return left.step.localeCompare(right.step);
    })
    .map((step) => {
      const known = healthCodeCopy(step.code);
      return {
        step: step.step,
        pass: step.pass,
        code: step.code,
        text: known
          ? {
              labelKey: known.labelKey,
              hintKey: known.hintKey,
              details: known.showDetails ? step.details : null,
            }
          : null,
        message: step.message,
        details: step.details,
      };
    });
}

/** A check in which nothing failed and nothing was heard at the speed it listened at. It must not read
 *  as passed: the strip may well be dark. */
export function isSpeedUnconfirmed({ pass, steps }: Pick<HealthCheckView, "pass" | "steps">): boolean {
  return pass && steps.some((step) => step.code === SERIAL_SPEED_STATUS.UNCONFIRMED);
}

export interface CodedFailureCopy {
  titleKey: TranslationKey;
  bodyKey: TranslationKey;
  details?: string;
}

/** A failed connect or check in the user's language: a known code names itself, and only Rust's
 *  data (an OS error, a VID/PID) stays verbatim beneath it. */
export function codedFailureCopy(code: string, details?: string): CodedFailureCopy {
  const known = healthCodeCopy(code);
  if (known) {
    return { titleKey: known.labelKey, bodyKey: known.hintKey, details: known.showDetails ? details : undefined };
  }
  return { titleKey: "device:status.errorTitle", bodyKey: "device:status.errorBody", details };
}
