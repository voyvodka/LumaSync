/**
 * The walk behind `verify:window-grants`: from a window's entry modules, along the imports, keeping
 * only the exports something live imports, to every app command that code can invoke.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { resolveModule } from "./imports.mjs";
import { stripComments } from "./source.mjs";

const MODULE = "<module>";
/** The name of an import that takes a module whole: `import * as x`. */
const WHOLE = "*";

const IMPORT = /^import\s+(type\s+)?([^"';]+?)\s+from\s+["']([^"']+)["'];?|^import\s+["']([^"']+)["'];?/gm;
const REEXPORT = /^export\s+(type\s+)?(\*(?:\s+as\s+\w+)?|\{[^}]*\})\s+from\s+["']([^"']+)["'];?/gm;

/** `a, b as c, type D` → `[["a", "a"], ["b", "c"]]`, as [name there, name here]. */
function namedBindings(list) {
  return list
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith("type "))
    .map((part) => {
      const [there, here] = part.split(/\s+as\s+/).map((name) => name.trim());
      return [there, here ?? there];
    });
}

/**
 * @param root the repository, whose `src/` the `@/` alias names
 * @param commandsIn the commands a piece of source names, as an iterable
 */
export function createCommandWalk({ root, commandsIn }) {
  const modules = new Map();

  /**
   * A module as the walk sees it: its imports (local name → [file, name there]), its re-exports
   * (exported name → the same) and `export *` targets, its exported top-level declarations as
   * separate segments, and the rest as module-level text that runs whenever the module is loaded.
   */
  function parse(file) {
    const known = modules.get(file);
    if (known) return known;
    const text = stripComments(readFileSync(file, "utf-8"));
    const imports = new Map();
    const sideEffects = [];
    for (const [, typeOnly, clause, spec, bare] of text.matchAll(IMPORT)) {
      const target = typeOnly ? null : resolveModule(root, file, spec ?? bare);
      if (!target) continue;
      if (bare) {
        sideEffects.push(target);
        continue;
      }
      const named = clause.match(/\{([^}]*)\}/);
      for (const [there, here] of namedBindings(named?.[1] ?? "")) imports.set(here, [target, there]);
      const whole = clause.match(/\*\s+as\s+(\w+)/);
      if (whole) imports.set(whole[1], [target, WHOLE]);
      const defaultName = clause.match(/^(\w+)\s*(?:,|$)/)?.[1];
      if (defaultName) imports.set(defaultName, [target, "default"]);
    }

    const reexports = new Map();
    const stars = [];
    for (const [, typeOnly, clause, spec] of text.matchAll(REEXPORT)) {
      const target = typeOnly ? null : resolveModule(root, file, spec);
      if (!target) continue;
      const whole = clause.match(/^\*\s+as\s+(\w+)/);
      if (whole) reexports.set(whole[1], [target, WHOLE]);
      else if (clause === "*") stars.push(target);
      else for (const [there, here] of namedBindings(clause.slice(1, -1))) reexports.set(here, [target, there]);
    }

    // An import line names every binding it brings in; left in, it would make
    // each of them look used by the module's top level.
    const body = text.replace(IMPORT, "").replace(REEXPORT, "");
    const unread = body.match(/^(?:import\b(?!\s*[(.])|export\b[^;\n]*\bfrom\s*["']).*/m);
    if (unread) throw new Error(`${file.slice(root.length)}: this walk cannot read "${unread[0]}"; teach it the form`);

    const segments = new Map();
    const moduleLines = [];
    const declRe = /^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+(\w+)/;
    const topLevelRe = /^(export|import|function|async|const|let|var|class|type|interface|enum|declare)\b/;
    let current = null;
    for (const line of body.split("\n")) {
      const decl = line.match(declRe);
      if (decl) {
        current = decl[1];
        segments.set(current, line + "\n");
        continue;
      }
      if (current && topLevelRe.test(line)) current = null;
      if (current) segments.set(current, segments.get(current) + line + "\n");
      else moduleLines.push(line);
    }
    const parsed = { imports, sideEffects, reexports, stars, segments, moduleText: moduleLines.join("\n") };
    modules.set(file, parsed);
    return parsed;
  }

  /** Command → where it was found, for everything `entries` can invoke. */
  return function requiredCommands(entries) {
    const live = new Set();
    const queue = [];
    const mark = (file, name) => {
      const key = `${file}\u0000${name}`;
      if (live.has(key)) return;
      live.add(key);
      queue.push([file, name]);
    };

    const taken = new Set();
    /** An export someone imports; false when `file` has no such export this walk can name. */
    const markExport = (file, name) => {
      mark(file, MODULE);
      const mod = parse(file);
      if (mod.segments.has(name)) {
        mark(file, name);
        return true;
      }
      const key = `${file}\u0000${name}`;
      if (taken.has(key)) return true;
      taken.add(key);
      if (name === WHOLE || name === "default") {
        for (const segment of mod.segments.keys()) mark(file, segment);
      }
      if (name === WHOLE) {
        for (const [target, there] of mod.reexports.values()) markExport(target, there);
        for (const target of mod.stars) markExport(target, WHOLE);
        return true;
      }
      const passed = mod.reexports.get(name);
      if (passed) return markExport(...passed);
      let found = name === "default";
      for (const target of mod.stars) found = markExport(target, name) || found;
      return found;
    };

    for (const entry of entries) markExport(join(root, entry), WHOLE);

    const required = new Map();
    while (queue.length > 0) {
      const [file, name] = queue.shift();
      const mod = parse(file);
      const text = name === MODULE ? mod.moduleText : mod.segments.get(name);
      if (name === MODULE) for (const target of mod.sideEffects) mark(target, MODULE);
      for (const command of commandsIn(text)) {
        if (!required.has(command)) required.set(command, `${file.slice(root.length)} (${name})`);
      }
      // A lazily loaded section is still code this window runs. Which export the
      // `.then` picks is not tracked, so the whole module counts as live.
      for (const [, spec] of text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) {
        const target = resolveModule(root, file, spec);
        if (target) markExport(target, WHOLE);
      }
      // An export used by another part of its own module (a registry naming a panel) is live too.
      for (const segment of mod.segments.keys()) {
        if (segment !== name && new RegExp(`\\b${segment}\\b`).test(text)) mark(file, segment);
      }
      for (const [local, [target, there]] of mod.imports) {
        if (new RegExp(`\\b${local}\\b`).test(text)) markExport(target, there);
      }
    }
    return required;
  };
}
