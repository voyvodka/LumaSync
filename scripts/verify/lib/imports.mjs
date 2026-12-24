import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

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

const SPECIFIERS = [
  /\bfrom\s*(["'])([^"'\n]+)\1/g,
  /@?\bimport\s*(?:<[^>(]*>)?\(?\s*(["'`])([^"'`\n]+)\1/g,
  /\bsrc\s*=\s*(["'])([^"'\n]+)\1/g,
];

/** The specifiers in `text` that land in `root`'s `dir`: static, re-exported and lazy imports, and a
 *  stylesheet's or a page's own references. */
export function specifiersUnder(root, dir, file, text) {
  const under = join(root, dir);
  return SPECIFIERS.flatMap((form) => [...text.matchAll(form)].map((match) => match[2])).filter((spec) => {
    const path = specifierPath(root, file, spec);
    return path !== null && (path === under || path.startsWith(under + sep));
  });
}
