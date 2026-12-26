# LumaSync

> Main context source for this repository — read this first. `AGENTS.md` only points here, so project rules belong in this file.

**LumaSync** is a native desktop application (Tauri 2 + React 19) that mirrors the screen to WS2812B LED strips, WLED devices, and Philips Hue entertainment areas in real time, with per-edge room-map calibration and fully local processing — no cloud. Package name: `lumasync`, identifier: `com.lumasync.app`.

## Where the reasoning lives

- **`docs/architecture/` — public, committed.** Technical decisions, gotchas and the reasoning behind them, one note per area; `docs/architecture/README.md` is the index. **Before changing an area, read its note** — the thing you find odd may be deliberate. A long explanation goes there, with a short comment in the code.
- **`devdocs/` — private, excluded from git.** Product direction, decisions, roadmap, research. It stays uncommitted and ignored, and collaborators, CI and sandboxed agents cannot see it. Committed source (comments included), commit messages, PRs and release notes name no `devdocs/` path; the reasoning goes into `docs/architecture/` instead. This file is the one exception, because it has to point there.

Read `devdocs/product/00-state.md`, the current-state file, before proposing a plan; where `devdocs/` is not available, read `CHANGELOG.md` and the open issues/PRs. When code and a document disagree, the code wins — say so and fix the document in the same change.

## Deliberately not built

Decisions, not gaps. Reopening one is fine; doing it without knowing it was decided is not.

- **Daemon or headless mode** — answered instead by autostart plus a planned loopback HTTP/WS API
- **Any outbound telemetry, analytics SDK, or third-party crash reporting** — including the "privacy-first" ones. Any feedback path must be user-initiated, user-inspectable, and abortable.
- **Cloud scene gallery, AI scene generation, proprietary peripheral bridges** (Razer, Corsair), **subscription gating**, **full-screen welcome wizard**, **container and Pi-headless distribution**
- **The room map on the first-run path** — it is an advanced surface. First run must reach working ambient lighting without it.

## Commands

`bun run tauri dev` is the primary development command; `bun run dev` runs the Vite server alone with no Tauri runtime. Everything else is in `package.json`. The build and test setup has traps — including `cargo build` and `bun run tauri build --debug` writing the same path with different binaries — read `docs/architecture/build-and-release.md` before losing an afternoon to one.

## Architecture

```
Frontend (React/TS)  →  Tauri Commands (Rust)  →  Device Layer (Serial / WLED UDP / Hue CLIP v2)
```

- **Contracts first.** Everything crossing the IPC boundary is defined in `src/shared/contracts/` before implementation; list that directory rather than trusting a summary. `bun run verify:shell-contracts` checks Rust against it — green means every status code is *declared*, not that it is *correct*.
- **Feature modules** (`ls src/features/`) use some of `ui/`, `state/`, `model/`, and an `*Api.ts` bridge over `invokeCommand`. A component and its `*.module.css` sit together in the feature that uses them, and move to `src/shared/ui/` only when a second feature needs them or they know nothing of any feature (`ui-and-shell.md`, "Code lives with the feature"). `hue` draws its bridge page but places nothing — placement is authored only in the room map (`hue.md`). `onboarding` does not include the room map.
- **Rust commands** live in `src-tauri/src/commands/`; the `generate_handler![]` block in `src-tauri/src/lib.rs` is the registration list.
- **State** persists in `shell-state.json` in the app data directory, and Rust owns it (`commands/shell_state.rs`, atomic writes plus `.bak`). The frontend goes through the `shellStore.ts` facade; shape changes go through `migrations.ts`. Hue credentials live in the OS keychain, never in that file. See `contracts-and-state.md`.
- **Auto-update** uses GitHub Releases with minisign verification (`build-and-release.md`).

## Code style

The surrounding code is the style guide. Only what a reader would not infer from it:

- **Rust command payloads** are typed `struct`s with `#[derive(Serialize)]` and `#[serde(rename_all = "camelCase")]`.
- **Coded errors, never swallowing a failure, contracts as source of truth, EN + TR moving together** are decisions, not style — `contracts-and-state.md`.
- **Few tests.** One is written only where a mistake would lose settings, send wrong light, leave lights on, open something from outside or break the contract between TypeScript and Rust; a page gets one walk through its main way. Nothing for texts, styles, markup, single components, hooks, helpers or the mock (`testing-and-verification.md`, "What earns a test"). A test outside this that falls is deleted, not repaired.
- **Tests** live in a `__tests__/` subfolder beside the code (`foo.ts` → `__tests__/foo.test.ts`). Double the Tauri boundary with `mockCommands` / `invokeFromCommands` from `src/test/mockCommands.ts`, typed by the command map; `verify:untyped-mocks` ratchets bare `vi.fn()` doubles down. A Rust test block stays in its file while it is short; past about 200 lines it goes to `<module>/tests.rs`, mounted with `#[cfg(test)] mod tests;`.
- **A comment says what must hold now.** How it was once broken goes into the test's name or the note.

## Verification

Run after any change, lightest first:

