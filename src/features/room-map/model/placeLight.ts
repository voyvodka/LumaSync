// A light of another brand is put into the room: a run of LEDs as a strip, anything else as a lamp.
import { isDevice } from "@/features/room-view/model/deviceLooks";
import type { LampFamily } from "@/features/room-view/model/lampFamily";
import lightBrands from "@/shared/contracts/lightBrands.json";
import type { LightBrand, LightBrandInfo, LightId, LightRow } from "@/shared/contracts/lights";
import type { RoomMapConfig, UsbStripPlacement } from "@/shared/contracts/roomMap";

import { backlightOf, heldInPlace } from "./backlight";
import { brandOf, givenTo, newBrandLamp } from "./brandLamps";
import { deviceSpot, putInPlace } from "./deviceSpot";
import { floorSpot } from "./floorSpot";
import { AT_CEILING_M } from "./hueHang";
import { newStripPlace } from "./newStripPlace";
import { hueChannelObjectId, usbStripObjectId } from "./objectId";
import { stripStartHeight } from "./stripPath";

type Form = LightBrandInfo["form"];

const formOf = (brand: LightBrand): Form => (lightBrands[brand] as LightBrandInfo).form;

/** How high each stands in a room that nobody has said anything of, in metres. One that hangs is under the ceiling. */
const HEIGHT_M: Readonly<Partial<Record<LampFamily, number>>> = { playBar: 0.5, hexPanels: 1.4, lightLines: 0.75 };
const LAMP_M = 0.3;

export type PlaceableLight = Pick<LightRow, "id" | "brand" | "device" | "deviceZones">;

const IN_A_ROW: ReadonlySet<LampFamily> = new Set<LampFamily>(["lightstrip", "neonRope"]);

/** What it is counts first: a headset and a floor lamp say as well that they are a row of zones. */
function isRun({ brand, device }: PlaceableLight, look: LampFamily): boolean {
  if (!IN_A_ROW.has(look)) return false;
  if (device?.shape) return device.shape === "chain";
  return brand !== null && ["strip", "box"].includes(formOf(brand));
}

export interface PlacedLight {
  patch: Partial<RoomMapConfig>;
  objectId: string;
}

/** As it is shown, and as it is without the user's pick, which is kept with the light alone. */
export interface PlacedLook {
  look: LampFamily;
  said: LampFamily;
}

/** The light in the shown room, on a free spot. The one place there that waits for a light of its kind, since its own was
 *  forgotten, is taken as it is. `isThere`: whether a light is still one of the user's. */
export function lightPlaced(config: RoomMapConfig, light: PlaceableLight, isThere: (id: LightId) => boolean, { look, said }: PlacedLook, newId: () => string = () => crypto.randomUUID()): PlacedLight {
  if (isRun(light, look)) {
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
    const taken = { ...givenTo(lamp!, light.id), fixture: look };
    // Where a lamp was, no device lies.
    const laid = isDevice(look) && !isDevice(lamp!.fixture ?? "") ? putInPlace(config, taken) : taken;
    return { patch: { hueChannels: config.hueChannels.map((one) => (one === lamp ? { ...laid, fixture: said } : one)) }, objectId: hueChannelObjectId(lamp!.channelIndex) };
  }
  if (isDevice(look)) {
    const spot = deviceSpot(config, look);
    const device = { ...newBrandLamp(newId(), light.id, spot, config.dimensions, said), facing: spot.facing };
    return { patch: { hueChannels: [...config.hueChannels, device] }, objectId: hueChannelObjectId(device.channelIndex) };
  }
  const { x, y } = floorSpot(config, LAMP_M, LAMP_M, [...config.furniture.filter((piece) => piece.type !== "rug"), ...(config.tvAnchor ? [config.tvAnchor] : [])]);
  const ceiling = config.dimensions.heightMeters;
  const height = Math.min(HEIGHT_M[look] ?? ceiling, ceiling - AT_CEILING_M / 2);
  const lamp = newBrandLamp(newId(), light.id, { x: x + LAMP_M / 2, y: y + LAMP_M / 2, height }, config.dimensions, said);
  return { patch: { hueChannels: [...config.hueChannels, lamp] }, objectId: hueChannelObjectId(lamp.channelIndex) };
}
