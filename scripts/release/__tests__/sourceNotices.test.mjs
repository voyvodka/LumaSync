// @vitest-environment node
import { describe, expect, it } from "vitest";

import { describePackage, protocolFile } from "../lib/notices.mjs";
import { isNotice, packageDir } from "../lib/noticeSources.mjs";
import { noticeComments, noticesInSource } from "../lib/sourceNotices.mjs";
import { noticesFor, readEntries, unusedEntries } from "../third-party-notices.mjs";

const real = readEntries();
const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy.
The above copyright notice and this permission notice shall be included.`;
const LICENCE = `Copyright (c) 2016 The Rust Project Developers\n\n${MIT}`;
const BSD = `Redistribution and use in source and binary forms, with or without modification, are permitted.`;
const entries = (over = {}) => ({ standard: real.standard, packages: [], extras: [], skip: [], quoted: [], named: [], ...over });
const crate = (over = {}) => ({
  name: "some-crate",
  version: "1.2.3",
  licence: "MIT",
  source: "u",
  files: [{ path: "LICENSE", text: LICENCE }],
  comments: [],
  ...over,
});
const commented = (text) => text.split("\n").map((line) => `// ${line}`).join("\n");
const fromSource = (source, path = "src/a.rs") => noticeComments(source, path).map((text) => ({ path, text }));
const texts = (source, over = {}) => describePackage(crate({ comments: fromSource(source), ...over }), entries()).component.texts;

