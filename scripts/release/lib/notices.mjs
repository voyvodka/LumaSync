// Turns packages into the notices they ask for, and the notices into one text file.
import { idsOf, isCovered, licencesIn, parseExpression } from "./licences.mjs";

const normal = (text) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").replace(/^\n+|\n+$/g, "");

/**
 * What the file says about one package, or why it cannot. A package has to bring its licence with
 * its copyright line; `entries` holds the ones that do not, and texts that carry no copyright line
 * and are often only named (`standard`). `used` collects the entries something needed.
 *
 * @param pkg `{ name, version, licence, source, files: [{ path, text }] }`, paths with `/`
 */
export function describePackage(pkg, entries, used = new Set()) {
  const id = `${pkg.name} ${pkg.version}`;
  const refuse = (problem) => ({ component: null, problems: [`${id}: ${problem}`] });
  if (!pkg.licence) return refuse("declares no licence");
  let tree;
  try {
    tree = parseExpression(pkg.licence);
  } catch (err) {
    return refuse(err.message);
  }

  const skips = entries.skip.filter((skip) => skip.name === pkg.name);
  const files = pkg.files.filter(({ path }) => {
    const skip = skips.find((candidate) => path.startsWith(candidate.path));
    if (skip) used.add(skip);
    return !skip;
  });

  const texts = files.map(({ text }) => normal(text)).filter((text) => text !== "");
  if (texts.length === 0) {
    const entry = entries.packages.find(({ names }) => names.includes(pkg.name));
    if (!entry) return refuse(`carries no licence file. Add its text to scripts/release/third-party/entries.json`);
    if (entry.licence !== pkg.licence) {
      return refuse(`is now "${pkg.licence}"; its entry in entries.json was written for "${entry.licence}"`);
    }
    used.add(`${pkg.name}`);
    texts.push(normal(entry.text));
  }

  const held = new Set(texts.flatMap(licencesIn));
  const has = (licence) => held.has(licence) || held.has(licence.replace(/ WITH .*/, ""));
  for (const licence of idsOf(tree)) {
    if (isCovered(tree, has)) break;
    const text = entries.standard[licence];
    if (text === undefined || held.has(licence)) continue;
    texts.push(normal(text));
    held.add(licence);
  }
  if (!isCovered(tree, has)) return refuse(`the licence texts found in it do not cover "${pkg.licence}"`);

  return {
    component: { name: pkg.name, version: pkg.version, licence: pkg.licence, source: pkg.source, texts },
    problems: [],
  };
}

/** Notices inside Wayland protocol files, which become code when the crate is built. */
export function protocolNotices(xml) {
  return [...xml.matchAll(/<copyright>([\s\S]*?)<\/copyright>/g)].map(([, body]) =>
    normal(body.replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, "")),
  );
}

/** The licence a protocol notice only names, as a text from `standard`; null when it holds its own. */
export function protocolLicence(notice, entries) {
  const named = /SPDX-License-Identifier:\s*(.+)/.exec(notice)?.[1].trim();
  if (named === undefined) return { text: null, problem: /permission/i.test(notice) ? null : "names no licence" };
  const id = idsOf(parseExpression(named)).find((licence) => entries.standard[licence] !== undefined);
  return id ? { text: normal(entries.standard[id]), problem: null } : { text: null, problem: `names "${named}", which has no text here` };
}

const RULE = "=".repeat(100);
const key = (text) => text.replace(/\s+/g, " ").trim();

/** The whole file. The same text is printed once, under a number each package refers to. */
export function renderNotices({ version, system, sections }) {
  const texts = new Map();
  const numberOf = (text, name) => {
    const known = texts.get(key(text)) ?? { number: texts.size + 1, text, names: [] };
    texts.set(key(text), known);
    if (!known.names.includes(name)) known.names.push(name);
    return known.number;
  };

  const lists = sections.map(({ title, components }) => {
    const blocks = components.map(({ name, version: v, licence, source, texts: own }) => {
      const id = v ? `${name} ${v}` : name;
      const numbers = [...new Set(own.map((text) => numberOf(text, id)))].sort((a, b) => a - b);
      return [id, `    Licence: ${licence}`, `    Source:  ${source}`, `    Text:    ${numbers.map((n) => `[${n}]`).join(" ")}`].join("\n");
    });
    return `${RULE}\n${title}\n${RULE}\n\n${blocks.join("\n\n")}\n`;
  });

  const printed = [...texts.values()].map(({ number, text }) => `${RULE}\n[${number}]\n${RULE}\n\n${text}\n`);
  return [
    `LumaSync ${version} for ${system}: third-party notices

LumaSync itself is under the GNU General Public License, version 3 or later: see LICENSE and NOTICE.md
beside this file. It contains the work of others listed here, which stays under its own licence. The first
part names each work, its licence and where its source is; the numbers point to the texts in the second part.

Where a licence reads "A OR B", either one may be chosen. Works under the Mozilla Public License are used
unchanged; the address under "Source" is where their source can be downloaded.

This file is made when the app is built, from the packages that go into it.${
      system === "Linux"
        ? `

The AppImage also carries libraries of Ubuntu. They are listed, with their licences and their source, in
LumaSync_${version}_amd64.AppImage-libraries.txt beside it: https://github.com/voyvodka/LumaSync/releases/tag/v${version}`
        : ""
    }
`,
    ...lists,
    `${RULE}\nTexts\n${RULE}\n`,
    ...printed,
  ].join("\n");
}
