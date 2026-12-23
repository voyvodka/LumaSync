/**
 * What a section of CHANGELOG.md may hold to be published. The same text is the GitHub release, the
 * website's changelog page and the in-app update prompt.
 */
export const BULLET_WORDS = 25;
export const NOTE_LIMITS = {
  stable: { bullets: 25, words: 450 },
  candidate: { bullets: 10, words: 200 },
};
const HEADINGS = new Set(["Added", "Changed", "Deprecated", "Removed", "Fixed", "Security"]);

const countWords = (text) => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;

/** The section's lines, cut where `release.yml`'s awk cuts them; `null` without the heading. */
export function sectionLines(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## [") || line === "---");
  return end === -1 ? rest : rest.slice(0, end);
}

/** Bullets and words of a section, and every rule it breaks. */
export function measureNotes(lines, limits) {
  const problems = [];
  const seen = new Set();
  let bullets = 0;
  let words = 0;
  for (const line of lines.map((l) => l.trimEnd()).filter(Boolean)) {
    const heading = /^###\s+(.*)$/.exec(line)?.[1];
    if (heading !== undefined) {
      if (!HEADINGS.has(heading)) problems.push(`"### ${heading}" is not a Keep a Changelog heading`);
      if (seen.has(heading)) problems.push(`"### ${heading}" appears twice`);
      seen.add(heading);
      continue;
    }
    const start = line.slice(0, 50);
    const length = countWords(line);
    words += length;
    if (line.startsWith("- ")) {
      bullets += 1;
      if (length > BULLET_WORDS) problems.push(`${length} words, over ${BULLET_WORDS}: "${start}…"`);
    } else if (seen.size > 0) {
      // The update prompt shows every line as an item of its own, so a wrapped bullet falls apart.
      problems.push(`a bullet is one line, not wrapped or nested: "${start}…"`);
    }
  }
  if (bullets === 0) problems.push("no bullets");
  if (bullets > limits.bullets) problems.push(`${bullets} bullets, over ${limits.bullets}`);
  if (words > limits.words) problems.push(`${words} words, over ${limits.words}`);
  return { bullets, words, problems };
}

/**
 * Everything wrong with the notes `version` would publish. A candidate needs a section of its own;
 * the stable section being written beside it is held to its limits too.
 */
export function releaseNotesProblems(changelog, version) {
  const core = version.split(/[-+]/)[0];
  const problems = [];
  const measure = (name, limits, required) => {
    const lines = sectionLines(changelog, name);
    if (lines === null) {
      if (required) problems.push(`[${name}] has no section`);
      return;
    }
    problems.push(...measureNotes(lines, limits).problems.map((problem) => `[${name}] ${problem}`));
  };
  if (version !== core) measure(version, NOTE_LIMITS.candidate, true);
  measure(core, NOTE_LIMITS.stable, version === core);
  if (sectionLines(changelog, "Unreleased")?.some((line) => line.trim())) {
    problems.push("[Unreleased] is not empty, and no release publishes it");
  }
  return problems;
}
