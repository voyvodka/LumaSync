# Contracts, IPC, and persisted state

How the TypeScript and Rust halves agree on anything, and what survives a restart.

## Decisions

**Contract-first, always.** Every shape crossing the boundary is defined in
`src/shared/contracts/` **before** implementation. That directory is the source of truth — work
from it rather than from any summary, including this one. Run `bun run verify:shell-contracts` after
touching either side; it checks that Rust handlers match the frontend definitions.

**One typed command table.** `CommandMap` in `src/shared/contracts/ipc.ts` gives every command the
contracts declare its `args` (the object `invoke()` sends, keyed by the Rust parameter names) and
its `result`. Two type-level guards hold it equal to the `*_COMMANDS` maps in both directions.
Bridges call `invokeCommand` (`src/shared/ipcApi.ts`), never `invoke`, so a misspelt command, a
payload key the handler never reads, or a result typed against the wrong shape is a compile error.
A bridge that wants an injectable transport takes a `CommandInvoker` — one type for every bridge —
and tests hand it `mockCommands({...})` from `src/test/mockCommands.ts`, typed by the same map; the
dev mock's `TypedHandlers` is too. The table is type-only on purpose: `verify:window-grants` reads
every `*_COMMANDS.X` a window's live code names, so a runtime import of the whole table would make
every window look like it invokes every command. Every `Serialize` struct that reaches the
frontend has a same-named (or aliased) contract interface; the verifier's unpaired-struct ratchet
is empty and a new unpaired struct fails. A struct that only ever *enters* Rust derives
`Deserialize` alone.

**Presence parity is not nullability parity.** The verifier also checks each paired field three
ways: an `Option` without `skip_serializing_if` is always on the wire, as `null`, so the TS type must
admit `null`; a skipped `Option` can be absent, so the TS field must be `?:`; a non-`Option` without
`#[serde(default)]` is always sent, so it must not be `?:`. The presence-only check it replaced let
`details?: string` sit against a wire that always sent `null`, and six call sites grew `?? undefined`
shims around it; pairing also used to skip a struct whose name did not match, silently dropping the
whole `*Payload` convention. The rules catch a TS type that is too narrow, not one that is too broad:
`?: T | null` on an always-present `Option` still passes.

**One command per verb.** Create, update and remove are separate commands, never one
`manage_x(action, payload)` dispatcher. A command name maps to its status codes one to one, which is
what the drift guard checks; a dispatcher moves the discriminator into the request's `action`, and
the status code belongs on the response.

**Rust re-validates what it sizes from.** `check_mode_config` (`lighting_mode/config_check.rs`) and
`LedCalibrationConfig::validate` refuse a calibration whose counts do not add up, that holds more
than `MAX_TOTAL_LEDS`, or that names an unknown enum value or target. The payload can come from a
hand-edited `shell-state.json` or an older build, not only through the frontend normaliser, and a
bad one would otherwise size an allocation directly. The cost is two bounds to keep in step:
`LED_CALIBRATION_MAX_TOTAL_LEDS` in TypeScript and `MAX_TOTAL_LEDS` in Rust.

**Coded status, never a bare string.** A command returns a stable machine-readable status code
alongside the human-readable message. Never a bare string error, and never a code invented at the
call site — a code that exists in one place cannot be handled, translated, or searched for.

**One status envelope, parameterised by a wire union.** `CommandStatusOf<TCode>` in
`src/shared/contracts/status.ts` is the only coded-status shape; each domain aliases it with its
own union. Its one Rust mirror is `CommandStatus` in `src-tauri/src/commands/status.rs`, and the
verifier fails on any second struct carrying exactly `code`, `message` and `details`: four
per-module copies once drifted apart on their derives while the TS side typed one of them as
`details?: string` against a wire that always sends `null`. `TCode` is always the *wire* union — exactly the set the Rust producer puts on that
shape, no more. Codes the frontend mints (a transport rejection, a synthesised "no command ran")
live in a separate union that widens the wire one at the consumer holding both, so a
frontend-invented code can never pose as something the backend can send. `SerialHealthStepWireCode`
/ `SerialHealthStepCode` and `HueOnboardingWireStatusCode` / `HueOnboardingStatus` (the latter in
`features/hue/model/onboardingStatusCodes.ts`) are the two worked examples. `SomeCode | string` is banned outright: it reads as typed and admits everything,
which is harder to spot than a bare `string`.

**Failures are never swallowed.** An empty `catch {}` is a defect here, not a shortcut. Log with
the `[LumaSync]` prefix. A `catch` whose body is only a comment or a fallback `return` is the same
defect, and a grep for `catch {}` misses it: a logged error reaches the log file through the
`main.tsx` console bridge, a swallowed one is gone. The few deliberate exceptions state their
reason inline.

**A rejection is read once, by `parseCommandError` in `shared/contracts/status.ts`.** Every
`Result<_, String>` command rejects with a bare string, by convention `"CODE: context"`. The
frontend used to read it a dozen ways: `modeApi` expected an object with `.code`, so every string
became `UNKNOWN` with a placeholder message and nothing in the log; `x instanceof Error ? x.message
: String(x)` turned that thrown `ModeApiError` object into `"[object Object]"`. The parser takes a
string, an `Error` or a structured `{ code, message, details }`, and never serialises an object
without a `message` — a transport failure must not echo a payload that holds credentials. Its
`message` and `details` are raw backend text and can carry a bridge's response body, so they are
rendered only as text nodes, never as a `<Trans>` value: i18n runs with `escapeValue: false`, and
`<Trans>` parses its interpolated string for tags. `transValues.test.ts` allowlists the keys a
`<Trans values>` may use. In Rust, return coded context through a status object or
`Result<_, String>`. For invalid external input, prefer an explicit fallback value over a silent
default — a silent default hides the fact that the input was wrong.

