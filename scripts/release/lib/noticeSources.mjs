// Finds what a build contains: the linked crates, the bundled npm packages, the Rust standard library.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

import { walkFiles } from "../../verify/lib/source.mjs";
import { noticeComments } from "./sourceNotices.mjs";

const NOTICE_FILE = /^(licen[cs]e|copying|copyright|notice|unlicense|ofl|patents|attribution|credits|third[-_ ]?party)/i;
const CODE_FILE = /\.(rs|js|mjs|cjs|ts|c|cc|h|py|json|html|css)$/i;
export const isNotice = (name) => NOTICE_FILE.test(name) && !CODE_FILE.test(name);

const read = (path) => readFileSync(path, "utf8");
const noticesUnder = (dir) =>
  walkFiles(dir, isNotice).map((path) => ({ path: relative(dir, path).replaceAll("\\", "/"), text: read(path) }));

/** Source that can end up in the program. What only tests, shows or builds a package is left out. */
const SOURCE_FILE = /\.(rs|c|cc|cpp|h|hpp|inc|s|asm|pl|m|mm|swift)$/i;
const NOT_LINKED = /(^|\/)(tests?|benches|examples?|fuzz|docs?|demos|apps|android|ios|mobile)\/|(^|\/)build\.rs$|_test\.\w+$/i;

const commentsUnder = (dir) =>
  walkFiles(dir, (name) => SOURCE_FILE.test(name))
    .map((path) => ({ path: relative(dir, path).replaceAll("\\", "/"), full: path }))
    .filter(({ path }) => !NOT_LINKED.test(path))
    .flatMap(({ path, full }) => noticeComments(read(full), path).map((text) => ({ path, text })));

function run(command, args, cwd) {
  const { status, stdout, stderr, error } = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
  if (status !== 0) throw new Error(`${command} ${args.join(" ")}: ${error?.message ?? stderr.trim()}`);
  return stdout;
}

/** `name version` of each line of `cargo tree --prefix none --format {p}`, once. */
export function treePackages(listing) {
  const found = new Set();
  for (const line of listing.split(/\r?\n/)) {
    const match = /^(\S+) v(\S+)/.exec(line);
    if (match) found.add(`${match[1]} ${match[2]}`);
  }
  return found;
}

const contents = new Map();
/** Kept per folder: `--check` meets most crates once for each system. */
function contentsOf(dir) {
  if (!contents.has(dir)) {
    contents.set(dir, {
      files: noticesUnder(dir),
      comments: commentsUnder(dir),
      protocols: walkFiles(dir, (name) => name.endsWith(".xml")).map(read),
    });
  }
  return contents.get(dir);
}

/** The crates linked into the program for `targets`, the project's own left out. A build script's
 *  `*-src` crate counts: that is how C code such as OpenSSL is brought in and linked. */
export function linkedCrates({ root, targets }) {
  const cwd = join(root, "src-tauri");
  const tree = (target, edges) =>
    treePackages(run("cargo", ["tree", "--locked", "--target", target, "-e", edges, "--prefix", "none", "--format", "{p}"], cwd));

  const wanted = new Set();
  for (const target of targets) {
    for (const id of tree(target, "normal,no-proc-macro")) wanted.add(id);
    for (const id of tree(target, "normal,build,no-proc-macro")) if (/^\S+-src /.test(id)) wanted.add(id);
  }

  const filters = targets.flatMap((target) => ["--filter-platform", target]);
  const { packages } = JSON.parse(run("cargo", ["metadata", "--locked", "--format-version", "1", ...filters], cwd));
  const known = new Map(packages.map((pkg) => [`${pkg.name} ${pkg.version}`, pkg]));

  return [...wanted].sort().flatMap((id) => {
    const pkg = known.get(id);
    if (!pkg) throw new Error(`cargo tree names ${id}, cargo metadata does not`);
    if (pkg.source === null) return [];
    const dir = dirname(pkg.manifest_path);
    return [
      {
        name: pkg.name,
        version: pkg.version,
        licence: pkg.license,
        source: `https://crates.io/crates/${pkg.name}/${pkg.version}`,
        ...contentsOf(dir),
      },
    ];
  });
}

/** Vite's and Rolldown's own helpers have no file; their ids start with a NUL and the tool's name. */
const VIRTUAL = /^\0(vite|rolldown)\//;

