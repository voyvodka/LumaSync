#!/usr/bin/env node
/**
 * Breaks the light drivers' rules one at a time and expects a check to fail each time: a rule no test
 * holds is a comment.
 *
 * Each file in `src-tauri/crates/lights/breaks/` lists breaks: `find` is replaced by `put` in `file`,
 * and then the test target `test` has to fail, or clippy with `"clippy": true`. It works on a copy
 * under `src-tauri/target/`, so a run that is cut short leaves the crate as it was.
 *
 *   node scripts/verify/light-rules.mjs [name of a breaks file ...]
 *
 * By hand, after changing the core or a driver: it takes minutes. See
 * docs/architecture/light-brands/README.md, "The checks".
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const TAURI = join(ROOT, "src-tauri");
const CRATE = join(TAURI, "crates/lights");
const COPY = join(TAURI, "target/light-rules");

const only = process.argv.slice(2);
const breaks = readdirSync(join(CRATE, "breaks"))
  .filter((name) => name.endsWith(".json"))
  .filter((name) => only.length === 0 || only.includes(name.replace(/\.json$/, "")))
  .flatMap((name) => JSON.parse(readFileSync(join(CRATE, "breaks", name), "utf8")).map((entry) => ({ ...entry, from: name })));
if (breaks.length === 0) {
  console.error(`No breaks found${only.length ? ` for ${only.join(", ")}` : ""}.`);
  process.exit(1);
}

const files = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

// Cargo builds again what is newer than its last build. On Windows a copied file keeps its old time, so
// the build of the last break would pass for this one: a file is written, and only where it differs.
const write = (to, text) => {
  const path = join(COPY, to);
  mkdirSync(dirname(path), { recursive: true });
  if (!existsSync(path) || readFileSync(path, "utf8") !== text) writeFileSync(path, text);
};
const read = (path) => readFileSync(path, "utf8");

for (const part of ["src", "tests"]) {
  const current = new Set(files(join(CRATE, part)).map((file) => relative(CRATE, file)));
  for (const file of existsSync(join(COPY, part)) ? files(join(COPY, part)) : []) {
    if (!current.has(relative(COPY, file))) unlinkSync(file);
  }
  for (const file of current) {
    // The reference encoders are held to the app's source by path; in the copy they already have been.
    write(file, read(join(CRATE, file)).replaceAll("../../../../src/", `${TAURI.replaceAll("\\", "/")}/src/`));
  }
}
write("clippy.toml", read(join(CRATE, "clippy.toml")));
write("Cargo.lock", read(join(TAURI, "Cargo.lock")));
// Its own workspace, or Cargo would ask why the app's does not list it.
write("Cargo.toml", `${read(join(CRATE, "Cargo.toml"))}\n[workspace]\n`);

function run(entry) {
  const args = entry.clippy
    ? ["clippy", "--quiet", "--", "-D", "warnings"]
    : ["test", "--quiet", "--test", entry.test];
  const { status, stdout, stderr, error } = spawnSync("cargo", args, { cwd: COPY, encoding: "utf8" });
  if (error) throw error;
  const output = `${stdout}${stderr}`;
  const compiled = entry.clippy ? /clippy::|disallowed/.test(output) : !output.includes("could not compile");
  const failed = [...output.matchAll(/^    ([a-z0-9_]+)$/gm)].map((match) => match[1]);
  return { passed: status === 0, compiled, failed: [...new Set(failed)], output };
}

let bad = 0;
const fail = (entry, why, output) => {
  bad += 1;
  console.error(`✗ ${entry.from}: ${entry.rule}\n    ${why}`);
  if (output) console.error(output.split("\n").slice(-15).join("\n"));
};

const whole = new Map(breaks.map((entry) => [entry.clippy ? "clippy" : entry.test, entry]));
for (const entry of whole.values()) {
  const { passed, output } = run(entry);
  if (!passed) {
    fail(entry, `fails before anything is broken (${entry.clippy ? "clippy" : entry.test})`, output);
    process.exit(1);
  }
}

for (const entry of breaks) {
  const path = join(COPY, entry.file);
  const source = readFileSync(path, "utf8");
  const text = source.replaceAll("\r\n", "\n");
  if (text.split(entry.find).length !== 2) {
    fail(entry, `\`find\` has to stand once in ${entry.file}`);
    continue;
  }
  writeFileSync(path, text.replace(entry.find, () => entry.put));
  try {
    const { passed, compiled, failed, output } = run(entry);
    if (passed) fail(entry, "broken, and nothing failed");
    else if (!compiled) fail(entry, "the break itself does not compile", output);
    else console.log(`✓ ${entry.rule} — ${entry.clippy ? "clippy" : failed.join(", ") || entry.test}`);
  } finally {
    writeFileSync(path, source);
  }
}

console.log(`\n${breaks.length - bad} of ${breaks.length} rules are held by a check.`);
process.exit(bad === 0 ? 0 : 1);
