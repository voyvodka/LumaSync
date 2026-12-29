// What a light is, for every list and the room: the user's word, then what the device says, then what its name or product
// number means, and else what claims least. See docs/architecture/light-looks.md.
import lightBrands from "@/shared/contracts/lightBrands.json";
import { LIGHT_BRAND, type FoundLight, type LightBrand, type LightBrandInfo, type LightPartKind, type LightRow, type LightUsb } from "@/shared/contracts/lights";
import type { HueFixture } from "@/shared/contracts/roomMap";

export interface LookFacts {
  brand: LightBrand | null;
  /** The user's pick. */
  look: HueFixture | null;
  partKind: LightPartKind | null;
  usb: LightUsb | null;
  model: string | null;
  names: readonly string[];
}

export const factsOf = ({ brand, deviceName, device }: Pick<LightRow, "brand" | "deviceName" | "device">): LookFacts => ({
  brand,
  look: device?.look ?? null,
  partKind: device?.partKind ?? null,
  usb: device?.usb ?? null,
  model: device?.model ?? null,
  names: [...new Set([deviceName, device?.called])].filter((name): name is string => !!name),
});

export const factsOfFound = ({ brands, deviceName, model, partKind, usb }: Pick<FoundLight, "brands" | "deviceName" | "model" | "partKind" | "usb">): LookFacts => ({
  brand: brands[0] ?? null,
  look: null,
  partKind,
  usb,
  model,
  names: deviceName ? [deviceName] : [],
});

/** What hangs on a header is most often LEDs in a row. Every brand's lights stand for one look unless something says otherwise; those of the rest can be anything. */
const OF_FORM: Readonly<Partial<Record<LightBrandInfo["form"], HueFixture>>> = { strip: "lightstrip", box: "lightstrip", bulb: "bulb", panels: "hexPanels", board: "lightstrip" };
const ANYTHING: ReadonlySet<LightBrand> = new Set<LightBrand>(["openrgb", "lamp_array"]);

const OF_KIND: Readonly<Record<LightPartKind, HueFixture>> = {
  keyboard: "keyboard",
  mouse: "mouse",
  mousePad: "mousePad",
  headset: "headset",
  headsetStand: "headsetStand",
  gamepad: "gamepad",
  speakers: "speakers",
  microphone: "microphone",
  graphicsCard: "pcTower",
  memory: "pcTower",
  motherboard: "pcTower",
  case: "pcTower",
};
/** What a device says in one word, a model of it says closer. */
const CLOSER: Readonly<Partial<Record<HueFixture, readonly HueFixture[]>>> = {
  keyboard: ["keyboardCompact", "keypad", "laptop"],
  pcTower: ["pcShowcase", "laptop"],
  gamepad: ["wheel"],
};

export interface Resolved {
  /** Null while the models are not read and could say more. */
  look: HueFixture | null;
  /** Nothing said what it is: it is drawn as what claims least, and the user can be asked. */
  isGuess: boolean;
}

/** By the models people have; `undefined` until they are read. */
export type KnownLook = (facts: LookFacts) => HueFixture | null;

export function lookOf(facts: LookFacts, known: KnownLook | undefined): Resolved {
  const { brand, look, partKind } = facts;
  if (look) return { look, isGuess: false };
  if (brand === null || brand === LIGHT_BRAND.WLED || brand === LIGHT_BRAND.LUMASYNC || brand === LIGHT_BRAND.ADALIGHT) return { look: "lightstrip", isGuess: false };
  if (brand === LIGHT_BRAND.HUE) return { look: "bulb", isGuess: false };
  const said = partKind && OF_KIND[partKind];
  const model = known?.(facts) ?? null;
  if (said) return { look: model && CLOSER[said]?.includes(model) ? model : said, isGuess: false };
  if (model) return { look: model, isGuess: false };
  if (!known) return { look: null, isGuess: false };
  const usual = ANYTHING.has(brand) ? undefined : OF_FORM[(lightBrands[brand] as LightBrandInfo).form];
  if (usual) return { look: usual, isGuess: false };
  // All of Govee's are lamps, most of them strips, and none stands for the rest.
  return ANYTHING.has(brand) ? { look: "deskDevice", isGuess: true } : { look: "lightstrip", isGuess: true };
}

/** What it is while the user says nothing. */
export const lookWithoutPick = (row: Parameters<typeof factsOf>[0], known: KnownLook | undefined): HueFixture => lookOf({ ...factsOf(row), look: null }, known).look ?? "deskDevice";
