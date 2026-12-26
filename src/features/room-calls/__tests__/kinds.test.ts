import { describe, expect, it } from "vitest";

import en from "@/locales/en";
import { classifyFurniture } from "@/features/room-view/model/furnitureModel";
import { furnitureTile } from "@/features/room-map/model/paletteTiles";
import { DECOR_LIGHT_FIXTURES, DEFAULT_ROOM_MAP, FURNITURE_CATALOGUE, type FurnitureType } from "@/shared/contracts/roomMap";
import { FIXTURE_ORDER } from "@/features/room-view/model/lampFamily";

import { catalogue } from "../model/catalogue";
import { BUILD_SIZES, kindOf, PIECE_KINDS, sizesOf } from "../model/kinds";
import { houseLightOf, LAMP_WORDS, lampFamilyOf, lampWord } from "../model/lampWords";

const types = Object.keys(FURNITURE_CATALOGUE) as FurnitureType[];

describe("the kinds a call names", () => {
  it("are the library's, each of them once", () => {
    const models = types.flatMap((type) => {
      const variants: readonly string[] = FURNITURE_CATALOGUE[type].variants;
      // A bed has no models, and a piece that is nothing of the rest is a box.
      return [...variants.map((variant) => `${type}/${variant}`), ...(variants.length === 0 || type === "other" ? [`${type}/`] : [])];
    });
    expect(PIECE_KINDS.map(({ type, variant = "" }) => `${type}/${variant}`).sort()).toEqual(models.sort());
    const words = catalogue().kinds.map(({ kind }) => kind);
    expect(new Set(words).size).toBe(words.length);
  });

  it.each(PIECE_KINDS.map((kind) => [kind.kind, kind] as const))("%s is read back as what was put, whichever build stored it", (_word, kind) => {
    const { piece, model } = furnitureTile(kind.type, kind.variant);
    expect(kindOf(piece, model)).toBe(kind);
  });

  it("are read of a piece that names no model as the room draws it", () => {
    const bare = { id: "a", type: "storage" as const, x: 1, y: 1, width: 0.4, height: 0.4 };
    const model = classifyFurniture({ ...DEFAULT_ROOM_MAP, furniture: [bare] }).get("a");
    expect(PIECE_KINDS).toContain(kindOf(bare, model));
    expect(kindOf({ ...bare, type: "hologram" as never }, model).type).toBeTruthy();
  });

  it("have the names the library shows, where it has one for the model alone", () => {
    const { variant, piece, type } = en.roomMap.furniture;
    const shown = new Set<string>([...Object.values(variant), ...Object.values(piece), ...Object.values(type)]);
    // Called apart from a table's or a chest's look, which the library shows a picture of.
    const own = ["Bar stool", "Chest of drawers", "Round plant", "Leafy plant", "Computer", "Box"];
    expect(PIECE_KINDS.map(({ name }) => name).filter((name) => !shown.has(name) && !own.includes(name))).toEqual([]);
  });

  it("have a usual size between the least and the most", () => {
    const sizes = [...PIECE_KINDS.map(sizesOf), ...Object.values(BUILD_SIZES)];
    for (const { usual, least, most } of sizes) {
      usual.forEach((value, i) => {
        expect(value).toBeGreaterThanOrEqual(least[i]!);
        expect(value).toBeLessThanOrEqual(most[i]!);
      });
    }
  });
});

describe("the lamps a call names", () => {
  it("are every one the picker has, each by one word", () => {
    expect(LAMP_WORDS).toHaveLength(FIXTURE_ORDER.length);
    for (const family of FIXTURE_ORDER) expect(lampFamilyOf(lampWord(family))).toBe(family);
    for (const fixture of Object.values(DECOR_LIGHT_FIXTURES)) expect(houseLightOf(lampWord(fixture))).toBe(fixture);
    expect(houseLightOf("play_bar")).toBeUndefined();
  });
});
