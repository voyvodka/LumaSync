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

describe("the limits a caller is told", () => {
  const all = catalogue();
  const size = (kind: string) => all.kinds.find((one) => one.kind === kind)!;

  it("say which sides nothing sets, and give those one size", () => {
    expect(all.kinds.filter(({ fixed }) => fixed).map(({ kind, fixed }) => [kind, fixed])).toEqual([["rug", ["height"]], ["round_rug", ["height"]], ["wall_shelf", ["height"]], ["monitor", ["depth"]], ["column", ["height"]]]);
    for (const { fixed, size: is } of all.kinds) {
      ["width", "depth", "height"].forEach((side, i) => expect(is.least[i] === is.most[i]).toBe(fixed?.includes(side) ?? false));
    }
  });

  it("give each shape of a desk its least, and no kind else", () => {
    expect(size("desk").shapes_least).toEqual({ straight: [0.1, 0.1], curved: [0.9, 0.55], cornerLeft: [1.2, 1], cornerRight: [1.2, 1] });
    expect(Object.keys(size("desk").shapes_least!)).toEqual(expect.arrayContaining([...size("desk").shapes!]));
    expect(all.kinds.filter(({ shapes_least }) => shapes_least)).toHaveLength(1);
  });

  it("give each shape the size a new one comes in, and the heights of legs that lift", () => {
    expect(size("desk")).toMatchObject({ shapes_usual: { straight: [1.4, 0.7], curved: [1.4, 0.7], cornerLeft: [1.6, 1.4], cornerRight: [1.6, 1.4] }, legs_heights: { lift: [0.6, 1.3] } });
    expect(all.kinds.filter(({ shapes_usual, legs_heights }) => shapes_usual || legs_heights)).toHaveLength(1);
  });

  it("have every opening, its usual size between the least and the most", () => {
    expect(Object.keys(all.opening_sizes).sort()).toEqual([...all.openings].sort());
    for (const { usual, least, most } of Object.values(all.opening_sizes)) usual.forEach((side, i) => expect(side >= least[i]! && side <= most[i]!).toBe(true));
    expect(all.limits.room).toEqual({ side: [1, 30], height: [1.5, 8], corners: [4, 8] });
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
