// @vitest-environment node
import { describe, expect, it } from "vitest";

import { bodyProblems, releaseBody } from "../release-body.mjs";

describe("the text of the release page", () => {
  const release = { repo: "o/r", tag: "v2.0.0-rc.1", sha: "0123abc" };

  it("ends with one line that names the source of this version", () => {
    const body = releaseBody("### Added\n\n- A thing\n", release);
    const line = body.trim().split("\n").at(-1);
    expect(line).toContain("https://github.com/o/r/tree/0123abc");
    expect(line).toContain("https://github.com/o/r/archive/refs/tags/v2.0.0-rc.1.tar.gz");
    expect(line).toContain("/releases/download/v2.0.0-rc.1/LumaSync_2.0.0-rc.1_amd64.AppImage-libraries.txt");
    expect(bodyProblems(body, release)).toEqual([]);
  });

  it("is refused without the line, or with the line of another commit", () => {
    expect(bodyProblems("### Added", release)).toHaveLength(1);
    expect(bodyProblems(releaseBody("x", { ...release, sha: "fff" }), release)).toHaveLength(1);
  });
});
