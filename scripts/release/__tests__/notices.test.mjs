// @vitest-environment node
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { bundlesFor } from "../lib/bundles.mjs";
import { isCovered, licencesIn, parseExpression } from "../lib/licences.mjs";
import { describePackage, protocolLicence, protocolNotices, renderNotices } from "../lib/notices.mjs";
import { outsideLibraries, packageDir, standardLibraryPackages, treePackages } from "../lib/noticeSources.mjs";
import { noticesFor, quotedProblems, readEntries, systemOf, unusedEntries } from "../third-party-notices.mjs";

const real = readEntries();
const APACHE = real.standard["Apache-2.0"];
const mit = (holder) =>
  `Copyright (c) ${holder}\n\nPermission is hereby granted, free of charge, to any person.\n\nThe above copyright notice and this permission notice shall be included.`;

const entries = (over = {}) => ({ standard: { "Apache-2.0": APACHE }, packages: [], extras: [], skip: [], quoted: [], ...over });
const pkg = (over = {}) => ({
  name: "some-crate",
  version: "1.2.3",
  licence: "MIT",
  source: "https://crates.io/crates/some-crate/1.2.3",
  files: [{ path: "LICENSE", text: mit("2020 A") }],
  ...over,
});

describe("licence expressions", () => {
  const covered = (expression, ...held) => isCovered(parseExpression(expression), (id) => held.includes(id));

  it("needs one arm of an OR and every arm of an AND", () => {
    expect(covered("MIT OR Apache-2.0", "MIT")).toBe(true);
    expect(covered("MIT/Apache-2.0", "Apache-2.0")).toBe(true);
    expect(covered("(MIT OR Apache-2.0) AND Unicode-3.0", "MIT")).toBe(false);
    expect(covered("(MIT OR Apache-2.0) AND Unicode-3.0", "MIT", "Unicode-3.0")).toBe(true);
    // AND binds before OR.
    expect(covered("ISC AND MIT OR Zlib", "Zlib")).toBe(true);
    expect(covered("Apache-2.0 WITH LLVM-exception", "Apache-2.0")).toBe(false);
  });

  it("refuses what it cannot read", () => {
    for (const bad of ["", "MIT OR", "(MIT", "MIT Apache-2.0", "AND MIT"]) expect(() => parseExpression(bad), bad).toThrow(/cannot read/);
  });

  it("knows a licence by its text, not by its name", () => {
    expect(licencesIn(mit("2020 A"))).toContain("MIT");
    expect(licencesIn(APACHE)).toEqual(["Apache-2.0"]);
    expect(licencesIn("Licensed under the Apache License, Version 2.0 <http://www.apache.org/licenses/LICENSE-2.0>")).toEqual([]);
    expect(licencesIn("MIT OR Apache-2.0")).toEqual([]);
  });
});

describe("the notices of a package", () => {
  it("are the texts it brings", () => {
    const { component, problems } = describePackage(pkg(), entries());
    expect(problems).toEqual([]);
    expect(component.texts).toEqual([mit("2020 A")]);
  });

  it("stop the build when it brings none", () => {
    for (const files of [[], [{ path: "LICENSE", text: " \n" }]]) {
      const { component, problems } = describePackage(pkg({ files }), entries());
      expect(component).toBeNull();
      expect(problems[0]).toMatch(/^some-crate 1\.2\.3: carries no licence file/);
    }
  });

  it("stop the build when it declares no licence, or one its files do not hold", () => {
    expect(describePackage(pkg({ licence: null }), entries()).problems[0]).toMatch(/declares no licence/);
    expect(describePackage(pkg({ licence: "MIT AND Zlib" }), entries()).problems[0]).toMatch(/do not cover "MIT AND Zlib"/);
    expect(describePackage(pkg({ licence: "Made-Up-1.0" }), entries()).problems[0]).toMatch(/do not cover/);
  });

  it("come from our own copy when the package has none, as long as its licence is the same", () => {
    const known = entries({ packages: [{ names: ["some-crate"], licence: "MIT", text: mit("2019 B") }] });
    const used = new Set();
    expect(describePackage(pkg({ files: [] }), known, used).component.texts).toEqual([mit("2019 B")]);
    expect([...used]).toEqual(["some-crate"]);
    expect(describePackage(pkg({ files: [], licence: "MPL-2.0" }), known).problems[0]).toMatch(/is now "MPL-2\.0"/);
  });

  it("add the full text of a licence that the package only names", () => {
    const files = [{ path: "LICENSE", text: "Copyright 2011 C\nLicensed under the Apache License, Version 2.0" }];
    expect(describePackage(pkg({ licence: "Apache-2.0", files }), entries()).component.texts).toHaveLength(2);
    expect(describePackage(pkg({ licence: "MPL-2.0", files }), entries()).component).toBeNull();
  });

  it("leave out what is not compiled in, and say when that was all there was", () => {
    const skip = [{ name: "some-crate", path: "vendor/" }];
    const vendored = { path: "vendor/x/COPYING", text: "GPL" };
    const { component } = describePackage(pkg({ files: [...pkg().files, vendored] }), entries({ skip }));
    expect(component.texts).toEqual([mit("2020 A")]);
    expect(describePackage(pkg({ files: [vendored] }), entries({ skip })).component).toBeNull();
  });
});

