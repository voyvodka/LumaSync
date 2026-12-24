import { describe, expect, it } from "vitest";

import { BULLET_WORDS, NOTE_LIMITS, releaseNotesProblems, sectionLines } from "../lib/releaseNotes.mjs";

const words = (count) => Array.from({ length: count }, () => "word").join(" ");
const bullets = (count, length = 5) => Array.from({ length: count }, () => `- ${words(length)}`).join("\n");
const OLD = `## [1.5.4] — 2026-08-10\n\n### Internal\n\n${bullets(60, 200)}\n`;
const changelog = (...sections) => `# Changelog\n\n${sections.join("\n")}\n${OLD}`;
const stable = (body) => `## [1.5.5]\n\n### Fixed\n\n${body}\n`;
const candidate = (body) => `## [1.5.5-rc.7]\n\n### Fixed\n\n${body}\n`;

describe("releaseNotesProblems", () => {
  it("accepts notes at the limits and never reads an older section", () => {
    expect(releaseNotesProblems(changelog(stable(bullets(1, BULLET_WORDS))), "1.5.5")).toEqual([]);
    expect(releaseNotesProblems(changelog(stable(bullets(NOTE_LIMITS.stable.bullets))), "1.5.5")).toEqual([]);
    expect(releaseNotesProblems(changelog(candidate(bullets(NOTE_LIMITS.candidate.bullets))), "1.5.5-rc.7")).toEqual([]);
  });

  it("refuses a long bullet, too many bullets and too many words", () => {
    expect(releaseNotesProblems(changelog(stable(bullets(1, BULLET_WORDS + 1))), "1.5.5")).toHaveLength(1);
    expect(releaseNotesProblems(changelog(stable(bullets(NOTE_LIMITS.stable.bullets + 1))), "1.5.5")).toEqual([
      "[1.5.5] 26 bullets, over 25",
    ]);
    expect(releaseNotesProblems(changelog(stable(bullets(20, 23))), "1.5.5")).toEqual(["[1.5.5] 460 words, over 450"]);
  });

  it("asks a candidate for its own section and holds the stable one beside it to its limits", () => {
    expect(releaseNotesProblems(changelog(stable(bullets(3))), "1.5.5-rc.7")).toEqual(["[1.5.5-rc.7] has no section"]);
    expect(releaseNotesProblems(changelog(stable(bullets(26)), candidate(bullets(3))), "1.5.5-rc.7")).toEqual([
      "[1.5.5] 26 bullets, over 25",
    ]);
    expect(releaseNotesProblems(changelog(candidate(bullets(11))), "1.5.5-rc.7")).toEqual(["[1.5.5-rc.7] 11 bullets, over 10"]);
  });

  it("allows a line above the first heading, but no wrapped or nested bullet", () => {
    const lead = `## [1.5.5-rc.7]\n\nWindows: install this one by hand.\n\n### Fixed\n\n- One.\n`;
    expect(releaseNotesProblems(changelog(lead), "1.5.5-rc.7")).toEqual([]);
    expect(releaseNotesProblems(changelog(stable("- One\n  and more")), "1.5.5")).toHaveLength(1);
    expect(releaseNotesProblems(changelog(stable("- One\n  - Two")), "1.5.5")).toHaveLength(1);
  });

  it("refuses another heading, a repeated one, an empty section and a filled [Unreleased]", () => {
    expect(releaseNotesProblems(changelog(stable("- One.\n\n### Internal\n\n- Two.")), "1.5.5")).toHaveLength(1);
    expect(releaseNotesProblems(changelog(stable("- One.\n\n### Fixed\n\n- Two.")), "1.5.5")).toEqual([
      '[1.5.5] "### Fixed" appears twice',
    ]);
    expect(releaseNotesProblems(changelog("## [1.5.5]\n"), "1.5.5")).toEqual(["[1.5.5] no bullets"]);
    expect(releaseNotesProblems(changelog("## [Unreleased]\n\n- New.\n", stable("- One.")), "1.5.5")).toHaveLength(1);
    expect(releaseNotesProblems(changelog("## [Unreleased]\n", stable("- One.")), "1.5.5")).toEqual([]);
  });
});

describe("sectionLines", () => {
  it("stops at a rule, as the release workflow does", () => {
    expect(sectionLines("## [1.0.0]\n- One.\n---\n- Two.\n", "1.0.0")).toEqual(["- One."]);
    expect(sectionLines("## [1.0.0]\n", "1.0.1")).toBeNull();
  });
});
