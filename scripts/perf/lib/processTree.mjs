// What a program and everything it started have used so far, read from the system twice.

import { execFile } from "node:child_process";
import { promisify } from "node:util";

// Class and property names, unlike the counters' display names, are the same in every language.
const QUESTION = `
$ErrorActionPreference = 'Stop'
$switches = @{}
$threads = Get-CimInstance Win32_PerfRawData_PerfProc_Thread -Property IDProcess, IDThread, ElapsedTime, ContextSwitchesPersec, Timestamp_Sys100NS
foreach ($t in $threads) {
  $id = [string]$t.IDProcess
  if ($null -eq $switches[$id]) { $switches[$id] = @{} }
  # ElapsedTime is when the thread began: a number is used again.
  $switches[$id]["$($t.IDThread) $($t.ElapsedTime)"] = [double]$t.ContextSwitchesPersec }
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

/** Without holding this script up: the strip it plays has to answer the app meanwhile. */
export async function readProcesses() {
  const { stdout } = await promisify(execFile)("powershell", ["-NoProfile", "-NonInteractive", "-Command", QUESTION], {
    timeout: 120_000,
    maxBuffer: 2 ** 26,
    windowsHide: true,
  });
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

/** How often the threads of a process ran between two readings. One that ended took its count along,
 *  so then this is the least it can have been. */
function switched(before, after) {
  if (before == null || after == null) return { count: null, ended: 0 };
  return {
    count: Object.entries(after).reduce((sum, [thread, count]) => sum + count - (before[thread] ?? 0), 0),
    ended: Object.keys(before).filter((thread) => !(thread in after)).length,
  };
}

/** Processor seconds of the trees under `roots` between two readings. */
export function spentBy(roots, before, after) {
  const earlier = new Map(before.map((one) => [`${one.pid} ${one.born}`, one.cpu]));
  const ours = new Set(roots.flatMap((root) => treeOf(after, root)));
  return [...ours].reduce((sum, one) => sum + one.cpu - (earlier.get(`${one.pid} ${one.born}`) ?? 0), 0);
}

/** What each process of the tree used between two readings. One that came or went in between is left
 *  out of the rates, and one still there counts with its memory. */
export function usage(before, after) {
  const earlier = new Map(before.map((one) => [`${one.pid} ${one.born}`, one]));
  const rate = (from, to, seconds) => (from == null || to == null ? null : (to - from) / seconds);
  return after.map((now) => {
    const then = earlier.get(`${now.pid} ${now.born}`);
    const seconds = then && now.at - then.at;
    const { count, ended } = switched(then?.switches, now.switches);
    return {
      name: now.name,
      kind: now.kind,
      cpuPercentOfOneCore: then ? rate(then.cpu, now.cpu, seconds) * 100 : null,
      gpuPercent: then && now.gpu != null ? rate(then.gpu ?? 0, now.gpu, seconds) * 100 : null,
      switchesPerSecond: count === null ? null : count / (now.switchesAt - then.switchesAt),
      threadsEnded: ended,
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
      threadsEnded: sum("threadsEnded"),
      privateMb: sum("privateMb"),
      handles: sum("handles"),
    };
  };
  return {
    program: add(rows.filter((row) => row.name === program)),
    page: add(rows.filter((row) => row.name !== program)),
  };
}
