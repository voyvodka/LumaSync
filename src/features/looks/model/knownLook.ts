// Which look the models people have are, by product number, by a maker's own code and by name. In a chunk of its own with
// its data. The longest name wins, since "K70 TKL" is no "K70", and a plain word counts last. `*` ends a name that goes on.
import deviceModels from "@/shared/contracts/deviceModels.json";
import type { HueFixture } from "@/shared/contracts/roomMap";
import { plainText } from "@/shared/lib/plainText";

import type { LookFacts } from "./lookFacts";

interface Models {
  usb: Record<string, string>;
  codes: Record<string, Record<string, string[]>>;
  devices: Record<string, Record<string, string[]>>;
  words: [look: string, words: string[]][];
}
const { usb, codes, devices, words } = deviceModels as unknown as Models;

const wordsOf = (text: string): string => ` ${plainText(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

const CODES = new Map(
  Object.entries(codes).map(([brand, looks]) => [brand, Object.entries(looks).flatMap(([look, all]) => all.map((code) => [code.toLowerCase(), look as HueFixture] as const)).sort((a, b) => b[0].length - a[0].length)]),
);
const NAMES = Object.entries(devices)
  .flatMap(([maker, looks]) => Object.entries(looks).flatMap(([look, names]) => names.map((name) => ({ maker: wordsOf(maker), name: name.endsWith("*") ? wordsOf(name).trimEnd() : wordsOf(name), look: look as HueFixture }))))
  .sort((a, b) => b.name.length - a.name.length);
const WORDS = words.map(([look, all]) => [look as HueFixture, all.map(wordsOf)] as const);

/** Names with a number in them, and long ones, are nobody else's; another needs its maker beside it. */
const isOwn = (name: string) => /\d/.test(name) || name.length >= 9;

function byName(text: string): HueFixture | null {
  const found = NAMES.filter(({ maker, name }) => text.includes(name) && (isOwn(name) || text.includes(maker)));
  const [best] = found;
  if (!best) return null;
  // Two kinds of one name say nothing.
  return found.every(({ name, look }) => name.length < best.name.length || look === best.look) ? best.look : null;
}

const hex = (id: number) => id.toString(16).padStart(4, "0");

export function knownLook({ brand, usb: plug, model, names }: LookFacts): HueFixture | null {
  const own = plug && usb[`${hex(plug.vid)}:${hex(plug.pid)}`];
  if (own) return own as HueFixture;
  const said = [model, ...names].filter((text): text is string => !!text);
  const ofBrand = brand ? CODES.get(brand) : undefined;
  const code = ofBrand?.find(([start]) => model?.toLowerCase().startsWith(start) || (/[\d ]/.test(start) && names.some((name) => wordsOf(name).includes(wordsOf(start)))));
  if (code) return code[1];
  const texts = said.map(wordsOf);
  for (const text of texts) {
    const look = byName(text);
    if (look) return look;
  }
  return texts.flatMap((text) => WORDS.find(([, all]) => all.some((word) => text.includes(word)))?.[0] ?? [])[0] ?? null;
}
