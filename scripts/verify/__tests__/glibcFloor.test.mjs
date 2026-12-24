// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { aboveFloor, elfFiles, newestGlibc } from "../glibc-floor.mjs";

const line = (version, symbol) => `0000000000000000      DF *UND*\t0000000000000000 (${version}) ${symbol}`;

describe("the glibc floor", () => {
  it("compares versions by number, not as text", () => {
    expect(newestGlibc([line("GLIBC_2.9", "a"), line("GLIBC_2.35", "b"), line("GLIBC_2.2.5", "c")].join("\n"))).toBe("2.35");
  });

  it("does not take GLIBCXX for glibc", () => {
    expect(newestGlibc(line("GLIBCXX_3.4.30", "a"))).toBeNull();
  });

  it("names each file above the floor and passes the floor itself", () => {
    expect(
      aboveFloor("2.35", [
        ["ok", line("GLIBC_2.35", "a")],
        ["static", ""],
        ["new", `${line("GLIBC_2.34", "a")}\n${line("GLIBC_2.38", "__isoc23_strtol")}`],
      ]),
    ).toEqual([{ file: "new", needs: "2.38" }]);
  });

  it("finds ELF files in a folder and skips the rest", () => {
    const dir = mkdtempSync(join(tmpdir(), "lumasync-glibc-"));
    try {
      mkdirSync(join(dir, "lib"));
      writeFileSync(join(dir, "lib", "a.so"), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2]));
      writeFileSync(join(dir, "icon.png"), "png");
      writeFileSync(join(dir, "empty"), "");
      expect(elfFiles(dir)).toEqual([join(dir, "lib", "a.so")]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
