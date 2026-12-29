// A light of another brand is put into the room: a run of LEDs as a strip, anything else as a lamp.
import { isDevice } from "@/features/room-view/model/deviceLooks";
import type { LampFamily } from "@/features/room-view/model/lampFamily";
import lightBrands from "@/shared/contracts/lightBrands.json";
import type { LightBrand, LightBrandInfo, LightId, LightPartKind, LightRow } from "@/shared/contracts/lights";
import type { RoomMapConfig, UsbStripPlacement } from "@/shared/contracts/roomMap";

import { backlightOf, heldInPlace } from "./backlight";
import { brandOf, givenTo, newBrandLamp } from "./brandLamps";
import { deviceSpot } from "./deviceSpot";
import { floorSpot } from "./floorSpot";
import { AT_CEILING_M } from "./hueHang";
import { newStripPlace } from "./newStripPlace";
import { hueChannelObjectId, usbStripObjectId } from "./objectId";
import { stripStartHeight } from "./stripPath";

type Form = LightBrandInfo["form"];

const LOOK: Readonly<Record<Form, LampFamily>> = {
  strip: "lightstrip",
  bars: "playBar",
  bulb: "bulb",
  panels: "hexPanels",
  box: "lightstrip",
  // What Windows gives lights to says no more of itself than that it is some device.
  keyboard: "deskDevice",
  board: "pcTower",
};
const PART_LOOK: Readonly<Record<LightPartKind, LampFamily>> = { keyboard: "keyboard", mouse: "mouse", graphicsCard: "pcTower", memory: "pcTower", motherboard: "pcTower" };
const formOf = (brand: LightBrand): Form => (lightBrands[brand] as LightBrandInfo).form;

/** What a light of the brand looks like until somebody says. */
export const brandLook = (brand: LightBrand | null): LampFamily => (brand === null ? "bulb" : LOOK[formOf(brand)]);

/** How high each stands in a room that nobody has said anything of, in metres. One that hangs is under the ceiling. */
const HEIGHT_M: Readonly<Partial<Record<LampFamily, number>>> = { playBar: 0.5, hexPanels: 1.4, lightLines: 0.75 };
const LAMP_M = 0.3;

export type PlaceableLight = Pick<LightRow, "id" | "brand" | "device" | "deviceZones"> & {
  /** What it is known to look like; absent ⇒ by its brand. */
  look?: LampFamily;
};

/** What the light says it is counts, and its brand until it was ever open. */
function isRun({ brand, device, look }: PlaceableLight): boolean {
  if (look) return look === "lightstrip";
  // Many of these say they are a row of zones, and none of them is a strip.
  if (device?.partKind || (brand !== null && formOf(brand) === "keyboard")) return false;
  if (device?.shape) return device.shape === "chain";
  return brand !== null && ["strip", "box"].includes(formOf(brand));
}

export interface PlacedLight {
  patch: Partial<RoomMapConfig>;
  objectId: string;
}

/** The light in the shown room, on a free spot. The one place there that waits for a light of its kind, since its own was
 *  forgotten, is taken as it is. `isThere`: whether a light is still one of the user's. */
export function lightPlaced(config: RoomMapConfig, light: PlaceableLight, isThere: (id: LightId) => boolean, newId: () => string = () => crypto.randomUUID()): PlacedLight {
  if (isRun(light)) {
    const waiting = config.usbStrips.filter(({ lightId, portName }) => lightId !== undefined && !portName && !isThere(lightId));
    if (waiting.length === 1) {
      const [strip] = waiting as [UsbStripPlacement];
      return { patch: { usbStrips: config.usbStrips.map((one) => (one === strip ? { ...strip, lightId: light.id } : one)) }, objectId: usbStripObjectId(strip.stripId) };
    }
    // The one strip that is drawn, and is nobody's yet, is this one, as for a strip on a port.
    const [drawn] = config.usbStrips;
    if (drawn && config.usbStrips.length === 1 && drawn.lightId === undefined && !drawn.portName) {
      return { patch: { usbStrips: [{ ...heldInPlace(drawn, config.tvAnchor), lightId: light.id }] }, objectId: usbStripObjectId(drawn.stripId) };
    }
    const strip: UsbStripPlacement = { stripId: `usb-${newId()}`, ...newStripPlace(config), ledCount: light.deviceZones ?? 60, lightId: light.id };
    const placed = { ...config, usbStrips: [...config.usbStrips, strip] };
    // Behind the screen it is as high as that is, wherever that goes.
    const isBehind = backlightOf(placed)?.strip.stripId === strip.stripId;
    const mountHeightMeters = isBehind ? undefined : stripStartHeight(config, strip);
    return { patch: { usbStrips: [...config.usbStrips, { ...strip, ...(mountHeightMeters !== undefined && { mountHeightMeters }) }] }, objectId: usbStripObjectId(strip.stripId) };
  }
  const waiting = config.hueChannels.filter((lamp) => {
    const own = brandOf(lamp);
    return own !== null && (own.lightId === undefined || !isThere(own.lightId));
  });
  if (waiting.length === 1) {
    const [lamp] = waiting;
    return { patch: { hueChannels: config.hueChannels.map((one) => (one === lamp ? givenTo(one, light.id) : one)) }, objectId: hueChannelObjectId(lamp!.channelIndex) };
  }
  const look = light.look ?? (light.device?.partKind ? PART_LOOK[light.device.partKind] : brandLook(light.brand));
  if (isDevice(look)) {
    const spot = deviceSpot(config, look);
    const device = { ...newBrandLamp(newId(), light.id, spot, config.dimensions, look), facing: spot.facing };
    return { patch: { hueChannels: [...config.hueChannels, device] }, objectId: hueChannelObjectId(device.channelIndex) };
  }
  const { x, y } = floorSpot(config, LAMP_M, LAMP_M, [...config.furniture.filter((piece) => piece.type !== "rug"), ...(config.tvAnchor ? [config.tvAnchor] : [])]);
  const ceiling = config.dimensions.heightMeters;
  const height = Math.min(HEIGHT_M[look] ?? ceiling, ceiling - AT_CEILING_M / 2);
  const lamp = newBrandLamp(newId(), light.id, { x: x + LAMP_M / 2, y: y + LAMP_M / 2, height }, config.dimensions, look);
  return { patch: { hueChannels: [...config.hueChannels, lamp] }, objectId: hueChannelObjectId(lamp.channelIndex) };
}
