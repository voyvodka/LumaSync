// CSS fails by dropping a declaration or matching nothing, never by erroring,
// so each rule here pins a bug that shipped silently. Source-level: happy-dom
// applies no stylesheet.

/// <reference types="node" />
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

import { describe, expect, it } from "vitest";

import { readStylesheet } from "@/test/stylesheetSource";

const SRC = resolve(process.cwd(), "src");

function walk(dir: string, exts: string[], out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== "__tests__") walk(full, exts, out);
    } else if (exts.some((ext) => full.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const stylesCss = stripComments(readStylesheet());
const cssFiles = walk(SRC, [".css"]).map((file) => ({
  file,
  css: stripComments(readFileSync(file, "utf8")),
}));

function ruleBody(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) return "";
  return css.slice(start, css.indexOf("}", start));
}

describe("stylesheet sanity", () => {
  it("declares the app dark-only, so native controls render dark", () => {
    expect(ruleBody(stylesCss, ":root")).toMatch(/color-scheme:\s*dark\s*;/);
    // A `prefers-color-scheme` branch follows the OS, not the app, and gave a
    // light-mode OS a light body behind the dark chrome.
    expect(stylesCss).not.toContain("prefers-color-scheme");
  });

  it("paints the body with the app background, not a light gradient", () => {
    const body = ruleBody(stylesCss, "\nbody");
    expect(body).toContain("var(--lm-bg)");
    expect(body).not.toMatch(/linear-gradient|radial-gradient/);
  });

  it("keeps fields and copied text selectable under a chrome that is not", () => {
    const base = stripComments(readFileSync(join(SRC, "styles", "base.css"), "utf8"));
    expect(base).toMatch(/\nbody \{\s*-webkit-user-select: none;\s*user-select: none;\s*\}/);
    const optIn = /:where\(((?:[^()]|\([^()]*\))*)\) \{\s*-webkit-user-select: text;\s*user-select: text;/.exec(base);
    expect(optIn).not.toBeNull();
    for (const selector of ["input", "textarea", "[contenteditable]", "code", "pre", "[data-selectable]"]) {
      expect(optIn![1]).toContain(selector);
    }
    // The opt-in has no specificity, so a field's own `none` would win over it.
    const fieldsOff = cssFiles
      .filter(({ css }) => /\b(input|textarea)\b[^{}]*\{[^}]*user-select:\s*none/.test(css))
      .map(({ file }) => relative(SRC, file).split(sep).join("/"));
    expect(fieldsOff).toEqual([]);
  });

  it("keeps the twin overlay root transparent", () => {
    // The twin is a see-through window over the desktop; any paint here is a
    // full-screen opaque frame.
    const twinCss = readFileSync(join(SRC, "features", "preview", "ui", "LedTwinOverlay.module.css"), "utf8");
    const twin = ruleBody(twinCss, ".root");
    expect(twin).toMatch(/background:\s*transparent\s*;/);
  });

  it("never uses a box-shadow ring token as an outline value", () => {
    // `outline: var(--lm-focus-ring)` is invalid at computed-value time, so the
    // declaration drops and the control has no focus ring at all.
    for (const { file, css } of cssFiles) {
      expect(css, file).not.toMatch(/outline\s*:\s*var\(\s*--lm-focus-ring/);
    }
  });

  it("imports every feature sheet into a cascade layer", () => {
    // An unlayered rule outranks every utility, which is how `.hidden` once
    // needed a per-class override. `@theme` has to stay top-level, so the
    // theme file is the one exception and may hold nothing else.
    const entry = readFileSync(join(SRC, "styles.css"), "utf8");
    const imports = [...entry.matchAll(/^@import\s+"\.\/styles\/([^"]+)"([^;]*);$/gm)];
    const imported = imports.map((m) => m[1]);
    const onDisk = readdirSync(join(SRC, "styles")).filter((f) => f.endsWith(".css"));
    expect(imported.slice().sort()).toEqual(onDisk.slice().sort());
    for (const [, file, rest] of imports) {
      if (file === "theme.css") {
        const theme = stripComments(readFileSync(join(SRC, "styles", file), "utf8"));
        expect(theme.replace(/@theme[^{]*\{[^}]*\}/g, "").trim(), file).toBe("");
      } else {
        expect(rest, `${file} is imported without a layer`).toMatch(/\blayer\((base|components)\)/);
      }
    }
  });

  it("orders the primitives layer between base and components, ahead of Tailwind's own list", () => {
    // Declared after Tailwind's import, the layer would append after utilities and
    // outrank every rule it is meant to sit under.
    const entry = readFileSync(join(SRC, "styles.css"), "utf8");
    const order = /^@layer ([^;{]+);/m.exec(entry);
    expect(order?.[1].split(",").map((name) => name.trim())).toEqual([
      "theme",
      "base",
      "primitives",
      "components",
      "utilities",
    ]);
    expect(order!.index).toBeLessThan(entry.indexOf('@import "tailwindcss"'));
  });

  it("puts every component stylesheet (CSS Module) wholly inside one layer", () => {
    // A module is loaded by its component, not through styles.css, so nothing
    // else places it in a layer. Unlayered, its rules would outrank utilities.
    // Only a shared control may sit in `primitives`, under the features that adjust it.
    const modules = cssFiles.filter(({ file }) => file.endsWith(".module.css"));
    for (const { file, css } of modules) {
      const body = css.trim();
      const layer = file.includes(`${join("src", "shared", "ui")}`) ? /^@layer (components|primitives) \{/ : /^@layer components \{/;
      expect(body, `${file} does not open with its layer`).toMatch(layer);
      // The layer block is the whole file: its closing brace is the last character.
      let depth = 0;
      let closedAt = -1;
      for (let i = body.indexOf("{"); i < body.length; i += 1) {
        if (body[i] === "{") depth += 1;
        else if (body[i] === "}" && --depth === 0) {
          closedAt = i;
          break;
        }
      }
      expect(closedAt, `${file} has rules outside its @layer block`).toBe(body.length - 1);
    }
  });

  it("keeps plain stylesheets in src/styles; a component's own styles are a CSS Module beside it", () => {
    // Global sheets are the ordered list in styles.css; anything else is scoped to
    // its component. The two exceptions load outside that list on purpose.
    const loose = cssFiles
      .map(({ file }) => relative(SRC, file).split(sep).join("/"))
      .filter((file) => !file.startsWith("styles/") && !file.endsWith(".module.css"));
    expect(loose.sort()).toEqual(["fonts.css", "styles.css"]);
  });

  it("lets src/styles hold what is global, and the room sheets still there only shrink", () => {
    const onDisk = readdirSync(join(SRC, "styles")).filter((f) => f.endsWith(".css")).sort();
    expect(onDisk).toEqual(["base.css", "hue-channel-map.css", "room-map.css", "theme.css", "tokens.css"]);
    // Lower a limit with the rules that move out; a new rule goes into its component's module.
    const LINES: Record<string, number> = { "hue-channel-map.css": 91, "room-map.css": 178 };
    for (const [file, limit] of Object.entries(LINES)) {
      const lines = readFileSync(join(SRC, "styles", file), "utf8").trimEnd().split("\n").length;
      expect(lines, `${file} may not grow`).toBeLessThanOrEqual(limit);
    }
  });

  it("has every class another file reads through an exported sheet", () => {
    // `rowStyles.x` never names the stylesheet, so a search of its importers calls the class
    // unused, and a missing one is only `undefined`: the element is drawn without it.
    const sources = walk(SRC, [".ts", ".tsx"]).map((file) => ({ file, code: readFileSync(file, "utf8") }));
    const missing: string[] = [];
    let read = 0;
    for (const { file, code } of sources) {
      for (const [, exported, local] of code.matchAll(/^export const (\w+) = (\w+);$/gm)) {
        const sheet = new RegExp(`^import ${local} from "(\\./[^"]+\\.module\\.css)";$`, "m").exec(code)?.[1];
        if (!sheet) continue;
        const css = stripComments(readFileSync(join(dirname(file), sheet), "utf8"));
        const classes = new Set([...css.matchAll(/\.([A-Za-z_][\w-]*)/g)].map(([, name]) => name));
        for (const user of sources) {
          for (const [, name] of user.code.matchAll(new RegExp(`\\b${exported}\\.(\\w+)`, "g"))) {
            read += 1;
            if (!classes.has(name)) missing.push(`${relative(SRC, user.file).split(sep).join("/")}: ${exported}.${name}`);
          }
        }
      }
    }
    expect(missing).toEqual([]);
    expect(read).toBeGreaterThan(0);
  });

  // Settings → Reduce motion sets `data-reduced-motion` on the root (with the OS request folded
  // in); a media query cannot be switched on by the app, so a guard written that way ignores it.
  it("guards reduced motion on the root attribute, never the media query", () => {
    const onMedia = cssFiles
      .filter(({ css }) => /prefers-reduced-motion/.test(css))
      .map(({ file }) => relative(SRC, file).split(sep).join("/"));
    expect(onMedia).toEqual([]);
    expect(stylesCss).toMatch(/@custom-variant motion-reduce \(&:where\(:root\[data-reduced-motion\] \*\)\);/);
  });

  it("guards every transition and animation against reduced motion", () => {
    /** Cut at `at` outside any brackets. */
    const cut = (text: string, at: RegExp): string[] => {
      const parts = [""];
      let depth = 0;
      for (const char of text) {
        if ("([".includes(char)) depth += 1;
        if (")]".includes(char)) depth -= 1;
        if (depth === 0 && at.test(char)) parts.push("");
        else parts[parts.length - 1] += char;
      }
      return parts.map((part) => part.trim()).filter(Boolean);
    };
    const names = (selector: string) => selector.match(/\.[\w-]+|::?-?webkit[\w-]+|\[[\w-]+/g) ?? [];
    // On the same element as the class the guard names.
    const sameElement: Record<string, string[]> = {
      "Popover.module.css": [".above", ".below"],
      "Reveal.module.css": [".open"],
      "RoomLights.module.css": ["[data-shown"],
    };

    const unguarded: string[] = [];
    for (const { file, css } of cssFiles) {
      const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));
      const guards = rules.filter(({ selector }) => selector.includes("[data-reduced-motion]"));
      for (const property of ["transition", "animation"]) {
        const off = new RegExp(`${property}(-duration)?: *(none|0s)|display: *none`);
        const still = new Set(guards.filter(({ body }) => off.test(body)).flatMap(({ selector }) => names(selector)));
        for (const { selector, body } of rules) {
          const moves = new RegExp(`(^|[;\\s])${property}(-name)?: *(?!none|0s)`).test(body);
          if (!moves || selector.includes("[data-reduced-motion]")) continue;
          for (const one of cut(selector, /,/)) {
            const last = names(cut(one, /[\s>+~]/).slice(-1)[0] ?? "");
            const subject = last.length > 0 ? last : names(one);
            const known = Object.entries(sameElement).some(([name, same]) => file.endsWith(name) && subject.some((n) => same.includes(n)));
            if (!known && !subject.some((n) => still.has(n))) {
              unguarded.push(`${relative(SRC, file).split(sep).join("/")}: ${one} (${property})`);
            }
          }
        }
      }
    }
    expect(unguarded).toEqual([]);
  });

  it("names a selected state `is-on` or reads it from ARIA, never `is-sel`/`is-selected`", () => {
    const retired = /\bis-(sel|selected)\b/;
    const offenders = [
      ...cssFiles.filter(({ css }) => retired.test(css)).map(({ file }) => file),
      ...walk(SRC, [".tsx"]).filter((file) => retired.test(readFileSync(file, "utf8"))),
    ];
    expect(offenders).toEqual([]);
  });

  // Placed from the middle, a box is offered only the half to its right: "No lights connected yet"
  // broke in two in the compact window, with room for all of it.
  it("lets the words over a dimmed stage be as wide as they are", () => {
    const { css } = cssFiles.find(({ file }) => file.endsWith("ModeStage.module.css"))!;
    expect(ruleBody(css, ".dormant")).toMatch(/width: max-content;\s*max-width: 100%;/);
    expect(ruleBody(css, ".dormantText")).toContain("text-align: center");
  });

  it("has no selector that repeats a compound back to back", () => {
    const offenders: string[] = [];
    for (const { file, css } of cssFiles) {
      for (const match of css.matchAll(/([^{}@;]+)\{/g)) {
        for (const selector of match[1].split(",")) {
          const compounds = selector.trim().split(/\s+/).filter(Boolean);
          if (compounds.some((c, i) => i > 0 && c === compounds[i - 1] && /^[.#]/.test(c))) {
            offenders.push(`${file}: ${selector.trim()}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("uses no Tailwind `dark:` variant, which follows the OS rather than the app", () => {
    const offenders = walk(SRC, [".tsx", ".ts"]).filter((file) =>
      /["'`\s]dark:[a-z]/.test(readFileSync(file, "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
