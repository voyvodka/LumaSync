/** The row of SECURITY.md's table that names an exact release: `| 1.5.x (current: 1.5.5) | Yes |`. */
export function currentRow(policy) {
  const row = policy.match(/^\|\s*(\S+)\s+\(current: ([0-9][^)]*)\)/m);
  return row ? { range: row[1], version: row[2] } : null;
}

/** Whether `range` (`1.5.x`, `2.x`, or a plain version) holds `version`, its prerelease part aside. */
export function rangeCovers(range, version) {
  const parts = range.split(".");
  const numbers = version.split(/[-+]/)[0].split(".");
  const open = parts.indexOf("x");
  const fixed = open === -1 ? parts : parts.slice(0, open);
  return (open !== -1 || parts.length === numbers.length) && fixed.every((part, i) => part === numbers[i]);
}
