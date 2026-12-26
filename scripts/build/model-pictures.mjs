#!/usr/bin/env node
// The pictures of the furniture models and the lamps a picker shows, drawn from the 3D models themselves.
//
//   node scripts/build/model-pictures.mjs           draw them all in a browser of its own (Windows)
//   node scripts/build/model-pictures.mjs --open    say the address instead, to open in any browser
//
// Beside them `made.json` says what each model was made of, which mock/__tests__/modelPictures.test.ts holds to the
// models of now. docs/architecture/room-map.md, "The models are picked by their pictures".
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createServer } from "vite";

import { startBrowser } from "../perf/lib/browser.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OBJECTS = join(ROOT, "src/features/room-map/ui/objects");
const PAGE = `<!doctype html><title>Drawing</title><script type="module" src="/mock/modelPictures/draw.ts"></script>`;
const WAIT_MS = 120_000;

/** Serves the page, and resolves with what it sends back. */
async function serve() {
  let answer;
  const made = new Promise((resolve) => (answer = resolve));
  const plugin = {
    name: "lumasync:model-pictures",
    configureServer(server) {
      server.middlewares.use("/pictures", async (_, response) => response.setHeader("content-type", "text/html").end(PAGE));
      server.middlewares.use("/made", async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        response.end();
        answer(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      });
    },
  };
  const server = await createServer({ root: ROOT, server: { port: 0, strictPort: false, hmr: false }, optimizeDeps: { include: ["three"] }, plugins: [plugin] });
  await server.listen();
  return { server, made, address: `${server.resolvedUrls.local[0]}pictures` };
}

const { server, made, address } = await serve();
const work = mkdtempSync(join(tmpdir(), "lumasync-pictures-"));
const browser = process.argv.includes("--open") ? null : startBrowser(work, ["--headless=new", address]);
if (!browser) console.log(`Open ${address}`);
try {
  const late = new Promise((_, reject) => setTimeout(() => reject(new Error("the page sent no pictures")), WAIT_MS).unref());
  const sets = Object.entries(await Promise.race([made, late]));
  // A browser that writes no WebP hands over a PNG instead, without a word.
  for (const [name, picture] of sets.flatMap(([, { pictures }]) => Object.entries(pictures))) if (!picture.startsWith("data:image/webp")) throw new Error(`${name} came as ${picture.slice(0, 24)}`);
  for (const [set, { pictures, shapes }] of sets) {
    const folder = join(OBJECTS, set);
    mkdirSync(folder, { recursive: true });
    for (const file of readdirSync(folder)) if (file.endsWith(".webp") && !(file.slice(0, -5) in pictures)) rmSync(join(folder, file));
    let bytes = 0;
    for (const [name, picture] of Object.entries(pictures)) {
      const data = Buffer.from(picture.split(",")[1], "base64");
      bytes += data.length;
      writeFileSync(join(folder, `${name}.webp`), data);
    }
    writeFileSync(join(folder, "made.json"), `{\n${Object.entries(shapes).map(([name, shape]) => `  ${JSON.stringify(name)}: ${JSON.stringify(shape)}`).join(",\n")}\n}\n`);
    console.log(`${set}: ${Object.keys(pictures).length} pictures, ${(bytes / 1024).toFixed(1)} kB`);
  }
} finally {
  browser?.end();
  await server.close();
  // The browser lets go of its profile a moment after it ended.
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit(0);
