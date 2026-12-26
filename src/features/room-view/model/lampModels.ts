// Which look the lamps people have are drawn as, by the names and numbers they are sold under: what the search in the
// card's grid finds them by. Gathered from makers' and shops' pages in December 2026, so a name may be out of date: a
// wrong one costs a search, nothing else. The names say which lamp is meant, and are not translated.
import type { LampFamily } from "./lampFamily";

export interface LampModel {
  brand: string;
  name: string;
  look: LampFamily;
}

/** Brand, look, and the models of that brand with it. */
const SOLD: readonly (readonly [brand: string, look: LampFamily, names: readonly string[]])[] = [
  ["Philips Hue", "playBar", ["Play light bar"]],
  ["Philips Hue", "wallWasher", ["Play wall washer"]],
  ["Philips Hue", "signe", ["Signe floor", "Signe table", "Signe pole", "Play floor lamp", "Play table lamp"]],
  ["Philips Hue", "lightstrip", ["Lightstrip Plus", "Play gradient lightstrip", "Gradient lightstrip", "Flux", "OmniGlow", "Solo", "Essential lightstrip", "Festavia"]],
  ["Philips Hue", "tube", ["Play gradient light tube", "Perifo light tube"]],
  ["Philips Hue", "neonRope", ["Neon", "Liane 360"]],
  ["Philips Hue", "go", ["Go", "Flourish table"]],
  ["Philips Hue", "tableLamp", ["Go table lamp", "Twilight"]],
  ["Philips Hue", "iris", ["Iris"]],
  ["Philips Hue", "bloom", ["Bloom"]],
  ["Philips Hue", "pendant", ["Flourish pendant", "Enrave pendant", "Fair", "Ensis", "Signe pendant"]],
  ["Philips Hue", "ceiling", ["Infuse", "Xamento", "Enrave ceiling", "Tento round", "Datura round"]],
  ["Philips Hue", "ceilingPanel", ["Tento square", "Devote square", "Surimu", "Aurelle", "Datura square"]],
  ["Philips Hue", "spot", ["Fugato", "Argenta", "Centris", "Perifo spot", "Centura", "Milliskin", "GU10"]],
  ["Philips Hue", "wall", ["Appear", "Resonate", "Dymera", "Sana", "Liane wall"]],
  ["Philips Hue", "hexPanels", ["Wall panel hexagon"]],
  ["Philips Hue", "trianglePanels", ["Wall panel triangle"]],
  ["Govee", "playBar", ["Light Bar H6056", "TV Light Bar H6046 H6097", "Gaming Light Bars Pro H6048"]],
  ["Govee", "signe", ["Floor Lamp Basic H6076", "Lyra H6072", "Floor Lamp 3 H16B0 H16C0", "Floor Lamp Pro H6079"]],
  ["Govee", "lightLines", ["Glide Wall Light H6062", "Gaming Wall Light H6063"]],
  ["Govee", "hexPanels", ["Glide Hexa H6061", "Hexagon Ultra H606A"]],
  ["Govee", "squarePanels", ["Mini Panel H6069"]],
  ["Govee", "neonRope", ["Neon Rope 2 H61D3 H61D5", "Neon Rope for desks H61C3 H61C5"]],
  ["Govee", "glowColumn", ["Table Lamp 2 Pro H6020", "Table Lamp 2 H6022"]],
  ["Govee", "floorLamp", ["Uplighter H60B0 H60B3", "Torchiere H60B1", "Tree Floor Lamp H60B2", "Lantern Floor Lamp H1630"]],
  ["Govee", "wall", ["Cube Wall Sconces H6088"]],
  ["Govee", "pendant", ["Pendant Light H60C1"]],
  ["Govee", "ceiling", ["Ceiling Light H60A1 H60A4 H60A6"]],
  ["Govee", "lightstrip", ["Strip Light", "Curtain Lights H70B3 H70B5 H70B6", "String Lights"]],
  ["Nanoleaf", "hexPanels", ["Shapes Hexagons", "Elements"]],
  ["Nanoleaf", "trianglePanels", ["Shapes Triangles", "Light Panels"]],
  ["Nanoleaf", "squarePanels", ["Canvas", "Blocks"]],
  ["Nanoleaf", "ceilingPanel", ["Skylight"]],
  ["Nanoleaf", "ceiling", ["Ceiling Light"]],
  ["Nanoleaf", "lightLines", ["Lines"]],
  ["Nanoleaf", "neonRope", ["Rope Light"]],
  ["Nanoleaf", "signe", ["Floor Lamp"]],
  ["Nanoleaf", "lightstrip", ["Lightstrip"]],
  ["WiZ", "signe", ["Gradient Floor Light"]],
  ["WiZ", "playBar", ["Light Bars"]],
  ["WiZ", "bulb", ["Bulb"]],
  ["LIFX", "lightLines", ["Beam"]],
  ["LIFX", "squarePanels", ["Tile"]],
  ["LIFX", "ceiling", ["Ceiling 13"]],
  ["LIFX", "ceilingPanel", ["Ceiling 26"]],
  ["LIFX", "neonRope", ["Neon"]],
  ["LIFX", "lightstrip", ["Lightstrip", "String Light"]],
  ["LIFX", "bulb", ["Bulb"]],
  ["Yeelight", "glowColumn", ["D2"]],
  ["Yeelight", "playBar", ["Beam", "Screen Light Bar Pro"]],
  ["Yeelight", "ceiling", ["Ceiling Light"]],
  ["Yeelight", "lightstrip", ["Lightstrip"]],
  ["Yeelight", "bulb", ["Bulb"]],
  ["Twinkly", "squarePanels", ["Squares"]],
  ["Twinkly", "neonRope", ["Flex"]],
  ["Twinkly", "lightstrip", ["Line", "Strings", "Dots", "Curtain", "Matrix"]],
];

export const LAMP_MODELS: readonly LampModel[] = SOLD.flatMap(([brand, look, names]) => names.map((name) => ({ brand, name, look })));

/** As it is typed: without case, accents or the Turkish dots. */
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ı/g, "i")
    .replace(/’/g, "'");

/** The looks that `query` finds among `looks`, by the look's own name or by a model drawn as it, each with the models
 *  it was found by. The nearest first: "go" is a Hue Go, and begins every Govee. Every one where nothing is asked. */
export function findLooks(query: string, looks: readonly LampFamily[], nameOf: (look: LampFamily) => string): { look: LampFamily; models: LampModel[] }[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const has = (text: string) => words.every((word) => plain(text).includes(word));
  if (words.length === 0) return looks.map((look) => ({ look, models: [] }));
  const names = (text: string) => words.every((word) => plain(text).split(/\s+/).includes(word));
  const found = looks.flatMap((look) => {
    const models = LAMP_MODELS.filter((model) => model.look === look && has(`${model.brand} ${model.name}`));
    if (models.length === 0 && !has(nameOf(look))) return [];
    const isWhole = plain(nameOf(look)) === words.join(" ");
    const far = isWhole ? 0 : names(nameOf(look)) ? 1 : models.some(({ brand, name }) => names(`${brand} ${name}`)) ? 2 : 3;
    return [{ look, models, far }];
  });
  return found.sort((a, b) => a.far - b.far).map(({ look, models }) => ({ look, models }));
}