describe("a notice that stands only in a source file", () => {
  it("is read from a block and from a run of line comments, without its marks", () => {
    const block = `/* Copyright (c) 2010-2011 Dmitry Vyukov. All rights reserved.\n * ${BSD}\n */\nfn main() {}`;
    expect(noticeComments(block, "src/a.rs")).toEqual([`Copyright (c) 2010-2011 Dmitry Vyukov. All rights reserved.\n${BSD}`]);
    expect(noticeComments(`use x;\n${commented(`Copyright 2015 A\n\n${MIT}`)}\nfn f() {}`, "src/a.rs")).toEqual([`Copyright 2015 A\n\n${MIT}`]);
    expect(noticeComments("# Copyright 2015 A\n.text", "asm/a.S")).toEqual(["Copyright 2015 A"]);
  });

  it("is not code, a string or a word about copyright", () => {
    const code = `pub copyright: Option<String>,\nlet a = "Copyright 2020 A";\n/// Sets the copyright shown to the user.\n#[attribute]\nfn copyright() {}`;
    expect(noticeComments(code, "src/a.rs")).toEqual([]);
  });

  it("goes in whole when it grants something the package's own files do not say", () => {
    const notice = `Copyright (c) 2010-2011 Dmitry Vyukov. All rights reserved.\n${BSD}`;
    expect(texts(commented(notice))).toEqual([LICENCE, notice]);
  });

  it("goes in whole for another holder of the same licence, once", () => {
    const notice = (year) => commented(`Copyright (c) ${year} Siyu Wang\n${MIT}`);
    const comments = [...fromSource(notice(2015)), ...fromSource(notice(2016), "src/b.rs")];
    expect(describePackage(crate({ comments }), entries()).component.texts).toEqual([LICENCE, `Copyright (c) 2015 Siyu Wang\n${MIT}`]);
  });

  it("stays out when the package's own files say the same", () => {
    expect(texts(commented(`Copyright 2014-2019 The Rust Project Developers.\n${MIT}`))).toEqual([LICENCE]);
    expect(texts("// Copyright 2014 The Rust Project Developers. See the COPYRIGHT file")).toEqual([LICENCE]);
  });

  it("adds only the line of a holder who points at a licence that is there", () => {
    const source = "// Portions Copyright (c) 2015, John Nagle\n// see LICENSE\nfn a() {}\n// Copyright 2018 the Deno authors. MIT license.";
    const [, lines] = texts(source);
    expect(lines).toMatch(/^Copyright lines in the source of some-crate:\n\n/);
    expect(lines).toContain("Portions Copyright (c) 2015, John Nagle\nCopyright 2018 the Deno authors. MIT license.");
  });

  it("brings the text of a licence it names and the package lacks", () => {
    const [, lines, apache] = texts("// Copyright 2017 Twitter, Inc.\n// Licensed under the Apache License, Version 2.0");
    expect(lines).toContain("Twitter");
    expect(apache).toContain("TERMS AND CONDITIONS FOR USE, REPRODUCTION");
  });

  it("stops the build when it names a licence that is nowhere", () => {
    const problems = (source) => describePackage(crate({ comments: fromSource(source) }), entries()).problems;
    expect(problems("// Copyright 2020 A\n// This is free software under the GNU General Public License")).toEqual([
      expect.stringMatching(/^some-crate 1\.2\.3: src\/a\.rs names GPL/),
    ]);
    expect(problems("// SPDX-License-Identifier: GPL-2.0-only")).toHaveLength(1);
    expect(problems("// SPDX-License-Identifier: GPL-2.0+ or MIT")).toEqual([]);
  });

  it("may name a licence the package forgot to bring, whose text is ours to add", () => {
    const source = "// Copyright 2013 G\n// Distributed under MIT license. See file LICENSE";
    const bsd = { licence: "BSD-2-Clause", files: [{ path: "LICENSE", text: `Copyright 2016 D\n${BSD}` }], comments: fromSource(source) };
    expect(describePackage(crate(bsd), entries()).problems).toEqual([expect.stringMatching(/names MIT/)]);
    const entry = { name: "some-crate", licence: "MIT", text: LICENCE };
    const used = new Set();
    const { component, problems } = describePackage(crate(bsd), entries({ named: [entry] }), used);
    expect(problems).toEqual([]);
    expect(component.texts.at(-1)).toBe(LICENCE);
    expect(used.has(entry)).toBe(true);
  });

  it("reads the wordings that turned up: a wrapped name, a grant in other words, a remark on permissions", () => {
    expect(texts("/// distributed under the Apache V2\n/// license. Copyright 2017, Twitter Inc.").at(-1)).toContain("Apache License");
    const w3c = "Copyright © 2017 W3C® (MIT, ERCIM)\nPermission to copy, modify, and distribute this work is hereby granted";
    expect(texts(commented(w3c))).toEqual([LICENCE, w3c]);
    expect(texts("// Copyright © 2017 W3C® (MIT, ERCIM, Keio, Beihang).", { licence: "Apache-2.0", files: [{ path: "L", text: real.standard["Apache-2.0"] }] })).toHaveLength(2);
    expect(noticeComments("/// In case of success, ie permission is granted, the portal answers", "src/a.rs")).toEqual([]);
    expect(noticeComments("#! /usr/bin/env perl\n# Copyright 2015 A", "asm/a.pl")).toEqual(["Copyright 2015 A"]);
    expect(texts("// Copyright 2014 Someone Else. See the COPYRIGHT")[1]).toMatch(/Someone Else\.$/);
    const camellia = "# Copyright 2006 N\n# under the OpenSSL license or the GNU General Public License";
    const openssl = crate({ licence: "Apache-2.0", files: [{ path: "LICENSE", text: real.standard["Apache-2.0"] }], comments: fromSource(camellia, "a.pl") });
    expect(describePackage(openssl, entries()).problems).toEqual([]);
  });

  it("is judged by the same skip list as the licence files", () => {
    const skip = [{ name: "some-crate", path: "vendor/" }];
    const comments = fromSource("// Copyright 2020 A\n// GNU General Public License", "vendor/a.c");
    const used = new Set();
    expect(describePackage(crate({ comments }), entries({ skip }), used).problems).toEqual([]);
    expect(used.size).toBe(1);
  });

  it("finds nothing in a package without one", () => {
    expect(noticesInSource({ name: "x", comments: [], held: [LICENCE], entries: entries() })).toEqual({ texts: [], problems: [] });
  });
});

