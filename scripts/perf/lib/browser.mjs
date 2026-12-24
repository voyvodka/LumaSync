// A browser with a profile that is thrown away: Chrome where it is, else the one every Windows has. Edge
// signs an empty profile in to the Windows account and brings its extensions and their pages along.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import path from "node:path";

const PROGRAMS = [["Google", "Chrome", "Application", "chrome.exe"], ["Microsoft", "Edge", "Application", "msedge.exe"]];
const QUIET = ["--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-component-update", "--disable-background-networking"];

function program() {
  const folders = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].filter(Boolean);
  const found = PROGRAMS.flatMap((parts) => folders.map((folder) => path.join(folder, ...parts))).find((file) => existsSync(file));
  if (found === undefined) throw new Error("no browser to put a picture on the screen");
  return found;
}

/** The browsers that use `profile`, without the processes each of them started. */
export function browsersOf(profile) {
  const { stdout } = spawnSync(
    "powershell",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' or Name='msedge.exe'" |
        Where-Object { $_.CommandLine -like '*${path.basename(profile)}*' -and $_.CommandLine -notlike '*--type=*' } |
        ForEach-Object { $_.ProcessId }`,
    ],
    { encoding: "utf8", timeout: 60_000, windowsHide: true },
  );
  return stdout.split(/\s+/).filter(Boolean);
}

/** Starts it with its profile under `work`, and gives back how to end it. */
export function startBrowser(work, args) {
  const profile = mkdtempSync(path.join(work, "browser-"));
  spawn(program(), [`--user-data-dir=${profile}`, ...QUIET, ...args], { stdio: "ignore" });
  return {
    profile,
    // By its profile and not by the process started here: from an administrator's terminal that one
    // starts another without those rights and is gone at once.
    end() {
      for (const pid of browsersOf(profile)) spawnSync("taskkill", ["/PID", pid, "/T", "/F"], { stdio: "ignore", windowsHide: true });
    },
  };
}