1. `bun run typecheck`
2. `bun run test <file>` — only when what that file guards was changed; the suites are CI's
3. `bun run verify:shell-contracts` — if contracts or commands were touched
4. `bun run check:i18n` — if a file that reads translation keys was added, moved, or **deleted** (deleting one orphans every key it alone referenced, and the orphan ratchet fails CI)
5. If Rust was touched, in `src-tauri/`: `cargo fmt --all -- --check`, `cargo clippy --all-targets --all-features -- -D warnings`; `cargo test` for one module at most, with `-- --test-threads=1` (`build-and-release.md`)
6. `bun run build` — integration confidence

`bun run check:all` is the gate before a PR (typecheck, biome, `cargo check`, `check:i18n`, `verify:*`); it runs no tests, cargo fmt/clippy or build, so steps 5 and 6 still matter. On the maintainer's machine a Stop hook runs typecheck, lint and formatting on the working tree's changes, and the pre-push hook runs the fast part of `check:all`, and clippy when Rust changed; the tests are CI's, and are not run again and again here. When the Stop hook blocks, fix the failure or say plainly that the work is unfinished.

## Refactor discipline

- **A change to the app's chrome is done when it has been seen** — pages, panels, menus, settings and the dock, redesign or bug fix alike: full and compact, English and Turkish, and the states it can be in. The 3D room canvas follows "Working in Claude Code" instead.
- **A screen reworked for its UI brings its code to the layout rule** (`ui-and-shell.md`, "Code lives with the feature") in the same change; a fix-only change offers the move.
- **A plan document is stale until proven otherwise** — re-derive its line numbers and file lists against current `main` before editing.
- **"Behaviour unchanged" is a claim to prove.** Diff the exported surface against `main`.
- **Invariant comments travel verbatim with the code they guard** — overriding a comment-guard hook is correct in exactly that case.
- **An empty import graph does not prove a file is dead.** Ask what it references that nothing else does — a zero-importer module can be the sole consumer of locale keys.
- **One writer per checkout.** Check `git status` before switching branches and stage paths by name; `git add -A`, `git commit -a`, `git checkout -- .`, `git restore .`, `git reset --hard`, `git clean` and `git stash` sweep up work you did not put there.
- **A PR is cut from fresh `main`, never stacked on an unmerged branch** — `main` squash-merges, so a stacked branch goes `DIRTY` when its base lands.
- **A locally measured flake rate is not evidence.** `vitest` sets no worker cap; reproduce the mechanism, and use `--maxWorkers=<n|%>` to leave the machine usable.

## Seeing and debugging the running app

- **Look at a screen instead of reasoning about JSX.** `bun run dev:mock` serves the app to a browser with every command answered from fixtures: pick a state in its panel, or open one with `?scenario=<name>`. It shows the source in that browser's engine, not the built app in its window; `testing-and-verification.md` says what is left to look at by hand.
- **Runtime symptoms are read from the log, not guessed.** Frontend and Rust share one file, `lumasync-dev.log` in dev (`%LOCALAPPDATA%\com.lumasync.app\logs\` on Windows, `~/Library/Logs/com.lumasync.app/` on macOS); the clean restart and log patterns are in `docs/debugging.md`. A stack trace or failing test that already proves the bug is enough.

## Release rules

- **Work lands on `main` through pull requests.** A PR carries one finished piece of work, or several that belong together or are ready at the same time, each with its own commits and `User-visible:` sentence. A risky change (light output, contracts, stored state) goes alone. Push freely to a draft, which runs only the light checks; mark it ready when finished, then auto-merge on green CI, sync and prune without a separate go-ahead. The next work starts on a fresh branch from `main` in this checkout. A small fix found on the way rides along when it touches the same code; otherwise it goes to `devdocs/backlog.md`.
- **A PR leaves `CHANGELOG.md` alone.** Its body carries the `User-visible:` sentences instead — what a user notices in a release build, in at most 25 words each, or `none`. The release writes the notes from those lines, inside the limits `verify:version-parity` enforces.
- **Commit subjects stay short** — one conventional-commit line; detail, when needed, goes briefly in the body.
- **A release starts only on the maintainer's word** (in Claude Code, `/release`); the reasoning and the version and CI rules are in `build-and-release.md`.

## Key constraints

The ones that bite most often; each is explained in its area note.

- **Hue streaming floor is 50 ms** — a protocol limit, not a tuning knob (`hue.md`).
- **USB serial is gated by a VID/PID allowlist** — `SUPPORTED_USB_DEVICE_ALLOWLIST` in `device_connection.rs`; never hardcode the list elsewhere (`device-output.md`).
- **`MACOSX_DEPLOYMENT_TARGET` is pinned to 12.3** — lowering it reintroduces the v1.5.2 launch crash (`build-and-release.md`).
- **The capture-to-output path has a per-frame budget** — a regression is a defect, not a tuning matter (`capture-and-pipeline.md`).

## Working in Claude Code

**The main session is the only writer in a checkout**; parallel work gets its own worktree. Domain knowledge is in skills under `.claude/skills/`: load the one for the area before changing it, and open only the reference the task needs.

A finished change gets a cold review by an agent that did not write it; the agent's description says when that is required before a merge. Treat its findings as a draft and check each against the code.

The maintainer settles a UI direction in conversation before code is written; their taste is in `design-language.md` ("The interface is direct and quiet", "Motion is small"). The 3D room view is the exception — expressive light and motion, on the maintainer's word (`design-language.md`, under "Decisions").

`.claude/` is not committed, so a fresh clone has none of this. Without it, treat `docs/architecture/` as the authority.