describe("a protocol file", () => {
  const xcb = (comment) => `<?xml version="1.0"?>\n<!--\n${comment}\n-->\n<xcb header="x"><!-- Core types --></xcb>`;

  it("has its notice in a comment, as the X11 ones do", () => {
    const notice = `Copyright (C) 2004 Josh Triplett.\n${MIT}`;
    expect(protocolFile("xcb", xcb(notice), entries())).toEqual({ texts: [notice], problem: null });
  });

  it("is a problem without a notice, or with one that leads nowhere", () => {
    expect(protocolFile("xcb", xcb("just a remark"), entries()).problem).toMatch(/no notice/);
    expect(protocolFile("w", "<protocol name='a'></protocol>", entries()).problem).toMatch(/no notice/);
    expect(protocolFile("xcb", xcb("Copyright (C) 2004 M. See the file COPYING in this directory"), entries()).problem).toMatch(/names no licence/);
  });

  it("may point at a file the package leaves out, whose text is ours to add", () => {
    const entry = { name: "xcb", says: "See the file COPYING in this directory", text: MIT };
    const used = new Set();
    const result = protocolFile("xcb", xcb("Copyright (C) 2004 M. See the file COPYING\nin this directory"), entries({ named: [entry] }), used);
    expect(result.problem).toBeNull();
    expect(result.texts).toHaveLength(2);
    expect(unusedEntries(entries({ named: [entry] }), used)).toEqual([]);
    expect(unusedEntries(entries({ named: [entry] }), new Set())).toHaveLength(1);
  });

  it("is not any other XML, unless that carries a notice", () => {
    expect(protocolFile("a", "<manifest><!-- permissions --></manifest>", entries())).toEqual({ texts: [], problem: null });
    expect(protocolFile("a", `<vector/><!-- Copyright 2020 A. ${MIT} -->`, entries()).texts).toHaveLength(1);
  });

  it("reaches the file of the system, and stops it", () => {
    const rust = { release: "1", inTree: "Copyright: Rust", packages: [] };
    const make = (protocols) =>
      noticesFor({ system: "linux", crates: [crate({ protocols })], npm: [], rust, libraries: new Set(), entries: entries(), used: new Set() });
    expect(make([xcb(`Copyright 2004 B\n${MIT}`)]).sections[0].components[0].texts).toHaveLength(2);
    expect(make([xcb("nothing")]).problems).toEqual([expect.stringMatching(/^some-crate 1\.2\.3: a protocol file has no notice/)]);
  });
});

describe("what counts as a notice file", () => {
  it("includes the names packages give to other people's licences", () => {
    for (const name of ["THIRD_PARTY", "THIRD-PARTY-NOTICES.txt", "LICENSE-THIRD-PARTY", "ATTRIBUTION.md", "PATENTS", "COPYING"]) expect(isNotice(name), name).toBe(true);
    for (const name of ["license.rs", "copying.rs", "README.md", "third_party.c"]) expect(isNotice(name), name).toBe(false);
  });
});

describe("code copied into an npm package", () => {
  it("is listed with the package that carries it", () => {
    const extras = [{ name: "tslib", with: "@tauri-apps/api", licence: "0BSD", from: "u", text: "t" }];
    const make = (npm) =>
      noticesFor({
        system: "windows",
        crates: [],
        npm,
        rust: { release: "1", inTree: "x", packages: [] },
        libraries: new Set(),
        entries: entries({ extras }),
        used: new Set(),
      }).sections.flatMap(({ components }) => components.map(({ name }) => name));
    expect(make([crate({ name: "@tauri-apps/api" })])).toContain("tslib");
    expect(make([crate({ name: "react" })])).not.toContain("tslib");
    expect(packageDir("/a/node_modules/@tauri-apps/api/external/tslib/tslib.es6.js", "/a")).toBe("/a/node_modules/@tauri-apps/api");
  });
});