describe("where the packages come from", () => {
  it("reads a cargo tree once per package", () => {
    const listing = "lumasync v2.0.0 (C:\\x\\src-tauri)\r\nserde v1.0.1\r\nserde v1.0.1 (*)\r\n\r\nopenssl-src v400.1.0+4.1.0\r\n";
    expect([...treePackages(listing)]).toEqual(["lumasync 2.0.0", "serde 1.0.1", "openssl-src 400.1.0+4.1.0"]);
  });

  it("finds the package of a module in both layouts, and none for our own files", () => {
    const nested = "C:/app/node_modules/.bun/@a+b@1.0.0/node_modules/@a/b/dist/x.js?used";
    expect(packageDir(nested, "C:/app")).toBe("C:/app/node_modules/.bun/@a+b@1.0.0/node_modules/@a/b");
    expect(packageDir("/app/node_modules/react/index.js", "/app")).toBe("/app/node_modules/react");
    expect(packageDir("node_modules/three/f.woff2", "/app")).toBe(join("/app", "node_modules/three"));
    expect(packageDir("/app/src/main.tsx", "/app")).toBeNull();
  });

  it("reads the toolchain's own notice, and stops when it looks different", () => {
    const html = `<h2 id="in-tree-files">In-tree files</h2><p>The following</p>
      <p><b>Copyright:</b> The Rust Project Developers</p><h2 id="out">Out</h2>
      <h3>📦 cfg-if-1.0.4</h3><p><b>License:</b> MIT OR Apache-2.0</p>
      <details><summary><code>LICENSE-MIT</code></summary><pre>a &#60;b&#62; &amp; c</pre></details>`;
    const { inTree, packages } = standardLibraryPackages(html);
    expect(inTree).toBe("Copyright: The Rust Project Developers");
    expect(packages).toEqual([
      expect.objectContaining({ name: "cfg-if", version: "1.0.4", licence: "MIT OR Apache-2.0", files: [{ path: "LICENSE-MIT", text: "a <b> & c" }] }),
    ]);
    expect(() => standardLibraryPackages("<html></html>")).toThrow(/does not read as it used to/);
  });

  it("takes the outside crates of the standard library from its files", () => {
    const files = ["libstd-1f18.rlib", "libobject-aa0.rlib", "libobject-aa0.rmeta", "librustc_std_workspace_core-1.rlib", "libcfg_if-c.rlib"];
    expect([...outsideLibraries(files)]).toEqual(["object", "cfg_if"]);
  });

  it("keeps the notice inside a Wayland protocol, and adds the licence it only names", () => {
    const [notice] = protocolNotices("<protocol><copyright><![CDATA[\n  SPDX-License-Identifier: MIT OR Apache-2.0\n]]></copyright></protocol>");
    expect(notice).toBe("  SPDX-License-Identifier: MIT OR Apache-2.0");
    expect(protocolLicence(notice, entries()).text).toContain("Apache License");
    expect(protocolLicence("SPDX-License-Identifier: GPL-2.0-only", entries()).problem).toMatch(/has no text here/);
    expect(protocolLicence("Copyright 2020 A", entries()).problem).toMatch(/names no licence/);
    expect(protocolLicence("Copyright 2020 A. Permission to use, copy", entries())).toEqual({ text: null, problem: null });
  });
});

