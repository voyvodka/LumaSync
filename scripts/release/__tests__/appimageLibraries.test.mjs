// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bundledFiles, describeLibraries, packagesByFile } from "../appimage-libraries.mjs";

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lumasync-notices-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the libraries inside the AppImage", () => {
  const listing = [
    "libz1:amd64: /lib/x86_64-linux-gnu/libz.so.1",
    "libwebkit2gtk-4.1-0:amd64: /usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitWebProcess",
    "diversion by dash from: /bin/libz.so.1",
    "libx11-6:amd64, libx11-6:i386: /usr/lib/x86_64-linux-gnu/libX11.so.6",
  ].join("\n");
  const dpkg = (over = {}) => ({
    owners: () => ({ status: 1, stdout: listing }),
    versions: (packages) => ({
      status: 0,
      stdout: packages
        .map((name) => name.split(":")[0])
        .map((name) => ({ libz1: "libz1\tzlib\t1:1.2.11-2", "libx11-6": "libx11-6\tlibx11\t2:1.7.5-1" })[name] ?? `${name}\twebkit2gtk\t2.50.1-0`)
        .join("\n"),
    }),
    read: (path) => (path.includes("common-licenses") ? `text of ${path.split("/").pop()}` : `Copyright of ${path}. See /usr/share/common-licenses/LGPL-2.1.`),
    ...over,
  });
  const files = ["libz.so.1", "libX11.so.6", "WebKitWebProcess"];

  it("reads which package owns a file", () => {
    const owners = packagesByFile(listing);
    expect([...owners.get("libz.so.1")]).toEqual(["libz1:amd64"]);
    expect([...owners.get("libX11.so.6")]).toEqual(["libx11-6:amd64", "libx11-6:i386"]);
  });

  it("names each source package with its version, address, notice and licence", () => {
    const { problems, text } = describeLibraries({ files, version: "2.0.0", dpkg: dpkg() });
    expect(problems).toEqual([]);
    expect(text).toContain("zlib 1:1.2.11-2\n    https://launchpad.net/ubuntu/+source/zlib/1:1.2.11-2\n    libz.so.1\n");
    expect(text).toContain("webkit2gtk 2.50.1-0\n");
    expect(text).toContain("Copyright of /usr/share/doc/libx11-6/copyright");
    expect(text).toContain("text of LGPL-2.1");
  });

  it("stops on a library of unknown origin, a missing notice or licence, and an empty AppDir", () => {
    const describe = (over, list = files) => describeLibraries({ files: list, version: "2.0.0", dpkg: dpkg(over) });
    expect(describe({}, [...files, "libodd.so"]).problems).toEqual([expect.stringMatching(/^libodd\.so .* no installed Ubuntu package/)]);
    const without = (part) => ({
      read: (path) => {
        if (path.includes(part)) throw new Error("ENOENT");
        return dpkg().read(path);
      },
    });
    expect(describe(without("libz1")).problems).toEqual(["libz1 has no copyright file on this system"]);
    expect(describe(without("common-licenses")).problems).toEqual([expect.stringMatching(/^the licence LGPL-2\.1 /)]);
    expect(describe({}, []).text).toBeNull();
  });

  it("takes every ELF file but our own program and the starter", () => {
    const elf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2]);
    mkdirSync(join(root, "usr", "bin"), { recursive: true });
    mkdirSync(join(root, "usr", "lib"));
    for (const path of ["AppRun.wrapped", "usr/bin/lumasync", "usr/lib/libz.so.1"]) writeFileSync(join(root, path), elf);
    writeFileSync(join(root, "AppRun"), "#!/bin/sh\n");
    writeFileSync(join(root, "usr/lib/index.theme"), "x");
    expect(bundledFiles(root)).toEqual(["libz.so.1"]);
  });
});
