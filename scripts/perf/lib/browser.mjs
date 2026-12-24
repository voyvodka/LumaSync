// The browser every Windows has, with a profile that is thrown away.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import path from "node:path";

function program() {
  const found = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
    .map((folder) => folder && path.join(folder, "Microsoft", "Edge", "Application", "msedge.exe"))
    .find((file) => file && existsSync(file));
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
      `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" |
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
  spawn(program(), [`--user-data-dir=${profile}`, "--no-first-run", ...args], { stdio: "ignore" });
  return {
    profile,
    // By its profile and not by the process started here: from an administrator's terminal that one
    // starts another without those rights and is gone at once.
    end() {
      for (const pid of browsersOf(profile)) spawnSync("taskkill", ["/PID", pid, "/T", "/F"], { stdio: "ignore", windowsHide: true });
    },
  };
}
