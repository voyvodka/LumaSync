// Keeps the display on while nobody is there. A power plan turns it off after some minutes, and the
// capture then gets no new picture while the lights go on showing the last one.

import { spawn } from "node:child_process";

// ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED, for as long as the thread that asked lives.
// The second call answers what the first one set. It waits for the end of its input, which also comes
// when this script is ended from outside.
const HOLD = `
$ErrorActionPreference = 'Stop'
$kernel = Add-Type -PassThru -Name Kernel -Namespace Bench -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint asked);'
$asked = [uint32]'0x80000003'
[void]$kernel::SetThreadExecutionState($asked)
if ($kernel::SetThreadExecutionState($asked) -ne $asked) { exit 1 }
[Console]::Out.WriteLine('held')
[void][Console]::In.ReadLine()`;

/** Answers once the display is held, with how to ask whether it still is and how to let go. */
export async function holdDisplay() {
  const holder = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", HOLD], {
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  const over = new Promise((done) => holder.once("close", done));
  const held = await new Promise((done, failed) => {
    holder.once("error", failed);
    holder.stdout.once("data", () => done(true));
    void over.then(() => done(false));
  });
  if (!held) throw new Error("the display could not be kept on");
  return {
    pid: holder.pid,
    holds: () => holder.exitCode === null && holder.signalCode === null,
    async release() {
      holder.stdin.end();
      await over;
    },
  };
}
