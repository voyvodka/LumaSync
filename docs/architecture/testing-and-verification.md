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
| The recording (`lighting_mode/recording_tests/`, inside `cargo test`) | every PR, three OSes | what every output is sent has not changed, byte for byte — see below |
| `verify:shell-contracts` | every PR | every status code crossing IPC is *declared* — a drift guard, not a coverage score |
| `verify:design-tokens` | every PR | every bare `var(--lm-*)` names a token that exists — see below |
| `launch-smoke` / `overlay-smoke` | CI | the debug binary starts; on Windows, the overlay paints and passes clicks through |
| A person, before a release | by hand, on a Mac | the built app in a real window — see below |
| The bench (`src-tauri/src/bench/`) | by hand, and the `Load report` job, **not required** | what the lights cost on one machine, and whether a change made them dearer — see below |

Vitest runs on the Linux runner only (`ci.yml`'s `Frontend checks` job), so a Vitest case skipped on Linux runs in no CI job at all — two Ambilight
regression guards once sat there unseen. A platform-bound check belongs in `cargo test` or the smoke
job. The IPC tests have their own blind spots: `MockRuntime::available_monitors` is
`unimplemented!()`, so nothing reaching `read_displays` can run there without a `TestDisplays` list in its place, nor
anything past a bridge command's input guards (a real request, the OS keychain). A non-finite guard
cannot be reached over IPC either — NaN and infinity serialise to `null` and fail deserialisation
first — so test it as a unit test on the validator.

A test asserts an observable end state, not a call count read right after an async `act()`: the
count couples the test to how much async work has drained by then.

## How a Rust test waits

**For the thing itself, never for a time.** A test may stand still at any line for as long as the
machine likes, and three machines with two or three slow cores run this suite on every pull request.
`src-tauri/src/test_wait.rs` holds what is needed:

- **`wait_until`, and `eventually` in async code,** look until something is true. What ends a wait that
  never comes true is a number of looks, not a time: a machine that stands still looks no more often.
- **A `Gate`** holds a fake up until the test opens it. "Off does not wait for the bridge" is then an
  order: Off answers while the bridge still stands at the gate.
- **`FAR_OFF`** is for a bound that must not be what ends a wait: a `recv_timeout`, a device's timeout
  the test is not about. It ends only a test whose code has come to wait it out.
- **Work that goes on after its caller has the answer** goes through `later`, which tests count, with the
  save of a drag that still moves. `Rig::wait_for_rest` waits until none is left, `Rig::wait_for_the_settings`
  until what runs was given what a window saved, `Rig::let_it_look` until something that finds the lights
  taken has looked and waits, `Rig::wait_in_the_queue` until so many stand in line for
  the turn, `Rig::let_the_worker_run` until the capture was read so many times. "Nothing more happens" is
  asserted after that.
- **Where the code takes a clock, the test moves it:** `SteppedTime` for the capture worker, tokio's
  paused one for the launch's waits, `ManualTime` for the capture's recovery, `AppLights::hurry` for the
  seconds an app is in front or gone, `RestorePace` and `Listening` for windows that are values. For a port that
  hangs the test says when its caller has waited long enough (`on_time_for_tests`), and every other port is
  waited for; one test (`a_port_that_hangs_is_given_up_on_by_the_clock`) waits for the real time.
- **A bridge that does not answer** hangs up at once (`Meets::Silence`): to the caller that is the same as
  its time running out. One test (`Meets::Stalls`) waits for the real time.

**A lower bound counts from before the first event.** A busy machine notes an event late, and one noted
late looks closer to the next than it was. The n-th request is therefore held to its slot from a moment
before the first, not to the one ahead of it.

**What a test must not do:** sleep and then assert; hold how long something took to an upper bound;
count what arrives within a time; measure between two arrivals; leave a worker, a thread or a static as
the next test should not find it. `Rig` fails the test that leaves a worker running. One that falls on a
slow machine is not given a longer sleep, a wider limit, a second try or `#[ignore]`. If the time is the
subject, the code gets it as a value.

**A guard that waits is proved both ways:** it holds on one core shared with a program that takes it in
bursts, and it fails once the line it guards is taken out. An assertion that nothing came passes for
nothing where the test does not know that it could have come.

Tests run one at a time, so one that only computes shares its cases out over the cores
(`side_by_side`). The crate is not optimised for tests: with `opt-level = 1` the picture tests took a
quarter of the time, and a fresh build of the tests, which every CI run makes, 172 seconds instead of 75.
`aws-lc-sys` alone is optimised, in the dev profile: every request to a fake bridge begins with a TLS
handshake, and the tables of the Hue areas make thousands. That costs a build without a cache 25 seconds.

## The recording of what the lights are sent

**A change that says it changes nothing for the lights has to leave every line of the recording as it
is.** `lighting_mode/recording_tests/recorded/` holds one file per set of outputs, with a line for each
packet, and `cargo test` plays the same scripts again and compares, once more with the 3D room looked at. A changed line is a fault, or it is
the change: then it is recorded again, and the pull request says why each of its lines is right.

```bash
cd src-tauri
cargo test --lib recording_tests                      # compare
cargo test --lib write_the_recording -- --ignored     # record again, then read the git diff
```

- **`timed`** runs the worker's own loop over a screen that stands still, moves at 20, 30 and 60
  pictures a second, cuts, goes dark and gets black bars, while brightness, correction, saturation,
  colour order and delay change; then an effect and a drawn test. WLED in both protocols with 60 and 600
  LEDs, both serial framings, two speeds, three and four bytes an LED, a warm white LED, Hue alone and
  beside a strip, two strips on different edges, and every effect but the one that follows the time of
  day. A line says when, in milliseconds, to whom, how many bytes, and two numbers for what is in them.
- **`commands`** goes through the app's commands: a solid colour, a retune, Off, a lock, a test and its
  end, changes of mode, a strip that is let go of, the quit. Its lines have an order and no time, with
  the switch-off of a WLED device and the start and stop of the Hue stream among them.

**Nothing in it waits for the machine.** `timed` has a clock that only the script moves. Time stands
still while the loop works, and how late a wake is follows from when it was due, not from how many wakes
came before: a clock read or a wait more moves no line. In `commands` a real worker runs, and how many of
its packets fall between two commands is chance, as is how often a held colour goes out again. Those are
told from what the commands send by the thread or the socket they come from and left out, and a test fails
when one of them follows a command's last packet, a black frame above all.

**On another system it is held to the light, not to the last bit.** `powf`, `cbrt` and their like come
from the system and round their last bit in their own way, and one byte in some hundred thousand then falls
on the other side of a step. So each file begins with a fingerprint of those functions. Where it is the
same, every byte has to be. Where it is not, time, receiver, length and the number of packets still have
to be equal, and the second number of a line, a sum that weighs each byte by its place, may be off by
four bytes that moved one step. Red and green swapped, an LED too few or a light a shade darker is found
either way. A change to the arithmetic is therefore proved on a computer that has the fingerprint, which
the recording says in its first line.

**A light with a thread of its own beside the outputs** adds wakes, and the late ones fall elsewhere. The same
script is then held to `Page::is_kept_by`: each output as many packets, no closer, and at the same moment the
same light.

**What it does not see:** when the serial writer puts a packet on the wire and how often a held solid
colour is repeated, because both wait on the machine's clock; the light that follows the time of day; and
what a device does with what it is sent.

## The bench

**What must hold everywhere is counted or run on a clock of its own; the bench only measures.**
Allocations, sends and the age of a frame are exact on any machine, so they are ordinary tests
(`capture-and-pipeline.md`, "Measuring the frame budget"). Time on a wall clock says something about
one quiet machine, so it is a report and never a check.

```bash
node scripts/perf/bench.mjs                              # this checkout
node scripts/perf/bench.mjs --base ../another-checkout   # two builds in turn, about ten minutes
cd src-tauri && cargo test --release --lib -- --ignored --nocapture --test-threads=1 bench_
```

- **`steps`** runs the production loop on a clock that jumps from wake to wake and times what lies
  between two waits: a frame's step for 164 and 300 LEDs over six drawn clips, the output step between
  frames, Hue's, an effect's, and a frame's with the 3D room looking on, apart for the steps that feed it. It also times the shrink at five screen sizes, and on Linux the X11 grab.
  The clips come from a seed (`clips.rs`), so no film and no desktop is kept in the repository.
- **`sends`** runs it on the machine's clock, with the real serial writer over a port as slow as a wire,
  the real WLED output to a socket on this machine and the real Hue loop without its DTLS. The picture
  turns from dark to light, and each output notes the first packet that shows it. On USB that is the
  packet's last byte, so 164 LEDs carry their 43 ms of wire.
- **`live`** measures from a pixel that changes: it flashes a square in the corner of the display and
  captures it. Windows only, and only when named (`--only live`), because somebody may be looking at
  that screen. It is an ignored test and not a hook of the running app, so it measures release code
  without a window, a tray or anybody's settings.
- **`tray`** (`cargo test --release --lib -- --ignored --nocapture tray_page`) hides and shows a real
  WebView2 page 50 times. The hidden page draws a new picture each time, and the window has to show
  that one: a blank window or an old picture fails it. It notes how long each opening took and the
  memory of the page's processes, for an empty page or for the app's own from
  `LUMASYNC_BENCH_PAGE=http://localhost:1420` and `bun run dev:mock`. The window stands beside the
  screens and takes no focus. Windows only, and not part of `bench.mjs`.

**A number counts only from a quiet machine, and the bench decides whether it was one.** A fixed piece
of work, the yardstick, runs between the measured ones. When its 95th percentile is more than a fifth
above its median, or other processes took more than a tenth of the processors, the report ends in
`NOISY` and gives no verdict. The second rule is there because a machine that is evenly busy slows
every run alike, which the yardstick cannot see. macOS does not say how busy it is through a file, so
there the yardstick decides alone.

**Two builds are measured in turn, never one after the other.** One round of each, twenty times, and
the difference is the median over the pairs: what slows the machine for a minute slows both. The
script ends with 1 only when a row takes more than `--limit` times as long (1.25 by default) and the
machine was quiet. Measuring one kind of wait after the other, while a build ran, once gave 16 ms
against 29 for two waits that are the same.

The `Load report` job (`perf.yml`) does this on the three systems: for a pull request with the label
`perf` against its base, once it is no draft, and every Monday for `main` against the week before. It turns red only at
twice the time on a quiet runner, uploads the numbers, and is no required check: a shared runner is
noise, and people learn to press "again".

What the program and its page use as a whole, with windows and a tray, is `scripts/perf/app-load.mjs`
([`debugging.md`](../debugging.md), "What the whole app costs").

The bench is a child of `lighting_mode`, mounted from `src/bench/`, because the types it drives are
private to it. A second program would see none of them, and would make a plain `cargo run` ambiguous.

## What the page does at rest

`mock/__tests__/restBudget.test.tsx` mounts the whole app on the mock's furnished world and lets ten
minutes pass on a fake clock. In either window it renders nothing, asks Rust for nothing and keeps one
timer, the next check for an update; Rust saying what it said before changes none of that. In the tray
the statistics' poll is gone too. The 3D room draws nothing over the same ten minutes
(`RoomView3D.test.tsx`). Nothing of the page is doubled there, so a poll, a timer or a render added
anywhere in it fails the test. If one is meant to run at rest, it belongs in the test by name.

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
| A second window | a manual run, or the dev mock with `?window=<label>`, which opens the preview its windows belong to |
| Window geometry, tray, native chrome | a manual run; `cargo test --lib -- --ignored a_real_window` puts a real frame beside the icon and back |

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
  so the twin cannot render a believable lie. The strips' colours in the 3D room come the other way, on
  the page's own channel (`mock/roomLights.ts`): a moving film for Ambilight, the effect along each strip
  (Breathe, Candle and Scanner in how lit each LED is), Solid once, for every strip that is lit. The panel's "Room colours", or `?picture=still`, holds the film.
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
