// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { checkFeed } from "../updater-signatures.mjs";
import { minisignKey } from "./helpers/minisignKey.mjs";

const URL_A = "https://github.com/o/r/releases/download/v2.0.0/a";
const data = Buffer.from("installer");
const key = minisignKey();

function check(signature, options = {}) {
  const [result] = checkFeed({
    feed: { version: "2.0.0", platforms: { "windows-x86_64": { url: URL_A, signature } } },
    pubkey: key.pubkey,
    requireSignedVersion: true,
    fetchArtefact: () => data,
    ...options,
  });
  return result.problem;
}

describe("the updater feed check", () => {
  it("accepts a signature bound to the announced version", () => {
    expect(check(key.sign(data, { version: "2.0.0" }))).toBeNull();
  });

  it("refuses a signature without a version once the app requires one", () => {
    expect(check(key.sign(data))).toMatch(/no version/);
  });

  it("accepts a signature without a version while the app does not require one", () => {
    expect(check(key.sign(data), { requireSignedVersion: false })).toBeNull();
  });

  it("refuses a signature bound to another version, required or not", () => {
    const old = key.sign(data, { version: "1.9.0" });
    expect(check(old)).toMatch(/1\.9\.0/);
    expect(check(old, { requireSignedVersion: false })).toMatch(/1\.9\.0/);
  });

  it("refuses a changed file, a foreign key and an edited trusted comment", () => {
    const good = key.sign(data, { version: "2.0.0" });
    expect(check(good, { fetchArtefact: () => Buffer.from("other") })).toMatch(/does not match the file/);
    expect(check(minisignKey().sign(data, { version: "2.0.0" }))).toMatch(/signed by key/);

    const edited = Buffer.from(key.sign(data, { version: "1.9.0" }), "base64").toString().replace("1.9.0", "2.0.0");
    expect(check(Buffer.from(edited).toString("base64"))).toMatch(/trusted comment/);
  });

  it("fetches a shared artefact once and still checks every entry", () => {
    let fetched = 0;
    const results = checkFeed({
      feed: {
        version: "2.0.0",
        platforms: {
          "windows-x86_64": { url: URL_A, signature: key.sign(data, { version: "2.0.0" }) },
          "windows-x86_64-msi": { url: URL_A, signature: key.sign(data) },
          "linux-x86_64": { url: URL_A },
        },
      },
      pubkey: key.pubkey,
      requireSignedVersion: true,
      fetchArtefact: () => {
        fetched += 1;
        return data;
      },
    });
    expect(fetched).toBe(1);
    expect(results.map((r) => r.problem === null)).toEqual([true, false, false]);
  });
});

describe("the shipped updater config", () => {
  it("requires a signed version", () => {
    const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
    expect(config.plugins.updater.requireSignedVersion).toBe(true);
  });
});
