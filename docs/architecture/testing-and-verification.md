# Testing and verification

Where each layer's confidence actually comes from, and — the part that costs people afternoons —
what a green result does **not** cover. Vitest and `cargo test` are ordinary and documented by their
own conventions; this file is about what they leave open and where to look instead.

## The layers, and what each one is for

| Layer | Runs | Proves |
|---|---|---|
| Vitest | every PR, Linux runner only | logic, state machines, contract shapes — fast and hermetic |
| `cargo test` | every PR, three OSes | Rust units, coded-status contracts |
| `ipc_tests/` (inside `cargo test`) | every PR, three OSes | a command's real handler behind `MockRuntime`: argument names, grants, ordering |
| `verify:shell-contracts` | every PR | every status code crossing IPC is *declared* — a drift guard, not a coverage score |
| `verify:design-tokens` | every PR | every bare `var(--lm-*)` names a token that exists — see below |
| `launch-smoke` / `overlay-smoke` | CI | the debug binary starts; on Windows, the overlay paints and passes clicks through |
| A person, before a release | by hand, on a Mac | the built app in a real window — see below |

Vitest runs on the Linux runner only (`ci.yml`'s `Frontend checks` job), so a Vitest case skipped on Linux runs in no CI job at all — two Ambilight
regression guards once sat there unseen. A platform-bound check belongs in `cargo test` or the smoke
job. The IPC tests have their own blind spots: `MockRuntime::available_monitors` is
`unimplemented!()`, so nothing reaching `list_displays` or `open_display_overlay` can run there, nor
anything past a bridge command's input guards (a real request, the OS keychain). A non-finite guard
cannot be reached over IPC either — NaN and infinity serialise to `null` and fail deserialisation
first — so test it as a unit test on the validator.

A test asserts an observable end state, not a call count read right after an async `act()`: the
count couples the test to how much async work has drained by then.

## The act() warning ratchet

React logs *"An update to X inside a test was not wrapped in act(...)"* when a component changes
state after the test stopped waiting for it. Each one is an assertion that may have run before the
component settled — a test that can pass against the wrong screen. `vitest.config.ts` appends
`scripts/verify/act-warning-ratchet.mjs` to the default reporters; it counts those warnings across
the run and fails it when the count exceeds `scripts/verify/act-warning-baseline.txt`. So CI's
ordinary `bun run test` step enforces it with no extra run.

The baseline may only go down. A count below it is printed (and annotated on GitHub), not failed:
a partial run always sees fewer, and the step sits inside a required check where a timing-dependent
miss must not turn a PR red. Lower the file by hand when a full run reports fewer. When it was
introduced the count was 122, all from three files of that time — `RoomMapEditor.test.tsx` (50),
`LightsSection.test.tsx` (48) and `DevicesPage.test.tsx` (formerly `DeviceSection.test.tsx`, 24) — and stable across worker counts.

Two ways it goes blind: a `--reporter` flag replaces the configured list and drops the ratchet with
it, and a test that stubs `console.error` swallows the warning before any reporter sees it.
Under an AI coding agent, vitest detects the agent and switches to its `minimal` reporter, which
prints no console output at all — the warnings are still counted, just not shown.

## Typed test doubles, and the untyped-mock ratchet

A bare `vi.fn()` is `Mock<Procedure>`, assignable to any function: a double on the Tauri boundary
can resolve a shape the backend never sends and the test still passes. On the command boundary use
`mockCommands({...})` from `src/test/mockCommands.ts` — its fixtures are typed by `CommandMap`, and
a command without a fixture rejects naming itself — or `invokeFromCommands({...})` as the
implementation of a mocked `invoke`. For a mocked bridge function, `vi.fn<typeof api.fn>()`.

Typing the boundary doubles (665 bare `vi.fn()` down to 383) found fixtures no backend could
produce: a `HUE_CREDENTIAL_OK` that no producer has ever emitted, runtime results without the fields
Rust always sends as `null`, a twin-overlay reply of `{ ok: true }`, a serial status of
`{ connected: true }`. `verify:untyped-mocks` (in `check:all`) counts the bare `vi.fn()` left under
`src/` and `mock/`, comments excluded, against `scripts/verify/untyped-mock-baseline.txt`.
The count is static, so it is exact: above the baseline fails, and below it fails until the file is
lowered. Callback props (`onChange: vi.fn()`) are only about a third of what remains.

## The quietest failure CSS has

A reference to an undefined custom property does not warn, does not fall back to
anything visible, and does not break the layout. The declaration is dropped and the
element renders as if the rule were never written.

The room-map zoom controls shipped styled entirely in `--lm-text-dim`, `--lm-text` and
`--lm-accent`. None of the three exists — the token layer is `--lm-ink-dim`, `--lm-ink`,
`--lm-amber` — so every colour on those buttons resolved to nothing, including
`focus-visible:outline-[color:var(--lm-accent)]`. The buttons still looked plausible, and the one
control group that exists for people who cannot use a wheel gesture had no visible focus ring.
Nothing failed, so nothing was noticed.

`verify:design-tokens` closes that. A typo'd token is the same class of bug as a typo'd i18n key,
and that already had a ratchet. A `var(--lm-x, fallback)` passes deliberately: the fallback is how
an author says "undefined here is intended", which is the right shape for a property set inline at
runtime like `--lm-fill`.

## Nobody opens the built app any more

**No check clicks through the finished app in a real window.** A WebdriverIO suite did, on macOS alone.
In three months of CI it never found a fault a user would have met, it broke on renamed controls, and it
took a second Mac runner for every pull request, so it was removed in December 2026. The launch smoke
starts the built program on all three systems and stops when the shell reports ready. Vitest and the dev
mock run the source, not the finished bundle, and the mock is mostly looked at in Chrome.

So this is looked at **by hand on a Mac before every release**
([`release-checklist.md`](release-checklist.md)), in the installed app:

- Lights, Devices, Room and System each open. Devices and Room are files of their own that load on
  first use, under the real content policy and window permissions.
- The switch between compact and full works from every page, and the choice is there after a restart.
- The 3D room and the panels over it look right in WebKit: two faults were seen only there, an amber
  outline round the whole room and coloured freckles in the light pools.

`bun run dev:mock` opened in Safari shows a furnished room in Apple's engine while the change is still
being made. It is the source and not the bundle, so it does not replace the look before a release.

## Which tool shows what

| To check | Use |
|---|---|
| Hover, focus-within, real pointer behaviour | the dev mock in a browser — below |
| A state that needs hardware you do not have | the dev mock |
| What the backend actually did | the Rust log — `docs/debugging.md` and the patterns it lists |
| A second window | a manual run, or the dev mock with `?window=<label>` |
| Window geometry, tray, native chrome | a manual run |

## The dev mock

`bun run dev:mock` serves the frontend to a real browser with every `invoke` answered from
fixtures; `bun run tauri:mock` does the same inside the Tauri window, where anything without a
fixture passes through to Rust. The browser branch is the complete one, and it is what makes hover,
focus-within and real pointer behaviour checkable at all — the cursor there is the OS cursor.

Nothing under `src/` may name `mock/`, which is what makes the ship-safety guarantee structural
rather than a matter of trusting tree-shaking; `verify:mock-not-shipped` asserts it and proves the
build guard by running into it; CI's build job then runs it with `--dist` against the frontend the
smoke binary embedded, so a sentinel that reached a real bundle fails there. The reverse direction is fine and deliberate: `mock/` imports
contract types, and `mock/hotplug.ts` imports two runtime singletons on purpose.

Four things about it are not obvious and each cost a cycle:

- **Fixtures are bound to the real command map.** `TypedHandlers` (`handlers/types.ts`) types every
  handler from `CommandMap` in `src/shared/contracts/ipc.ts` — the same table `invokeCommand` and
  the test helper `mockCommands` (`src/test/mockCommands.ts`) use — on both the args it reads and
  the value it returns. `handlers/index.ts` derives its coverage guard from the handler keys, so a
  new Rust command stops the mock compiling rather than answering `undefined` for a week. The
  first version was written from command names instead of DTOs and every shape was wrong in a way
  nothing caught; typing it from the map found four more (health-check and runtime results
  omitting fields Rust sends as `null`, and both notification commands answering shapes
  `notifications.rs` never sends).
- **Events are a third of the surface and none of them is an `invoke`.** The twin overlay, the
  tray menu, the update bar and the cross-window mode sync are all pushed from Rust.
  `mock/events.ts` drives them, sizing each frame from the live calibration rather than a constant
  so the twin cannot render a believable lie.
- **`shouldMockEvents` from `@tauri-apps/api/mocks` cannot unsubscribe.** `_unlisten` sends
  `{ event, eventId }` (`event.js:42`) while the mock's remover reads `args.id` (`mocks.js:120`),
  so `indexOf(undefined)` never matches and no listener is ever removed. The callback itself *was*
  unregistered, so every later emit logs `[TAURI] Couldn't find callback id …` — at 10 Hz against a
  component that remounts, hundreds a second into the console you are trying to read.
  `mock/eventBridge.ts` replaces it, browser-only, so passthrough still reaches Rust under
  `tauri:mock`.
- **A fixture that reports the world instead of the command lies about state.** The Hue stop
  fixture (then `stop_hue_stream`, now `stopHueStream` under the mock's `apply_outputs`) answered
  with whatever fault the world held, so against an unreachable bridge the stop returned the retry
  code, the app read that as a failed stop, kept Hue listed active and showed HUE
  STREAMING beside a "can't reach the bridge" notice. Rust's stop is local: it answers
  `HUE_STREAM_STOPPED` (or `HUE_STOP_TIMEOUT_PARTIAL` when its sender will not exit), never a
  bridge fault, and the runtime then sits Idle until the next start; the world's `hue.stopped` flag
  models that. Before trusting a contradiction seen only in the mock, check what the Rust command returns.

**A world edit is not always visible to the app, and the panel says which is which.** Every control
carries a `[live]` / `[revisit]` / `[reload]` badge. The serial connection is the sharp case: the
app hears of a cable only through Rust's announcements — the local-output registry, then the serial
port watcher — so a world edit that sends neither leaves the UI insisting the cable is still in.
`mock/localOutputs.ts` announces the registry whenever the world changes it, and `mock/hotplug.ts`
adds the watcher's event in Rust's order, which is what makes unplug, boot-time port rejection and
WLED binding reach the app at all.
