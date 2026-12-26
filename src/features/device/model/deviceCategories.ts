/** What the shell's notices and deep links name on the Devices page: a strip, the Hue bridge, or the page
 * that adds a light. The rail itself lists devices (`deviceRail.ts`); the first lands on the first strip. */
export type DeviceCategory = "strips" | "hue" | "add";

/** A deep link into one category. The nonce makes asking twice for the same one count. */
export interface DeviceCategoryRequest {
  category: DeviceCategory;
  /** The saved strip it is about; without one it lands on the first. */
  stripId?: string;
  nonce: number;
}
