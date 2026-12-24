import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  BENCH_IDENTIFIER,
  fingerprint,
  folderInLog,
  foldersOf,
  isUntouched,
  REAL_IDENTIFIER,
  refuseRealFolder,
  refuseSharedIdentity,
} from "../lib/identity.mjs";

let home;
let real;
let bench;

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "lumasync-identity-"));
  const env = { APPDATA: path.join(home, "Roaming"), LOCALAPPDATA: path.join(home, "Local") };
  real = foldersOf(REAL_IDENTIFIER, env).data;
  bench = foldersOf(BENCH_IDENTIFIER, env).data;
  mkdirSync(real, { recursive: true });
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

const refusing = (folder) => () => refuseRealFolder(folder, { bench, real });

describe("the guard of the installed app's settings", () => {
  it("lets the bench's own folder through, there or not yet", () => {
    expect(refusing(bench)).not.toThrow();
    mkdirSync(bench, { recursive: true });
    expect(refusing(bench)).not.toThrow();
    expect(refusing(path.join(bench, "..", BENCH_IDENTIFIER, "."))).not.toThrow();
  });

  it("refuses the installed app's folder however it is written", () => {
    expect(refusing(real)).toThrow("settings of the installed LumaSync");
    expect(refusing(`${real}${path.sep}`)).toThrow("settings of the installed LumaSync");
    expect(refusing(path.join(bench, "..", REAL_IDENTIFIER))).toThrow("settings of the installed LumaSync");
    expect(refusing(path.join(real, "inside"))).toThrow("settings of the installed LumaSync");
    expect(refusing(path.dirname(real))).toThrow("settings of the installed LumaSync");
  });

  it.runIf(process.platform !== "linux")("refuses it in another case", () => {
    expect(refusing(real.toUpperCase())).toThrow("settings of the installed LumaSync");
  });

  it("refuses a bench folder that leads to the installed app's", () => {
    symlinkSync(real, bench, "junction");
    expect(refusing(bench)).toThrow("settings of the installed LumaSync");
  });

  it("refuses any third folder", () => {
    expect(refusing(path.join(home, "Roaming", "com.lumasync.other"))).toThrow("not the bench's own folder");
  });

  it("does not guess where the settings are", () => {
    expect(() => foldersOf(BENCH_IDENTIFIER, {})).toThrow("refused");
  });
});

describe("the bench's identity", () => {
  it("is its own", () => {
    expect(() => refuseSharedIdentity()).not.toThrow();
    expect(() => refuseSharedIdentity(REAL_IDENTIFIER)).toThrow("refused");
    expect(() => refuseSharedIdentity(REAL_IDENTIFIER.toUpperCase())).toThrow("refused");
    expect(() => refuseSharedIdentity("")).toThrow("refused");
  });

  it("is read from the line the app starts its log with", () => {
    const file = path.join(real, "shell-state.json");
    const log = `[2026-12-24][09:00:00][lumasync_lib][INFO] [shell-state] settings live in ${file}\r\n[startup] LumaSync`;
    expect(folderInLog(log)).toBe(real);
    expect(refusing(folderInLog(log))).toThrow("settings of the installed LumaSync");
    expect(folderInLog("[startup] LumaSync")).toBeNull();
  });
});

describe("the check that nothing was touched", () => {
  it("sees a changed byte, a changed time and a file that came or went", () => {
    const file = path.join(real, "shell-state.json");
    expect(isUntouched(fingerprint(file), fingerprint(file))).toBe(true);
    writeFileSync(file, "{}");
    const before = fingerprint(file);
    expect(isUntouched(null, before)).toBe(false);
    expect(isUntouched(before, fingerprint(file))).toBe(true);

    // The same bytes, written again.
    utimesSync(file, new Date(), new Date(Date.now() + 5_000));
    expect(isUntouched(before, fingerprint(file))).toBe(false);

    writeFileSync(file, "[]");
    utimesSync(file, new Date(), new Date(before.mtimeMs));
    expect(isUntouched(before, fingerprint(file))).toBe(false);
  });
});
