import type {
  DrivenOutputRef,
  LocalOutputsSnapshot,
  SerialOutputStatus,
} from "@/shared/contracts/device";

import type { LocalSink } from "../localSink";
import type { DevicePort } from "../types";

/** The serial port's registry entry, or `null` when Rust has none for it. */
export function serialEntry(snapshot: LocalOutputsSnapshot | null, portName: string): SerialOutputStatus | null {
  const entry = snapshot?.outputs.find((output) => output.kind === "serial" && output.portName === portName);
  return entry?.kind === "serial" ? entry : null;
}

/** Two `driven` refs name the same output. */
export function sameDriven(a: DrivenOutputRef | null, b: DrivenOutputRef | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === "serial") return b.kind === "serial" && a.portName === b.portName;
  return b.kind === "wled" && a.ip === b.ip;
}

/**
 * The output the "usb" channel drives, named for the UI. Taken from the snapshot's `driven` — Rust's
 * rule — never worked out here: a copy of the rule is how the two sides once disagreed about which
 * of a strip and a WLED device wins.
 */
export function localSinkOf(
  driven: DrivenOutputRef | null,
  ports: readonly DevicePort[],
  wledReachable = true,
): LocalSink | null {
  if (driven === null) return null;
  if (driven.kind === "wled") {
    return wledReachable ? { transport: "wled", id: driven.ip } : { transport: "wled", id: driven.ip, reachable: false };
  }
  const product = ports.find((port) => port.portName === driven.portName)?.product;
  return product
    ? { transport: "serial", id: driven.portName, product }
    : { transport: "serial", id: driven.portName };
}
