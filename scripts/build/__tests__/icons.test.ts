// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { outOfDate, packIcns, readPng, withDot } from "../icons.mjs";

const icon = (name: string) => readFileSync(`src-tauri/icons/${name}`);

function icoLayers(ico: Buffer) {
  return Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
    const at = 6 + 16 * i;
    const offset = ico.readUInt32LE(at + 12);
    return { named: ico[at] || 256, png: ico.subarray(offset, offset + ico.readUInt32LE(at + 8)) };
  });
}

function icnsBlocks(icns: Buffer) {
  const blocks = new Map<string, Buffer>();
  for (let at = 8; at < icns.length; at += icns.readUInt32BE(at + 4)) {
    blocks.set(icns.toString("latin1", at, at + 4), icns.subarray(at + 8, at + icns.readUInt32BE(at + 4)));
  }
  return blocks;
}

describe("the committed icons", () => {
  it("hold every size Windows asks for, each at its own size", () => {
    const layers = icoLayers(icon("icon.ico"));

    expect(layers.map(({ named }) => named)).toEqual([16, 20, 24, 30, 32, 36, 40, 48, 64, 128, 256]);
    for (const { named, png } of layers) expect(readPng(png)).toMatchObject({ width: named, height: named });
  });

  it("hold every size a Mac asks for", () => {
    const blocks = icnsBlocks(icon("icon.icns"));
    const sizes = [...blocks].filter(([, data]) => data[0] === 0x89).map(([type, data]) => [type, readPng(data).width]);

    expect(Object.fromEntries(sizes)).toEqual({ ic11: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512, ic10: 1024 });
    expect(blocks.get("s8mk")).toHaveLength(16 * 16);
    expect(blocks.get("l8mk")).toHaveLength(32 * 32);
  });

  it("start on a whole pixel at the small sizes, with clear corners", () => {
    const small = icoLayers(icon("icon.ico")).filter(({ named }) => named <= 48);
    for (const { named, png } of small) {
      const { rgba } = readPng(png);
      const alpha = (x: number, y: number) => rgba[(y * named + x) * 4 + 3];
      const middle = named / 2;
      for (let at = 0; at < named; at += 1) {
        expect([0, 255], `${named} px, column ${at}`).toContain(alpha(at, middle));
        expect([0, 255], `${named} px, row ${at}`).toContain(alpha(middle, at));
      }
      expect(alpha(0, 0) + alpha(named - 1, 0) + alpha(0, named - 1) + alpha(named - 1, named - 1)).toBe(0);
    }
  });
});

describe("packIcns", () => {
  it("writes the smallest size as colour runs and a mask", () => {
    const png = icon("16x16.png");
    const { rgba } = readPng(png);
    const blocks = icnsBlocks(packIcns([["is32", png]]));
    const colours = blocks.get("is32") ?? Buffer.alloc(0);

    // Two runs of 128 for each of red, green and blue, each behind its length byte.
    expect(colours).toHaveLength(3 * (256 + 2));
    expect([colours[0], colours[1 + 40], colours[258 + 1 + 40]]).toEqual([127, rgba[40 * 4], rgba[40 * 4 + 1]]);
    expect(blocks.get("s8mk")?.[40]).toBe(rgba[40 * 4 + 3]);
  });
});

describe("withDot", () => {
  it("colours the last circle alone, not the one that cuts the gap", () => {
    const svg = '<svg><mask><circle r="4.75" fill="#000"/></mask><circle r="3.5" fill="#7c828b"/>\n</svg>\n';

    expect(withDot(svg, "#ffffff")).toBe('<svg><mask><circle r="4.75" fill="#000"/></mask><circle r="3.5" fill="#ffffff"/>\n</svg>\n');
  });

  it("refuses a drawing without a dot", () => {
    expect(() => withDot('<svg><mask><circle fill="#000"/></mask><path fill="#7c828b"/></svg>', "#ffffff")).toThrow("dot");
  });
});

describe("outOfDate", () => {
  const data = Buffer.from("picture");
  const record = { from: "drawings", files: { "a.png": createHash("sha256").update(data).digest("hex") } };

  it("is quiet while nothing changed", () => {
    expect(outOfDate(record, "drawings", () => data)).toEqual([]);
  });

  it("names a changed drawing, a changed file and a missing one", () => {
    expect(outOfDate(record, "other drawings", () => data)).toHaveLength(1);
    expect(outOfDate(record, "drawings", () => Buffer.from("edited"))).toEqual(["a.png is not the file the script made"]);
    expect(outOfDate(record, "drawings", () => null)).toEqual(["a.png is missing"]);
  });
});
