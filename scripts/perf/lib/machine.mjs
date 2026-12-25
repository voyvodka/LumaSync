// What a number was measured on. No name of a person, a computer or a folder: reports are shown.

import { spawnSync } from "node:child_process";
import os from "node:os";

function ask(command, args, options = {}) {
  const { status, stdout } = spawnSync(command, args, {
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
    ...options,
  });
  return status === 0 ? stdout.trim() : null;
}

const WINDOWS_QUESTION = `
$cards = Get-CimInstance Win32_VideoController | ForEach-Object {
  $screen = if ($_.CurrentRefreshRate) { ", $($_.CurrentHorizontalResolution)x$($_.CurrentVerticalResolution) at $($_.CurrentRefreshRate)" }
  "$($_.Name), driver $($_.DriverVersion)$screen" }
$os = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'
@{ system = "Windows $($os.DisplayVersion), build $($os.CurrentBuildNumber).$($os.UBR)"
   graphics = @($cards)
   power = (powercfg /getactivescheme) -replace '^.*\\(|\\).*$' } | ConvertTo-Json`;

function details() {
  if (process.platform === "win32") {
    const answer = ask("powershell", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_QUESTION]);
    return answer === null ? {} : JSON.parse(answer);
  }
  if (process.platform === "darwin") {
    const displays = JSON.parse(ask("system_profiler", ["SPDisplaysDataType", "-json"]) ?? "{}");
    return {
      system: `macOS ${ask("sw_vers", ["-productVersion"])}`,
      graphics: (displays.SPDisplaysDataType ?? []).flatMap((card) => [
        card.sppci_model,
        ...(card.spdisplays_ndrvs ?? []).map((screen) => screen._spdisplays_resolution),
      ]),
      power: /AC Power/.test(ask("pmset", ["-g", "batt"]) ?? "") ? "plugged in" : "battery",
    };
  }
  return { graphics: (ask("lspci", []) ?? "").split("\n").filter((line) => / VGA | 3D /.test(line)) };
}

const ELEVATED_QUESTION =
  "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)";

/** Whether this script, and so whatever it starts, runs with administrator rights. Windows only. */
export const isElevated = () => ask("powershell", ["-NoProfile", "-NonInteractive", "-Command", ELEVATED_QUESTION]) === "True";

/** Processor seconds of the whole machine since it started. */
export function processorTimes(processors = os.cpus()) {
  const sum = (part) => processors.reduce((total, { times }) => total + part(times), 0) / 1000;
  // On Windows `irq` is part of `sys`.
  return { processors: processors.length, busy: sum(({ user, nice, sys }) => user + nice + sys), idle: sum(({ idle }) => idle) };
}

/** What everybody but us used between two readings of the machine, as a share of all processors. We
 *  used `cpu` seconds in `seconds`, which were not read at quite the same moments. */
export function othersShare(from, to, { cpu, seconds }) {
  const busy = to.busy - from.busy;
  const all = busy + to.idle - from.idle;
  const lasted = all / to.processors;
  return Math.max(0, (busy - (cpu * lasted) / seconds) / all);
}

export function describeMachine() {
  const processors = os.cpus();
  return {
    system: `${os.type()} ${os.release()}`,
    processor: processors[0]?.model.trim() ?? os.arch(),
    processors: processors.length,
    memoryGb: Math.round(os.totalmem() / 2 ** 30),
    ...details(),
  };
}

export function describeCommit(checkout) {
  const git = (...args) => ask("git", ["-C", checkout, ...args]);
  const changed = git("status", "--porcelain", "--untracked-files=no");
  return `${git("log", "-1", "--format=%h %s")}${changed ? ", with changes" : ""}`;
}
