// @vitest-environment node
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { specifiersUnder } from "../lib/imports.mjs";

const ROOT = resolve("/repo");
const named = (text, file = "src/features/hue/hueApi.ts") => specifiersUnder(ROOT, "mock", join(ROOT, file), text);

describe("an import that would ship the dev mock", () => {
  // The guard knew three file names; any other mock module was bundled with every check green.
  it.each([
    ['import { state } from "../../../mock/state";'],
    ['import {\n  a,\n  b,\n} from "../../../mock/handlers";'],
    ['import "../../../mock/boot";'],
    ['export * from "../../../mock/fixtures/hue";'],
    ['const panel = () => import("../../../mock/ui/DevPanel");'],
    ['import { state } from "@/../mock/state";'],
    ["import x from '../../../mock';"],
  ])("is found: %s", (text) => {
    expect(named(text)).toHaveLength(1);
  });

  it.each([
    ['import { mockCommands } from "@/test/mockCommands";'],
    ['import { mock } from "./mock/local";'],
    ['import { mock } from "mock";'],
    ['import x from "../../../mockery/state";'],
    ['const text = "see mock/state for the dev side";'],
  ])("is not seen in %s", (text) => {
    expect(named(text)).toEqual([]);
  });

  it("reads a stylesheet's and a page's own references", () => {
    expect(named('@import "../../mock/panel.css";', "src/styles/a.css")).toHaveLength(1);
    expect(named('<script type="module" src="/mock/boot.ts"></script>', "index.html")).toHaveLength(1);
  });
});
