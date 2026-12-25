/** Both halves of one invariant: one local output is used at a time, so the persisted record of the one let go of must be cleared, or its boot path would connect it again beside the chosen one. See docs/architecture/device-output.md. */
import type { ShellState } from "@/shared/contracts/shell";
import { FIRMWARE_PROFILE, type SerialFirmwareInfo, type WledUdpSinkConfig } from "@/shared/contracts/device";
import { savedWledSink } from "@/features/strips/model/stripSelectors";
import { awaitsSerialFirmware, withSerialTransport, withWledTransport } from "@/features/strips/model/stripWrites";

import { markFirmwareAssumed } from "./state/assumedFirmware";

/** `shellStore.update`: a revision-guarded read-modify-write. */
export type ShellStateUpdater = (update: (current: ShellState) => Partial<ShellState> | null) => Promise<ShellState>;

/** `sinkFor` sees the device at `ip` as it was saved before, in the same read the write is based on. */
export async function persistWledSink(
  updateShellState: ShellStateUpdater,
  ip: string,
  sinkFor: (previous: WledUdpSinkConfig | undefined) => WledUdpSinkConfig,
): Promise<WledUdpSinkConfig> {
  let sink: WledUdpSinkConfig | undefined;
  await updateShellState((current) => {
    sink = sinkFor(savedWledSink(current, ip));
    return withWledTransport(current, sink);
  });
  return sink!;
}

/**
 * `answered` is what the controller said at its connect. A new strip whose controller said nothing
 * starts on Adalight, which most ready-made controllers run and which cannot answer.
 */
export async function persistSerialPort(
  updateShellState: ShellStateUpdater,
  portName: string,
  answered: SerialFirmwareInfo | undefined,
): Promise<void> {
  let assumed = false;
  await updateShellState((current) => {
    assumed = answered === undefined && awaitsSerialFirmware(current, portName);
    return withSerialTransport(current, portName, answered?.profile ?? FIRMWARE_PROFILE.ADALIGHT);
  });
  // A strip connected again keeps the line it was added with until it lights.
  if (assumed || answered !== undefined) markFirmwareAssumed(portName, assumed);
}