describe("the file for one system", () => {
  const rust = { release: "1.0.0", inTree: "Copyright: Rust", packages: [pkg({ name: "cfg-if" }), pkg({ name: "clap", files: [] })] };
  const make = (over = {}) =>
    noticesFor({ system: "windows", crates: [pkg()], npm: [], rust, libraries: new Set(["cfg_if"]), entries: entries(), used: new Set(), ...over });

  it("covers the standard library crates that are linked and no others", () => {
    const { sections, problems } = make();
    expect(problems).toEqual([]);
    expect(sections.at(-1).components.map(({ name }) => name)).toEqual(["The Rust Standard Library", "cfg-if"]);
  });

  it("stops when the toolchain's notice misses a linked crate, unless we carry its text", () => {
    const libraries = new Set(["cfg_if", "object"]);
    expect(make({ libraries }).problems).toEqual([expect.stringMatching(/^object is linked/)]);
    const extras = [{ name: "object", library: "object", licence: "MIT", from: "u", text: mit("2015 G") }];
    const { sections, problems } = make({ libraries, entries: entries({ extras }) });
    expect(problems).toEqual([]);
    expect(sections.at(-1).components.at(-1)).toMatchObject({ name: "object", texts: [mit("2015 G")] });
  });

  it("adds what no package manager knows, where it belongs", () => {
    const extras = [
      { name: "loader", with: "some-crate", licence: "BSD", from: "u", text: "loader text" },
      { name: "absent", with: "other-crate", licence: "BSD", from: "u", text: "x" },
      { name: "installer", system: "linux", licence: "BSD", from: "u", text: "x" },
    ];
    const names = make({ entries: entries({ extras }) }).sections.flatMap(({ components }) => components.map(({ name }) => name));
    expect(names).toContain("loader");
    expect(names).not.toContain("absent");
    expect(names).not.toContain("installer");
  });

  it("prints a text once and points every package at it", () => {
    const { sections } = make({ crates: [pkg(), pkg({ name: "twin", files: [{ path: "LICENSE", text: mit("2020 A").replaceAll("\n", "\r\n  ") }] })] });
    const text = renderNotices({ version: "2.0.0", system: "Windows", sections });
    expect(text.split("Copyright (c) 2020 A")).toHaveLength(2);
    expect(text).toMatch(/some-crate 1\.2\.3\n.*\n.*\n {4}Text: {4}\[1\]/);
    expect(text).toMatch(/twin 1\.2\.3\n.*\n.*\n {4}Text: {4}\[1\]/);
  });

  it("points a Linux user at the list of the AppImage's libraries", () => {
    const { sections } = make();
    const { file } = bundlesFor("2.0.0").find((bundle) => bundle.file.endsWith("-libraries.txt"));
    expect(renderNotices({ version: "2.0.0", system: "Linux", sections })).toContain(file);
    expect(renderNotices({ version: "2.0.0", system: "Windows", sections })).not.toContain("AppImage");
  });
});

describe("the project's own list", () => {
  it("finds an entry nothing needs any more", () => {
    const skip = { name: "gone", path: "vendor/" };
    const listed = entries({ packages: [{ names: ["a", "b"], licence: "MIT", text: "x" }], skip: [skip] });
    expect(unusedEntries(listed, new Set(["a"]))).toEqual([expect.stringContaining("for b "), expect.stringContaining("for gone ")]);
    expect(unusedEntries(listed, new Set(["a", "b", skip]))).toEqual([]);
  });

  it("wants a notice quoted in our source to be listed, and leaves our own alone", () => {
    const files = [
      { path: "src/own.rs", text: "// SPDX-License-Identifier: GPL-3.0-or-later\nfn main() {}" },
      { path: "src/boards.rs", text: "// Copyright (c) 2014 Someone\n// Permission is hereby granted, free of charge" },
      { path: "src/tagged.ts", text: "// SPDX-License-Identifier: MIT" },
    ];
    expect(quotedProblems(files, [])).toHaveLength(2);
    expect(quotedProblems(files, [{ path: "src/boards.rs" }, { path: "src/tagged.ts" }])).toEqual([]);
    expect(quotedProblems(files.slice(0, 1), [{ path: "src/boards.rs" }])[0]).toMatch(/carries no notice/);
  });

  it("covers what each of its texts is listed for", () => {
    for (const { names, licence, text } of real.packages) {
      expect(isCovered(parseExpression(licence), (id) => licencesIn(text).includes(id)), names[0]).toBe(true);
    }
    for (const [id, text] of Object.entries(real.standard)) expect(licencesIn(text), id).toContain(id);
  });

  it("knows the systems a release is built for", () => {
    expect(["x86_64-pc-windows-msvc", "universal-apple-darwin", "x86_64-unknown-linux-gnu"].map(systemOf)).toEqual(["windows", "macos", "linux"]);
    expect(() => systemOf("wasm32-unknown-unknown")).toThrow();
  });
});
