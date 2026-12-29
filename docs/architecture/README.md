# Architecture notes

Why LumaSync is built the way it is. This holds what the code cannot say about itself — the reason
behind a decision, the trap that cost someone an afternoon, what was tried and rejected. Nothing
here restates what the code already shows; that is the code's job.

It exists so that a critical piece of reasoning has somewhere to live other than a twenty-line
comment above a function. **Code comments stay short and point here.**

Files are split by area so that reading about Hue does not mean loading everything about USB
serial. Each one carries its own decisions and its own gotchas together, because someone working
in an area needs both.

## What are you about to do

| If you are… | Read |
|---|---|
| Working on Hue — pairing, streaming, zones, colour | [`hue.md`](hue.md) |
| Working on USB serial, WLED, or any output sink | [`device-output.md`](device-output.md) |
| Writing or changing a light driver in `src-tauri/crates/lights` | [`light-brands/README.md`](light-brands/README.md) |
| Changing how such a driver is run: its thread, its connection, the journal, who owns a port | [`light-host.md`](light-host.md) |
| Changing the serial wire format, the handshake, or writing firmware | [`serial-protocol.md`](serial-protocol.md) |
| Touching the worker or anything per frame, or looking for a heading a comment names | [`capture-and-pipeline.md`](capture-and-pipeline.md), the index of the three below |
| Changing which display is captured, how a capture starts, or what happens when it is lost | [`capture-source.md`](capture-source.md) |
| Changing sampling, black borders, smoothing, the scene stage, effects or colour correction | [`picture-quality.md`](picture-quality.md) |
| Changing when an output is sent to, the capture rate, or the measured delay | [`output-timing.md`](output-timing.md) |
| Changing how a mode choice reaches the outputs — order, Hue start/stop, retunes, the runtime snapshot | [`lighting-transaction.md`](lighting-transaction.md) |
| Adding or changing a Tauri command, a status code, persisted state, or an i18n key | [`contracts-and-state.md`](contracts-and-state.md) |
| Changing the schedule of the lights: when an entry runs, what is missed, what comes back after a lock | [`light-schedule.md`](light-schedule.md) |
| Changing when a listed game or player starts or ends its light, or how an app is recognised | [`app-light.md`](app-light.md) |
| Building for the first time, or changing CI or the release workflow | [`build-and-release.md`](build-and-release.md) |
| Cutting a release, or trying its installers before a tag exists | [`release-checklist.md`](release-checklist.md) |
| Writing a test, or trusting one, and what is left to look at by hand | [`testing-and-verification.md`](testing-and-verification.md) |
| Reproducing a state without the hardware for it, or checking hover in a real browser | [`testing-and-verification.md`](testing-and-verification.md) — the dev mock |
| Working on the window, the tray, or compact mode | [`ui-and-shell.md`](ui-and-shell.md) |
| Styling a component — tokens, colour, focus, motion, dialogs, a11y | [`design-language.md`](design-language.md) |
| Writing or translating a text, or adding a language | [`languages.md`](languages.md) |
| Looking up a protocol spec or a reference project | [`references.md`](references.md) |
| Calling a Tauri plugin or core API from the frontend, or adding a window | [`ui-and-shell.md`](ui-and-shell.md#capabilities) |
| Changing what a light is drawn as, or how it is known, or adding a model to the catalogue | [`light-looks.md`](light-looks.md) |
| Working on the room-map editor, zone geometry, or channel placement | [`room-map.md`](room-map.md) |
| Changing what a program outside the editor can read or change of the rooms, or ask of the lights | [`room-calls.md`](room-calls.md) |
| Chasing a runtime bug with no obvious cause | [`../debugging.md`](../debugging.md), then the area file above |
| About to change something that looks odd | The area file — it may be deliberate, and the reason is recorded |

## Standing constraints

These bind every area, so they are stated once here rather than repeated in each file.

**No outbound telemetry, analytics SDK, or third-party crash reporting** — including the
privacy-first ones. Any feedback path must be user-initiated, user-inspectable, and abortable.
Nothing about the user or their screen ever leaves the machine.

Three outbound calls exist, and they are the whole list. Hue's cloud discovery endpoint, which
has a manual-IP fallback precisely so it can be avoided. WLED discovery, LAN-only
(`commands/wled_discovery.rs`). And the update check, which polls the selected channel's GitHub
Releases feed (`STABLE_ENDPOINT` / `BETA_ENDPOINT` in `commands/updater.rs`) on startup
and then daily — unconditional today, with no manual fallback. Adding a
fourth is a decision, not an implementation detail.

**The capture-to-output path has a per-frame budget.** A regression in it is a defect, not a
tuning matter. See [`capture-and-pipeline.md`](capture-and-pipeline.md).

**`src/shared/contracts/` is the source of truth** for anything crossing the TypeScript↔Rust
boundary — including over this document. See [`contracts-and-state.md`](contracts-and-state.md).

## Adding to this

A new decision or a newly found trap goes in as it is made or found, not in a later documentation
pass — by then the reason has been forgotten and only the outcome remains.

- **One entry, kept short.** A ledger nobody finishes reading is a ledger nobody uses.
- **Cite a symbol, never a line number** — here and in code comments. A line number rots with the next edit to the file; a symbol can be searched for as long as it exists.
- **Put it in the area file it belongs to.** A new area gets a new file and a row in the table above; do not let one file become the place everything lands.
- **When a decision changes, the document moves before the code does.** A set that drifts stops being trusted, and a set nobody trusts stops being read — at which point it is only cost.
- **Rewrite, do not append.** A changed decision is edited in place. Leaving the old wording beside the new is how a reader follows the stale half — and the stale one is usually the more specific, which makes it the one they follow.