**State persists in `shell-state.json`, and Rust owns the file.** It sits in the app data
directory: `~/Library/Application Support/com.lumasync.app/` on macOS, `%APPDATA%\com.lumasync.app\`
on Windows, `~/.local/share/com.lumasync.app/` on Linux. `ShellStateStore` in
`src-tauri/src/commands/shell_state.rs` is the only thing that reads or writes it; see
[Shell-state ownership](#shell-state-ownership) below.

**All frontend reads and writes go through the `shellStore.ts` facade**, and shape changes go
through `migrations.ts`. A released step runs copies of the helpers it shipped with
(`cubeZonesV12.ts`, `frozenHueSteps.ts`), never live feature code; `7 → 8` is the exception,
because `stripsFromLegacy` is held to Rust's reading by a parity fixture. Stored keys follow `ShellState` in `shell.ts`.

**Import layers are lint-enforced.** `biome.json` (`noRestrictedImports`, run by `bun run lint`)
holds four rules. `@tauri-apps/*` is imported only by a feature's `*Api.ts` bridge and
`shared/ipcApi.ts` (the typed `invoke`), plus `main.tsx` (the log bridge and window-label routing, before any feature loads),
the main window's driver — `shell/windowLifecycle.ts`, `windowGeometry.ts` and `windowAnimator.ts`
(boot, geometry and the mode resize; the store they share with `shellStore`,
`persistence/windowShellState.ts`, goes through `persistence/shellStateApi.ts`, so `persistence`
imports nothing from `shell`) — and `tray/trayController.ts` (tray events
and autostart) — a component or hook that wants the window, an event or a plugin goes through a
bridge, so a test can mock one module and a capability audit has one caller to read. Events use a
`*EventsApi.ts` beside the command bridge. `plugin-store` is gone — Rust owns the file — and stays
banned so it cannot come back beside `shellStore`; `plugin-fs` and `plugin-dialog` are imported only
by `room-map/roomMapFilesApi.ts`. `shared/ipcApi.ts` itself is imported only by a feature's `*Api.ts`. And
`src/shared/**` never imports `src/features/**`: a type both need moves into `shared/contracts/`,
which is why the lighting-mode contract is `shared/contracts/mode.ts`. Tests are exempt. **An
override in `biome.json` replaces the one before it, it does not add to it**, so a new one repeats every
ban that should still hold for its files.

**i18n keys are stable and scoped by feature.** EN and TR move together — a locale-parity test
enforces it, so a key added to one and not the other fails the suite. `check:i18n`
(`scripts/verify/i18n-keys.mjs`) ratchets orphans. Tests do not count as usage, so a key only a test mentions is an orphan, and a `` t(`prefix.${x}`) `` site references
only the children its contract value set can produce — so a key whose value left the contract turns
orphan instead of hiding under the prefix, and a contract value with no message fails. Neither
check can see a hardcoded string: an English literal in JSX has no key in either locale, so parity
and `check:i18n` both pass. Catching it is review's job. Unit glyphs (`LED`, `m`, `°`, `W`) stay
literal on purpose: they read the same in every language we have. German and French may lack a key
and read it in English ([`languages.md`](languages.md)).

**A decimal is shown through `formatNumber`** (`shared/lib/formatNumber.ts`), never `toFixed` or a bare
`Intl.NumberFormat`: about twenty places wrote a point beside others that wrote Turkish's comma. It reads the
interface's language, not the system's, and rounds as `roundTo` does, so a field shows the number it would
save. SVG paths, shaders and React keys keep `toFixed`.

Catalogues are TypeScript modules, one per namespace (`src/locales/<lang>/<ns>.ts`), not JSON. TR is
typed `Catalogue<typeof en…>` and `CustomTypeOptions` types `t()`, so a missing, extra or misspelt
key is a compile error; JSON gives none of that, and its one advantage, loading one language at a
time, the modules keep through `LOCALE_LOADERS`. Keys are colon-qualified from a bare
`useTranslation()`, one call style everywhere, which is why the type-level `defaultNS` is the whole
namespace registry (`src/types/i18next.d.ts`): a single default would reject every cross-namespace
call. `fallbackNS` is deliberately unset, so a missing key reaches `missingKeyHandler` instead of
being rescued from a sibling namespace. The runtime parity test stays despite the types, because a
type cannot see an empty string.

## Shell-state ownership

Until this design every webview opened `shell-state.json` through `@tauri-apps/plugin-store` and
saved with a read-modify-write of the whole blob, serialised only by a JS queue inside that one
webview. The main window and a second one could each read the same snapshot and write it
back, and the later write reverted the earlier one's fields. Rust read the file raw in five
places, and the plugin wrote it with a plain `fs::write` — a crash mid-write left a truncated
file, which the plugin then silently replaced with the defaults on the next save.

**One owner.** `ShellStateStore` (`src-tauri/src/commands/shell_state.rs`, managed state) loads
the file once, lazily, and holds the parsed object in memory behind one mutex. That copy is the
authority: every write goes through it, and every Rust reader (`lighting_mode`'s calibration,
ambilight and output-stamp fallbacks, the display aspect, `updater`'s channel)
takes a typed accessor on a `PersistedShellState` snapshot instead of opening the file.
The key names Rust reads are spelled once, in that module.

**Three commands, declared in `SHELL_COMMANDS`.**

- `get_shell_state` → `{ state, revision }`. `state` is `null` when nothing was ever stored.
  `revision` counts accepted writes since the process started; it only means something to a
  later `replace_shell_state`.
- `patch_shell_state({ set, remove, writerId })` merges top-level keys under the mutex, writes,
  and emits `shell://state-changed`. `remove` exists because the old write path dropped a key
  whose partial value was `undefined` (`{ ...current, ...partial }` serialised through JSON), and
  callers rely on that: clearing `hueAppKey`/`hueClientKey` once the keychain holds them.
  `invoke` would drop an `undefined` silently,
  so the bridge moves those keys into `remove`. Losing that would leave a plaintext Hue key on
  disk.
- `replace_shell_state({ state, expectedRevision, writerId })` swaps the whole object only if no
  write landed since the caller's `get_shell_state`; otherwise it answers `applied: false` and
  writes nothing.

**No half of a character reaches the file.** An emoji is two units to the window, and `slice` or `maxLength` can cut
between them; serde_json refuses a message with such a half in it, whole. The writer keeps what it could not save, so
from one name on nothing of the rooms could be saved until a restart. Names are cut by `cutText` (`shared/lib/wholeText.ts`), which counts as
Rust does. The last gate is `wellFormed` in `saveShellState` and `updateShellState`, the only two ways a window writes the
file: it takes out what is left of a half, wherever it came from. The file doubles of the tests refuse one as Rust does
(`src/test/illFormedText.ts`).

**Two keys are Rust's alone: `lights` and `lightsUnread`** ("Brand lights have a key of their own"). A patch that
names one is refused whole with `SHELL_STATE_KEY_REFUSED`, and a replace puts both back as they are stored before it
looks for what changed. `ShellState` names neither, so no window writes them by intent. But a window that saves back
the whole object it read would otherwise undo whatever Rust wrote into them since.

**Migration write-back uses `replace_shell_state`, not a patch.** `loadShellState` still migrates in
TypeScript. When the stored `schemaVersion` is behind, it replaces the object, guarded by the
revision it read. On a conflict it reads again and re-migrates the fresh state, up to three
attempts. Two cheaper guards were rejected. A compare-and-swap on `schemaVersion` misses exactly
the race that matters: a concurrent patch leaves the version alone, so it would be overwritten.
Patching only the migrated keys cannot delete the legacy keys a step removes, and a step rewrites
`roomMap`, which another window may have just patched. A failed write-back is logged and is not
fatal: the migrated object is still returned, and the next load retries. A window over the real screen has no
grant for `replace_shell_state`, and it must still boot.

**Rooms take two keys, and both go in one write.** `roomMap` is the open room, for every reader in either
language; `roomLayouts` lists all of them by id and holds the config of the ones not open. A switch moves
one out of the list and the other in, so it is one `shellStore.update` returning both keys. A room's own
entry carries no config while it is open, and `normalizeRoomLayouts` drops one it finds there: `roomMap` is
the truth. `roomMap.laidOut` is optional and additive, with no schema step: absent reads as a room worked
on, and Rust passes it through (`room-map.md`, "Several rooms are kept"). So is a list entry's `number`, which
of its name a room is: absent or unreadable, the list says it. So are a placement's `lightKey` and a room's
`hueLightsAside`: without a key a light is matched by its `channelId` until the next read of its area, and an empty
one says that read found no light for it (`room-map.md`, "A place follows its light").

**A third key holds rooms nobody sees: `roomCopies`,** what takes a change from outside the editor back
(`room-map.md`, "What was done from outside can be taken back"). Optional and additive, gone with its last record.
Each reader takes it through `normalizeRoomCopies`: a copy without a readable room is left out, other damage costs
itself, an unknown field stays and the list is never cut. A schema step that changes the shape of a room changes it
in there too, or `migration.roomCopies.test.ts` fails. The file holds at most 36 rooms so, under a megabyte with the
fullest ones, and is written whole as before.

**`shellStore.update` is the read-modify-write for a nested key.** A patch replaces a top-level
key whole, so load-then-save of `roomMap` reverts any field another window or Rust wrote into it
between the read and the save. `update(fn)` reads with `get_shell_state`, applies the partial `fn`
derives from that state, and writes with `replace_shell_state` guarded by the revision it read; on a
conflict it re-reads and re-runs `fn`, up to five attempts, then rejects. It runs in the window's
write queue, and its listeners hear the partial once, as for a save. Main window only, like the
migration write-back. The Devices → USB roster writes and the Devices channel map's placement writes use it.
`verify:shell-contracts` refuses a `save` naming `roomMap`, `roomLayouts`, `roomCopies`, `hueBridgeSyncedPositions`
or `ledStrips`.

**`shell://state-changed` carries `{ set, remove, revision, writerId }` to every window.** The
facade feeds it to `onShellStateSaved` listeners, so a save by another writer reaches the main
window's listeners too. Rust writes through the same store and the same event
(`shell_state::patch_from_rust`, writer id `rust`, which no window holds as its own) — the
lighting transaction saves `lastOutputTargets` and `lightingMode` that way, and nothing is applied for it;
a light changed by its id is applied (`update_as_user`, "One light is changed by its id"). A window's own write is delivered in-window as soon as the patch resolves,
as before, and its echo is dropped by `writerId`. Reads need no event: every `loadShellState`
asks Rust, so no window holds a stale copy of the file.

**The per-window write queue stays.** Commands run on the async runtime, so two invokes from one
webview are not ordered with each other. The queue keeps a window's patches in the order it issued
them. It no longer protects the merge; the Rust mutex does.

**Atomic writes, one `.bak`.** The new file is written to `shell-state.json.<pid>.tmp`, fsynced,
and renamed over the original. On Unix the directory is fsynced after the rename. Before the
rename, the file being replaced is copied to `shell-state.json.bak` through the same temp-and-
rename step, but only if it was itself good: loaded cleanly or written by us. A corrupt original
is never rotated into `.bak`, where it would destroy the last good copy. Nothing wrote a `.bak`
before this — plugin-store 2.4.5 `save` is a bare `fs::write`.

**Loading never fails.** A missing file is an empty state. Deleting the file is how a user
resets, so a missing file does not fall back to `.bak`. A file that is unreadable, is not JSON,
or holds a non-object under `shell-state` is logged, copied aside to `shell-state.json.corrupt`
for diagnosis, and replaced in memory by `.bak`. If `.bak` is also missing or bad, the state
starts empty and an error is logged.

A file that is there and cannot be read (a scanner or a backup has it) is tried again for two seconds. After
that the run begins from `.bak` or empty, and nothing is written over the file: on the first launch after an
update from 1.5.4 there is no `.bak`, and the first save would replace the only copy. Every save of that run is
refused with `SHELL_STATE_WRITE_FAILED`, also once the file can be read, and the next launch has the settings
back; it is not taken over midway, since the windows already hold the state of an empty start. The snapshot says
`isUnread`, and the shell asks for a restart in a notice that stays. The file is not moved aside to let the app
save: under another name nothing would read it again, and the settings begun meanwhile would hide that it is there.

**One bad number costs that number.** Inside `lightingMode` each payload reads field by field, as the
normalisers in `mode.ts` do, and one that is no object is absent. The kind and the other payloads stay.

**One copy from before the first upgrade, for the way back.** An older build opens a newer file
without complaint but reads only part of it: 1.5.4 finds no Hue pairing, takes the strip as it was on
the day of the upgrade, and its Room tab fails on a kind of furniture it does not know. So the
first write that raises `schemaVersion` first puts the state as this run found it on disk in
`shell-state.before-upgrade.json` (`keep_pre_upgrade_copy`), through the same temp-and-rename step. Not
the state it replaces: Rust writes before the window has loaded and upgraded the settings, the chosen
display's id as it reads now among them, and 1.5.4 finds the display by no other id than its own. The
file is written once: a later upgrade finds it there and leaves it, so it always holds what the oldest
build wrote. `hueAppKey` and `hueClientKey` are left out, because nothing ever deletes the copy and a
key must not outlive its move to the keychain; the bridge has to be paired again after going back. A
new install's first writes carry no version, and raising that one is not an upgrade (`as_found` is
empty). To go back: quit the app, put the copy in the place of `shell-state.json`,
install the older build.

**A visit to an older build is taken over on the next load.** An older build leaves `schemaVersion`
as it finds it and writes its own shapes behind it, so after a visit to 1.5.4 its zones, region choices
and lights without an area stayed unread, and a key from pairing again stayed in the file in the
clear. Every build up to schema 6 merges `startupEnabled: false` into each save and this one never
writes it, so that key in a file at the current version is the sign. `adoptOlderBuildWrites` then runs
the steps that change nothing in a current state, and drops `credentialStorageBackend` when both keys
are in the clear so the normal move to the keychain takes the new pair. It skips `10 → 11`, which
would reset every zone's height, and leaves the strips as this version stored them. An open room laid
out from a template is marked `edited`: that build can furnish it and knows nothing of the mark, and
without it the next template would take the room's place. The template's id stays, since it names the room.
A visit there touches the open room alone; the rooms in `roomLayouts` and `roomCopies` ride along unread. No
released build prunes images, so a floor plan only a copy names is there on return; a build between the prune and
`roomCopies` would delete it, which is why the key has to be in the first public build with the prune. An area
made again over there keeps its old id in all of these, and its places are not found again. A build that has
schema 12 but not `laidOut` would edit a room without the mark and without a sign of its visit, so the
field has to be in the first public build with that version.

**The format on disk did not change.** It is `{"shell-state": {...}}`, pretty-printed, exactly
what `serde_json::to_vec_pretty` of plugin-store's map produced. Any other top-level key is
carried through untouched. A downgrade to a plugin-store release reads the file as it always did
and ignores `.bak` and `.corrupt`. The first launch after an upgrade reads the plugin-era file
unchanged.

**One process per file.** The mutex serialises writers inside one process. Release builds are
single-instance. Two debug instances each keep their own copy, and the last one to write wins on
disk, as before.

**Preferences Rust acts on are reverted when their save fails.** Settings preferences live in one
store (`persistence/preferences.ts`): flat top-level keys, each with a resolver in `contracts/shell.ts`
that turns an absent or unknown value into the default. Most only change what a window draws and
hold for the session even when a save fails. Seven are also read by Rust off disk —
`updateChannel` (the update feed), `uiZoom` (the webview zoom, applied from `window_wrote` and at
setup), `closeAction` (the main window's `CloseRequested` quits through the shutdown coordinator),
`notifications` (`show_notification` answers `suppressed`), `launchLights` (the boot restore
starts Off, only while nothing runs, so a reload keeps lights the user has on), `awayLights`
(`"keep"` leaves the lights on while the computer is locked, asleep or dark) and
`lightingIntensityPreset` (Ambilight's smoothing, stamped onto the mode as it is applied; saved while an
app's Ambilight runs it goes to that run and not to the file, `lighting-transaction.md`). Those revert on a
failed save (`READ_BY_RUST`), and each has a Rust accessor in `shell_state.rs`. The way back is the
value last known to be stored, not the one on show before the change: that one may be an unsaved
choice or a slider's preview. For `uiZoom`,
`closeAction`, `notifications`, `launchLights` and `awayLights` the accessor's test uses the same
inputs as `shellPreferences.test.ts`, so both sides read a stored value alike.

**The local output is stored as strips (schema 8).** A strip is one run of LEDs behind one
controller, with its transport, hardware (firmware profile, chip, colour order), layout and colour
correction (`contracts/strips.ts`), stored as `ledStrips`. Every reader goes through the primary
strip (the first enabled one, else the first, of those whose transport this build knows) or the saved transport of each kind (`stripSelectors.ts`); Rust
through the `PersistedShellState` accessors.

- **Reading.** Stored strips are read leniently on both sides — `readStoredStrips` and
  `strips_from_stored`, held together by `storedStrips.parity.json` — and a valid value is kept as
  the object it was, so fields a later schema-8 build adds survive an older build's write. A
  transport of a kind this build does not know is kept too, and read by nothing.
- **The six v7 keys are frozen, not deleted.** `lastSuccessfulPort`, `lastWledSink`,
  `ledCalibration`, `firmwareProfile`, `selectedChipType` and `ledColorOrder` stay on disk and are
  never written again, so a v7 build still boots on them; a setting changed since is lost to it.
  They live in `LegacyV7StripKeys`, which only the derivation and the migration may import
  (`verify:shell-contracts` checks it). A file with no `ledStrips` — never migrated, or `null` — is
  read through them by `stripsFromLegacy` / `strips_from_legacy` (`legacyStrips.parity.json`).
- **`ledStrips` is not in `DEFAULT_SHELL_STATE`**, because absent means "read the legacy keys".
  The 7 → 8 step writes it always (`[]` included) and keeps a list already there: Rust writes one
  before any window migrates when a WLED device is forgotten, and deriving again from the frozen
  keys would bring the device back.
- **Writes are read-modify-writes.** The frontend writes through `stripWrites.ts` inside
  `shellStore.update`; Rust through `update_from_rust`, which runs its edit under the store lock
  and announces the top-level diff. Colour correction is written to the global key and the primary
  strip's copy together — one plan still corrects Hue and the strip — and never creates a strip:
  a Hue-only install has none.
- **A strip's `name` is the user's, and optional.** Absent, the UI names the strip after its device
  (the port's product name, "USB strip", "WLED <ip>"), so the name follows a controller swap until
  the user picks one. `update_light` finds the strip by id and writes nothing when none has it — a
  rename never lands on the primary strip or creates one — trims, caps at 40 code points, and a
  blank rename deletes the field. Readers keep a stored name as written and drop only a blank or
  non-string one, on both sides (the parity fixture pins it). The name belongs to the run of LEDs,
  like its layout: it survives a change of transport and a forgotten WLED device. Rust reads it and
  never writes it, and a rename is not among the fields that restart a running mode. No schema step:
  an absent field is the old meaning.
- **A strip's saved speed is not the speed it is sent at.** `hardware.serialBaud` stays saved whatever
  the firmware profile is and is used with Adalight alone; a LumaSync v1 firmware listens at 115,200
  and would stay dark at any other. `effective_serial_baud` (`led_output/wire.rs`) and `serialBaudOf`
  (`stripSelectors.ts`) are the one rule in each language, held together by
  `stripHardware.parity.json`. The mode carries the speed and `whiteTone` of the strip it is for in
  `saved_hardware`, stamped by `stamp_stand_in`: it is never on the wire, never saved with the mode,
  and part of `worker_identity` only for a mode that drives `usb`. A speed or tone this build does not
  know stays in the file and reads as the default.
- **A strip's `tape` says what the strip itself is**: `leds` on the whole of it, `ledsPerMeter`, and how it lies
  where that is not once round: `laps: 2` where the leftover goes round again, `rows` where all of it lies to and
  fro (`device-output.md`, "How a strip is laid"). `layout` goes on saying which LEDs light the first time round;
  under `rows` it is kept for its first LED and its way, and for a build that does not know the field. It lies beside the layout and not in it, since an older build checks a layout's
  counts against its total and a strip that fails there gets no light. What is left over is worked out from the
  two and never stored. No schema step: absent is the old meaning, and a build that does not know the field
  carries it along. A part that is no whole number in its range is ignored alone and stays in the file
  (`StripTape::from_stored`); `update_light` refuses it. What the light is made from is its `light_part`: the
  LEDs, the laps or rows, and the density with a second lap alone, which it makes shorter. That part goes with the mode
  in `saved_hardware`, as the speed does, so typing a density relights nothing.
- **A `ledStrips` save is named by what it changed.** The settings refresh reads key names, and one
  key for every strip field would restart the mode on each LED Setup step. `window_wrote` compares
  the primary strip before and after the write and passes `ledCalibration`, `firmwareProfile`,
  `selectedChipType` or `ledColorOrder` for the fields that moved (`primary_strip_changes`), and
  `ledStrips:hardware` for the speed, the white tone and the tape, which never had a key of their own, so
  the calibration fast path holds (`lighting-transaction.md`, "Settings refresh").

**Brand lights have a key of their own.** A light of any brand but the strips', WLED's and Hue's is a row of
`lights.rows`, which Rust alone writes (`lights/brand_rows.rs`). Which brands are offered stands in the driver crate.
A row of one that is not is kept safe for the build that wrote it.

- *A list Rust alone writes has no step.* No key of today changes its meaning, and builds that do not know `lights`
  carry it: 1.5.4 and the 1.5.5 candidates save the whole object back, later ones write key by key, and the migration
  passes on what it does not name. An older build lights the strips and Hue as it finds them. So there is no schema
  step and no copy, which an older build could not read anyway.
- *What this build does not know in the list stays.* A rename and a forget touch their row alone. A row without an
  `id` of its own (none, blank, `hue`, a strip's, or that of a row before it) is kept and not listed, since no command
  could name it.
- *A brand this build does not know* is `newerVersion`; one it knows and does not offer is `notOffered`. A strip, a
  WLED device or Hue in this list was moved there by a later build, and is `newerVersion` too. The list ends at 32 lights,
  strips and Hue counted, and a row behind that is `notOffered` as well. Each crosses with
  `on: false` whatever is stored, so it counts in no `lightsOn`; it has no switch, and a choice that names it is
  refused ("Switching a light"). It can be renamed and forgotten.
- *A light's key* is in the keychain, and its row has the key's name alone (`keyRef`). See "A light's key" below.
- *`lights` that is no object, or `rows` that is no array,* reads as no brand lights. The first write adds it to
  the list under `lightsUnread` and begins a new one, so a second accident does not cost what the first left.
- *`took`* is written with every list. It is empty until the strips move into it, and says then that they have.

**A light's key** is what it gives to whoever presses its button (`lights/keys.rs`, `lights/pairing.rs`).

- *It stands in the keychain and nowhere else*, under a random name of its own (`light:<name>`): not in the file, the
  log, an event, a `Debug` or a report. Without a keychain a light that needs one is not added
  (`LIGHT_SECRET_NOT_SAVED`). Hue keeps its keys in the file there, since it did before there was a keychain; nothing
  new does.
- *`pair_light` waits for a minute* and names what was found or a light in the list. A found light's key stays in
  memory, with the search, and is written when the light is added: the key first, then the row, and a write that fails
  takes the key out again. A light in the list gets its new key at once.
- *A key's name is in the file before the key is in the keychain*, among `lights.oldKeys`, and the write of the row
  takes it out. An app that ends in between would leave a key behind that nothing names. A keychain that is not there
  has deleted nothing and does not know whether a key was there, so neither is taken from it (`keychainLocked`).
- *A key that comes late is thrown away*: a light in the list is given it only while its row has the key it had when it
  was asked, or the row could be another device by then.
- *A new key never overwrites an old one.* It gets a new name, and the old name goes into `lights.oldKeys`, as that of
  a forgotten light does. The key is deleted when the thread that may need it has ended (`Hosted::when_over`), since a
  light is put back with it for up to 30 s. A name that is left there, because the app ended first, goes at the next
  start; one that a row still has is not deleted, whatever the list says.
- *A pairing ends with the search and with the page*: nobody is there to press.

`lightBrands.json` has every brand by the name it has in the driver crate, and Hue: how it is called, what it looks
like, how it is reached and what it asks for. Both languages read it. Rust tests hold its names to the crate's, and
what it asks for to what each driver reads of its setup.
Whether the app offers a brand stands in the crate alone and crosses as `offered` beside the list. `brandRows` in
`lights.json` holds the reading and the two writes for Rust and for the dev mock.

**A brand light has a thread** (`lights/roster.rs`). A row that is offered and says where its light is becomes a
`LightSpec` for the host ([`light-host.md`](light-host.md)) and a `DrivenLight` for the turns
([`lighting-transaction.md`](lighting-transaction.md), "What a light with a thread of its own is told").

- *The threads follow the file.* `follow_rows` runs in every write of a key the list is read from, under the
  store's lock, so in the order of the writes. **It waits for no light**, because a light's thread takes that lock too:
  it asks whether its port is a strip's. The locks go one way, the store's, the roster's, `Driven`'s, the host's.
- *What a change costs.* A thread is started anew for what it was started with: brand, address, USB device, part, key,
  hardware, settings, the total of the layout. It gets its light's last word at once. A place alone (`sides`)
  keeps the thread. Both end in `LIGHT_ROWS_CHANGED`, never in `lights`: every count a lamp reports is a write of `lights`
  and would restart the worker. A name, what an Off does to it and what it said itself cost neither. A switch has a turn of its own.
- *What a light says of itself* (`known`, the first `identity`, a new address, the socket) is written by `learn`, after
  the list was read, on a thread that may wait for the disk, and once in five seconds at most. Silence takes nothing
  back, and nothing is written into a row that is another light by now. An address or a cable the light itself moved to is
  no change of its row.
- *Where it is.* Its place in the open room counts first (`room-map.md`, "A light of another brand stands as a Hue lamp
  does"), but for the strip behind the screen that has a layout or sides. Then `layout`, then `sides`, and with none of
  them it is one colour in all its zones. The row does not say it: `inRoom` is read from the room. A lamp
  and panels do not run along an edge, so a side means the quarter of the picture there. Which of these a light is, it
  says itself, so its place can change with the first answer, and then what runs is applied again.
- *The journal is cleaned once*, at the start, by the ids of every row, whoever drives it. **Not where the list is missing
  or cannot be read,** nor where it was begun anew beside `lightsUnread`, nor where the settings came out of `.bak`: a
  list that lacks a lamp by accident would throw away how that lamp was before a crash.
- *A plug that is out and in.* Its thread does not look again by itself, since a board that hangs is listed all the
  while. The port watcher tells it (`ports_listed`) when its port comes, and once when it stands there unplugged with its
  port listed, which is a plug that was quicker than the watcher. HID devices are told alike, and which
  of them is the light says the rule by which the host opens one (`hid.rs`). They are asked for only while a light of the list is one,
  beside the watcher, since one that hangs holds up the list. A list that does not come says nothing.

**In the window such a light is no strip.** `kindOf` calls it `brand`, so it has no layout, no place in the room and is
never the strip that a setting without a name applies to (`stripRows`). **Until the user names it, it is called what
`called` says** (`lights/list.rs`), in the windows and in the tray alike: one of several on a device by its own name
("Logitech G915"), any other by its maker, and a controller nobody made for this by the firmware the user said it runs
(`variants` in `lightBrands.json`: "ESPHome", "Tasmota"). Two that are called the same are numbered (`ordinalsOf`,
`numbered` in `tray/menu.rs`). What else is known of it stands beside its name: whose a part is, or what a light calls
itself. It counts neither as a light that is switched off, which would leave "switch one on" with nothing to press,
nor as one the app could light: with no other light the way on is to add one.

**The list of lights.** `get_lights` (`src-tauri/src/lights/`, contract `lights.ts`) answers every light
the app has as one row with an id, whatever drives it and whatever key it is saved under: the strips and
WLED devices of `ledStrips`, the brand lights of `lights`, and Hue as `"hue"`. Each row says how the light is, in one of a few states
and, where it is not lit, one reason free of brands. The windows had each worked that out for themselves,
from the registry, the lighting snapshot, the Hue health and the file, and a second strip would have meant
one more rule in each.

- **Nothing is stored.** The list is made from the keys there are, each time it is asked for, so an older
  build reads the same file as before. Its switch (`on`) is a strip's `enabled` and the saved outputs
  together (`strips_chosen`). In a file with no `ledStrips` a list of outputs that names nothing the file
  could light counts as "strip on", since builds up to schema 6 wrote `[]` and `["hue"]` by themselves
  after a refused port; from `ledStrips` on it is the user's word. A person with a brand light alone who turns every
  output off has such a file too: it holds no strip to be on, and one that is added is switched on by that. `enabled`
  is the strip's own half of it. The window goes by that for the strip a setting with no strip named applies to
  (`primaryStripRow`), since every strip is `on: false` while the outputs leave them out.
- **It never waits for a light.** The runtime lock is held for as long as a mode takes to start, so what a
  run came to is copied to the registry when it is known (`LastRun`, `device-output.md`).
- **`lights://changed` carries the whole list to the main window**, at most four times a second. Whatever a
  row is read from only says that something may have changed (`note_changed`); the list is then read once,
  on another thread, and announced when it differs. The revision moves under the lock the list is read
  under: a slow look would otherwise put back what a later one had already seen change.

The first line that fits counts:

| What is known | State and reason |
|---|---|
| no device; a transport or a brand a newer build saved; a brand this build does not offer | `blocked`: `noDevice`; `newerVersion`; `notOffered` |
| switched off, or not among the outputs, and nothing writes to it | `off` |
| a connect is running; no port was listed yet; a listed port that nobody has tried | `opening` |
| off the port listing, or `PORT_NOT_FOUND` | `unplugged` |
| a port LumaSync does not open; `CONNECT_IO_ERROR`; `CONNECT_PERMISSION_DENIED`; `CONNECT_REPLUG_REQUIRED` | `blocked`: `portRefused`; `portInUse`; `permissionDenied`; `replug` |
| any other failed connect | `blocked`, `fault` |
| let go of (`DISCONNECTED`), or a WLED device beside the one that is bound, also once that one is forgotten | `off`, although it is switched on |
| WLED at launch: still asked; given up | `opening`; `blocked`, `noAnswer` |
| WLED bound and silent | `silent` |
| connected, on a port or device that an earlier row has too | `ready` |
| connected, and a run asked for it and it did not start | `blocked`, `fault` |
| connected, not written to | `ready` |
| written to by a worker that ended on a panic; by one whose sends to it fail now | `blocked`, `fault`; `silent` |
| written to | `lit` |
| `ready` or `lit`, and no layout or one that cannot drive LEDs | the same, with `setZoneCount`: it takes one colour, and nothing is wrong |
| Hue: no key; no area | `blocked`: `needsPairing`; `noLights` |
| Hue: streaming for a mode; for one whose worker ended on a panic; a start under way; reconnecting | `lit`; `blocked`, `fault`; `opening`; `silent` |
| Hue: the launch waits for the area; gave it up | `opening`, `held`; `blocked`, `held` |
| Hue left out of the run | by `HueLeftOutReason`, one `match` with no default |
| Hue: key refused; no answer; the stream failed | `blocked`, `needsPairing`; `silent`, `noAnswer`; `taken`, `otherApp` or `blocked`, `fault` |
| Hue: nothing known against it | `ready` |
| a brand light: no thread for it, or one that ended on a panic | `blocked`, `fault` |
| a brand light: nothing runs | `unplugged` where its cable is not listed; `ready`, with the reason of the last try where that failed |
| a brand light is opened: another one answers there; silent; its answers do not get here | `silent`: `otherDevice`; `noAnswer`; `unheard` |
| a brand light is opened: the keychain is locked; its port is taken; the system lets nobody at it; it said no, or something unreadable | `blocked`: `keychainLocked`; `portInUse`; `permissionDenied`; `fault` with `REFUSED(n)` or `GARBLED(what)` |
| a brand light only the user can help | `blocked`, by `UserStep` and `Trouble`, one `match` each with no default |

`detail` carries the code itself. A port's code is text, so no compiler asks for one that is added: a test
reads them out of the source. `lights.json` holds a case for every state and every reason; Rust makes the
rows from what each case gives, TypeScript holds them to the contract, and a new state without a case
fails on both sides.

**Switching a light** (`switch_lights`, `lights/switch.rs`) writes what an older build reads: a strip's own `enabled`,
and `lastOutputTargets`. It is one pure function over the file and one write, so no reader finds the one half without
the other.

- *A strip is on* when it has a device, its own `enabled` is true and `usb` is among the outputs (`strips_chosen`).
  Strips that are off with the output alone have `enabled: true` still, so a press on one of them writes the switches
  of all: `usb` would otherwise bring back every one of them.
- *`usb`* is among the outputs exactly while a strip is on. *`hue`* is its own output, and only a choice that names it
  moves it.
- *One WLED device at a time* (`device-output.md`): the one that comes on switches another off.
- *A light without a device* has no switch and stays as it is. An id no light has refuses the whole choice, and so does
  a light this build does not drive: a strip on a transport a newer build added, or a light of a brand that is not offered. No window sends
  one, since such a row has no switch, so a choice that does was made over an older list. To leave the light out
  without a word would answer that it was done.
- *A brand light* has its switch in its own row, `on`. A choice of brand lights alone writes nothing else: they are
  behind no output, and the strips' switches would come out of it as the outputs left them.
- *A choice by outputs* (`choose_outputs`) saves its `targets` as they are and leaves the switches alone, so `usb`
  brings back the strips that were on with it. With none left on it is the first strip that has a device.

`switch_tests.rs` presses every light in every combination of one to three cables, a WLED device and Hue, and holds that
the file, read back, says of each light what was asked for. A table over older files holds that each opens with the
lights it had.

**What is remembered against Hue ends when the user answers it.** The reason a run went without Hue, a
launch that gave the area up and a stream that failed all stay where they were noted until another choice,
which with the lights off may never come: an area another app had an hour ago read `taken` for the rest of
the session, Try again or not. So a press on Try again, and a write of the bridge, its key or the area, end
all three (`note_hue_answered`), and the row says what the bridge says now. A pairing counts although it
may write the values that were there, since the key itself is in the keychain. A refused key is also over
once the bridge takes it, but only in an answer to a probe that left after the refusal: the verdict that
is there at a refused start can be older than that start. A stream that came up, a test's too, ends the first
two (`Answered`): the area was free, and a test publishes no outcome that would say so. How that stream ends is
still to come, so a failure counts. The next start of Hue, or something new against it,
counts again (`has_news_of_hue`).

**A run that breaks under a light is told by output.** `RuntimeHealth` has one code for every strip of the
worker, so the telemetry also keeps which outputs fail (`FailingOutput`, by the same age rule), and the
push that tells the window of the health has the list looked at. Solid has no worker, and a send of its
colour that fails is only logged: a strip lost under it reads `lit` until its port is seen to go.

**A light is added from what was found.** The list carries `found` beside its rows: every USB adapter of the
allowlist that is plugged in, or that an offered brand has, and what answered on the network, a typed address among it (`find_light_at`),
until the search ends. `add_light` makes a found device a light of its own and `replace_light` gives it to one
that is there; both take its `foundId`, so a window cannot name a port or an address that Rust did not list. A USB board
nobody knows is not in `found`: for that one they also take the board the user said yes to (`allowBoard`), which has to be
the one on the port (`device-output.md`, "A board nobody knows is asked about"). No port is opened to find out what is on it, which is why a USB device
comes with two `brands`: which of them it is shows when it is added.

- *The device is opened first, then saved* (`lights/adding.rs`). What cannot be opened is `LIGHT_NOT_OPENED` with
  the reason a row would have, and nothing is written. A port is opened without the lighting hearing of it
  (`open_for_a_new_light`): a mode that runs would light a strip nobody knows anything of. A port that ends as no
  light's, because the write failed or the light is off, is let go of again.
- *One write saves the light and switches it on*, through `switch_lights`, so what cannot run beside it goes off
  with its row, name and layout kept. The rest is the turn a press of a switch takes (`follow_switched`): the
  other strips stay lit while the new one is asked what it runs. A strip without a layout is lit at once
  in one colour, and its row says `setZoneCount` until it has one.
- *Which brand.* The user's word counts first, then what the controller answers. A silent one keeps what the light
  ran, also through a time on a WLED device, and is Adalight where it never ran anything
  (`device-output.md`, "A new strip's firmware").
- *A light given another device* keeps its id, name, layout, hardware and every field this build does not know. One
  that is off stays off. Its old port is painted black and let go of, in the same turn.
- *The question whether it is the one that is missing* is only asked with exactly one light of that kind without
  its device (`maybeLightId`); of two it would be a guess, and the layout would go to the wrong strip. A WLED device
  counts as missing when something says so: it stopped answering, the launch gave it up, or a search heard others.
- *A search* (`lights/search.rs`) ends thirty seconds after it was last asked for, and at once when the main window
  is hidden or loads its page anew: mDNS and a question to each device every few seconds are for somebody who looks.
  The page that asks stays mounted in the tray, so it asks only while the window is on screen, and at once when it
  is again (`useLightSearch`).
  A typed address is asked only inside the local network, by the rule a Hue Bridge goes by, and never where it is the
  first or the last address of a network this computer stands in (`network::own`): everybody there would be asked.
- *Other brands are asked in the same search* (`ask_the_others`, over `Finder`, `light-host.md`): each offered brand that
  answers a question gets it at once, a second later in case the first was lost, and then every five seconds. The end
  of the search drops the `Searching`, and the sockets with it. **While no such brand is offered nothing is made and
  nothing is sent.** Everything that asks goes by `offers`, and a test runs the search and a typed address over the
  brands the crate offers and holds that no other is asked. A light answers every round, so an answer is news only
  where it says something else, and one that comes for a search that is over is dropped by its turn.
- *Sixty-four rows* of the other brands are kept, the first that came: anybody on the network can answer for lights
  without end. What the user typed joins all the same. WLED devices are not counted, as they never were.
- *A typed address* is asked alone, never a group. With no brand named WLED and every other brand that is asked are
  asked beside each other, and the first in the crate's order has it. One that never answers (DDP, sACN) has to be
  named: it is taken as typed, without a packet, and `LIGHT_NEEDS_SETTING` says what the user still has to say. What was
  said is kept with the row for the add, also when the light answers again.
- *Whether it is a light already* (`Saved::light_on`) goes over both lists. What a device calls itself, or its USB serial
  number, counts before its address, which another one can have by now. So a light that is known by its name is not what
  answers for another brand at its old address. On a cable the host's `found_again` says once which of all the ports is
  that row's ([`light-host.md`](light-host.md), "Who owns a port"). A brand light
  this build does not offer is left out: what is at its address may be a light of its own here.
- *A port has every brand its ids can mean,* the two framings of a strip first. A strip's controller can say what it
  runs; of the others the user has to name one where several are possible (`LIGHT_NEEDS_SETTING`, `brand`). Behind the
  same ids may be a label printer, and no board of another brand is tried to find out.
- *HID devices* are listed while somebody looks, beside the questions, since a list can hang on one of them
  (`look_for_hids`). One that did not come leaves what was found. A device a driver of ours names by its ids is never a
  `lamp_array` too, and on Linux that brand is not offered: the kernel has those lamps and gives them to no program.
  The system's path to a device says nothing to anybody, so it is no `address` in the list.
- *What stands between a found light and an add* is its `needs`: a button to press, or a number of zones it cannot say.
  `get_light_brands` says the same of whole brands before anything is found, and which of them this system can reach.
- *A light of another brand takes another device of that brand alone.* It is asked with what the user set on it, keeps
  its places, name and settings, but for the count or the universe the user typed for the new device, and what it said
  of itself goes with the old one. A strip takes none of them.
- *A light of another brand is asked, then saved* (`take_of_a_brand`). The question is a probe of the host, which changes
  nothing on the light, and goes out with the very `LightSpec` its thread would get: both are made from the row
  (`Roster::asks`). The row is written with what the light said, and the first one brings `lights.me` along, by which
  this installation is known to a light. **The write starts the thread**, so one that fails leaves none, and the turn
  of a press gives it its word. With nothing running that is "as it was".
- *A device with several lights* answers `LIGHT_HAS_PARTS`, and its headers stand in `found` in its place, each a
  light of its own. Which brands have some says `parts` in `lightBrands.json`, held against the drivers by a test, so no
  other device is opened once more for the question. What a part is (`partKind`) stands with it where the device says
  that too, and is kept with the row for its drawing; OpenRGB does. The name of a header stays the row's, whatever the board calls
  itself. One that turns out to have a single light is that light, under the `foundId` it had. A program on this
  computer is asked anew at each press instead: OpenRGB can have found another controller by then.
- *One light of another brand is added at a time* (`LightsState::adding`). A second question to a kit would find its port
  taken by the first, and say so of a light that is in the list a moment later. Strips do not wait for it, so the write
  looks once more at whether there is room.
- *An older file* whose saved outputs name nothing it could light has its strip on (`strips_chosen`). The first
  write of a list would turn that into a choice against it, so `edit_rows` writes the outputs down with it.
- *On the window's side* `device/state/addLight.ts` turns each answer into the light to open or one line to say.

**One light is changed by its id.** `update_light`, `blink_light`, `retry_light` and `forget_light`
(`lights/commands.rs`) answer with a code and the list as it is by then, and none rejects. A window used to
read `ledStrips`, change a row and send the whole array back, so two changes at once, or one that Rust
made in between, could lose the other.

- *Update* is checked whole before any of it is written (`lights/change.rs`), and merged into the row under
  the store's lock: absent leaves a field, `null` clears it, and what this build does not know in the row
  stays. A field the light cannot have is `LIGHT_INVALID` with its name. It writes the keys there have
  always been, so an older build reads the result. **It ends like a window's write does**
  (`update_as_user`): the running mode is applied again when it reads what changed. Rust's other writes do
  not (`update_from_rust`), because the lighting transaction saves its own choices that way; a colour order
  written like those stood on the page and not in the light. A name, or a layout that is the running one,
  applies nothing.
- *A light of another brand takes what its entry names* (`lightBrands.json`), and its place. `layout` and
  `sides` are two ways to say where it runs: one is said, and the same write clears the other. A layout says how many
  LEDs there are as well, so it is written as the count too: whichever was said last is lit. A lamp and panels
  stand at one side and have no layout; nothing stands at more sides than it has zones. `afterOff` is only taken where
  the light has something to go back to.
- *Blink* of what was found (`blink_found`, `lights/found_blink.rs`) is for a part that has a twin: nobody can tell two
  memory sticks of one name by the list. A thread is started for it as for a light that is added, under
  `blink:<found id>`, and ends as that of a light which leaves the list, so the light goes back to what it was before the
  command answers. It has the turn of an add, since a second way to the same device would find it taken, and only what is
  no light yet can have it. Nothing is written, and a header nobody has counted is lit for thirty LEDs. A crash in the
  middle leaves the light white. What it was stays in the journal under the same id (`BLINKS`, which the start of the app
  does not clear), so the next blink puts it back. The start does not: the journal knows neither where that light is nor
  its key, and OpenRGB is asked for nothing before somebody looks for it.
- *Try again* starts one attempt and answers at once. A port is opened as the user's own connect opens it;
  a WLED device is asked once, the first of those that are on; a strip that a run asked for and did not get counts as not asked, and the
  running mode takes it as one that joins; Hue is probed, and the mode that runs gets a fresh stream, also in
  place of one that is up, whose lamps can be dark. A start of Hue that is under way goes on: a second one began the wait over.
  On a light whose worker ended on a panic it names the running mode again, which is all that starts a
  new worker, and chooses none, since that mode can be an app's (`app-light.md`); one that ended under
  what is set on the screen starts that again. A light of another brand is pressed as by its switch while a mode
  runs. With nothing running it is asked how it is, through its own thread, and what comes of that stands in the row.
- *Forget* writes first and lets go of the device after that. The other way round, a write that failed left
  a light that was dark and still in the list. When the lighting does not let go, the row is put back. A
  port that another row names too is kept. It switches no other strip on: with none left on, `usb` goes from the
  outputs in the same write, and from the session.
- *A light of another brand is let go of by the write itself*, which takes its thread: the host puts the light back
  for up to 30 s. Then comes the turn of a switch-off, which ends a mode whose last light it was, for the next launch
  too. The command waits 3 s for the light; one that still shows ours by then is `LIGHT_FORGET_PARTIAL`, and is out of
  the list all the same. Its page went with it, so the shell says it (`lightPuttingBack`). What is owed to it is no longer tried after the app was started again, since no row names it.
- *Blink* is a test that names its strip (`device-output.md`, "Blink is a short test"). The lights of Hue
  blink one by one and its bridge is forgotten on its own page, so both are `LIGHT_UNSUPPORTED` for it.

**A light's report** (`report_light`, `lights/reporting.rs`) is a text the user reads, copies and sends. It is made from
a type that has no address, name, identity, serial number or key, so a field that is added cannot bring one along
unseen; a model is cut to letters, digits and what stands between them. The last 40 steps of the light go with it, the
oldest left out where the text gets longer than 6,000 characters. The app sends it nowhere.

**The main window has one copy of the list** (`features/lights/state/lightsStore.ts`), and every page reads
that. It listens before its first read and drops a list whose revision is not newer than the one it has, so
a late or repeated one changes nothing (`shared/lib/revisionedStore.ts`, which the local outputs use too).
Every command's answer brings the list, and it goes the same way (`lightCommands.ts`): what one page changed
stands on the others at once. The shell reads the list before it shows the window, so no first frame says
that there are no lights. What a user is typing or laying out is the page's own until it is saved, whatever
list arrives meanwhile.

- **The window works nothing out.** Lights, Devices, the room map, LED Setup, first run and the notices take
  `state` and `reason` from the row; the words are in `ui-and-shell.md`, "One word for how a light is".
- **The registry is still read for what is no light's state:** which output the mode gate counts as connected
  (`localSink`), whether a port is open right now for the health check and Find order, and the system's own words
  for a port that would not open.
- **Every light has a row.** What is plugged in and no light yet is in `found`, and `add_light` saves its row in the
  one step that connects it, so the window makes up no light of its own. The shell leaves out a saved strip with no
  device, which Devices alone lists. One write is left beside the commands: a layout made in LED Setup before
  there is any strip makes the first one (`withStripLayout`).

**A list Rust alone writes has no step.** `hueChangeableAreas` is optional and additive: absent reads as "none",
so an older file, or one an older build has written, only means that each area is asked about once more. An
older build carries the key along unread. An undone delete moves an area's records to a new id in one write
(`move_area`, `hue.md`); the ids are the only thing it changes, so a record this build does not know goes with
its area.

**The captured display is stored under two keys.** `selectedDisplayId` is the string every build
reads; `captureDisplay` (`SavedDisplay`) is what the chosen display looked like when it was last seen,
so it can be known again under another name or port. Only Rust writes the record, and each write of it
writes `selectedDisplayId` too and repeats that string as the record's `legacyId`. An older build
writes the old key alone, so where the two differ the user has chosen since on such a build: the
record is out of date and `capture_display()` reads it as absent. A record with a field of the wrong
type reads as absent whole, because the old key always stands beside it. `savedDisplay.json` holds the
cases. Finding the saved display under a new id writes both as well
([`capture-source.md`](capture-source.md)). A window chooses through `choose_capture_display`; the picks go out one after the other
(`calibrationApi.ts`), since two invokes from one window are not ordered and this write does not go
through the window's queue. So the bridge itself reports a refused write to `writeHealth.ts`, which
raises the "settings can't be saved" notice, and LED Setup goes back to the display the light still
comes from. The notice goes with the next write that lands, whoever's it is: the change event says so.

**`trayMenu` is a copy, and Rust's alone.** The tray keeps its words and the scenes it was handed there, for a
start whose page has not loaded (`ui-and-shell.md`, "The tray menu is Rust's"). It is written from memory when
they change, read at setup and for a scene an app plays (`app_light.rs`), whose level only the page works out,
and never the source of either: `scenes` and the locale files are. A word a
newer build adds is read in English until the page speaks, and a file without the key only has a tray in
English for that moment.

**An absent field stays absent when its default may change.** `colorCorrection.darkThreshold` is
optional, and its default was 0 before it became 4 %. A row that fills the default in on load and saves
what it draws writes it into the file the first time any other slider moves, and that user keeps it
after the default has changed. So `normalizeColorCorrection` leaves an absent field out,
`resolveColorCorrection` fills it in for drawing and comparing only, and `ColorCorrectionRow` holds the
stored object. The default is one constant per language, compared by `verify:shell-contracts`, and
`colorCorrection.parity.json` holds both readers to the same result. A new field of the wrong type
falls back alone: refusing it would drop the whole correction, gamma included.

**A colour that does not name the painting keeps it, and `{}` takes it back.** `solid.painted` (`painting.ts`,
`painting.rs`) holds the lights that have a colour of their own under Solid: by the light's key, stretches of its
length in ten-thousandths, each with a colour or a white and, where it is dimmer than everybody, a `share` of the
brightness in whole percents. It stands inside the colour, so whatever carries a colour carries it: a choice, a drag,
the saved mode, a scene, the tray's copy, the light of an app, the way back after a test.
- *In a request* an absent `painted` leaves the one there is, as with the output delay, so a turn of the brightness, or
  a page that knows nothing of it, wipes no room. A colour that is meant for all of them says `{}`: the wheel, White, a
  scene that paints nothing (`saidInFull`; from the tray and for an app `said_in_full`), and a colour asked for from
  outside. It does not hang on `scene`, which a request from outside can lose on its way. Rust settles it before it is
  stored and published (`inherit_painted`), so the file and the snapshot say what is painted or nothing at all, never
  `{}`, and whoever paints nothing has the file they had, byte for byte.
- *Two values of a drag that become one* keep what the first said of it (`retuneCoalescer.ts`, `useSolidColorDraft.ts`):
  the wheel and right after it the brightness is still a colour for all.
- *It is read leniently and alike in both languages* (`painting.parity.json`): a broken stretch goes alone, what was
  painted last wins, neighbours alike are one. At most 64 stretches, 32 on one light: a light that goes over is left out
  whole, asked in the order of the keys, by code point, since UTF-16 sorts some of them another way.
- *Which scene runs* counts the whole painting, lights that are gone too: with only those that are there, a scene would
  be lit in the list by unplugging a strip. A white is compared by its temperature alone.
- *An older build* plays the colour of all, and the first save of the mode it makes drops the running painting. Scenes
  keep theirs, but for one it edits. No `schemaVersion` step: back here nothing has to be read another way.

**A sender that does not name the output delay keeps it.** `ambilight.outputDelayMs` belongs to a
late screen, not to a look, so a scene, a mode button and a brightness drag leave it out, while each
of them replaces the whole Ambilight payload. Rust therefore fills a missing delay from the payload it
holds (`AmbilightPayload::inherit_delay`, in `TuningCell::store` and `retune`), as it does for a
sunrise's start. The saved one is read only while the session has no payload yet: once one is stored,
its absent delay means none, and a drag must not copy the saved state 20 times a second. `0` turns the
delay off; the normaliser leaves an absent one absent.

**A record that must match another field holds what it was written beside.** Rust saves `lightingMode`
over the fields it does not know, so an older build keeps a newer one's key while it changes the mode
around it. `lightingMode.sceneLevel` (the level the last scene played at) therefore carries the kind
and the whole payload it was saved with, and is ignored once either differs; without them, a level left
by one version would dim a colour chosen in another. What it cannot tell is the same look turned off and
on again there: that one comes back at the level. The payloads beside it hold the user's brightness, which
is what an older build reads and plays.

**Whether a scene has a level is read, not stored.** A ready-made scene that still equals the library's
copy has none and plays at the user's brightness; any other plays at the brightness in its payload
(`sceneLevel` in `sceneLibrary.ts`). So lists from before levels need no migration and an older build
reads a newer list as it is. The price: a brightness changed in `SUGGESTED_SCENES` would read every
stored copy as one the user changed.

## Gotchas

- **A wire union is checked for *equality* with the emitted set, not containment.** `verify:shell-contracts` harvests the codes Rust puts on each status shape and fails in both directions — an emitted code missing from the union, and a union member no producer emits. Containment alone is what let a declared-but-unemitted member sit in a union indefinitely.
- **A green verifier means every status code crossing the boundary is *declared*, not that it is *correct*.** It is a drift guard, not a coverage score. A code can be declared, returned, and still be the wrong code.
- **Adding or splitting a status code is a soft breaking change.** The new code falls into every consumer's `default` branch and quietly renders the wrong UI; nothing fails. Grep every `switch` on that union before merging.
- **Hue credentials are not in `shell-state.json`.** They live in the OS keychain — see [`hue.md`](hue.md).
- **The `2 → 3` window-geometry migration derives a centre that sits ~14 px high on macOS, and that is accepted, not a bug.** The legacy `windowX/Y/Width/Height` fields stored the *inner* content size, but macOS adds ~28 px of title bar to the *outer* rect, and the derived centre can only use what was persisted. The bias self-corrects on the very next move or resize, because the rewritten `persistWindowState` path measures the outer size from then on. Do not "fix" the one-shot migration by reaching for a chrome height — it is platform-dependent and not knowable from persisted state alone.
- **One damaged record does not hold back an upgrade.** `dropDamagedRecords` (`persistence/damagedRecords.ts`) runs before the first step of an older file: a list entry that is not an object goes, a list that is not a list becomes an empty one, a zone without its light list gets the lights bound to it, and the log names the place but never the contents. Without it one `null` in `roomMap.hueChannels` threw inside a step, and the file stayed at its old version at every launch. A step that still throws is skipped with an error in the log and its data left as it was. `migration.damagedRecords.test.ts` breaks every value of whole 1.5.4 and rc.6 files in turn; a new step that cannot read one of them fails there.
- **A migration that drops records needs a reason it is safe.** The `1 → 2` step drops legacy `ZoneDefinition` records with a `console.warn` so the loss is auditable. 1.3.0 and 1.4.0 did ship an editor that wrote them, so a user who grouped channels there loses the groups. What makes it acceptable is that a logical zone has no entertainment area to become a Hue zone in. The copy from before the first upgrade still holds the records only when the file comes straight from 1.4 or older: 1.5.x ran this step itself and kept no copy, so whoever used it has lost them already. A step that drops anything the user made says so here.
- **Retiring a stored key takes a step on both sides.** The `6 → 7` step deletes `startupEnabled`, `notificationsEnabled`, `roomMapBackgroundOpacity` and `lightingMode.targets` — safe to drop because nothing in either language read them (launch at login is the OS autostart entry's own state; the saved selection is `lastOutputTargets`). The TypeScript step alone is not enough for a nested key: Rust saves `lightingMode` as a read-modify-write that carries unknown fields through (`persist_mode` in `lighting_mode/outputs/mod.rs`), so it strips `targets` itself, or an older file's copy would outlive the migration. A top-level key is also re-added by anything that merges `DEFAULT_SHELL_STATE` before writing, which is how `startupEnabled` kept reappearing as `false`. The `8 → 9` step drops the old LED preview's `ledPreviewPopupVisible`, `ledTwinEnabledTest`, `lastLedTestPattern` and `ledPreviewHintShown` on the same grounds: the rebuilt preview reads none of them, and a v8 build reads each as absent and takes its own default. The `9 → 10` step drops `roomMapVersion`: every room-map writer bumped it and nothing compared it — the store's revision is what guards a write — and a v9 build reads it as absent and counts again from 0. A v9 build run after v10 writes it back, and it stays there unread until a later migration rewrites the file, since a state already at 10 runs no step; harmless. `verify:shell-contracts` fails if one comes back into `ShellState` or gains a reader. The `12 → 13` step drops `ledPreviewPopupCenterX/Y`, one centre for all displays of a window that is gone: an older build opens its window in the middle of the screen. `ledPreviewBar`, which only builds between two releases wrote after it, takes no step: Rust drops it as the file is read (`NEVER_RELEASED_KEY`). It also takes `hueOnboardingStep`, which had left the contract with nothing reading or writing it; forgetting the bridge still clears it (`HUE_BRIDGE_STATE_KEYS`) in a file no window has migrated yet.
- **A value migration keeps what the runtime resolves.** The `10 → 11` step opens every Hue zone to the room's full height (`centerZ 0, scaleZ 1`) and first rewrites each bound light's `zoneRelativePosition.z` to `centerZ + scaleZ · z`, channel by channel through the first zone with its id, the way both resolvers find it. Rust never migrates the file and reads it raw, so the step changes nothing it computes, whichever file it reads; a zone with a non-finite height is left alone rather than repaired, since repairing it would bind lights that resolved unbound. See `room-map.md`.
- **`generate_handler![]` in `src-tauri/src/lib.rs` is the authoritative registration list.** A `#[tauri::command]` that is not in it does not exist at runtime, and the failure is an unhelpful "command not found" at the call site.
