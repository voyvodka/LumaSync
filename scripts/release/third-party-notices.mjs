#!/usr/bin/env node
// Writes THIRD-PARTY-NOTICES.txt: the licence and copyright notices of everything a build contains.
// `tauri build` runs it before it compiles, so an installer carries the notices of its own packages.
// Stops when a package has no notice; docs/architecture/build-and-release.md says what to do then.
//
//   node scripts/release/third-party-notices.mjs            # for TAURI_ENV_TARGET_TRIPLE, or this computer
//   node scripts/release/third-party-notices.mjs --check    # all systems, writes nothing
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { walkFiles } from "../verify/lib/source.mjs";
import { failWith } from "./lib/args.mjs";
import { describePackage, protocolLicence, protocolNotices, renderNotices } from "./lib/notices.mjs";
import { bundledPackages, hostTarget, linkedCrates, standardLibrary } from "./lib/noticeSources.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const TEXTS = join(ROOT, "scripts/release/third-party");
export const NOTICES = "src-tauri/gen/third-party/THIRD-PARTY-NOTICES.txt";

const SYSTEMS = {
  windows: { label: "Windows", targets: ["x86_64-pc-windows-msvc"] },
  macos: { label: "macOS", targets: ["aarch64-apple-darwin", "x86_64-apple-darwin"] },
  linux: { label: "Linux", targets: ["x86_64-unknown-linux-gnu"] },
};

export function systemOf(triple) {
  if (triple.includes("windows")) return "windows";
  if (triple.includes("apple")) return "macos";
  if (triple.includes("linux")) return "linux";
  throw new Error(`no notices are made for ${triple}`);
}

export function readEntries(dir = TEXTS) {
  const text = (file) => readFileSync(join(dir, file), "utf8");
  const entries = JSON.parse(text("entries.json"));
  for (const id of Object.keys(entries.standard)) entries.standard[id] = text(entries.standard[id]);
  for (const entry of [...entries.packages, ...entries.extras, ...entries.quoted]) entry.text = text(entry.file);
  return entries;
}

const SOURCE_NOTICE = /copyright\s*(?:\(c\)|©|\d{4})|permission is hereby granted|SPDX-License-Identifier: (?!GPL-3\.0-or-later$)/im;

/** Someone else's notice in our own source has to be in `quoted`, or it stays out of the installers. */
export function quotedProblems(files, quoted) {
  const listed = new Set(quoted.map(({ path }) => path));
  const found = files.filter(({ text }) => SOURCE_NOTICE.test(text)).map(({ path }) => path);
  return [
    ...found
      .filter((path) => !listed.has(path))
      .map((path) => `${path} carries a licence notice that is not under "quoted" in scripts/release/third-party/entries.json`),
    ...[...listed].filter((path) => !found.includes(path)).map((path) => `${path} is under "quoted" in entries.json but carries no notice`),
  ];
}

function ownSource() {
  const dirs = [
    ["src", []],
    ["src-tauri", ["target", "gen", "icons"]],
    ["public", []],
  ];
  return dirs
    .filter(([dir]) => existsSync(join(ROOT, dir)))
    .flatMap(([dir, skip]) => walkFiles(join(ROOT, dir), (name) => /\.(rs|tsx?|css|html|js|svg)$/.test(name), skip))
    .map((path) => ({ path: relative(ROOT, path).replaceAll("\\", "/"), text: readFileSync(path, "utf8") }));
}

