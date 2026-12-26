import { describe, expect, it } from "vitest";

import { FIXTURE_ORDER, type LampFamily } from "../lampFamily";
import { findLooks, LAMP_MODELS } from "../lampModels";

const NAMES: Partial<Record<LampFamily, string>> = { neonRope: "Neon hortum", glowColumn: "Işık sütunu" };
const find = (query: string) => findLooks(query, FIXTURE_ORDER, (look) => NAMES[look] ?? look).map(({ look }) => look);

describe("findLooks", () => {
  it("gives every look, in the picker's order, while nothing is asked", () => {
    expect(find("  ")).toEqual(FIXTURE_ORDER);
  });

  it("finds a look by the lamp's model, its brand or its number, and says which model", () => {
    expect(find("glide wall")).toEqual(["lightLines"]);
    expect(find("h6061")).toEqual(["hexPanels"]);
    expect(find("nanoleaf canvas")).toEqual(["squarePanels"]);
    expect(findLooks("glide hexa", FIXTURE_ORDER, () => "")[0]!.models).toEqual([{ brand: "Govee", name: "Glide Hexa H6061", look: "hexPanels" }]);
  });

  it("finds a look by its own name, typed with or without the Turkish letters", () => {
    for (const query of ["ışık sütunu", "ISIK SUTUNU", "isik sutunu", "IŞIK SÜTUNU"]) expect(find(query)).toEqual(["glowColumn"]);
    expect(find("hortum")).toEqual(["neonRope"]);
  });

  it("puts the lamp that is called so before the many whose maker's name begins like it", () => {
    const named = (query: string) => findLooks(query, FIXTURE_ORDER, (look) => (look === "go" ? "Hue Go" : look))[0]!.look;
    expect([named("go"), named("hue go")]).toEqual(["go", "go"]);
  });

  it("takes a straight apostrophe for the curly one of a name", () => {
    expect(findLooks("lampe d'angle", ["signe"], () => "Lampe d’angle")).toHaveLength(1);
  });

  it("finds nothing for a lamp it does not know", () => {
    expect(find("zzz")).toEqual([]);
  });

  it("names each model of a brand once", () => {
    const names = LAMP_MODELS.map(({ brand, name }) => `${brand} ${name}`);
    expect(new Set(names).size).toBe(names.length);
  });
});
