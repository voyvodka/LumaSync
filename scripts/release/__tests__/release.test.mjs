// @vitest-environment node
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { minisignKey } from "../../verify/__tests__/helpers/minisignKey.mjs";
import { tagProblem } from "../check-tag.mjs";
import { collectBundles } from "../collect-bundles.mjs";
import { bundlesFor } from "../lib/bundles.mjs";
import { buildFeed } from "../make-update-feed.mjs";
import { compareVersions, releaseOrderProblems } from "../release-order.mjs";
import { signBundles } from "../sign-bundles.mjs";
import { environmentProblems } from "../signing-environment.mjs";
import { NOTICES } from "../third-party-notices.mjs";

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
  it("accepts the tag of the tree's own version", () => {
    expect(tagProblem("v2.0.0", "2.0.0")).toBeNull();
    expect(tagProblem("v2.0.0-rc.10", "2.0.0-rc.10")).toBeNull();
  });

  it("refuses a stable tag on a tree with a leftover pre-release suffix", () => {
    expect(tagProblem("v2.0.0", "2.0.0-rc.3")).toMatch(/drop the pre-release suffix/);
  });

  it("refuses the other mismatches", () => {
    expect(tagProblem("v2.0.0-rc.1", "2.0.0")).toMatch(/the tree reads 2\.0\.0$/);
    expect(tagProblem("v2.0.0-rc.2", "2.0.0-rc.1")).not.toBeNull();
    expect(tagProblem("v2.0.1", "2.0.0-rc.1")).not.toBeNull();
  });

  it("refuses a tag that is not a version", () => {
    for (const tag of ["2.0.0", "v2.0", "v2.0.0.1", "beta-channel", "v2.0.0-"]) {
      expect(tagProblem(tag, "2.0.0"), tag).toMatch(/not a release tag/);
    }
  });
});

