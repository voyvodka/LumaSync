import type { TranslationKey } from "@/features/i18n/catalogue";
import { WLED_STATUS, type WledStatusCode } from "@/shared/contracts/device";

/** Every code a WLED device can be refused with, in the user's words. A `Record` over the whole
 *  union so a new code cannot ship untranslated. */
export const WLED_STATUS_COPY = {
  [WLED_STATUS.DISCOVERY_TIMEOUT]: "device:page.wled.status.discoveryTimeout",
  [WLED_STATUS.DISCOVERY_UNREACHABLE]: "device:page.wled.status.discoveryUnreachable",
  [WLED_STATUS.BRIDGE_UNREACHABLE]: "device:page.wled.status.bridgeUnreachable",
  [WLED_STATUS.PROTOCOL_MISMATCH]: "device:page.wled.status.protocolMismatch",
  [WLED_STATUS.INVALID_IP]: "device:page.wled.status.invalidIp",
  [WLED_STATUS.INVALID_LED_COUNT]: "device:page.wled.status.invalidLedCount",
  [WLED_STATUS.LIVE_LED_COUNT_MISMATCH]: "device:page.wled.status.ledCountMismatch",
  [WLED_STATUS.CLIENT_BUILD_FAILED]: "device:page.wled.status.clientBuildFailed",
  [WLED_STATUS.SINK_NOT_STARTED]: "device:page.wled.status.sinkNotStarted",
  [WLED_STATUS.DISCOVERY_WORKER_FAILED]: "device:page.wled.status.workerFailed",
  [WLED_STATUS.CONNECT_WORKER_FAILED]: "device:page.wled.status.workerFailed",
} as const satisfies Record<WledStatusCode, TranslationKey>;

/** The copy for a code Rust sent; `null` for one this build does not know. */
export function wledStatusKey(code: string): TranslationKey | null {
  return Object.prototype.hasOwnProperty.call(WLED_STATUS_COPY, code) ? WLED_STATUS_COPY[code as WledStatusCode] : null;
}

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;

/** A dotted IPv4: Rust takes nothing else, and has the last word on which ones. */
export function wledAddressError(value: string): TranslationKey | null {
  const trimmed = value.trim();
  if (!trimmed) return "device:page.wled.ipRequired";
  return IPV4.test(trimmed) ? null : "device:page.wled.invalidIp";
}
