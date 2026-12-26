#!/usr/bin/env node
// Every icon file in src-tauri/icons, from the drawings in src-tauri/icons/masters.
//
//   node scripts/build/icons.mjs           make them all
//   node scripts/build/icons.mjs --check   say which are out of date
//
// `tauri icon` draws one SVG at one size; the .ico and .icns are packed here, because it would fill
// them from a single drawing. docs/architecture/build-and-release.md, "The icons are drawn per size".
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { inflateSync } from "node:zlib";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const ICONS = join(ROOT, "src-tauri/icons");
const MASTERS = join(ICONS, "masters");
const RECORD = join(MASTERS, "made.json");
const TAURI = join(ROOT, "node_modules/@tauri-apps/cli/tauri.js");

const app = (size) => [[16, 20, 24, 30, 32, 36, 40, 48, 64].includes(size) ? `app-${size}` : "app", size];
const mac = (size) => [[16, 32, 64].includes(size) ? `mac-${size}` : "mac", size];

const ICO = [16, 20, 24, 30, 32, 36, 40, 48, 64, 128, 256];
/** Two PNG types can hold one size: the plain icon and the @2x of the size below it. */
const ICNS = { is32: 16, il32: 32, ic11: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512, ic10: 1024 };
/** The dot in a tray picture is seen on one bar in white and on the other in black. The drawings have it in
 *  the grey that both show, and every other pixel stays theirs. */
const DOTS = { white: "#ffffff", black: "#14171c" };
const PNG = {
  ...Object.fromEntries([16, 24, 32, 48, 64, 128].map((size) => [`${size}x${size}`, app(size)])),
  "128x128@2x": app(256),
  icon: app(512),
  ...Object.fromEntries([30, 44, 71, 89, 107, 142, 150, 284, 310].map((size) => [`Square${size}x${size}Logo`, app(size)])),
  StoreLogo: app(50),
  ...Object.fromEntries(
    ["on", "off"].flatMap((sign) =>
      [16, 20, 24, 32].flatMap((size) => [
        [`tray-${sign}-${size}`, [`tray-${sign}-${size}`, size]],
        ...Object.keys(DOTS).map((dot) => [`tray-${sign}-dot-${dot}-${size}`, [`tray-${sign}-dot-${size}`, size, dot]]),
      ]),
    ),
  ),
  "tray-on-dot-32": ["tray-on-dot-32", 32],
  "tray-off-dot-32": ["tray-off-dot-32", 32],
  "tray-icon": ["menubar-on-22", 22],
  "tray-icon@2x": ["menubar-on-44", 44],
  "tray-icon-off": ["menubar-off-22", 22],
  "tray-icon-off@2x": ["menubar-off-44", 44],
  "tray-icon-dot": ["menubar-on-dot-22", 22],
  "tray-icon-dot@2x": ["menubar-on-dot-44", 44],
  "tray-icon-off-dot": ["menubar-off-dot-22", 22],
  "tray-icon-off-dot@2x": ["menubar-off-dot-44", 44],
};

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");

/** The pixels of a PNG as `tauri icon` writes it: 8-bit RGBA, not interlaced. */
export function readPng(png) {
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error("not a PNG");
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (png[24] !== 8 || png[25] !== 6 || png[28] !== 0) throw new Error("not a plain RGBA PNG");
  const data = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  const rows = inflateSync(Buffer.concat(data));
  const stride = width * 4;
  const rgba = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = rows[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const at = y * stride + x;
      const left = x < 4 ? 0 : rgba[at - 4];
      const up = y === 0 ? 0 : rgba[at - stride];
      const corner = x < 4 || y === 0 ? 0 : rgba[at - stride - 4];
      const guess = [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter];
      rgba[at] = rows[y * (stride + 1) + 1 + x] + guess;
    }
  }
  return { width, height, rgba };
}

function paeth(left, up, corner) {
  const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
  if (a <= b && a <= c) return left;
  return b <= c ? up : corner;
}

export function packIco(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach((png, i) => {
    const at = 6 + 16 * i;
    const size = png.readUInt32BE(16);
    head[at] = head[at + 1] = size === 256 ? 0 : size;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...pngs]);
}

/** `entries` is `[type, png]`. macOS does not show a PNG at 16 and 32 in an app's icon, so those two
 *  carry their colours as runs with the transparency beside them. */
export function packIcns(entries) {
  const mask = { is32: "s8mk", il32: "l8mk" };
  const blocks = entries.flatMap(([type, png]) => {
    if (!mask[type]) return [block(type, png)];
    const { rgba } = readPng(png);
    const channel = (c) => Buffer.from(rgba.filter((_, i) => i % 4 === c));
    return [block(type, Buffer.concat([0, 1, 2].map((c) => literalRuns(channel(c))))), block(mask[type], channel(3))];
  });
  return block("icns", Buffer.concat(blocks));
}