describe("the release order check", () => {
  const order = (tag, tags, commit = "abc") => releaseOrderProblems({ tag, tags, commit, sha: "abc" });

  it("orders versions as semver does", () => {
    const sorted = ["1.5.4-rc.1", "1.5.4", "1.5.5-rc.2", "1.5.5-rc.10", "2.0.0-beta", "2.0.0-rc", "2.0.0-rc.1", "2.0.0"];
    expect([...sorted].reverse().sort(compareVersions)).toEqual(sorted);
    expect(compareVersions("2.0.0", "2.0.0")).toBe(0);
  });

  it("accepts a tag above every other release tag, whatever else is tagged", () => {
    expect(order("v2.0.0", ["v2.0.0", "v2.0.0-rc.3", "v1.5.4", "v1.0", "beta-channel"])).toEqual([]);
    expect(order("v2.0.0", ["v2.0.0"])).toEqual([]);
  });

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

describe("the signing environment check", () => {
  const reviewers = [{ type: "User", reviewer: { login: "a" } }];
  const ready = {
    protection_rules: [
      { type: "required_reviewers", prevent_self_review: false, reviewers },
      { type: "branch_policy" },
    ],
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
  };
  const tagRule = { name: "v*.*.*", type: "tag" };

  it("accepts a reviewed environment that only release tags may use", () => {
    expect(environmentProblems("e", ready, [tagRule])).toEqual([]);
  });

  it("refuses an environment without the tag rule, which GitHub would refuse only after the build", () => {
    expect(environmentProblems("e", ready, [])).toEqual([expect.stringMatching(/has no tag rule v\*\.\*\.\*/)]);
  });

  it("refuses every other rule, and the right pattern entered as a branch", () => {
    const asBranch = environmentProblems("e", ready, [{ name: "v*.*.*", type: "branch" }]);
    expect(asBranch).toHaveLength(2);
    expect(asBranch[1]).toMatch(/also lets in the branch rule v\*\.\*\.\*/);
    expect(environmentProblems("e", ready, [tagRule, { name: "*", type: "branch" }])).toHaveLength(1);
    expect(environmentProblems("e", ready, [tagRule, { name: "*", type: "tag" }])).toHaveLength(1);
  });

  it("names a missing environment", () => {
    expect(environmentProblems("e", null)).toEqual(['the environment "e" does not exist']);
  });

  it("refuses the empty environment GitHub creates by itself", () => {
    const problems = environmentProblems("e", { protection_rules: [], deployment_branch_policy: null });
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/no required reviewer/);
    expect(problems[1]).toMatch(/not limited/);
  });

  it("refuses a sole reviewer who may not approve their own tag", () => {
    const rule = { type: "required_reviewers", prevent_self_review: true, reviewers };
    expect(environmentProblems("e", { ...ready, protection_rules: [rule] }, [tagRule])[0]).toMatch(/could never approve/);
  });
});

describe("the bundler's configuration", () => {
  it("makes the third-party notices before every build and packs them with the licence", () => {
    const { build, bundle } = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
    expect(build.beforeBuildCommand).toBe("bun run build && bun run third-party-notices");
    expect(bundle.resources).toEqual({
      "../LICENSE": "LICENSE",
      "../NOTICE.md": "NOTICE.md",
      [NOTICES.replace("src-tauri/", "")]: "THIRD-PARTY-NOTICES.txt",
    });
  });
});

describe("collecting the bundles", () => {
  const build = (os) => {
    for (const { from } of bundlesFor(VERSION).filter((bundle) => bundle.os === os)) {
      mkdirSync(dirname(join(dir, from)), { recursive: true });
      writeFileSync(join(dir, from), from);
    }
  };
  const collect = (os) => collectBundles({ os, version: VERSION, root: dir, out: join(dir, "out") });

  it("gives the macOS archive its published name", () => {
    build("macOS");
    expect(collect("macOS").problems).toEqual([]);
    expect(readdirSync(join(dir, "out")).sort()).toEqual([
      "LumaSync_2.0.0-rc.1_universal.app.tar.gz",
      "LumaSync_2.0.0-rc.1_universal.dmg",
    ]);
  });

  it("copies nothing when one bundle is missing", () => {
    build("Windows");
    const [msi] = bundlesFor(VERSION).filter(({ os }) => os === "Windows");
    unlinkSync(join(dir, msi.from));
    expect(collect("Windows").problems).toEqual([`the build left no ${msi.from}`]);
    expect(existsSync(join(dir, "out"))).toBe(false);
  });

  it("refuses a system it does not know", () => {
    expect(collect("FreeBSD").problems).toHaveLength(1);
  });
});

function writeBundles() {
  for (const { file } of bundlesFor(VERSION)) writeFileSync(join(dir, file), `bytes of ${file}`);
}

describe("signing the bundles", () => {
  it("signs every update payload and leaves the .dmg alone", () => {
    writeBundles();
    const signed = [];
    const sign = (file, { version }) => {
      signed.push([file, version]);
      return null;
    };
    expect(signBundles({ dir, version: VERSION, key: "k", sign })).toEqual([]);
    expect(signed).toHaveLength(6);
    expect(signed.every(([file, version]) => !file.endsWith(".dmg") && version === VERSION)).toBe(true);
  });

  it("says where the key belongs when it is empty", () => {
    expect(signBundles({ dir, version: VERSION, key: "" })[0]).toMatch(/environment/);
  });

  it("signs nothing when a payload is missing", () => {
    const sign = vi.fn();
    expect(signBundles({ dir, version: VERSION, key: "k", sign })).toHaveLength(6);
    expect(sign).not.toHaveBeenCalled();
  });
});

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

  it("refuses a missing file, a missing signature and a file it does not know", () => {
    writeBundles();
    signAll();
    unlinkSync(join(dir, "LumaSync_2.0.0-rc.1_universal.dmg"));
    unlinkSync(join(dir, "LumaSync_2.0.0-rc.1_amd64.deb.sig"));
    writeFileSync(join(dir, "extra.txt"), "");
    expect(feedFrom().problems).toEqual([
      "missing LumaSync_2.0.0-rc.1_universal.dmg",
      "missing LumaSync_2.0.0-rc.1_amd64.deb.sig",
      "unexpected file extra.txt",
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
  const [head, body] = workflow.split("\njobs:\n");
  const jobs = Object.fromEntries(
    body
      .split(/^ {2}(?=[a-z-]+:$)/m)
      .slice(1)
      .map((job) => [job.slice(0, job.indexOf(":")), job]),
  );
  const jobsWith = (text) => Object.keys(jobs).filter((name) => jobs[name].includes(text));

  it("starts on a version tag or by hand, never on a branch or a pull request", () => {
    expect(Object.keys(jobs)).toEqual(["gates", "build", "codesign-windows", "sign", "publish"]);
    expect(/^on:\n([\s\S]*?)\n\n/m.exec(head)[1]).toBe('  push:\n    tags:\n      - "v*.*.*"\n  workflow_dispatch:');
  });

  it("hands the updater key to the signing job alone", () => {
    expect(jobsWith("${{ secrets.UPDATER_SIGNING_KEY }}")).toEqual(["sign"]);
    expect(jobsWith("environment: release-signing")).toEqual(["sign"]);
    expect(jobs.build).not.toContain("secrets.");
  });

  it("lets only the publishing job write, and gives it no key", () => {
    expect(jobsWith("contents: write")).toEqual(["publish"]);
    expect(jobs.publish).not.toContain("UPDATER_SIGNING_KEY");
  });

  it("stops a run started by hand after the build", () => {
    for (const name of ["codesign-windows", "sign", "publish"]) {
      expect(/^ {4}if:[\s\S]*?(?=^ {4}\w)/m.exec(jobs[name])[0], name).toContain("github.event_name == 'push' &&");
    }
  });

  it("checks the order again after the approval, before anything is published", () => {
    const check = "node scripts/release/release-order.mjs --repo";
    expect(jobsWith(check)).toEqual(["gates", "publish"]);
    expect(jobs.publish.indexOf(check)).toBeLessThan(jobs.publish.indexOf("gh release"));
  });

  it("gives the Linux build its PipeWire headers before anything is compiled", () => {
    const headers = jobs.build.indexOf("scripts/release/pipewire-headers.sh");
    expect(headers).toBeGreaterThan(-1);
    expect(headers).toBeLessThan(jobs.build.indexOf("bun run check:all"));
  });

  it("opens the finished installers of all three systems to look for the notices", () => {
    expect(jobs.build.split("node scripts/verify/installed-notices.mjs")).toHaveLength(4);
    expect(jobs.build.indexOf("scripts/release/appimage-libraries.mjs")).toBeLessThan(jobs.build.indexOf("collect-bundles.mjs"));
  });

  it("puts the source of the version into the draft and asks the draft for it before publishing", () => {
    expect(jobs.publish).toContain("--notes-file release.md");
    const check = jobs.publish.indexOf("release-body.mjs --check");
    expect(check).toBeGreaterThan(jobs.publish.indexOf("gh release create"));
    for (const step of ["Refresh the beta channel feed", "--draft=false"]) expect(check).toBeLessThan(jobs.publish.indexOf(step));
  });

  it("pins every action to a commit", () => {
    const used = [...workflow.matchAll(/uses: (\S+)/g)].map(([, action]) => action).filter((a) => !a.startsWith("./"));
    expect(used.length).toBeGreaterThan(0);
    for (const action of used) expect(action).toMatch(/@[0-9a-f]{40}$/);
  });

  // Unpinned, the newest release of the tool ran beside the installers, whoever had published it.
  it.each(readdirSync(".github/workflows"))("installs no tool without a version in %s", (name) => {
    const text = readFileSync(join(".github/workflows", name), "utf8");
    const tools = [...text.matchAll(/(?:cargo install (?:--\S+ )*|\bbunx )(\S+)/g)].map(([, tool]) => tool);
    expect(tools.filter((tool) => !/@\d+\.\d+\.\d+$/.test(tool))).toEqual([]);
  });
});