/** The sections of one system's file, and every reason not to ship it. */
export function noticesFor({ system, crates, npm, rust, libraries, entries, used }) {
  const problems = [];
  const describe = (packages) =>
    packages.flatMap((pkg) => {
      const result = describePackage(pkg, entries, used);
      problems.push(...result.problems);
      if (!result.component) return [];
      for (const notice of new Set((pkg.protocols ?? []).flatMap(protocolNotices))) {
        const { text, problem } = protocolLicence(notice, entries);
        if (problem) problems.push(`${pkg.name} ${pkg.version}: a protocol file ${problem}`);
        result.component.texts.push(notice, ...(text ? [text] : []));
      }
      return [result.component];
    });

  const extras = entries.extras.filter((extra) => {
    if (extra.library) return libraries.has(extra.library);
    return extra.with ? crates.some(({ name }) => name === extra.with) : extra.system === system;
  });
  for (const extra of extras) used.add(extra);
  const listed = (chosen) =>
    chosen.map(({ name, licence, from, text }) => ({ name, version: "", licence, source: from, texts: [text.trim()] }));
  const others = listed([...extras.filter(({ library }) => !library), ...entries.quoted]);

  // The toolchain's notice also covers what builds and tests the library, and systems we do not
  // ship to; and it misses some crates that are linked. What is linked decides.
  const file = (name) => name.replaceAll("-", "_");
  const covered = rust.packages.filter(({ name }) => libraries.has(file(name)));
  const extra = extras.filter(({ library }) => library && !covered.some(({ name }) => file(name) === library));
  for (const name of libraries) {
    if (covered.some((pkg) => file(pkg.name) === name) || extra.some(({ library }) => library === name)) continue;
    problems.push(`${name} is linked with the Rust standard library, whose notice does not name it`);
  }

  const sections = [
    { title: "Rust libraries in the program", components: describe(crates) },
    { title: "Libraries and fonts in the interface", components: describe(npm) },
    ...(others.length > 0 ? [{ title: "Other parts", components: others }] : []),
    {
      title: `Rust standard library ${rust.release}`,
      components: [
        {
          name: "The Rust Standard Library",
          version: rust.release,
          licence: "Apache-2.0 OR MIT, and the licences named in its text",
          source: "https://github.com/rust-lang/rust",
          texts: [rust.inTree],
        },
        ...describe(covered),
        ...listed(extra),
      ],
    },
  ];
  return { sections, problems };
}

/** Entries no system needed: the package is gone, or brings its own licence now. */
export function unusedEntries(entries, used) {
  return [
    ...entries.packages.flatMap(({ names }) => names).filter((name) => !used.has(name)),
    ...[...entries.skip, ...entries.extras].filter((entry) => !used.has(entry)).map(({ name }) => name),
  ].map((name) => `entries.json has an entry for ${name} that nothing needs any more; remove it`);
}

async function main() {
  const check = process.argv.includes("--check");
  const triple = process.env.TAURI_ENV_TARGET_TRIPLE || hostTarget({ root: ROOT });
  const builds = check
    ? Object.entries(SYSTEMS).map(([system, { targets }]) => ({ system, targets }))
    : [{ system: systemOf(triple), targets: triple === "universal-apple-darwin" ? SYSTEMS.macos.targets : [triple] }];

  const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const entries = readEntries();
  const npm = await bundledPackages({ root: ROOT });
  const rust = standardLibrary({ root: ROOT });
  const used = new Set();
  const problems = new Set(quotedProblems(ownSource(), entries.quoted));

  for (const { system, targets } of builds) {
    const libraries = targets.map(rust.librariesFor);
    if (libraries.includes(null)) {
      if (!check) throw new Error(`the Rust standard library for ${targets.join(" and ")} is not installed`);
      console.log(`${SYSTEMS[system].label}: standard library not installed here, its own build checks it`);
      for (const extra of entries.extras) if (extra.library) used.add(extra);
    }
    const result = noticesFor({
      system,
      crates: linkedCrates({ root: ROOT, targets }),
      npm,
      rust,
      libraries: new Set(libraries.flatMap((names) => [...(names ?? [])])),
      entries,
      used,
    });
    for (const problem of result.problems) problems.add(problem);
    const { label } = SYSTEMS[system];
    const text = renderNotices({ version, system: label, sections: result.sections });
    const count = result.sections.reduce((sum, { components }) => sum + components.length, 0);
    console.log(`${label}: ${count} works, ${Math.round(Buffer.byteLength(text) / 1000)} kB`);
    if (check || problems.size > 0) continue;
    const out = join(ROOT, NOTICES);
    // Cargo rebuilds the app when this file is newer, so an unchanged one is left alone.
    if (existsSync(out) && readFileSync(out, "utf8") === text) continue;
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, text);
  }
  if (check) for (const problem of unusedEntries(entries, used)) problems.add(problem);
  if (problems.size > 0) failWith([...problems]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
