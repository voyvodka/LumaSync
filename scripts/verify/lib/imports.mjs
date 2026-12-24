import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Where a specifier points before any extension is tried; `null` for a package. */
export function specifierPath(root, from, spec) {
  if (spec.startsWith("@/")) return join(root, "src", spec.slice(2));
  if (spec.startsWith(".")) return resolve(dirname(from), spec);
  if (spec.startsWith("/")) return join(root, spec);
  return null;
}

/** The source file a specifier loads, or `null` for a package or anything but a module. */
export function resolveModule(root, from, spec) {
  const base = specifierPath(root, from, spec);
  if (base === null) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}
