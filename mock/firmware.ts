import { pixelLayoutForChipType, type SerialFirmwareInfo } from "../src/shared/contracts/device";
import type { MockSerialPort } from "./state";

/**
 * What the board on `port` answers a handshake with; `undefined` for one that stays silent.
 * Obviously synthetic on purpose: nobody should mistake a fixture's version for a real one.
 */
export function mockFirmware(port: MockSerialPort): SerialFirmwareInfo | undefined {
  if (port.firmwareProfile === null) return undefined;
  return {
    version: "9.9",
    versionRaw: 0x0909,
    profile: port.firmwareProfile,
    pixelLayout: pixelLayoutForChipType(port.chipType),
  };
}
