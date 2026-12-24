// Which licence texts a file holds, and whether they are enough for what a package declares.

/** Phrases that stand in the text of a licence and not in a notice that only names it. Compared
 *  in lower case with every run of white space as one space. */
const PHRASES = {
  MIT: ["permission is hereby granted, free of charge", "the above copyright notice and this permission notice"],
  "MIT-0": ["permission is hereby granted, free of charge"],
  "Apache-2.0": ["terms and conditions for use, reproduction, and distribution", "grant of patent license"],
  "BSD-2-Clause": ["redistribution and use in source and binary forms"],
  "BSD-3-Clause": ["redistribution and use in source and binary forms", "endorse or promote products derived from"],
  ISC: ["permission to use, copy, modify, and/or distribute this software for any purpose"],
  "MPL-2.0": ["mozilla public license", "means covered software of a particular contributor"],
  "OFL-1.1": ["sil open font license version 1.1", "permission & conditions"],
  "Unicode-3.0": ["unicode license v3", "permission is hereby granted, free of charge"],
  Unlicense: ["this is free and unencumbered software released into the public domain"],
  Zlib: ["this software is provided 'as-is'", "altered source versions must be plainly marked"],
  "LGPL-2.1-or-later": ["gnu lesser general public license", "version 2.1, february 1999"],
};

/** Comment marks go too: some licence files are a source comment. */
const flat = (text) => text.replace(/^\s*(?:\/\/|#|\*)/gm, "").toLowerCase().replace(/\s+/g, " ");

/** The ids of the licences whose text is in `text`. */
export function licencesIn(text) {
  const words = flat(text);
  return Object.keys(PHRASES).filter((id) => PHRASES[id].every((phrase) => words.includes(phrase)));
}

/** An SPDX expression as `{ id }` or `{ op, parts }`. The `/` of old crates means OR. */
export function parseExpression(expression) {
  const tokens = expression.replaceAll("/", " OR ").match(/\(|\)|[^\s()]+/g) ?? [];
  let at = 0;
  const fail = () => {
    throw new Error(`cannot read the licence "${expression}"`);
  };
  const atom = () => {
    const token = tokens[at++];
    if (token === "(") {
      const inner = either();
      if (tokens[at++] !== ")") fail();
      return inner;
    }
    if (token === undefined || /^(\)|AND|OR|WITH)$/.test(token)) fail();
    if (tokens[at] !== "WITH") return { id: token };
    at += 2;
    return { id: `${token} WITH ${tokens[at - 1] ?? fail()}` };
  };
  const list = (op, next) => () => {
    const parts = [next()];
    while (tokens[at] === op) {
      at += 1;
      parts.push(next());
    }
    return parts.length === 1 ? parts[0] : { op, parts };
  };
  const both = list("AND", atom);
  const either = list("OR", both);
  const tree = either();
  if (at !== tokens.length) fail();
  return tree;
}

/** True when `has` accepts one arm of every OR and every arm of an AND. */
export function isCovered(tree, has) {
  if (tree.id) return has(tree.id);
  return tree.op === "AND" ? tree.parts.every((part) => isCovered(part, has)) : tree.parts.some((part) => isCovered(part, has));
}

export const idsOf = (tree) => (tree.id ? [tree.id] : tree.parts.flatMap(idsOf));
