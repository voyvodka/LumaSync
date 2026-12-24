// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { missingNotices } from "../installed-notices.mjs";

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lumasync-notices-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("an unpacked installer", () => {
  const expected = { LICENSE: Buffer.from("gpl"), "THIRD-PARTY-NOTICES.txt": Buffer.from("notices") };

  it("carries the files of its own build at any depth", () => {
    mkdirSync(join(root, "usr", "lib", "LumaSync"), { recursive: true });
    writeFileSync(join(root, "usr/lib/LumaSync/LICENSE"), "gpl");
    writeFileSync(join(root, "usr/lib/LumaSync/THIRD-PARTY-NOTICES.txt"), "notices");
    expect(missingNotices(root, expected)).toEqual([]);
  });

  it("is refused without one, or with one from another build", () => {
    writeFileSync(join(root, "THIRD-PARTY-NOTICES.txt"), "Not made for this development build.");
    expect(missingNotices(root, expected)).toEqual([
      expect.stringMatching(/has no LICENSE$/),
      expect.stringMatching(/THIRD-PARTY-NOTICES\.txt .* is not the one of this build$/),
    ]);
  });
});
