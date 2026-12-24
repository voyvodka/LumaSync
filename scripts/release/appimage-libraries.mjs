#!/usr/bin/env node
// Lists the Ubuntu libraries inside the AppImage: package, exact version, where the source of that
// version is, and the copyright file of each. The list goes out beside the AppImage. It has to run
// where the AppImage was built, because only that system knows which package a library came from.
//
//   node scripts/release/appimage-libraries.mjs --appdir <LumaSync.AppDir> --version 2.0.0 --out <file>
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { elfFiles } from "../verify/glibc-floor.mjs";
import { failWith, requiredArg } from "./lib/args.mjs";

/** Programs in the AppImage that are no Ubuntu library: ours, and the starter named in the list. */
const NOT_UBUNTU = new Set(["usr/bin/lumasync", "AppRun", "AppRun.wrapped"]);

export const bundledFiles = (appdir) =>
  elfFiles(appdir)
    .filter((path) => !NOT_UBUNTU.has(relative(appdir, path).replaceAll("\\", "/")))
    .map((path) => basename(path));

/** `dpkg -S` lines as file name → packages. A diverted file is reported in a line of its own. */
export function packagesByFile(listing) {
  const owners = new Map();
  for (const line of listing.split("\n")) {
    const match = /^(?!diversion by )(\S+(?:, \S+)*): (\/.+)$/.exec(line);
    if (!match) continue;
    const name = basename(match[2]);
    owners.set(name, new Set([...(owners.get(name) ?? []), ...match[1].split(", ")]));
  }
  return owners;
}

const system = {
  owners: (names) => spawnSync("dpkg", ["-S", ...names.map((name) => `*/${name}`)], { encoding: "utf8", maxBuffer: 1 << 26 }),
  versions: (packages) =>
    spawnSync("dpkg-query", ["-W", "-f", "${Package}\\t${source:Package}\\t${source:Version}\\n", ...packages], { encoding: "utf8" }),
  read: (path) => readFileSync(path, "utf8"),
};

/** The list's text, or why it cannot be made. The system is a parameter for the tests. */
export function describeLibraries({ files, version, dpkg = system }) {
  if (files.length === 0) return { problems: ["the AppDir contains no library at all"], text: null };
  const refuse = (problems) => ({ problems, text: null });

  // Exits 1 when one name is unknown and still prints the others, so the names are compared instead.
  const found = dpkg.owners([...new Set(files)]);
  if (found.error) return refuse([`dpkg: ${found.error.message}`]);
  const owners = packagesByFile(found.stdout);
  const strangers = [...new Set(files)].filter((name) => !owners.has(name));
  if (strangers.length > 0) return refuse(strangers.map((name) => `${name} in the AppImage belongs to no installed Ubuntu package`));

  const packages = [...new Set(files.flatMap((name) => [...owners.get(name)]))].sort();
  const answer = dpkg.versions(packages);
  if (answer.status !== 0) return refuse([`dpkg-query: ${answer.error?.message ?? answer.stderr.trim()}`]);

  const problems = [];
  const sources = new Map();
  const notices = new Map();
  for (const line of answer.stdout.split("\n").filter(Boolean)) {
    const [name, source, sourceVersion] = line.split("\t");
    const id = `${source} ${sourceVersion}`;
    const own = files.filter((file) => [...owners.get(file)].some((owner) => owner.split(":")[0] === name));
    const entry = sources.get(id) ?? { url: `https://launchpad.net/ubuntu/+source/${source}/${sourceVersion}`, files: new Set() };
    for (const file of own) entry.files.add(file);
    sources.set(id, entry);
    try {
      const text = dpkg.read(`/usr/share/doc/${name}/copyright`).trim();
      notices.set(text, (notices.get(text) ?? new Set()).add(id));
    } catch {
      problems.push(`${name} has no copyright file on this system`);
    }
  }

  // Ubuntu's copyright files point at the long licences instead of repeating them.
  const named = new Set([...notices.keys()].flatMap((text) => [...text.matchAll(/\/usr\/share\/common-licenses\/([\w+-]+(?:\.\d+)*)/g)].map(([, id]) => id)));
  const licences = [];
  for (const id of [...named].sort()) {
    try {
      licences.push([id, dpkg.read(`/usr/share/common-licenses/${id}`).trim()]);
    } catch {
      problems.push(`the licence ${id} is named by a copyright file and is not on this system`);
    }
  }
  if (problems.length > 0) return refuse(problems);

  const rule = "=".repeat(100);
  const part = (title, text) => `${rule}\n${title}\n${rule}\n\n${text}\n`;
  const list = [...sources].sort(([a], [b]) => (a < b ? -1 : 1));
  const text = [
    `Libraries inside LumaSync_${version}_amd64.AppImage

The AppImage of LumaSync ${version} carries these libraries as Ubuntu built them. The packing tool only removes
debug symbols and sets the path they are looked up in. They are the work of others and stay under their own
licences, the GNU GPL and LGPL among them.
The address under each is the page of exactly that version, with its source code to download.

The small program that unpacks and starts the AppImage is the AppImage runtime (MIT licence, with libfuse
under the LGPL 2.1, squashfuse, zstd, zlib and musl): https://github.com/AppImage/type2-runtime

The Rust and JavaScript libraries of LumaSync itself are in THIRD-PARTY-NOTICES.txt inside the AppImage.
`,
    ...list.map(([id, { url, files: own }]) => `${id}\n    ${url}\n    ${[...own].sort().join(", ")}\n`),
    ...[...notices].map(([notice, ids]) => part([...ids].join(", "), notice)),
    ...licences.map(([id, licence]) => part(`Licence ${id}`, licence)),
  ].join("\n");
  return { problems: [], text, sources: sources.size };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const files = bundledFiles(requiredArg("appdir"));
  const { problems, text, sources } = describeLibraries({ files, version: requiredArg("version") });
  if (problems.length > 0) failWith(problems);
  writeFileSync(requiredArg("out"), text);
  console.log(`${files.length} files of ${sources} Ubuntu source packages, ${Math.round(Buffer.byteLength(text) / 1000)} kB.`);
}