/** The folder of the package a bundled module or asset belongs to, or null for the project's own. */
export function packageDir(id, root) {
  const path = id.replace(/[?#].*$/, "").replaceAll("\\", "/");
  const match = /^(.*\/)?node_modules\/(@[^/]+\/)?[^/]+/.exec(path);
  if (!match) return null;
  return /^([a-z]:)?\//i.test(path) ? match[0] : join(root, match[0]);
}

function npmPackage([dir, modules]) {
  const { name, version, license } = JSON.parse(read(join(dir, "package.json")));
  const files = readdirSync(dir)
    .filter(isNotice)
    .map((path) => ({ path, text: read(join(dir, path)) }));
  // Vite's file goes on with the licences of what is inside Vite itself, none of which it puts in a build.
  if (name === "vite") for (const file of files) file.text = file.text.split(/^# Licenses of bundled dependencies/m)[0];
  return {
    name,
    version,
    licence: license,
    source: `https://www.npmjs.com/package/${name}/v/${version}`,
    files,
    comments: modules.flatMap((path) => noticeComments(read(path), path).map((text) => ({ path: relative(dir, path).replaceAll("\\", "/"), text }))),
  };
}

/** The packages in the frontend, read from a build of it: what was bundled, not what is installed. */
export async function bundledPackages({ root }) {
  const { build } = await import("vite");
  const results = await build({ root, configFile: join(root, "vite.config.ts"), logLevel: "error", build: { write: false } });
  const dirs = new Map();
  const add = (dir, module) => dirs.set(dir, [...(dirs.get(dir) ?? []), ...(module ? [module] : [])]);
  const top = (name) => realpathSync(join(root, "node_modules", name));

  for (const file of [results].flat().flatMap(({ output }) => output)) {
    const ids = file.type === "chunk" ? file.moduleIds : (file.originalFileNames ?? []);
    for (const id of ids) {
      if (id.startsWith("\0")) {
        const tool = VIRTUAL.exec(id)?.[1];
        if (!tool) throw new Error(`the build contains ${JSON.stringify(id)}, which belongs to no known package`);
        add(tool === "vite" ? top("vite") : realpathSync(join(top("vite"), "..", tool)));
        continue;
      }
      const dir = packageDir(id, root);
      if (dir) add(realpathSync(dir), file.type === "chunk" ? realpathSync(id.replace(/[?#].*$/, "")) : undefined);
    }
  }
  // A stylesheet that is imported by name is merged in before the build could name it.
  for (const path of walkFiles(join(root, "src"), (name) => name.endsWith(".css"))) {
    for (const [, name] of read(path).matchAll(/@import\s+(?:url\()?["']((?:@[\w.-]+\/)?[\w-][\w.-]*)/g)) add(top(name));
  }
  return [...dirs].map(npmPackage).sort((a, b) => (a.name < b.name ? -1 : 1));
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"' };
// For a text file: what stands between the tags, with its entities read.
const plain = (html) =>
  html
    .split(/<[^>]*>/)
    .join("")
    .replace(/&(?:#(\d+)|(\w+));/g, (all, code, name) => (code ? String.fromCodePoint(Number(code)) : (ENTITIES[name] ?? all)));

/** The packages in the notice each Rust toolchain brings for its standard library. */
export function standardLibraryPackages(html) {
  const [head, ...sections] = html.split(/<h3>/);
  const own = head.split(/<h2 id="in-tree-files">/)[1];
  const packages = sections.map((section) => {
    const [, name, version] = /^\s*\S+\s+(\S+?)-(\d[^\s<]*)<\/h3>/.exec(section) ?? [];
    const licence = /<b>License:<\/b>([^<]*)/.exec(section)?.[1].trim();
    const files = [...section.matchAll(/<code>([^<]+)<\/code><\/summary>\s*<pre>([\s\S]*?)<\/pre>/g)].map(([, path, text]) => ({
      path,
      text: plain(text),
    }));
    return { name, version, licence, source: `https://crates.io/crates/${name}/${version}`, files };
  });
  if (!own || packages.length === 0 || packages.some(({ name }) => !name)) {
    throw new Error("the notice of the Rust standard library does not read as it used to");
  }
  // The first paragraph only introduces the list.
  const lines = plain(own.split(/<h2 /)[0].replace(/^[\s\S]*?<\/p>/, "")).split("\n").map((line) => line.trim());
  return { inTree: lines.filter(Boolean).join("\n"), packages };
}

/** The parts of the standard library that are the Rust project's own and stand in its first section. */
const RUST_OWN = new Set(
  "alloc compiler_builtins core panic_abort panic_unwind proc_macro profiler_builtins std std_detect sysroot test unwind".split(" "),
);

/** Names of the outside crates among a toolchain's `lib*.rlib` files, which every program links. */
export const outsideLibraries = (files) =>
  new Set(
    files
      .map((file) => /^lib(\w+)-[0-9a-f]+\.rlib$/.exec(file)?.[1])
      .filter((name) => name && !RUST_OWN.has(name) && !name.startsWith("rustc_std_workspace_")),
  );

/** The toolchain's notice, and per target the outside crates its standard library is built with;
 *  `null` for a target that is not installed, which only happens to `--check`. */
export function standardLibrary({ root }) {
  const cwd = join(root, "src-tauri");
  const release = /^release: (.+)$/m.exec(run("rustc", ["-vV"], cwd))[1].trim();
  const sysroot = run("rustc", ["--print", "sysroot"], cwd).trim();
  const notice = join(sysroot, "share", "doc", "rust", "COPYRIGHT-library.html");
  if (!existsSync(notice)) throw new Error(`this Rust toolchain brings no ${basename(notice)} (looked for ${notice})`);
  const librariesFor = (target) => {
    const dir = join(sysroot, "lib", "rustlib", target, "lib");
    return existsSync(dir) ? outsideLibraries(readdirSync(dir)) : null;
  };
  return { release, librariesFor, ...standardLibraryPackages(read(notice)) };
}

export function hostTarget({ root }) {
  return /^host: (.+)$/m.exec(run("rustc", ["-vV"], join(root, "src-tauri")))[1].trim();
}