function block(type, data) {
  const head = Buffer.alloc(8);
  head.write(type, "latin1");
  head.writeUInt32BE(data.length + 8, 4);
  return Buffer.concat([head, data]);
}

/** The run-length form with nothing repeated: a length byte, then up to 128 bytes as they are. */
function literalRuns(bytes) {
  const parts = [];
  for (let at = 0; at < bytes.length; at += 128) {
    const run = bytes.subarray(at, at + 128);
    parts.push(Buffer.from([run.length - 1]), run);
  }
  return Buffer.concat(parts);
}

/** The drawing with its last circle, the dot, in another colour. */
export function withDot(svg, colour) {
  const last = /(<circle [^>]*fill=")[^"]+("\/>\s*<\/svg>\s*)$/;
  if (!last.test(svg)) throw new Error("the drawing does not end in a dot");
  return svg.replace(last, `$1${colour}$2`);
}

const drawing = ([master, , dot]) => (dot ? `${master}-${dot}` : master);

/** Every PNG the files need, drawn from its master at its own size. */
async function draw(wanted) {
  const drawings = Map.groupBy(wanted, drawing);
  const temp = mkdtempSync(join(tmpdir(), "lumasync-icons-"));
  try {
    const drawn = await Promise.all(
      [...drawings].map(async ([name, uses]) => {
        const [master, , dot] = uses[0];
        const list = [...new Set(uses.map(([, size]) => size))];
        const out = join(temp, name);
        let svg = join(MASTERS, `${master}.svg`);
        if (dot) {
          const coloured = withDot(readFileSync(svg, "utf8"), DOTS[dot]);
          svg = join(temp, `${name}.svg`);
          writeFileSync(svg, coloured);
        }
        await promisify(execFile)(process.execPath, [TAURI, "icon", svg, "--png", list.join(","), "-o", out], { cwd: ROOT });
        return list.map((size) => [`${name}@${size}`, readFileSync(join(out, `${size}x${size}.png`))]);
      }),
    );
    return new Map(drawn.flat());
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

async function make() {
  const wanted = [...ICO.map(app), ...Object.values(ICNS).map(mac), ...Object.values(PNG)];
  const drawn = await draw(wanted);
  const picture = (use) => drawn.get(`${drawing(use)}@${use[1]}`);
  const files = {
    "icon.ico": packIco(ICO.map((size) => picture(app(size)))),
    "icon.icns": packIcns(Object.entries(ICNS).map(([type, size]) => [type, picture(mac(size))])),
    ...Object.fromEntries(Object.entries(PNG).map(([name, use]) => [`${name}.png`, picture(use)])),
  };
  for (const [name, data] of Object.entries(files)) writeFileSync(join(ICONS, name), data);
  const record = { from: sourceDigest(), files: Object.fromEntries(Object.entries(files).map(([name, data]) => [name, digest(data)])) };
  writeFileSync(RECORD, `${JSON.stringify(record, null, 2)}\n`);
  return Object.keys(files).length;
}

const digest = (data) => createHash("sha256").update(data).digest("hex");

/** The drawings and this script, whatever line endings git gave them. */
function sourceDigest() {
  const masters = readdirSync(MASTERS).filter((name) => name.endsWith(".svg")).sort();
  const texts = [fileURLToPath(import.meta.url), ...masters.map((name) => join(MASTERS, name))].map((path) =>
    readFileSync(path, "utf8").replaceAll("\r\n", "\n"),
  );
  return digest(JSON.stringify([masters, texts]));
}

/** Compared by digest, not by drawing again: a newer `tauri icon` may write other bytes for the same picture. */
export function outOfDate(record, from, read) {
  const problems = record.from === from ? [] : ["a drawing or this script changed after the icons were made"];
  for (const [name, made] of Object.entries(record.files)) {
    const data = read(name);
    if (data === null) problems.push(`${name} is missing`);
    else if (digest(data) !== made) problems.push(`${name} is not the file the script made`);
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--check")) {
    const problems = outOfDate(JSON.parse(readFileSync(RECORD, "utf8")), sourceDigest(), (name) =>
      existsSync(join(ICONS, name)) ? readFileSync(join(ICONS, name)) : null,
    );
    for (const problem of problems) console.log(`  ✘  ${problem}`);
    console.log(problems.length ? "\nRun `bun run icons` and commit what it writes." : "  ✔  The icons match their drawings");
    if (problems.length) process.exitCode = 1;
  } else {
    console.log(`Made ${await make()} icon files in src-tauri/icons`);
  }
}
