// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createCommandWalk } from "../lib/commandWalk.mjs";

const HELPERS = `
export function check() { return invoke("check_for_update"); }
export function install() { return invoke("download_and_install_update"); }
export default function fallback() { return invoke("open_log_dir"); }
`;

let root = null;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = null;
});

/** The commands `src/entry.ts` can reach in a tree of these files. */
function reached(files) {
  root = mkdtempSync(join(tmpdir(), "lumasync-walk-"));
  for (const [name, text] of Object.entries({ "src/helpers.ts": HELPERS, ...files })) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  const commandsIn = (text) => [...text.matchAll(/invoke\("(\w+)"/g)].map((m) => m[1]);
  return [...createCommandWalk({ root, commandsIn })(["src/entry.ts"]).keys()].sort();
}

const CHECK = ["check_for_update"];
const ALL = ["check_for_update", "download_and_install_update", "open_log_dir"];

describe("the walk to the commands a window can invoke", () => {
  it("counts only the export that is imported", () => {
    expect(reached({ "src/entry.ts": 'import { check } from "./helpers";\ncheck();\n' })).toEqual(CHECK);
  });

  // A missing grant passed the gate when the command was reached only through such a file.
  it.each([
    ["a named re-export", 'export { check } from "./helpers";', "check"],
    ["a renamed one", 'export { check as run } from "./helpers";', "run"],
    ["one over several lines", 'export {\n  type Unused,\n  check,\n} from "@/helpers";', "check"],
    ["export *", 'export * from "./helpers";', "check"],
  ])("follows %s", (_form, barrel, name) => {
    expect(reached({ "src/barrel.ts": `${barrel}\n`, "src/entry.ts": `import { ${name} } from "./barrel";\n${name}();\n` })).toEqual(CHECK);
  });

  it("follows a chain of re-exports, and two that point at each other", () => {
    expect(
      reached({
        "src/inner.ts": 'export * from "./helpers";\nexport * from "./outer";\n',
        "src/outer.ts": 'export * from "./inner";\n',
        "src/entry.ts": 'import { check } from "./outer";\ncheck();\n',
      }),
    ).toEqual(CHECK);
  });

  it.each([
    ["import * as", 'import * as helpers from "./helpers";\nhelpers.check();\n'],
    ["a default import", 'import fallback from "./helpers";\nfallback();\n'],
    ["export * as", 'import { helpers } from "./barrel";\nhelpers.check();\n'],
    ["a lazy import", 'const load = () => import("./helpers");\nload();\n'],
    ["a lazy import of a re-export", 'const load = () => import("./barrel");\nload();\n'],
  ])("takes the whole module for %s", (_form, entry) => {
    expect(reached({ "src/barrel.ts": 'export * as helpers from "./helpers";\n', "src/entry.ts": entry })).toEqual(ALL);
  });

  it("does not let a side-effect import swallow the one after it", () => {
    expect(
      reached({
        "src/setup.ts": 'invoke("open_log_dir");\n',
        "src/entry.ts": 'import "./setup";\nimport { check } from "./helpers";\ncheck();\n',
      }),
    ).toEqual(["check_for_update", "open_log_dir"]);
  });

  it("ignores types", () => {
    expect(
      reached({
        "src/entry.ts": 'import type { check } from "./helpers";\nexport type { install } from "./helpers";\ntype A = typeof check;\n',
      }),
    ).toEqual([]);
  });

  it("refuses a form it cannot read instead of passing over it", () => {
    expect(() => reached({ "src/entry.ts": 'import { "odd name" as check } from "./helpers";\ncheck();\n' })).toThrow(/cannot read/);
  });
});
