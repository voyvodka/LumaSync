// What a program and everything it started have used so far, read from the system twice.

import { spawnSync } from "node:child_process";

// Class and property names, unlike the counters' display names, are the same in every language.
const QUESTION = `
$ErrorActionPreference = 'Stop'
$switches = @{}
$threads = Get-CimInstance Win32_PerfRawData_PerfProc_Thread -Property IDProcess, ContextSwitchesPersec, Timestamp_Sys100NS
foreach ($t in $threads) { $switches[[string]$t.IDProcess] += [double]$t.ContextSwitchesPersec }
$gpu = @{}
foreach ($g in Get-CimInstance Win32_PerfRawData_GPUPerformanceCounters_GPUEngine -Property Name, RunningTime) {
  if ($g.Name -match '^pid_(\\d+)_') { $gpu[$Matches[1]] += [double]$g.RunningTime / 1e7 } }
$at = [DateTime]::UtcNow.Ticks / 1e7
Get-CimInstance Win32_Process | ForEach-Object {
  $id = [string]$_.ProcessId
  $kind = if ($_.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { '' }
  @{ pid = $_.ProcessId; parent = $_.ParentProcessId; name = $_.Name; kind = $kind
     born = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().Ticks / 1e7 } else { 0 }
     cpu = ($_.KernelModeTime + $_.UserModeTime) / 1e7; privateMb = $_.PrivatePageCount / 1MB
     handles = $_.HandleCount; switches = $switches[$id]; gpu = $gpu[$id]; at = $at
     switchesAt = $threads[0].Timestamp_Sys100NS / 1e7 } } | ConvertTo-Json -Compress`;

export function readProcesses() {
  const { status, stdout, stderr } = spawnSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", QUESTION],
    { encoding: "utf8", timeout: 120_000, maxBuffer: 2 ** 26, windowsHide: true },
  );
  if (status !== 0) throw new Error(`the processes were not read: ${stderr}`);
  return JSON.parse(stdout);
}

/** `root` and everything under it. A parent's number is used again once it is gone, so a child is
 *  never older than its parent. */
export function treeOf(processes, root) {
  const tree = processes.filter((one) => one.pid === root);
  for (const parent of tree) {
    tree.push(
      ...processes.filter((one) => one.parent === parent.pid && one.pid !== parent.pid && one.born >= parent.born && !tree.includes(one)),
    );
  }
  return tree;
}

/** What each process of the tree used between two readings. One that came or went in between is left
 *  out of the rates, and one still there counts with its memory. */
export function usage(before, after) {
  const earlier = new Map(before.map((one) => [`${one.pid} ${one.born}`, one]));
  const rate = (from, to, seconds) => (from == null || to == null ? null : (to - from) / seconds);
  return after.map((now) => {
    const then = earlier.get(`${now.pid} ${now.born}`);
    const seconds = then && now.at - then.at;
    return {
      name: now.name,
      kind: now.kind,
      cpuPercentOfOneCore: then ? rate(then.cpu, now.cpu, seconds) * 100 : null,
      gpuPercent: then && now.gpu != null ? rate(then.gpu ?? 0, now.gpu, seconds) * 100 : null,
      switchesPerSecond: then ? rate(then.switches, now.switches, now.switchesAt - then.switchesAt) : null,
      privateMb: now.privateMb,
      handles: now.handles,
    };
  });
}

/** The program itself, and everything else in its tree, which is the page. */
export function summary(rows, program) {
  const add = (part) => {
    const sum = (key) => {
      const known = part.map((row) => row[key]).filter((value) => value !== null);
      return known.length === 0 ? null : known.reduce((total, value) => total + value, 0);
    };
    return {
      processes: part.length,
      cpuPercentOfOneCore: sum("cpuPercentOfOneCore"),
      gpuPercent: sum("gpuPercent"),
      switchesPerSecond: sum("switchesPerSecond"),
      privateMb: sum("privateMb"),
      handles: sum("handles"),
    };
  };
  return {
    program: add(rows.filter((row) => row.name === program)),
    page: add(rows.filter((row) => row.name !== program)),
  };
}
