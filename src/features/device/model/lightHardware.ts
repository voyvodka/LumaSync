import { FIRMWARE_PROFILE, type FirmwareProfile } from "@/shared/contracts/device";
import { LIGHT_BRAND, type LightChange, type LightRow } from "@/shared/contracts/lights";
import type { StripHardware } from "@/shared/contracts/strips";

/** What a USB strip is sent in, which its brand says. */
export function firmwareProfileOf({ brand }: Pick<LightRow, "brand">): FirmwareProfile {
  return brand === LIGHT_BRAND.ADALIGHT ? FIRMWARE_PROFILE.ADALIGHT : FIRMWARE_PROFILE.LUMASYNC_V1;
}

/** A row's hardware in the shape the hardware rows and the health check read. */
export function hardwareOf(row: Pick<LightRow, "brand" | "hardware">): StripHardware {
  return { ...row.hardware, firmwareProfile: firmwareProfileOf(row) };
}

/** The change that sets these fields; one that is `undefined` is cleared. */
export function hardwareChange({ firmwareProfile, ...hardware }: Partial<StripHardware>): LightChange {
  const fields = Object.entries(hardware).map(([field, value]) => [field, value ?? null]);
  return {
    ...(firmwareProfile === undefined
      ? {}
      : { brand: firmwareProfile === FIRMWARE_PROFILE.ADALIGHT ? LIGHT_BRAND.ADALIGHT : LIGHT_BRAND.LUMASYNC }),
    ...(fields.length === 0 ? {} : { hardware: Object.fromEntries(fields) as LightChange["hardware"] }),
  };
}
