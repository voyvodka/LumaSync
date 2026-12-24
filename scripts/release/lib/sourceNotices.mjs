// Finds the notices that stand only in the comments of a package's source files: someone else's code
// taken over with its licence, or a further copyright holder. Nothing here has to be listed by hand.
import { licencesIn } from "./licences.mjs";

const HOLDER = /copyright\s*(?:\(c\)|©|\d{4})|SPDX-FileCopyrightText:/i;
const GRANT =
  /permission is hereby granted|permission is granted to anyone|permission to (?:use, )?copy,|redistribution and use in source and binary forms|this software is provided 'as-is', without any/i;
const TAG = /SPDX-License-Identifier:/i;

const oneLine = (text) => text.replace(/\s+/g, " ").trim();
export const holdsNotice = (text) => HOLDER.test(text) || TAG.test(text) || GRANT.test(oneLine(text));
export const grants = (text) => GRANT.test(oneLine(text));

const HASH_COMMENTS = /\.(pl|s|asm|inc)$/i;

/** The comments of one source file that hold a notice, without their marks. Code and strings are not
 *  read, so a field called `copyright` or a text the program prints is none. */
export function noticeComments(source, path) {
  if (!/copyright|SPDX-|permission|redistribution|provided 'as-is'/i.test(source)) return [];
  const mark = HASH_COMMENTS.test(path) ? /^[ \t]*(?:\/\/|#(?!!)|;|@)+/ : /^[ \t]*\/\/[/!]?/;
  const comments = [];
  let run = [];
  const close = () => {
    if (run.length > 0) comments.push(run.join("\n"));
    run = [];
  };
  let block = null;
  for (const line of source.split(/\r?\n/)) {
    if (block === null && mark.test(line)) {
      run.push(line.replace(mark, "").replace(/^ /, ""));
      continue;
    }
    close();
    const start = block === null ? /^[ \t]*\/\*+!?/.exec(line) : null;
    if (block === null && !start) continue;
    block ??= [];
    const text = start ? line.slice(start[0].length) : line;
    const end = text.indexOf("*/");
    block.push((end === -1 ? text : text.slice(0, end)).replace(/^[ \t]*\*+(?= |$)/, "").replace(/^ /, ""));
    if (end !== -1) {
      comments.push(block.join("\n"));
      block = null;
    }
  }
  close();
  return comments
    .map((text) => text.replace(/[ \t*]+$/gm, "").replace(/^\n+|\n+$/g, ""))
    .filter(holdsNotice);
}

/** Letters only, so that years, punctuation and line breaks make no difference. */
const letters = (text) => text.toLowerCase().replace(/[^\p{L}]+/gu, " ").trim();
const holderOf = (line) =>
  letters(line.replace(/^.*?(?:copyright|SPDX-FileCopyrightText:)/i, "").replace(/\(c\)|all rights reserved.*|see the .*|licen[sc]ed under.*|dual[- ]licen.*/gi, " "))
    .replace(/^(?:by|the) /, "");

const NAMES = [
  ["Apache-2.0", /apache(?: software| v?2(?:\.0)?)? licen[sc]e|apache[- ]2\.0|openssl licen[sc]e/i],
  // Not the university, which stands in every notice of the W3C.
  ["MIT", /\bmit\b(?!, ERCIM)/i],
  ["BSD-3-Clause", /\bbsd\b/i],
  ["ISC", /\bisc\b/i],
  ["MPL-2.0", /mozilla public licen[sc]e|\bmpl\b/i],
  ["GPL", /general public licen[sc]e|\b[al]?gpl\b/i],
  ["Creative Commons", /creative commons|\bcc-by/i],
];

/**
 * What the comments add to a package. A grant goes in whole; a holder who only points at a licence is
 * one line in a list; a licence that is only named is added from `entries`, or is a problem.
 *
 * @param comments `[{ path, text }]` from `noticeComments`
 * @param held the texts the package's part of the file has already
 */
export function noticesInSource({ name, comments, held, entries, used = new Set() }) {
  const known = ` ${letters(held.join("\n"))} `;
  const licences = new Set(held.flatMap(licencesIn));
  const isKnown = (words) => words === "" || known.includes(` ${words} `);
  const whole = new Map();
  const lines = new Map();
  const added = new Set();
  const problems = new Set();

  for (const { path, text } of comments) {
    const holders = text.split("\n").filter((line) => HOLDER.test(line));
    const news = holders.filter((line) => !isKnown(holderOf(line)));
    if (grants(text)) {
      const same = news.length === 0 && licencesIn(text).length > 0 && licencesIn(text).every((id) => licences.has(id));
      if (!same && !isKnown(letters(text)) && !whole.has(letters(text))) whole.set(letters(text), text);
      continue;
    }
    for (const line of news) {
      if (!lines.has(holderOf(line))) lines.set(holderOf(line), line.replace(/ *See the (?:COPYRIGHT|LICEN[SC]E).*$/, "").trim());
    }

    const named = NAMES.filter(([, pattern]) => pattern.test(oneLine(text))).map(([id]) => id);
    if (named.length === 0 && !TAG.test(text)) continue;
    const isHeld = (id) => licences.has(id) || (id === "BSD-3-Clause" && licences.has("BSD-2-Clause"));
    if (named.some(isHeld)) continue;
    const entry = entries.named.find((candidate) => candidate.name === name && named.includes(candidate.licence));
    const id = named.find((candidate) => entries.standard[candidate] !== undefined);
    if (entry) {
      used.add(entry);
      added.add(entry.text);
    } else if (id) added.add(entries.standard[id]);
    else problems.add(`${path} names ${named.join(", ") || oneLine(text).slice(0, 80)}, whose text is not in the package. Judge it in entries.json`);
  }

  const texts = [...whole.values()];
  if (lines.size > 0) texts.push(`Copyright lines in the source of ${name}:\n\n${[...lines.values()].join("\n")}`);
  texts.push(...added);
  return { texts, problems: [...problems] };
}
