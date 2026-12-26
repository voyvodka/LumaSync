// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { minisignKey } from "../../verify/__tests__/helpers/minisignKey.mjs";
import { tagProblem } from "../check-tag.mjs";
import { bundlesFor } from "../lib/bundles.mjs";
import { buildFeed } from "../make-update-feed.mjs";
import { releaseOrderProblems } from "../release-order.mjs";
import { signBundles } from "../sign-bundles.mjs";

const VERSION = "2.0.0-rc.1";
let root;
let dir;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lumasync-release-"));
  dir = join(root, "work");
  mkdirSync(dir);
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("the tag check", () => {
  it("refuses the other mismatches", () => {
    expect(tagProblem("v2.0.0-rc.1", "2.0.0")).toMatch(/the tree reads 2\.0\.0$/);
    expect(tagProblem("v2.0.0-rc.2", "2.0.0-rc.1")).not.toBeNull();
    expect(tagProblem("v2.0.1", "2.0.0-rc.1")).not.toBeNull();
  });
});

describe("the release order check", () => {
  const order = (tag, tags, commit = "abc") => releaseOrderProblems({ tag, tags, commit, sha: "abc" });

  it("refuses a tag that a newer one has overtaken", () => {
    expect(order("v2.0.0", ["v2.0.0", "v2.0.1", "v2.0.2", "v1.5.4"])).toEqual([
      "v2.0.0 is not newer than the existing v2.0.2; refusing to publish a backwards release",
    ]);
    expect(order("v2.0.0-rc.4", ["v2.0.0-rc.4", "v2.0.0"])).toHaveLength(1);
  });

  it("refuses a tag that was deleted or moved to another commit", () => {
    expect(order("v2.0.0", ["v1.5.4"], null)[0]).toMatch(/no longer exists/);
    expect(order("v2.0.0", ["v2.0.0"], "def")[0]).toMatch(/points at def, but this run was built from abc/);
  });
});

function writeBundles() {
  for (const { file } of bundlesFor(VERSION)) writeFileSync(join(dir, file), `bytes of ${file}`);
}

describe("the updater feed", () => {
  const key = minisignKey();
  const feedFrom = () =>
    buildFeed({
      dir,
      tag: `v${VERSION}`,
      repo: "o/r",
      notes: "notes",
      date: "2027-01-01T00:00:00.000Z",
      policy: { pubkey: key.pubkey, requireSignedVersion: true },
    });
  const signAll = (options = { version: VERSION }) => {
    for (const { file, keys } of bundlesFor(VERSION)) {
      if (keys.length > 0) writeFileSync(join(dir, `${file}.sig`), key.sign(readFileSync(join(dir, file)), options));
    }
  };

  it("holds the thirteen keys installed copies ask for", () => {
    writeBundles();
    signAll();
    const { problems, feed } = feedFrom();
    expect(problems).toEqual([]);
    expect(feed.version).toBe(VERSION);
    expect(Object.keys(feed.platforms).sort()).toEqual([
      "darwin-aarch64",
      "darwin-aarch64-app",
      "darwin-universal",
      "darwin-universal-app",
      "darwin-x86_64",
      "darwin-x86_64-app",
      "linux-x86_64",
      "linux-x86_64-appimage",
      "linux-x86_64-deb",
      "linux-x86_64-rpm",
      "windows-x86_64",
      "windows-x86_64-msi",
      "windows-x86_64-nsis",
    ]);
    expect(feed.platforms["windows-x86_64"].url).toBe(
      "https://github.com/o/r/releases/download/v2.0.0-rc.1/LumaSync_2.0.0-rc.1_x64_en-US.msi",
    );
  });

  it("refuses signatures without a version", () => {
    writeBundles();
    signAll({});
    expect(feedFrom().problems).toHaveLength(13);
  });

  it("refuses an installer changed after it was signed", () => {
    writeBundles();
    signAll();
    writeFileSync(join(dir, "LumaSync_2.0.0-rc.1_x64_en-US.msi"), "code-signed later");
    expect(feedFrom().problems).toEqual([
      "windows-x86_64: signature does not match the file",
      "windows-x86_64-msi: signature does not match the file",
    ]);
  });
});

describe("the Tauri CLI's own signatures", () => {
  it("carry the version and pass the check the app makes", () => {
    const tauri = join("node_modules", "@tauri-apps", "cli", "tauri.js");
    const keyFile = join(root, "test.key");
    const made = spawnSync(process.execPath, [tauri, "signer", "generate", "--ci", "-w", keyFile, "-p", "pw"]);
    expect(made.status).toBe(0);
    const key = readFileSync(keyFile, "utf8");
    const pubkey = readFileSync(`${keyFile}.pub`, "utf8");

    writeBundles();
    expect(signBundles({ dir, version: VERSION, key, password: "wrong" })[0]).toMatch(/could not sign/);
    expect(signBundles({ dir, version: VERSION, key, password: "pw" })).toEqual([]);
    const { problems } = buildFeed({
      dir,
      tag: `v${VERSION}`,
      repo: "o/r",
      notes: "",
      date: "2027-01-01T00:00:00.000Z",
      policy: { pubkey, requireSignedVersion: true },
    });
    expect(problems).toEqual([]);
    // Eight starts of the CLI.
  }, 30_000);
});

describe("the release workflow", () => {
  const workflow = readFileSync(".github/workflows/release.yml", "utf8").replaceAll("\r\n", "\n");
  const [_head, body] = workflow.split("\njobs:\n");
  const jobs = Object.fromEntries(
    body
      .split(/^ {2}(?=[a-z-]+:$)/m)
      .slice(1)
      .map((job) => [job.slice(0, job.indexOf(":")), job]),
  );
  const jobsWith = (text) => Object.keys(jobs).filter((name) => jobs[name].includes(text));

  it("hands the updater key to the signing job alone", () => {
    expect(jobsWith("${{ secrets.UPDATER_SIGNING_KEY }}")).toEqual(["sign"]);
    expect(jobsWith("environment: release-signing")).toEqual(["sign"]);
    expect(jobs.build).not.toContain("secrets.");
  });

  it("lets only the publishing job write, and gives it no key", () => {
    expect(jobsWith("contents: write")).toEqual(["publish"]);
    expect(jobs.publish).not.toContain("UPDATER_SIGNING_KEY");
  });

  it("pins every action to a commit", () => {
    const used = [...workflow.matchAll(/uses: (\S+)/g)].map(([, action]) => action).filter((a) => !a.startsWith("./"));
    expect(used.length).toBeGreaterThan(0);
    for (const action of used) expect(action).toMatch(/@[0-9a-f]{40}$/);
  });
});
