# LumaSync Debugging Guide

Runtime symptoms — hangs, crashes, mode transitions, capture failures, Hue/USB anomalies, shutdown
deadlocks — are diagnosed from the log, not from the code. Reproduce once, read the file, then open
the area note in [`architecture/`](architecture/README.md).

## Clean restart

```bash
# Stop the instance you started, clear the leaked single-instance socket, start fresh
kill $(lsof -ti tcp:1420 -sTCP:LISTEN) 2>/dev/null   # dev server's listener (port 1420)
pgrep -x lumasync                                     # lists the app's PID; kill that PID, or quit the app normally
sleep 2
rm -f /tmp/com_lumasync_app_si.sock
bun run tauri dev > /tmp/lumasync-debug-stdout.log 2>&1 &
echo $!                                               # keep this PID to stop the dev run later
```

On Windows, from PowerShell:

```powershell
Get-NetTCPConnection -LocalPort 1420 -State Listen -ErrorAction Ignore | Select-Object OwningProcess
Get-Process lumasync -ErrorAction Ignore | Select-Object Id, Path   # stop the ones you started: Stop-Process -Id <pid>
bun run tauri dev
```

Stop only processes you started, by their own PID or port listener. A broad `pkill -f` is not used
here because it matches every process's full command line, including unrelated ones.

What breaks a dev relaunch is a leftover process: Vite holds port 1420 with `strictPort`, so the
next `tauri dev` fails instead of moving ports. The single-instance plugin is release-only
(`#[cfg(not(debug_assertions))]` in `src-tauri/src/lib.rs`), so a debug build never reads the
socket; removing it keeps the next release launch from handing off to a process that no longer
exists.

## One log file holds everything

`src/main.tsx` wraps `console.log/info/warn/error` and forwards them into `tauri-plugin-log`, so
frontend output lands in the same sink as Rust's `log::info!`/`log::warn!`. On macOS that file is
`~/Library/Logs/com.lumasync.app/lumasync-dev.log` (dev) / `lumasync.log` (release; an older
`LumaSync.log` is the same file on a case-insensitive filesystem). On Windows it is
`%LOCALAPPDATA%\com.lumasync.app\logs\`, with the same file names. Read the file first; terminal
stdout only helps for crashes before the sink initialises.

- Frontend lines carry the `[LumaSync]` prefix by convention.
- Two sinks are configured (Stdout + LogDir), so a line seen in both places is not duplicate execution.
- Levels are set in `src-tauri/src/lib.rs`, not by `RUST_LOG`: dev is `Debug` for `lumasync_lib`
  with an `Info` floor, release is `Info` globally. Rotation is 5 MB per file, `KeepAll` in dev,
  `KeepOne` in release.
- Remove temporary debug logs before committing.

Patterns worth grepping for:

| Pattern | Meaning |
|---|---|
| `[apply_mode_change]` | Lighting mode activation |
| `[ambilight-worker]` | Screen capture worker lifecycle |
| `[shutdown]` | Quit path — expect `cleanup complete, exiting`, not `watchdog fired` |
| `DTLS entertainment stream established` | Hue streaming connected |
| `HUE_STREAM_NOT_READY_ACTIVE_STREAMER` | The bridge holds a stale session |
| `AMBILIGHT_CAPTURE_PERMISSION_DENIED` | macOS screen recording permission missing |

## What the whole app costs

```bash
node scripts/perf/app-load.mjs                 # says what it would do, and does nothing
node scripts/perf/app-load.mjs --nobody-here   # about half an hour, Windows only
```

It builds the release program and holds each load for a minute, once a page in the tray has been asked
for its memory: lights off in the compact window, the full window, the 3D room, the tray, and the tray
after the full window was closed; Ambilight over a still screen, a scrolling page and a film; an effect; a solid
colour; the LED preview open, beside the app's window since it no longer hides it, and closed again. For each it prints the processor time, graphics time,
context switches, private memory and handles of the program and of its page, and the packets a second
the strip got. `--only ambilight-film` runs one. A `+` behind the context switches says that a thread
ended meanwhile and took its count along, so there were at least that many.

**It takes over the screen**, so it runs only when told that nobody is there. It keeps the display on
from before the build to its end: a screen that is off gives the capture nothing, and the strip would
go on getting the last colours. Where the screen moves the light has to move too, so a load whose light
stood still for ten seconds is no row but a failure.

**Leave the computer to it.** When everybody else used more than a tenth of the processors while a load
was held, its row says `NOISY`, the table ends in `NOISY, no verdict`, and the script ends with 1. Those
numbers settle nothing: run it again with no build beside it.

**Start it from an ordinary terminal.** The 3D room, the closed window and both preview loads are brought
about in the app's page, and a WebView2 with administrator rights opens no port to it, so there the script
refuses them before it builds.

**It cannot reach the installed app's settings.** `src-tauri/tauri.bench.conf.json` gives the build an
identifier of its own, and with it another settings folder, log, page folder, running instance and
keychain service. Four things hold it to that, in this order:

1. The script refuses to write into any folder that is the installed app's, inside it, around it or a
   link to it.
2. It refuses a program that does not carry the bench's identifier.
3. It starts the program with `LUMASYNC_EXPECT_IDENTIFIER`, and a build with another one ends itself
   before it reads a file or calls the running app (`src-tauri/src/build_identity.rs`).
4. It reads the settings folder from the first line of the program's log and ends it if that is not
   the bench's. Afterwards the installed app's `shell-state.json` must have the same bytes and the same
   time as before, or the run fails.

The strip is this computer: a WLED device the script plays on one of the computer's own addresses, port
80 for its answers and 4048 for the light. The app refuses a loopback address, and what is sent to an
address of one's own never reaches the network. The script does not start while LumaSync runs.

## Webview devtools

`Cmd + Option + I` on macOS in a dev build. The console shows the same `[LumaSync]` lines the log
file does, plus React warnings that never reach the file.

## Tray behaviour

Walk [`manual/tray-checklist.md`](manual/tray-checklist.md).
