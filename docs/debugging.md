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

## Webview devtools

`Cmd + Option + I` on macOS in a dev build. The console shows the same `[LumaSync]` lines the log
file does, plus React warnings that never reach the file.

## Tray behaviour

Walk [`manual/phase-01-tray-checklist.md`](manual/phase-01-tray-checklist.md).
