import { describe, expect, it } from "vitest";

import type { AppMatch, StoredAppRule } from "@/shared/contracts/appLight";
import type { StoredScene } from "@/shared/contracts/scenes";
import fixture from "@/shared/contracts/__tests__/fixtures/appRules.json";

import { appsToAdd, findLight, isSameApp, ruleName, shownRules, withRule, withRuleBack, withRuleLight, withoutRule } from "../appRules";

const rule = (id: string, match: AppMatch = { appId: `Vendor.${id}` }): StoredAppRule => ({ id, match, name: id, kind: "ambilight" });
const [a, b, c] = [rule("a"), rule("b"), rule("c")];
/** What a newer build may have written between two of ours. */
const NEWER = { id: "n", match: { window: "newer" }, name: "Newer", kind: "off" };

describe("the list of apps as it is read", () => {
  // Rust runs what it reads from the same file, so an app with a light must be one the user can see.
  it.each([...fixture.saved, ...fixture.savedByOthers])("shows the entries Rust runs: $name", ({ state, reads }) => {
    const stored = (state as { appRules?: unknown }).appRules;
    const shown = shownRules(Array.isArray(stored) ? stored : []);
    expect(shown.map(({ id, match }) => ({ id, match }))).toEqual(reads.listed.map(({ id, match }) => ({ id, match })));
  });

  it("names an entry without a name by what it is known by", () => {
    expect(ruleName({ ...a, name: "" })).toBe("Vendor.a");
    expect(ruleName(rule("x", { file: "game.exe", folder: "Some Game" }))).toBe("x");
    expect(ruleName({ ...rule("x", { file: "game.exe", folder: "Some Game" }), name: undefined as unknown as string })).toBe("game.exe");
  });

  it("knows an app as Rust does: in the same way, whatever the case", () => {
    expect(isSameApp({ appId: "Vendor.Game" }, { appId: "vendor.GAME" })).toBe(true);
    expect(isSameApp({ appId: "Vendor.Game" }, { package: "Vendor.Game" })).toBe(false);
    expect(isSameApp({ file: "Game.exe", folder: "A" }, { file: "game.exe", folder: "a" })).toBe(true);
    expect(isSameApp({ file: "game.exe", folder: "A" }, { file: "game.exe", folder: "B" })).toBe(false);
  });

  it("offers the open apps that are not listed, in their order", () => {
    const open = fixture.openApps.apps as { match: AppMatch; name: string }[];
    const listed = rule("player", { appId: "vendor.player" });
    expect(appsToAdd(open, [listed]).map(({ name }) => name)).toEqual(["Some Game", "Game"]);
  });
});

describe("an edit of the list", () => {
  it("leaves what this build cannot read where it is", () => {
    const stored = [a, NEWER, b];
    expect(withoutRule(stored, "a")).toEqual([NEWER, b]);
    expect(withRuleLight(stored, "b", { kind: "off" })).toEqual([a, NEWER, { ...b, kind: "off" }]);
    expect(withRule(stored, c)).toEqual([a, NEWER, b, c]);
  });

  it("gives an entry one light at a time", () => {
    expect(withRuleLight([a], "a", { sceneId: "s" })).toEqual([{ id: "a", match: a.match, name: "a", sceneId: "s" }]);
  });

  it("adds no app twice, however it was added meanwhile", () => {
    const stored = [a];
    expect(withRule(stored, { ...rule("other"), match: { appId: "VENDOR.A" } })).toBe(stored);
  });

  it("puts one back behind the one it stood behind", () => {
    expect(withRuleBack([a, c], b, "a")).toEqual([a, b, c]);
    expect(withRuleBack([b, c], a, null)).toEqual([a, b, c]);
    expect(withRuleBack([c], b, "a")).toEqual([c, b]);
    expect(withRuleBack([a, b], b, "a")).toEqual([a, b]);
  });
});

describe("what a stored light comes to", () => {
  const scene: StoredScene = { id: "s", kind: "solid", solid: { r: 1, g: 2, b: 3, brightness: 1 } };
  const newer = { id: "n", kind: "karaoke" } as unknown as StoredScene;

  it.each([
    ["a mode", { kind: "off" }, { is: "mode", kind: "off" }],
    ["a scene", { sceneId: "s" }, { is: "scene", scene }],
    ["a scene that was deleted", { sceneId: "gone" }, { is: "gone" }],
    ["a scene of a newer build", { sceneId: "n" }, { is: "newer", scene: newer }],
    ["a kind of a newer build", { kind: "karaoke" }, { is: "newer" }],
  ] as const)("is %s", (_, light, found) => {
    expect(findLight(light as Parameters<typeof findLight>[0], [scene, newer])).toEqual(found);
  });
});
