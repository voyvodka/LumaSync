# Building, testing, and releasing

The traps here cost the most time per incident, and one of them shipped a broken release. The steps
of a release, and what the repository needs before the first one, are in
[`release-checklist.md`](release-checklist.md).

## Decisions

**`MACOSX_DEPLOYMENT_TARGET` is pinned to 12.3, in three places on purpose**: workflow-level `env`
in `ci.yml` and `release.yml`, `force = true` in the repository's `.cargo/config.toml`, and
`bundle.macOS.minimumSystemVersion`. `tauri build` exports the minimum system version (10.13 when
unset) as a real env var, and a non-forced Cargo `[env]` entry loses to any pre-set value — each
layer covers a build path another misses. Lowering it reintroduces the v1.5.2 launch crash — see
*Resolved* below. CI checks the linkage on the binary `tauri build` made for the launch smoke, the
build that exports the variable; a separate `cargo build` for the check cost a second link and
skipped that step. The macOS jobs also select the newest installed Xcode: `screencapturekit` pulls
`apple-metal`, whose Swift bridge needs the macOS 26 SDK at compile time; its `#available` guard
keeps the binary runnable on 12.3.

**A debug build keeps line tables for our code and no debug info for dependencies**
(`[profile.dev]` in `src-tauri/Cargo.toml`). Full debug info was most of `target/debug`: on a clean
build of `main`, `cargo build` took 4.6 GB and `cargo test --no-run` after it 6.0 GB; with the
profile it is 2.3 GB and 3.2 GB, and the build took 122 s instead of 223 s. Backtraces and panics
still name the file and line in our code; step-debugging into a dependency needs `debug = true`
back for that package, locally.

**What made the directory grow was several builds that could not share their output.** Each of
these compiled the dependency graph again into the same `target/`:

- **A different deployment target.** The Cargo config lived in `src-tauri/.cargo/`, and Cargo only
  reads config from the directory it runs in and its parents. Every `--manifest-path` run from the
  root — `check:rust`, the pre-push clippy, rust-analyzer — ran without `MACOSX_DEPLOYMENT_TARGET`,
  so each crate whose build script reads it was rebuilt, and rebuilt again by the next `tauri dev`.
  The config now sits at the root, which both kinds of run read.
- **Different flags between the checks.** `check:rust` (and the Stop hook through it) ran a bare
  `cargo check`, while the pre-push clippy ran `--all-targets --all-features`: another feature set,
  so another copy of every dependency's metadata. `check:rust` now uses the same flags, and clippy
  reuses what it built: run after it, clippy took 12 s and added 0.2 GB. Set rust-analyzer the same way — `"rust-analyzer.cargo.features": "all"`
  with the default `check.allTargets` — and leave it on the shared target directory: a separate
  `rust-analyzer.cargo.targetDir` is a third copy.
- **`staticlib` in `crate-type`.** It is Tauri's iOS entry point; on the desktop it linked the whole
  graph into a ~650 MB archive per build that nothing read. `cdylib` stays for a later mobile build.

**A day's work settles at about 6.6 GB and stays there.** `tauri dev`, `check:rust`, the pre-push
clippy, `cargo test` and `tauri build --debug` cannot all share one build of the Tauri stack: the
tests add their dev-dependency features (`tauri/test`, `tokio/test-util`), a debug build with the
frontend in it adds `custom-protocol`, and a check writes metadata where a build writes code. A normal day
therefore holds three compiled copies of `tauri` and four sets of its metadata. Measured from an
empty `target/`: 2.4 GB after `tauri dev`, 3.5 after `check:rust`, 3.7 after clippy, 4.7 after
`cargo test --no-run`, 6.1 after an embedded debug build. That last build was the former end-to-end test build, which carried
one more plugin; without it the size has not been measured. Editing and rebuilding adds nothing: rustc keeps
one incremental session per crate and mode and deletes the older ones itself, and four rounds of
edit, dev build, check and test held the tree at 6.6 GB.

**What grows without end is a dependency or toolchain change.** A changed `Cargo.lock` or
`rust-toolchain.toml` gives each affected crate a new hash; Cargo builds it again beside the old
one and never deletes the old one. Dependabot's Tauri minor bump took the tree from 6.6 GB to
9.6 GB, and going back to the old lockfile left both. `bun run prune:rust`
(`scripts/dev/prune-rust-target.mjs`) removes each unit no build has read for seven days, judged by
the access time of its files, and skips a profile while a build holds Cargo's lock. On that tree it
removed 2.9 GB, and dev, check, clippy, test and that same test build afterwards compiled no dependency.
`--dry-run` shows what would go. It relies on access times, so it does nothing where no file shows
a read after its write (a `noatime` volume) or where every unit looks unread (a long break), and it
needs `lsof` to see a running build, so it is for macOS and Linux. Run it from a scheduled job, or
by hand when the disk fills; `cargo clean` remains the blunt alternative.

**The Rust toolchain is pinned to an exact version** in `rust-toolchain.toml`, not `stable`. A new
stable release brings new clippy lints, and CI runs clippy at deny level, so a floating channel turns
an unrelated PR red on the day a release ships. The shared Rust setup runs `rustup toolchain install`,
which reads the file — the pinned toolchain has to exist before `release.yml` adds the macOS targets
to it. Bump the pin deliberately, in a PR that also fixes whatever the new clippy finds.

**CI removes every other toolchain, because the Rust cache keys on all of them.** `Swatinem/rust-cache`
hashes the version of each toolchain rustup lists, not only the pinned one, and both the runner image
and `dtolnay/rust-toolchain`, which the setup used to run first, bring a floating `stable`. With the pin
unchanged at 1.98.1, `stable` moving from 1.99.1 to 1.100.0 in November 2026 gave all four caches a
new key, and with nothing merged to `main` to save under it, every PR for the next five weeks built cold: 16–21 minutes on
Windows instead of 7. A job that needs a second toolchain has to install it after the cache step.

**CI also runs on `main` every Monday at 00:30 UTC, to keep the caches alive.** GitHub deletes a
cache that was not read for seven days, and a cache a PR saves is visible to that PR alone, so after a
quiet week every PR built cold until something merged. The run comes before Dependabot's. It
reports a new advisory or a broken runner image too, before a PR meets it.

**The release profile is thin LTO, one codegen unit, stripped — and `panic = "unwind"` on purpose.**
A panicking worker or command must unwind: its thread dies alone, the locks it held poison and are
recovered (`unwrap_or_else(|e| e.into_inner())` in several status reads), and a panic inside a
`spawn_blocking` body comes back as a coded error. `abort` would turn each of those into the whole
app vanishing from the tray. `panic_log.rs` routes every panic — thread, location, message — into
the log file, chained to the default hook; a released Windows GUI process has no stderr, so a panic
there used to leave no trace at all.

**The icons are drawn per size, and one command makes them.** `src-tauri/icons/masters/` holds the
drawings; `bun run icons` makes every other file in `src-tauri/icons/` from them, and `verify:icons`
fails when a drawing, the script or a made file changed on its own.

- **A small size has its own drawing** (`app-16` to `app-64`, `mac-16` to `mac-64`): the edge on a whole
  pixel, the grey rim one pixel wide, the slash a little heavier. From 128 px up all come from `app` and
  `mac`, whose body is 824 of 1024 as Apple's grid asks. `tauri icon` on one picture would replace the
  small ones with shrunken copies, so the script only lets it draw, one SVG at one size, and packs the
  `.ico` and `.icns` itself.
- **30 and 36 px are in the `.ico`** because the taskbar asks for them at 125 and 150 % scaling.
- **`32x32.png` stays first in `bundle.icon`**: on Linux the first PNG is the window's and the tray's
  icon. The other PNGs there are what a Linux desktop picks from.
- **The tray has two pictures, one for lights on and one for lights off**, for dark and light bars alike:
  `tray-on-*` and `tray-off-*` in colour, `tray-icon*` (on) and `tray-icon-off*` in one colour for the
  Mac's menu bar, where the 16 pt box stands in a 22 pt picture. `tray/sign.rs` picks one: on Windows by the
  scale of the main display, whose taskbar it stands in, the largest on Linux, the 44 px one on a Mac. Its
  tests hold the edge to 3:1 against a dark and a light taskbar, and on to a filled shape and off to a
  hollow one. `tauri::include_image!` reads the PNGs at compile time and Cargo is not told: a build that is
  there already keeps the old pictures until `sign.rs` is touched.
- **Each is there again with a dot in its corner** (`*-dot*`), for something the user has to do, with a gap
  around it that shows the bar. In the edge's grey it was seen everywhere and stood out nowhere, so on Windows
  it is white on a dark taskbar (`*-dot-white-*`) and the body's near black on a light one (`*-dot-black-*`).
  The drawing has it in grey, and the script colours that one circle, so nothing else can differ. The grey is
  what Linux gets (`tray-on-dot-32`, `tray-off-dot-32`), where no one place says which colour the panel has.
- **`tray/bar.rs` asks Windows for the taskbar's own theme**, `SystemUsesLightTheme`, which can be the other one
  than the apps'. No such value, or none that can be read, is a dark taskbar. The accent colour on the taskbar
  can only be had with the dark one, and Windows writes on it in white. A contrast theme names no theme for the
  taskbar in its file, so that value can be an old one, and what counts is the background it gives windows:
  white or black, whichever stands out more, which is over 3:1 on any colour. All of it is read at each draw of
  the tray, and `open.rs` asks for one when Windows says that a colour has changed; nothing is polled. The icon is
  handed over again only where it has a dot and the bar turned from dark to light or back.
- The check compares digests instead of drawing again, because a newer `tauri icon` may write other bytes
  for the same picture.
- The `Square*` and `StoreLogo` files are for the Microsoft Store, which has no build here.

**`Info.plist` carries the macOS usage strings**, merged into the bundle by
`bundle.macOS.infoPlist`: screen recording, and `NSLocalNetworkUsageDescription`, without which
macOS 15 shows the local-network prompt (Hue bridge discovery and streaming, WLED) with no
explanation. mDNS here is raw multicast sockets rather than `NSNetService`, so no `NSBonjourServices`
list is involved.

**2.0 is the one jump; after it, releases are patch bumps again.** 1.5.5 was only ever published as
candidates, and its changes ship in 2.0.0. From then on, whatever the change contains, it goes out
under the next patch number: do not classify the bump from the diff. A genuinely breaking change is
called out in the release notes in as many words.

**Four version locations move in lockstep:** `src-tauri/Cargo.toml`, `package.json`,
`SECURITY.md`, and `bundle.windows.wix.version` in `tauri.conf.json`. Then `cargo check` to refresh
`Cargo.lock`. The first three carry the full version including any prerelease suffix; the wix one
carries the bare `X.Y.Z` (why is under the prerelease entry below). The app version
itself is inherited from `Cargo.toml` — `tauri.conf.json` has no top-level version field.

**A release is five jobs, and each one holds only what it needs** (`release.yml`):

| Job | Does | Holds |
|---|---|---|
| `gates` | version, tag order, pull request, signing environment, notes | read access |
| `build` | every check, the installers, the launch checks, on three systems | nothing; every dependency's build code runs here |
| `codesign-windows` | nothing yet: the place for a Windows code signature | skipped until `WINDOWS_CODESIGN` is `on` |
| `sign` | the updater signatures | the updater key, after the maintainer's approval |
| `publish` | feed, draft, read-back, beta feed, publication | write access to releases, no key |

The key used to sit in the step that ran `bun run build` and `cargo build`, so every npm script and
every crate's build script could read it. All installed copies trust that one key and it cannot be
replaced quietly. `sign` runs no build, installs with `--ignore-scripts` and uses the Tauri CLI only.

- **The bundler still makes the update payloads, with `--no-sign`.** `createUpdaterArtifacts` stays
  `true`, so the macOS archive is the bundler's own; without the flag it stops for lack of a key.
  The flag also skips Apple and Windows code signing. Nothing is lost while there is no certificate,
  but a Developer ID has to replace the flag with `createUpdaterArtifacts: false` and pack the archive
  on the Mac, because an artifact upload drops the executable bits of an `.app`.
- **`signing-environment.mjs` runs before the build, because GitHub creates a missing environment by
  itself.** The first job that names one gets it with no reviewer and no secret, and would run at once. The
  script asks the API and refuses a missing environment, one without a reviewer, and one that lets in anything
  but the tag rule `v*.*.*`. The same pattern entered as a branch rule would let the whole build run before
  GitHub turned the signing job away.
- **The tag is checked again after the approval.** A run can wait for days. Meanwhile a newer version can go
  out, and approving the old run by mistake would publish it last, as *Latest* and in both feeds; or the tag can
  be deleted and set on another commit, and the old build would go out under it. `release-order.mjs` asks in
  `gates` and again at the start of `publish` that the tag is the newest and names the commit of the run.
- **The secret is `UPDATER_SIGNING_KEY`, not the Tauri CLI's own name.** An environment without the
  secret falls back to a repository secret of the same name, so an old copy would have signed and
  hidden the mistake. `gates` also refuses a repository secret of the new name.
- **One list, `scripts/release/lib/bundles.mjs`, names the files.** Collecting, signing and the feed read
  it, so a missing installer or an unknown file stops the release.

**A run started by hand builds the same installers and publishes nothing.** It goes through `gates` and
`build`, leaves the installers as workflow artifacts for seven days, and stops: the three later jobs
ask for a tag push, so starting it on a tag changes nothing. Before it existed, installers were made only
after a tag, and two of the eight release runs of 1.5.5 failed. It saves no Rust cache, or a run on
`main` would leave release objects under CI's key.

**Publication is two-stage.** `publish` checks the files, writes `latest.json` and only then fills a
*draft*, because anything under `/releases/latest/` is live the instant it is published. It reads the
draft back, checks the signatures, refreshes the beta feed, and undrafts. A failure before the beta feed leaves
at most a draft, and a re-run fills the same one. A failure between the last two steps leaves the beta feed
pointing at files only a draft holds, so beta copies are offered a download that fails until the job is run
again or the feed is put back. A release that is already published is never overwritten. A `-`
in the version marks it prerelease. A complete release carries a universal `.dmg` and `.app.tar.gz`, an
`.msi` and NSIS `-setup.exe`, an `.AppImage`, `.deb` and `.rpm`, a `.sig` beside every updater artefact
(the `.dmg` has none; it is not an update payload), and `latest.json`. Its links are
`github.com/…/releases/download/…`; the earlier ones went through `api.github.com`, which limits
anonymous callers per address.

**An update has to be signed for the version it announces** (`requireSignedVersion`). `latest.json` is
not signed, so whoever could change it, without the key, could announce an old, genuine build as
"9.9.9". The version is in the signature's trusted comment, which the signature covers, and the app
refuses one that is missing or different (`verify_signed_version` in `tauri-plugin-updater` 2.14.1).

- **Installed copies keep updating.** The setting is compiled into the app that checks, not into the
  update. 1.5.4 (plugin 2.10.1) and 1.5.5-rc.6 (2.11.0) check the signature and never read the comment;
  a signature the current CLI wrote with a version passed `minisign-verify` 0.2.5, which both carry.
- **Every later release has to carry the version.** One signed by hand without `--app-version` could be
  installed by nobody on 2.x. `updater-signatures.mjs` reads the setting from `tauri.conf.json` and applies
  the same rule before publication.

**A Windows code signature comes before the updater signature.** It changes the bytes the updater
signature covers. It also comes after bundling: the bundler writes into `lumasync.exe` whether it sits
in the MSI or in the setup, which is how an installed copy asks for the right one, and that would break
a signature made earlier. The job hands the signed files on under the same names. If the order is ever
wrong, the feed is not written.

**That job cannot sign the installed program.** It sees finished installers, and the `lumasync.exe` in them stays
unsigned. Signing that too takes the bundler's own `signCommand`, which runs after each write into the program and
before it is packed. It needs a build without `--no-sign`, so the provider's credentials would sit beside every
dependency's build code; that is a decision to make with the certificate. Taking the installers apart and packing
them again is the other way.

**Only the updates are signed.** minisign signs the updater artefacts. The macOS builds have no
Developer ID signature and are not notarized; at most they carry the ad-hoc signature the linker
writes. The Windows builds are unsigned, and SmartScreen shows an unknown publisher. Never describe a release as notarized or
Authenticode-signed. What ad-hoc signing costs users is under *Keychain prompts in dev*.

**GitHub Releases is the only distribution channel**, because that is where the updater feed
lives. Package-manager channels are blocked on prerequisites rather than effort: Homebrew disables
casks that fail Gatekeeper, which a build without a Developer ID does, and a Flatpak needs
Wayland capture (a Wayland user would get none today) plus `--device=all` for serial. Container and
headless packaging are not built at all — LumaSync is a tray app, not a daemon.

**Every updater artefact is signature-checked before the release is undrafted.** `publish` checks the
files before it creates the draft, then runs `scripts/verify/updater-signatures.mjs`: it downloads each
file `latest.json` names from the draft and verifies the entry's minisign signature against
`plugins.updater.pubkey` in the tagged `tauri.conf.json` — the check every installed copy runs
before applying an update. A signing secret rotated in CI but not in the tree (or the reverse), or a
feed that pairs a signature with the wrong file, fails here instead of on users' machines. It also
refuses a URL outside this repository's releases and a feed whose `version` is not the tag's.
It is a small Node script rather than the `minisign` CLI because the runner carries no minisign and
Node's `crypto` already has Ed25519 and BLAKE2b-512, so nothing is installed at publish time; and
because it could be proven against the real `v1.5.5-rc.6` feed (13 entries, six artefacts) plus a
swapped signature, an edited trusted comment, a foreign key and an outside URL, each of which it
refused.

**The Linux release is built inside an `ubuntu:22.04` container, and that is the glibc floor.** A
binary takes its glibc symbol versions from the system it is built on, so the `ubuntu-24.04` build (glibc
2.39) could not load on Ubuntu 22.04 or Debian 12: `v1.5.5-rc.6` needs 2.39. The container has 2.35, the
version of [Ubuntu 22.04](https://packages.ubuntu.com/jammy/libc6), below the 2.36 of
[Debian 12](https://packages.debian.org/bookworm/libc6), and the README states it.
`scripts/verify/glibc-floor.mjs` reads the symbols of the built program and of every library in the
AppImage and fails above 2.35, so no change of image can raise the floor unseen.

- **Why not the `ubuntu-22.04` runner:** GitHub
  [removes it](https://github.com/actions/runner-images/issues/14254) on 17 April 2027 and fails its jobs
  on purpose on 23 and 30 March, 6 and 13 April.
- **The image is bare**, so the job installs what GitHub's images bring along: git, a compiler, libclang for
  `bindgen`, and rustup, checked against its published hash. Steps run as root and in `sh`.
- **PipeWire's headers come from Ubuntu 24.04, its library from 22.04.** `xcap` always builds the `libspa` crate,
  0.10.1 in our lock file, which reads structs out of the installed headers and needs PipeWire 0.3.65. 22.04 has
  0.3.48, and there the crate stops with seven compile errors. `scripts/release/pipewire-headers.sh` unpacks the
  1.0.5 header packages beside the system, checked against their hashes, and points `pkg-config` at them. A
  function 22.04's library lacks fails at link time. Debian 12 has 0.3.65, so the script goes with a move there.
- **It is pinned by digest, and Dependabot does not see it.** `apt-get` brings current packages in every run, so
  the digest only fixes the starting point; renew it when it is touched.
- **Ubuntu 22.04 leaves [standard support](https://ubuntu.com/about/release-cycle) in May 2027.** After that it
  gets no more public updates, and the AppImage would ship an ageing WebKitGTK. Moving to a `debian:12` container puts the floor at 2.36 and drops Ubuntu 22.04: say so
  in the notes of the release that does it.

Only `release.yml` works this way: `ci.yml`'s matrix entries are required status contexts, and its
24.04 build is still what the launch smoke and the Secret Service bench run on.

**The setup the workflows share is in local composite actions**, so CI and release cannot drift
apart: `.github/actions/setup-js` (Bun, Node) and
`.github/actions/setup-rust` (the pinned toolchain, Xcode on macOS, the Rust cache). The Bun
version is `packageManager` in `package.json`; the Node version is stated in `setup-js`. The Linux
package lists stay in each workflow, because CI's and the release's differ. In a composite action a
`run` step has to name its shell, and `shell: bash` adds `pipefail` where a workflow step's default
does not. `release.yml` also runs them inside its Linux container; start it by hand after a change to
them.

**The keychain service is the running build's identifier.** Only the settings folder, the page's data
and the running instance followed it before, so a build with an identifier of its own still read and
could overwrite the installed app's Hue credentials. The shipped app keeps `com.lumasync.app`, which a
test pins: another service would leave every paired user's credentials behind. `app-load.mjs`
measures such a build ([`debugging.md`](../debugging.md), "What the whole app costs").

**The `Load report` job uses no Rust cache.** `setup-rust` takes an empty `shared-key` for that. A
release build shares nothing with CI's debug builds, and gigabytes read once a week would push the
caches every PR needs out of the repository's 10 GB. What the job measures is in
[`testing-and-verification.md`](testing-and-verification.md), "The bench".

**Every installer carries the notices of the packages in it, made while it is built.** `beforeBuildCommand`
runs `scripts/release/third-party-notices.mjs`, which writes `THIRD-PARTY-NOTICES.txt` for the system being
built; `bundle.resources` packs it beside `LICENSE` and `NOTICE.md`. About 690 kB on Windows (256 works), 750 on
macOS and 1000 on Linux, some 45 kB of it left once packed.

- **It reads what is linked, not what is installed.** Crates come from `cargo tree` for the target, without build
  scripts and macros, plus the `*-src` crates (OpenSSL) whose C code is linked. npm packages and fonts come from
  a Vite build of the frontend, held in memory. Rust's own library comes from the notice in the toolchain, cut
  down to the `lib*.rlib` files the target has: that notice leaves out four crates linked on macOS and Linux.
- **Notices that stand only in a source file are taken in without a list.** `sourceNotices.mjs` reads the
  comments of each linked crate and bundled module. A grant that the package's licence files do not say goes in
  whole (Dmitry Vyukov's queue in `futures-channel`, the W3C's licence in `tao`); a holder they do not name
  becomes a line; a licence that is only named gets its text. The build stops only when that text is nowhere:
  then `named` in `entries.json` holds it, as for `brotli-decompressor`. Holders are compared without years and
  punctuation. Tests, examples, build scripts and mobile code are not read. The X11 and Wayland protocol files
  have to carry a notice; any other XML may.
- **A missing notice stops the build.** A package needs a licence file whose text covers the licence it declares.
  One without a file needs an entry in `scripts/release/third-party/entries.json`, which holds the text and the
  licence it was written for; if the package changes its licence, the entry no longer counts. The same file
  names what no package manager knows (the WebView2 loader, the installers' own programs) and what to leave
  out, and why. A licence notice in our own source has to be listed there under `quoted`.
- **To add one**: take the text from the project's repository at the version in the lock file, put it into that
  folder and name it in `entries.json`. `bun run verify:third-party-notices` checks all three systems at once
  and reports entries nothing needs any more. CI runs it on Linux, and each system's CI build makes its own file.
- **Why it is not a tracked file**: any dependency update would leave it out of date, and Dependabot cannot
  write it, so every one of its pull requests would fail until someone ran a script.
- **Why not `cargo-about`**: it covers crates only. The fonts, the interface, the standard library and the entries
  above would still need this script, and the tool would run in the job that builds the installers.
- **Any other build gets a stand-in**, written by `build.rs`: tauri-build stops at a resource that is not there, and
  `cargo check` runs before anything was made. `scripts/verify/installed-notices.mjs` opens the finished
  installers of each release and refuses one with a stand-in or with a file missing.

**The AppImage is the one installer that carries system libraries, so it has a list of its own.** linuxdeploy copies
some 160 files of Ubuntu packages into it, GPL and LGPL ones among them.
`scripts/release/appimage-libraries.mjs` asks `dpkg` which package and version each came from, on the system that
built it, and writes them with their Launchpad page and copyright file to a text that is published beside the
AppImage. A file without a package or a copyright file stops the release. It is not inside the AppImage: the
libraries are known only after linuxdeploy has packed it.

**The release page says where the source is.** Section 6 of the GPL asks for that beside the installers.
`release-body.mjs` adds the line to the notes, and the draft is asked for it again before anything is published. The
updater feed keeps the notes without it, because the update prompt lists each line as a change.

**Bun's install cache is not cached, because restoring it took longer than downloading.** Over 65 Windows
jobs in late 2026, unpacking the 98 MB archive and installing from it took 43 s at the median, and an
install with no cache 21 s; on macOS it was 9 s against 5. Measure again before adding it back.

**Every action is pinned to a full commit SHA, with the release it came from as a comment.** A tag
can be moved to new code by whoever controls the action's repository; a SHA cannot. Dependabot's
`github-actions` ecosystem reads the `# vX.Y.Z` comment and bumps both together; `/` covers only
`.github/workflows`, so `dependabot.yml` lists `/.github/actions/*` beside it.
Every `actions/checkout` sets `persist-credentials: false`: no job
pushes (releases go through `gh` and the REST API), so leaving the token in the checkout's config
only exposes it to every later step.

**A tool a workflow installs names its version too**: `cargo-audit`, `cargo-deny` and
`license-checker-rseidelsohn`. The audit runs in the job that makes the installers, before them, and the newest
release of a tool could also want a newer Rust than the pinned one. `release.test.mjs` refuses one without a
version. Dependabot does not see these; renew them when the workflow is touched.

**The supply-chain gates, and which job owns each.**

- **`cargo audit`** (in `ci.yml` and `release.yml`) owns Rust advisories, and
  `src-tauri/.cargo/audit.toml` ignores nothing. An ignore added there carries its justification
  in that file, is re-checked every release, and goes the moment the parent bumps. The allowed
  *warnings* it prints — unmaintained `proc-macro-error` and `zbus_names` / `zvariant*` (via
  `notify-rust` and `keyring`'s Secret Service store), unsound `glib` 0.18 — arrive through Tauri's
  own tree and its plugins, mostly the Linux GTK3 and D-Bus stacks. They are not actionable here
  and are not to be pinned around.
- **The updater is built without its `zip` feature**, which is how `zip` (RUSTSEC-2026-0368,
  patched only in 9.x while every updater release pins `zip ^4`) left the tree instead of entering
  the ignore list. The feature only unpacks v1-style `.zip` / `.tar.gz` wrappers on Windows and
  Linux; `createUpdaterArtifacts: true` publishes the bare `-setup.exe`, `.msi` and `.AppImage`,
  and the macOS `.app.tar.gz` path uses `flate2`/`tar` unconditionally. Turning the feature back
  on, or switching to `"v1Compatible"` artefacts, breaks Windows and Linux updates.
- **`dependency-review`** gates each PR's *changed* dependencies: it fails on a high-severity
  advisory, and its licence allow-list is the union of `deny.toml`'s and the npm scan's, so it
  refuses nothing the full-tree scan accepts. Copyleft (GPL, LGPL, AGPL, EUPL, SSPL) is refused by
  absence. A dependency whose licence string GitHub cannot map fails with its name in the log — add
  its purl to `allow-dependencies-licenses` with a reason rather than widening the list.
- **`license-scan`** is the full-tree backstop, weekly and on any PR touching either lockfile or
  `deny.toml`, because `dependency-review` sees only what changed and once passed a crate whose
  licence it could not parse. `cargo deny check licenses sources bans`: crates.io is the only
  allowed source, a git dependency has to be listed in `deny.toml` with a reason, wildcard version
  requirements are denied, and duplicate versions only warn — the ~60 there today are almost all
  the `windows-sys` family pulled at different majors by tauri, tao, wry and the capture crates.
- **CodeQL** analyses `javascript-typescript`, `rust` and `actions`, all with `build-mode: none`;
  only `Analyze (javascript-typescript)` is a required context, so the matrix entry keeps that
  exact name.
- **Dependabot** runs weekly for cargo, Bun and Actions, minor and patch
  grouped per ecosystem, majors alone for individual review. It offers no prerelease unless a
  package is already on a prerelease track, which is what keeps the tree on latest stable without
  an ignore rule. Three rules come from PRs that could not pass:
  - The ecosystem is `bun`, not `npm`. The npm updater refuses a repository locked by `bun.lock`,
    in its own log and in no PR, so the frontend got no update for months. The Bun
    updater opens version updates only, no security PRs.
  - Tauri's crates and its `@tauri-apps/*` packages each have a group of their own. `tauri build`
    refuses a crate and its npm package on different minors, so a cargo-only PR that raised a
    plugin's minor failed on every system, and with it every unrelated update in the same group.
    A Tauri minor still needs both PRs: bring one branch into the other before merging. One PR for
    both sides was turned down: Dependabot allows one entry per ecosystem and directory, so a
    multi-ecosystem group would take in every dependency, not only Tauri's.
  - All `github/codeql-action/*` updates share a PR, because `init` and `analyze` fail at different
    versions.

**Updates ship through GitHub Releases with minisign verification.** The updater checks on startup
and then daily while the app runs, retrying a failed check after 1, 5 and 15 minutes. **An update an
automatic check finds is offered, not put over the window:** a quiet "Update X.Y.Z" item in the status
bar, or an arrow in the compact window's title bar (`UpdateStatusItem`), opens `UpdateModal.tsx`; a check the user started opens it directly. An
update put off with "Later" stays there and is re-checked, so a newer one replaces it.
A failed automatic check is only logged and raised as a low-priority shell notice with "Try again";
the modal reports a failure only for a check the user started (see `ui-and-shell.md`). **A download
cannot be put away:** `download_and_install` downloads and installs in one call, so a download
hidden behind "continue in background" relaunched the app when it finished, unasked; splitting it
(the plugin's `download` then `install`) is what a background download would need. The prompt holds
the keyboard while open — the mode shortcuts are off behind it. Artefacts must include a `latest.json` endpoint.

**The update channel defaults to the running build.** An install that never chose a channel checks
beta while it runs a prerelease (a version with a `-` suffix) and stable otherwise;
`resolve_update_channel` in `commands/updater.rs` and `defaultUpdateChannel` in
`contracts/shell.ts` must agree. An explicit choice always wins, and any stored value but an exact
`"beta"` stays stable, so a corrupt store still never moves anyone onto prereleases. The prerelease
default is the one sanctioned exception, for someone already running one: on stable they would
never be offered the next.

**Tests live in a `__tests__/` subfolder beside the code under test** (`foo.ts` →
`__tests__/foo.test.ts`), never co-located. Mock the Tauri boundary for deterministic frontend
tests. Only add or adjust tests for changed behaviour.

**Work lands on `main` through pull requests.** Branch protection requires five checks:
`Build and Check (ubuntu-24.04)`, `Build and Check (macos-latest)`,
`Build and Check (windows-latest)`, `Analyze (javascript-typescript)`, `Frontend checks`. Renaming a workflow job
renames its status context, and a required context that no job produces blocks every PR until an
admin overrides it — which happened once, with a stale `typecheck` context. A context can only be required once `main` produces it, or every
open PR waits for a check that never comes. `gh api repos/voyvodka/LumaSync/branches/main/protection/required_status_checks` shows the list.

**CI splits by what actually varies per platform.** `check:all` is three parts: `check:frontend`,
`verify:third-party-notices` and `check:rust`. The `Frontend checks` job runs the first with `bun run test`, on Linux
and without Rust; the Ubuntu build job runs the second, clippy, which with the same flags covers the `cargo check` of the
third, and `cargo audit`. Three OSes would add minutes and no signal.
The frontend half has a job of its own because it was three of the Ubuntu job's eight minutes, which
made that job the one a PR waited for. A new check that needs no Rust build goes into
`check:frontend`, and so reaches CI, the pre-push hook and the release at once. `cargo fmt`, `clippy -D warnings`
and `cargo test` run on all three and are *not* part of `check:all`, so a green `check:all` on a
Rust branch can still fail CI on formatting. CI and CodeQL cancel a PR's superseded run and never a
run on `main`: PRs may merge without being up to date, so that run is the first to see two of them
together, and it is what saves the caches PRs restore. `release.yml` cancels nothing, because a
half-published release is worse than a wasted run.

**A draft pull request runs the light checks alone**: `Frontend checks`, CodeQL without its Rust part, and
the dependency checks. The three system builds and CodeQL's Rust part start when it is marked ready, which is
what `ready_for_review` in the triggers is for. It cannot slip through unbuilt. GitHub counts a required
job that was skipped as passed, but it judges a job's `if` before it applies the matrix, so what a draft
reports is one skipped job with the literal name `Build and Check (${{ matrix.os }})`. The three required
names are not reported at all, and a required check that is missing blocks the merge, auto-merge
included. **So keep the draft condition on the matrix job**: the same condition on a job whose name is a
required one would report a pass.

**Main skips macOS when a pull request already passed on that very tree.** Runs on `main` often test
the same files twice, and macOS runners are the ones GitHub runs short of. The macOS job of a pull request ends by
leaving an artifact named `macos-tested-<tree>`, after the git tree it built, which is the pull request merged
into `main` as it stood then. The `plan` job looks for the tree of the new commit. It is not there when another
pull request landed in between, when the run came from a fork, or after 30 days, and then macOS runs.
Ubuntu and Windows always run.

- **The caches stay alive.** A cache saved by `main` is the only kind every pull request can read. Ubuntu's and
  Windows' are written as before, by the run on `main` whose key has none yet. macOS is skipped only
  while `main` holds a macOS cache younger than the last change to what the key is made of (dependencies,
  toolchain, Cargo config, the setup action); a merge that changes one of those builds macOS and saves
  the new cache. The Monday run always builds all three. A cache that was read within seven days is kept, and every
  pull request reads macOS's.
- **When GitHub does not answer, macOS runs.**

**A required job that never gets a runner keeps blocking the merge; rerun only that job.** GitHub
cancels a job no runner picked up within 15 minutes, with the annotation *"The job was not acquired by
Runner of type hosted even after multiple attempts"*. It happened to `Build and Check (macos-latest)`
three times in a row on 2026-12-23, for lack of macOS capacity at GitHub, not for anything in the
workflow. The check has to stay red: nothing was tested on macOS. Auto-merge stays armed, so when the
queue clears, `gh run rerun --job <databaseId>` (the id from `gh run view --json jobs`, not from the URL) is all it needs; the jobs that passed keep their result.
An automatic rerun was left out while this is rare, because it needs a workflow holding an
`actions: write` token.

There is no docs-only path filter, on purpose. A job-level `if:` on the matrix job skips it, and as with a
draft the required `Build and Check (*)` contexts never come, so every docs PR would
wait on checks that never arrive. Only per-step conditions would be safe, and the minutes saved did
not justify them.

**A change that needs real hardware may merge before its device check, but never ship before it.**
When a Hue bridge or a strip is not at hand, a PR that is green locally and in CI merges so the work
built on it is not blocked; its device checklist goes on the pre-release list, and the release waits
for it. CI and fakes prove the code does what its tests say, not what a bridge or a controller does.

**The beta update channel is fed from an anchor release, because GitHub has no "latest prerelease"
URL.** The stable endpoint in `tauri.conf.json` resolves through
`/releases/latest/download/latest.json`, and `/releases/latest` returns the newest release that is
neither a draft nor a prerelease — so a prerelease's `latest.json` is unreachable at any stable
address. The `publish` job therefore copies it onto a fixed release tagged `beta-channel` as
`latest-beta.json`. Three properties make that safe, and each is load-bearing:

- **The anchor is itself marked prerelease.** That is the only thing keeping it out of
  `/releases/latest`; a normal release there would hijack the stable feed for every install.
- **Stable tags refresh it too.** Beta is a *superset* of stable, not a fork of it. Without this a
  tester sitting on `1.5.5-rc.2` would never be offered `1.5.6`.
- **The refresh runs after the signature check and before the undraft.** A failure leaves
  the release a draft and the job re-runnable; a published release with a stale beta feed is worse
  than one that has not published yet.

The `beta-channel` tag does not match `release.yml`'s `v*.*.*` trigger, so creating it cannot
recurse into another release run.

**A candidate publishes its own changelog section, `## [X.Y.Z-rc.N]`: what changed since the previous
tag.** The job fails when the section is missing or empty. Until 2026-12 a candidate published the
whole `## [X.Y.Z]` section, so 93 of the 98 bullets in `v1.5.5-rc.6` were the ones in `rc.5` and a
tester could not find what to try.

**A prerelease carries its suffix in the tree version, and MSI needs a pinned version because of it.**
The bundler reads the version from `Cargo.toml`, not from the tag — so a tree
reading plain `1.5.5` produces artefacts named `LumaSync_1.5.5_*` and a feed saying `1.5.5` even when
the tag is `v1.5.5-rc.1`. The updater decides with `release.version > current_version`, so that build
can never be upgraded to `rc.2` or to stable `1.5.5`: both comparisons are `1.5.5 > 1.5.5`. The tag gate refuses such a tag, and the three
version locations therefore carry `1.5.5-rc.1` in full.

The MSI bundler refuses that: *"optional pre-release identifier in app version must be numeric-only
and cannot be greater than 65535 for msi target"*. `bundle.windows.wix.version` is pinned to the core
`X.Y.Z` instead of being derived, which makes it a **fourth** version location — and `version-parity.mjs`
checks it, because a stale pin is a Windows upgrade that silently never triggers.

**Windows cannot upgrade between builds that share an `X.Y.Z`, and no version scheme fixes it.**
Microsoft is explicit: *"Windows Installer uses only the first three fields of the product version.
If you include a fourth field in your product version, the installer ignores the fourth field"*, and
*"at least one of the three fields of ProductVersion must change for an upgrade"*. So `1.5.5-rc.1`,
`1.5.5-rc.2` and `1.5.5` all present as `1.5.5` to Windows Installer, and the updater's
`msiexec /i` does not perform an upgrade between them. Using a numeric suffix (`1.5.5-1` →
`1.5.5.1`) changes nothing, because that lands in the ignored fourth field. **Windows testers must
reinstall each release candidate by hand.** The real fix is to make NSIS the Windows updater target —
it overwrites rather than consulting a product version — which is a separate change.

**A tag push is not gated by branch protection, so `release.yml` gates it itself.** Protection rules
apply to pull requests into `main`; nothing stops a tag on any commit, including one that never saw
review. The release job therefore asserts the tagged commit is contained in `main` and was
introduced by a *merged* pull request. Provenance is checked rather than re-running the required
contexts against the merge commit: `main`'s own run can be red for a reason that is not the commit's (a
new advisory, a registry outage, no free runner) when its PR was fully green — requiring `success`
there would block legitimate releases. A merged PR cannot exist without the required checks having passed, which
is the same guarantee arrived at from the other side. So the tag goes on the squash-merge commit on
`main`, never on a branch commit. A third gate refuses a tag that sorts below an existing one under
semver (`v1.5.4-rc.1` after `v1.5.4`): the version gate compares the tag with the tree and cannot see
a backwards tag, which would ship a feed older than what users run.

**The version gate also runs on every PR, not only on a tag.** `scripts/verify/version-parity.mjs`
is in `check:all`: the four places agree, `Cargo.lock`'s `lumasync` entry was refreshed by
`cargo check`, `CHANGELOG.md` has exactly one heading for the version, and the notes are within their
limits. `release.yml` runs the same script, then `scripts/release/check-tag.mjs`, the one check that knows
the tag. It compares the whole version. The earlier one compared only `X.Y.Z`, so `v2.0.0` on a tree
still reading `2.0.0-rc.3` was refused after the whole build. Learning at tag time that a version drifted
is the most expensive moment to learn it: the work is already merged.

The `build` job runs the whole gate again, because a tag push runs no CI: `check:all`, `bun run test`
and `cargo audit` on Linux, and `cargo fmt`, clippy and `cargo test` on all three systems. Clippy with
the same flags covers `cargo check`, so that has no step of its own outside `check:all`. The Linux-only
steps test `runner.os`, never a runner image name, so they survive the next image move.

`src-tauri/crates/lights` is a workspace member. Clippy and fmt reach its code through the app, but not its
tests: those need `-p lights`, which has a step of its own in `ci.yml`.

**`CHANGELOG.md` is what a user reads in two minutes, not an audit log** — the commit history is the
audit log. The same text is the GitHub release, the website's changelog page and the in-app update
prompt.

- **It is written at release time, from the merged PRs.** A PR carries a `User-visible:` sentence for each piece of work and
  leaves the file alone. When every PR wrote its own entry, `[Unreleased]` reached 291 bullets and
  21,000 words, most of them telling the bug behind a fix.
- **The limits are in `scripts/verify/lib/releaseNotes.mjs`** — 25 words a bullet; 25 bullets and 450
  words for a stable version, 10 and 200 for a candidate. "About 25 words, roughly ten to twenty
  bullets" stood here before and nothing measured it. `verify:version-parity` applies them to the
  version in the tree and to the stable one it leads to, never to an older section. Raising one is a
  decision; the usual answer is to merge bullets.
- **While candidates are out, two sections change.** `## [X.Y.Z]`, undated, says what differs from
  the last *stable* version and is rewritten, not added to. Under it, `## [X.Y.Z-rc.N]` says what
  differs from the previous tag and replaces the previous candidate's, whose text stays in its GitHub
  release. The stable release dates the first and removes the second. `[Unreleased]` holds nothing.
- **A thing that no user of the last stable version had is not a fix**, and a thing a release build
  leaves out is not in the notes: the 3D room stood in them for weeks while only dev builds carried it.
- **Keep a Changelog 1.1.0 headings only, each once, and one line per bullet.** The update prompt knows
  Added, Changed, Removed and Fixed; it lists what stands under any other heading with the group
  above, and shows a wrapped line as a bullet of its own. Refactors, tooling and dependency updates
  are left out unless a user notices them.

## The package manager and its dependencies

**Bun is the package manager, and `bunfig.toml` pins `linker = "isolated"`.** Bun defaults to the
hoisted linker for a single-package repo, which flattens every transitive dependency into the top
level of `node_modules`. That silently removes the phantom-dependency protection the previous pnpm
setup gave us: an import of a package we never declared would resolve at runtime and pass CI, then
break for anyone installing with a different resolver. Isolated keeps the symlinked layout, so only
the declared dependencies sit at the top level: a name in `ls node_modules` that `package.json` does
not list means the setting is not in force. Do not drop the file to "simplify" the install.

**`bun test` is not `bun run test`.** The first is Bun's own runner, which ignores
`vitest.config.ts` and turns the suite into hundreds of failures that read like a regression.
`bunfig.toml`'s `[test] root` confines it to `scripts/bun-test-guard`, whose one failing test names
the right command. Node stays installed (22 in CI) — vitest, the Tauri CLI and every
`scripts/verify/*.mjs` run under it — but it is never the package manager.

**`package.json` carries no dependency overrides.** Add one only for an advisory the direct tree cannot
resolve, and record the reason here, since `package.json` cannot carry it.

**Vitest sets the lowest Node:** 22.12 or later in 22, any 24, or 26 and later.

**`trustedDependencies` is empty, not absent.** No package here needs its install script. Without the
field Bun would run those of every package on its own built-in list.

## Gotchas

- **`cargo build` and `bun run tauri build --debug` write the same path and produce different binaries.** Both land on `src-tauri/target/debug/lumasync`. The cargo one loads the frontend from the Vite dev server, so launching it without `bun run dev` running gives a blank window and `Could not connect to localhost:1420` in the Web Inspector — an intact app with no content, indistinguishable from a broken one. Nothing about the path reveals which is there. Use `bun run tauri dev`, or rebuild with `--debug --no-bundle` to embed the frontend. `scripts/verify/launch-smoke.mjs` asserts the frontend is embedded and fails immediately rather than waiting out its timeout.
- **`build.rs` embeds `windows-app-manifest.xml` into every linked target**, not just the bin. Test binaries reach comctl32 v6 through tauri's tray/menu stack, and Windows refuses to load them without the manifest (`STATUS_ENTRYPOINT_NOT_FOUND`).
- **`cargo test` needs `--test-threads=1`.** The worker-touching `lighting_mode` tests serialise themselves on a `WORKER_TEST_GUARD` mutex shared by the tests of that module that start a worker, but that guard covers only them. Other process-global state has no such cover: the Hue area cache (`hue/area_cache.rs`) keeps its slots in a static, its own `CACHE_TEST_GUARD` serialises only its own tests, and the Hue sender and pairing paths clear it. At default parallelism `concurrent_cached_readers_coalesce_into_one_fetch` counted three fetches where it expects one. Run the suite as CI does; a failure seen only in a parallel run is not evidence against a change.
- **A green CI run proves the debug binary starts, not the installer.** `scripts/verify/launch-smoke.mjs` launches debug binaries on all three platforms; Windows uses `tauri.windows-smoke.conf.json` because WebView2 can lose the embedded top-level request when a debug webview starts hidden. `release.yml` launches the mounted `.dmg`, the AppImage, and the Windows release binary before anything is signed. The `.msi`, `-setup.exe`, `.deb` and `.rpm` are never installed in CI: take them from a run started by hand and install them.
- **Log lines twice: `tauri_plugin_log::Builder::new()` already carries `[Stdout, LogDir { file_name: None }]`, and `.target()` appends.** Two `.target()` calls therefore made four sinks: stdout twice (every line doubled in `bun run tauri dev` and in CI's captured stdout), our named file, and a second file named after the package — `LumaSync.log`. In release that second name and our `lumasync.log` are the same file on macOS and Windows, so the release log carried every line twice; in dev it left a stray `LumaSync.log` next to `lumasync-dev.log`, which is the file the smoke `--log-file` deletion below once destroyed. `.targets([...])` replaces the default set instead of adding to it. A line seen once on stdout and once in the file is the two sinks doing their job; the same line twice in one place is a regression of this.
- **`launch-smoke.mjs --log-file` scans the file from its size at launch and never deletes it.** A stale log would match the startup marker without the app ever starting, so only bytes appended after the script starts count; a file that is *shorter* than it was at launch was rotated or truncated and is read from the top. It used to delete the file instead, which on a developer machine is the live log — and on macOS's case-insensitive filesystem `lumasync.log` and `LumaSync.log` are the same file, so it once destroyed months of history. `overlay-smoke.mjs` follows the same rule.
- **No duplicate `## [X.Y.Z]` headings in `CHANGELOG.md`.** `release.yml` extracts notes with `awk` and stops at the first match. It also stops at a bare `---` line, so a horizontal rule inside a section silently truncates the published notes.
- **The bundle has a size gate per chunk class, and it fails.** Vite's 500 kB default measures download cost over a network; a Tauri bundle is read off local disk and never pays it — what matters here is parse time and memory per webview. Vite's `chunkSizeWarningLimit` used to be the ratchet, but it is one number for every chunk and only warns, and nothing fails on a warning: by 2026-10-14 the entry had passed it (329 kB against 300) with every build printing the warning. `verify:chunk-budget` (`scripts/verify/chunk-budget.mjs`, in `check:all`) builds into a temporary directory in under a second and checks two classes from Vite's manifest: the **entry** — the HTML entries and their static imports, what every window including each twin overlay parses at start — and every **lazy** chunk, each against its own budget, with a `NAMED` line for a chunk that is allowed to be bigger on purpose. Each budget was set just above the size of its day, so that real growth trips it; raising one is a decision, written here with its reason in the same change. For the room's chunks that no longer holds: the editor moved out of `RoomMapSurface` on 2026-12-24 (next entry), and until their budgets are lowered to match, either can more than double before the gate says anything. The budgets live in one file, `scripts/verify/chunk-budgets.json`, which `vite.config.ts` reads for `chunkSizeWarningLimit` too, so Vite's own warning cannot drift from the gate. `RoomView3D` is the named chunk that is big on purpose: three.js and the 3D room view, 700 kB against 660.9 kB measured on 2026-10-15 (578 kB before the parametric furniture models, 588 kB with them, 640.5 kB after the materials pass). The lamp-light pass took it from 640.5 to 660.9 kB, nearly all of it three's post-processing (`EffectComposer`, `UnrealBloomPass`, `OutputPass`) for the bulbs' glow; the glow is what makes a lamp read as lit, and the budget rose to 700 kB for it and for the scene moods that come next. It had passed its old 600 kB budget unseen — at 634.7 kB after the room's surfaces, lamp models and wardrobe — because release builds left it out until 2026-12-24 and the gate measured it only with a build flag set. The materials pass (fabric, wood, metal and leaf shading, foliage, soft cushions) added 5.4 kB of it; a studio environment map for reflections cost far less in bytes but lit the evening room like daylight at any useful strength, and was left out. It stood at 699.9 kB on 2026-10-16, 52 bytes under, when a byte count by source map showed three's whole curve family (`Shape`, `Path`, every `Curve` class, `ShapeUtils`, earcut — about 24 kB) in it for one thing: the selection's rounded floor outline drawn with `ShapeGeometry`. The outline is now two matching outlines stitched into a strip by hand (`scene/selection.ts`), and the chunk fell to 676.2 kB with nothing drawn differently. Count the bytes before raising the budget: an import from `three` can carry much more than its class. What is left is mostly irreducible — about 420 kB is three's core and renderer; the animation classes (~14 kB) stay because three assigns to their prototypes at module level, and `treeshake.propertyWriteSideEffects: false` won back only 0.5 kB, not worth an app-wide rule. `OrbitControls` (19.8 kB) is the next largest piece a hand-written orbit could replace, at the cost of its touch, damping and key handling. It is its own lazy chunk, fetched only when the view opens and never warmed on idle, and the view hands its WebGL context back when it closes (`ui-and-shell.md`, "Per-window bundles"). Its `NAMED` line carries `alone`: the gate fails when another chunk imports it statically or it is folded into one, so no page can come to load three.js along with itself. The entry budget rose from 345 to 350 kB on 2026-10-15 for copy, not code: both locales live in the entry, and a pass that rewrote the app's notices, settings and room map in plain words and added the room's floor and wall names took it to 345.3 kB. The lazy budget rose from 180 to 190 kB the same day for the room-map editor, its largest lazy chunk (`RoomMapSurface`), which reached 181.8 kB with code it is meant to hold: one drag rule for every handle with Esc to cancel, a free-floor search for new pieces, Hue lights on one spot fanned out, walls drawn over the furniture, and a retry for a failed save. It rose again to 200 kB that evening, at 190.5 kB, for a Hue light's model and facing in the inspector, the facing wedge on the plan and a moved light sitting on the piece under it — the editor half of the room's lights, with strip mounting and more furniture to follow. It rose to 210 kB on 2026-10-16: the release build stood at 199.1 kB and the spike build, which also carries the 3D view's host, at 202.4 kB, after strip height, density and corners, the Templates entry with the Showroom and the room's finishes. Lazy-loading the template picker was the alternative and was turned down: an empty map opens on it, so first run would wait on a fetch behind a blank panel. It rose to 225 kB the same afternoon, at 208.5 kB in the release build and 211.3 kB in the spike build, for the ceiling lights — a fixture that hangs where it is chosen, "Hang from the ceiling" and the plan's overhead ring — and the 3D room's Daylight setting, with the room's walls, beams, windows and doors next. It rose to 240 kB on 2026-10-17, at 230.4 kB in the release build and 230.1 kB in the spike build: a byte count by source map against the branch before showed 5.7 kB of the 8.7 kB growth in the furnished templates (each now laid out with its windows, doors, ceiling lights and the spots its Hue lights suggest), and the rest in a pass of small editor fixes — a ⇧-picked group moving as its members move alone, Esc putting a gesture back, a failed read offering a retry. The templates are data already written tersely; turning their spots into tuples would win back about half a kilobyte. It rose to 250 kB on 2026-10-18, at 242.3 kB: a byte count by source map against the commit that set 240 kB put 8.6 kB of the 11.8 kB growth in the house lights (their inspector, plan object, "Drive with a Hue light" picker and model) and 2.4 kB in Hue zones becoming cubes (`zoneCube.ts`, the size and height fields). No dead code turned up; lazy-loading the shortcuts list (2.2 kB) was turned down, since its button would open on an empty popover the first time. It rose to 255 kB on 2026-10-19, at 247.9 kB in the release build and 250.4 kB in the spike build: a byte count by source map against the commit that set 250 kB put 3.1 kB of the 6.8 kB growth in snapping — one model for the plan and the 3D room with walls, turned pieces and a light's mirror, its screen-pixel reach and hold, the guides and the "Snap to objects" switch — and 2.4 kB in Hue zones (`zoneCube.ts`, `zoneColor.ts`). No dead code turned up in either. The shell-state migration steps load only for a snapshot older than the current schema (`readSnapshot` in `persistence/windowShellState.ts`): statically imported, they and everything they reached — the legacy strip and Hue-position helpers among them — sat in every window's entry for a pass that runs once per upgrade, and the dynamic import took the entry from 351.9 to 333.3 kB on 2026-10-18. A failing entry most likely means something heavy was imported statically from `main.tsx`. For scale, measured the same day: a window's baseline is a 40–190 MB WebContent process, so bundle bytes move parse time by milliseconds and heap by about a megabyte — the gate keeps the entry honest, it is not where the memory goes.
- **`main.tsx` names `QuickLights` beside `App`, though `App` imports it.** The mode strip, the stages and the scenes are what both faces of the main window show, about 67 kB. They were a chunk of their own while the preview's popup had modes too and shared them; with the bar in its place nothing else imported them, and they folded into `App`, which went from 243 to 323 kB, over the lazy budget, with the window reading the same 356 kB in all. Naming the module as an import of its own keeps the two apart, each held to the budget, and read side by side. The settings page left `App` in the same change, a full-only section like the others, which took 25 kB off what the compact window reads. The preview's window went from 116 to 24 kB.
- **`RoomMapSurface` has its own 265 kB line since 2026-12-23, raised to take the Vite 8.4 update and still to be reviewed.** Vite 8.3.8 (Rolldown 1.2.19) to 8.4.5 (Rolldown 1.5.1): 248.6 to 258.9 kB in the release build, 262.2 kB in the spike build. Cause: the chunk holding `furnitureModel.ts`, `FurnitureGlyph.tsx` and `usePaletteKeys.ts` (16.3 kB), imported only by `RoomMapSurface` and two popovers that import it too, is now folded into it; opening the room map loads 270.8 kB in 4 files before and 265.1 kB in 3 after. With the 3D room in every build it stood at 268.5 kB, 3.5 over; the room's settings panel is now fetched when it is first opened, as the library and the templates are, and the chunk measures 261.5 kB. The objects list and an image's card followed, each fetched as its button is reached or its image picked, which took it from 261.2 to 257.7 kB; a card that comes after its selection takes the focus as it arrives (`landLate` in `RoomDock.tsx`). The two Hue cards (8.6 kB) are fetched when the dock opens in a room with Hue lights, and the cards of what the house itself has, its lamps, windows and pictures, in a room with any, so a pick of one seldom waits; `fetchedCard` in `DockCard.tsx` renders a card already read in the same frame, where `lazy` alone would blank the dock for one. By 2026-12-24 it was back at 265.0 kB, 12 bytes under. A byte count by source map put about half of it in what only the Edit face draws, and the map opens on the room: the editor is now its own chunk (126.7 kB, on the ordinary lazy budget), and with it went the glyphs only it and the template previews draw (`FurnitureGlyph`, `ScreenGlyph`, 13.3 kB) and the wall and snapping geometry it shares with the 3D view (11.9 kB, read by whichever opens first). The templates' data and picker (13.2 kB) are read by an empty map or the Templates drawer. The first-run picker was kept in before because it would have waited behind a blank panel; it waits under the line the map is read under instead. `RoomMapSurface` stands at 105.3 kB, and looking at a finished room no longer reads the rest. A module both faces use stays in it, so code for one face is best imported by that face alone.
- **`RoomView3D` rose from 700 to 715 kB on 2026-12-23 to take `three` 0.188, still to be reviewed.** Spike build on Vite 8.4.5: 698.1 kB with `three` 0.186.1, 712.5 kB with 0.188.0. Cause: the growth comes with `three` itself (on Vite 8.3.8: 699.8 at 0.186.1, 703.6 at 0.187.0, 714.2 at 0.188.0); which modules grew was not counted. The models, lamps and screen were redrawn the next day inside that budget: our own glow passes in place of three's (`scene/bloom.ts`) took 713.1 kB to 694.5 kB, and the new geometry and shaders brought it to 710.0 kB; shipping it, with its lighter drawing and its way back from a lost context, stands at 713.5 kB, with 1.5 kB free. What gave the next models room was not theirs: shader text ships as written, and the build now takes the indentation and comments out of three's and ours (`leanShaders` in `vite.config.ts`), which took the chunk to 705.4 kB with every pixel the same. On 2026-12-24 it went from 710.3 to 660.5 kB, again with every pixel the same: 154 kB of it was shader text, so the plugin (now `scripts/build/leanShaders.ts`) also drops the spaces around punctuation, and leaves empty the shaders the room never compiles — the programs of materials it has none of (phong, toon, matcap, normal, points, sprite, shadow), and the parts of the others that sit whole inside the `#if` of a feature it does not use (transmission, clearcoat, iridescence, light probes, skinning, morph targets, batching, clipping, alpha hash, bump and displacement maps). On 2026-12-26 the programs of a scene's background and the parts for environment, normal, occlusion and emissive maps, fog, a logarithmic depth buffer and dithering went the same way, 10 kB. `LEFT_OUT` is the list, and its test holds each entry to that. Dev and the tests still have them all, so naming one of those materials or features in `src/` fails the build, with the list to take it off: without that it would draw in dev and not in a release. An edit of three's shaders replaces an `#include` line, which ships as written, or is marked `/* glsl */` so that both sides are made lean alike; the two test files fail one that does neither.
- **What the 3D room needs only while it is edited comes with the editor** (`room-view/ui/editTools.ts`): shaping a strip, the lines a carried piece meets, floor plans, a piece stepped in place, a strip carried off a pole. `RoomMapEditor` hands it to `RoomView3D` as `tools`, so it is there with the first press and View never fetches it; it took `RoomView3D` from 714.8 to 698.3 kB. It imports `three` and the scene for types alone and is handed their values (`scene/editKit.ts`), as the accents are: a static import back would carry the 3D room along with the editor.
- **The test environment installs its own `localStorage`** in `src/test/setup.ts`. Node ≥ 24 defines an experimental `localStorage` global that reads back as `undefined` without `--localstorage-file`, and it shadows the one happy-dom provides. CI runs Node 22 and never saw it; on a newer local Node every `HsvColorPicker` recent-colors read and write threw into its own `catch`, so the feature was inert in tests and nothing failed. Anything reached through `window` deserves the same suspicion when local and CI Node versions differ.

- **Never share `CARGO_TARGET_DIR` across worktrees.** The `lumasync` package hashes collide across checkouts, so tauri-build's generated capability ACL from one branch ended up in another branch's binary, which then refused a command at runtime while its probe still passed. Every worktree builds in its own `src-tauri/target`.
- **A worktree without its own `node_modules` resolves an ancestor's.** Module resolution walks up the directory tree, so a worktree placed inside the checkout picks up the main copy; a stale one there once dropped the bundled fonts from a build. Run `bun install --frozen-lockfile` in every worktree before building.
- **sccache was measured and reverted.** A cold `cargo test --no-run` took 79 s without it and 131 s with a warm cache, and the incremental main crate is never cacheable, so it cost time rather than saving it.
- **On Windows the vendored OpenSSL needs a full perl.** Git Bash puts its own perl first on `PATH`, and that one lacks `Locale::Maketext::Simple`, so a cold build fails there and in git hooks while a warm one passes. Start cargo from PowerShell with Strawberry Perl installed, or set `OPENSSL_SRC_PERL` to its `perl.exe`, which `openssl-src` reads first.

## The Windows overlay probe

The `windows-latest` CI job is the only Windows desktop the calibration overlay
ever reaches, so it is the test bench for R29 (overlay opens blank / wedges the
app). One step runs after the Windows launch smoke and **gates the job**:
`scripts/verify/overlay-smoke.mjs --mode default --gate`, which fails unless the
overlay painted its edge band (≥ 1 % changed), stayed transparent (≤ 10 % of the
interior changed) and both hit-test points fell through it.

**What the first runs established (2026-08-18, PR #316).** With the sweep in its
default `transparent` mode the overlay drew its capsules over the desktop — edge band
5.1 % changed, interior 0.2 %, `WindowFromPoint` at the centre resolved to the main
window's webview underneath and at the top edge to the desktop's `SysListView32`.
With `--mode transparent+layered`, the ≤ 1.5.5 sweep, **the whole display went solid
black** — 69 % of the band and 33.5 % of the interior changed, `after.png` is black
edge to edge — while hit-testing still fell through. That is the R29 report
("nothing on screen, nothing to click"), reproduced and released by one flag. The
sweep also showed the WebView2 tree the overlay contains: `WRY_WEBVIEW` and
`Chrome_WidgetWin_0` in our process, `Chrome_WidgetWin_1` and
`Chrome_RenderWidgetHostHWND` in the browser process, `Intermediate D3D Window` in
the GPU process already carrying `WS_EX_LAYERED | WS_EX_NOREDIRECTIONBITMAP` of its
own; `SetWindowLongPtrW` landed cross-process on all of them. It also showed the
last-error slot reading 6 after a set that had landed on an in-process window, which
is why the sweep judges success by re-reading the style rather than by the return
value.

A run launches the same debug binary the launch smoke uses with
`LUMASYNC_SMOKE_OVERLAY_TRIGGER` pointing at a file. A debug-only watcher
(`src-tauri/src/smoke_overlay.rs`) polls for that file and, when it appears, opens
the calibration overlay on the primary display through the ordinary
`open_display_overlay` path, then logs `[smoke-overlay] opened … outer=x,y WxH` so
the rect is known from outside the process. `scripts/verify/win-overlay-probe.ps1`
then reads the result from the outside: every top-level window of the PID and every
descendant with class, owning PID and `GWL_EXSTYLE` in hex;
`WindowFromPoint` at the overlay centre and 3% inside the top edge; and a
pixel diff of the overlay rect against a baseline screenshot taken before the
overlay opened, split into an outer 8% band (where the LED capsules are drawn) and
the inner region.

Reading the `overlay-smoke-windows` artefact: `probe.json` carries the whole dump
plus a `verdict` block, `sweep-log.txt` holds every `[overlay-sweep]` and
`[smoke-overlay]` line including the per-child ex-style transitions, and
`baseline.png` / `after.png` are the two frames the diff compared. In the verdict,
**`bandChangedPct` near zero means the overlay painted nothing, and a large
`innerChangedPct` means it is opaque** — the second is what the ≤ 1.5.5 sweep does.
`--mode transparent+layered` re-takes that evidence on demand; it is not run in CI.
`pointHitsOverlay: false` is the *healthy* reading: a click-through overlay is meant
to be skipped by hit-testing, so the point lands on whatever is underneath.
`childrenWithLayered > 0` in the default run would mean the #314 fix is not holding.

The driver duplicates launch-smoke's launch/marker/kill sequence rather than sharing
it. Launch-smoke gates every release on three platforms; moving it to serve a probe
buys nothing and risks that.

### The tray rescue leg

The pixel diff says whether the overlay drew itself correctly. It says nothing about
whether it can be *taken down* — and that is the other half of R29, because the
overlays are `closable(false)`, `skip_taskbar(true)` and undecorated, so the tray's
**Close Stuck Windows** item is the only surface left when one misbehaves.

After the probe, the driver touches a second file, `<trigger>.close`. The same
debug-only watcher calls `close_all_overlays` — the exact function the tray item
calls, on the main thread it calls it from — waits 1.5 s for the queued `close()` and
`show()` to land, and logs:

```
[smoke-overlay] rescued overlays=0 main_visible=true
```

`overlays` counts **visible** windows other than `main`. Visible, not merely present:
a window can still be listed while its destroy completes, and a hidden window covers
nothing. Under `--gate` the run fails unless that count is 0 and
`main_visible=true`; a timeout waiting for the line means `close_all_overlays` never
returned, which is a wedged main thread rather than a slow one.

## The CI platform bench

Three more hooks reuse the same idea — a `#[cfg(debug_assertions)]` function, armed
only by an environment variable, reporting one parseable log line — to answer
questions that need a machine nobody on the project owns: a Credential Manager, a
Secret Service, a Windows compositor. They live in `src-tauri/src/smoke_bench.rs` and
ride inside the ordinary launch smoke, which grew `--expect` for exactly this.

Every hook is armed by `<VAR>=1`. Anything else, including an empty string, leaves it
off and logs a warning — CI `env:` blocks make an empty value easy to produce by
accident, and an accidental capture probe costs a screen-recording prompt.

| Hook | Variable | Proves |
|---|---|---|
| Credential round-trip | `LUMASYNC_SMOKE_CREDENTIALS=1` | The OS keychain stores, returns and deletes a secret — Windows Credential Manager and Linux Secret Service, the two backends the maintainer's machine cannot reach |
| Capture probe | `LUMASYNC_SMOKE_CAPTURE=1` | One real frame comes back from the live capture path at the size the downscale policy promises |
| Capture routes | `LUMASYNC_SMOKE_ROUTES=1` | What a Windows that refuses to be captured answers, and whether its second route works there. Never run in CI: it is for a machine that refuses |
| Overlay rescue | `LUMASYNC_SMOKE_OVERLAY_TRIGGER=<path>` | The tray teardown path still empties the screen (above) |

### Reading the capture routes

Some Windows machines refuse Graphics Capture (`0x80070005`) with every privacy switch on, and the
capture library drops the number. Desktop Duplication is said to work there. Before a second route is
built, one such machine has to show it:

```
[smoke-routes] windows=25H2 build=26200.9974 elevated=false
[smoke-routes] consent=graphicsCaptureProgrammatic machine=Allow user=Allow user-desktop=Allow
[smoke-routes] route=graphics-capture display=0.0 stopped=item code=0x80070005
[smoke-routes] route=duplication display=0.0 frame=2560x1440 ms=41 masked=false
[smoke-routes] route=graphics-capture display=main stopped=AMBILIGHT_CAPTURE_ITEM_CONVERSION_FAILED
[smoke-routes] done graphics-capture=refused duplication=works
```

- `display=0.1` is the second display of the first graphics card. A laptop has two cards and shows its
  display on one of them, so both are asked.
- `display=main` is the route Ambilight takes, with its settings and its own reason.
- `masked=true` says that the system blacked out something it protects.
- `consent` is what Windows has stored, `-` where there is nothing. It does not predict a refusal; it
  is there because `Deny` is the user's answer, which a second route must not go around.

`refused` beside `works` is what a second route needs. It is a debug build's hook, so such a machine
runs `LUMASYNC_SMOKE_ROUTES=1` with the binary of `bun run tauri build --debug --no-bundle` and sends
these lines. They name no display, person or file.

### Reading the credential line

```
[smoke-cred] backend=keychain roundtrip=ok set=12 get=3 delete=8
[smoke-cred] FAIL step=verify backend=keychain detail=read-back differs: wrote 30 bytes, read 0 bytes
```

Timings are milliseconds. The account is `__lumasync_smoke_roundtrip__`, deliberately
unlike any real one (`hue-app-key`, `hue-client-key`), and it is deleted on every path
out of the hook including the failing ones — a leaked entry outlives the process and
on Windows shows up in the user's Credential Manager.

**`backend=` is the whole point of the line.** A debug build seeds `DevFileStore` in
`setup` so `bun run tauri dev` stays out of the OS keychain, so the hook on its own would
happily round-trip a JSON file and report success. The CI step therefore also sets
`LUMASYNC_DEV_USE_KEYCHAIN=1`, and the expectation is on the full
`backend=keychain roundtrip=ok` rather than on `roundtrip=ok` — that pairing is what
makes the result a statement about the OS keychain instead of about a temp file.

`step=` names which of set / get / verify / delete / verify-gone failed.
`verify-gone` failing — the entry surviving its own delete — is the one worth reading
twice: it means the backend is not writing through, and every credential the app
thinks it revoked is still there.

### Reading the capture line

```
[smoke-capture] frame=480x270 pixels=129600 avg=31,28,44 borders=0.0000,0.0000,0.0000,0.0000 ms=412
[smoke-capture] SKIP code=AMBILIGHT_CAPTURE_PERMISSION_DENIED
[smoke-capture] FAIL code=AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND
```

`frame=` is the size *after* the platform's downscale, which is the number GAP 3 and
backlog #234 are about: macOS asks SCStream to scale on the GPU, Windows does it on the
graphics card, Linux per pull on the CPU. A line reporting the panel's native
resolution is the gap, quantified, rather than asserted.

The first local run put a number on something the prose had rounded off. macOS, Linux and a
Windows card that cannot shrink divide by an **integer** factor (`MAX_CAPTURE_DIM / longest side`, floored, min
1), so "capped at 640 px" is really "capped at 640 px only when the ratio happens to
land on one". A 1800-px-wide display divides by 2 and captures at **900×584** — 1.98×
the pixels of a true 640-px cap, on every frame. The cap is a ceiling of 1279 px in
the worst case, not 640. Windows halves on the card instead, so 1080p and 4K both give
480×270 there ([`output-timing.md`](output-timing.md)). Worth knowing before anyone reads a
frame size as proof of parity.

`borders=` is `top,right,bottom,left` as fractions, from the same
`detect_black_borders` the live worker runs, at the same threshold —
`BLACK_BORDER_THRESHOLD` lives beside the detector in `ambilight_capture/borders.rs` precisely
so the probe and the worker cannot drift apart and produce incomparable answers. `avg=`
is the mean RGB over every sampled pixel; on a headless runner it is usually the
desktop background, and a flat `0,0,0` with no borders detected means the compositor
handed back an empty surface.

The probe runs on its own thread and drops the frame source there. That is not
tidiness: the macOS branch holds an `SCStream`, and dropping one on the main thread
deadlocks against its own dispatch queue — the same rule `LightingWorkerRuntime::stop`
follows.

It also polls for the first frame rather than calling `capture_frame()` once. macOS
SCStream and Windows WGC both push into a shared slot from their own callback, so a
single call straight after construction reliably loses the race and answers
`AMBILIGHT_CAPTURE_FRAME_UNAVAILABLE` — the live worker just polls past it, and the
first version of this probe reported it as a failure of the platform when it was a
failure of its own timing. Five seconds, 100 ms apart; anything other than "not yet"
is terminal, because a denied permission does not become granted by asking again.

**Screen-recording consent denied is a SKIP, not a FAIL.** It is a true statement about
the machine, and a runner that cannot grant TCC must not turn the build red for saying
so.

### `launch-smoke.mjs --expect`

The bench needs the app to stay alive past the startup marker, which is the one thing
launch-smoke was built not to do. Three repeatable flags, all inert unless passed:

- `--expect <substring>` — hold the app open until it appears in stdout + log, then fail if it never does
- `--expect-soft <substring>` — the same wait, but a warning instead of a failure
- `--expect-fail <substring>` — fail the moment it appears; defaults to `] FAIL`, which every bench hook emits, once any of the three is in use

Bounded by `LAUNCH_SMOKE_EXPECT_TIMEOUT_MS` (30 s default). Every `[smoke-*]` line is
printed on the way out whether the run passed or failed — a green run with no evidence
in the log is how a silently-disabled hook survives.

**With none of the three passed, not one line of this executes.** The whole block is
behind a single `if`, and the release-gate path through the script is what it was
before the flags existed. That matters more than the feature does: this script is what
stands between a broken binary and a published release on all three platforms.

### What each runner is asked for

- **Windows** — both hooks, both gating. This runner is the only Windows desktop the app ever reaches, so Credential Manager and Windows Graphics Capture get proved here or nowhere.
- **Linux** — capture and credentials both gate (the credential leg was soft until its first green run on 2026-08-18: `backend=keychain roundtrip=ok set=714 get=2 delete=6`, and Xvfb capture came back `640x512` from a 1280×1024 screen — the integer downscale at work). The Secret Service is started by hand for the run: `dbus-run-session` wraps everything (so `gnome-keyring-daemon` and the app share one session bus — the daemon claims `org.freedesktop.secrets` on it, which is what keyring 4's `zbus-secret-service` backend talks to), `printf "\n"` unlocks the freshly created login keyring with an empty password, and `xvfb-run` nests inside because it only sets `DISPLAY`.
- **macOS** — capture only, and soft: `--expect-soft "[smoke-capture]"` on the bare prefix, so a frame and a permission SKIP both satisfy it and both get printed. No credential run at all — a Keychain ACL prompt has nobody to answer it, which is the same wall described under "Keychain prompts in dev" below.

## A dev build does not take focus

`bun run tauri dev` relaunches the app on every Rust edit, and tao activates the app it launches
ignoring whatever else is in front, so each save pulled the developer out of the editor or terminal
they were typing in. A debug build on macOS notes the frontmost app before the event loop starts and
hands activation back to it on the main window's first focus (`macos_window.rs`,
`dev_focus`); the frontend skips its `setFocus` in dev. The window still shows, behind. Release
builds keep the normal launch: someone who opens the app wants it in front.

## Keychain prompts in dev

macOS asks for the login-keychain password on almost every `bun run tauri dev` start —
*"lumasync wants to use your confidential information stored in com.lumasync.app"* — and
**"Always Allow" does not stop it**. Nothing in the credential code is at fault, and the
number of reads is already down to one per account per process (`CachedStore`).

The cause is the signature. Rust's linker ad-hoc signs every relink, and an ad-hoc
signature's designated requirement is the binary's own cdhash:

```
Signature=adhoc
designated => cdhash H"70177a2d4f4f84335b433dbf0fd33c5a39e33005"
```

"Always Allow" writes *that requirement* into the item's ACL, so the grant belongs to one
build. The next relink is a different program as far as macOS is concerned. Four days of
development left 24 dead grants on `hue-app-key`, each one reporting `status -2147415734`
against a binary that no longer exists.

That ACL is not the gate, though, and fixing it does not stop the prompt. **Two attempts were
measured against a running app and both failed** — recorded here so the next person does not
spend the afternoon again:

- **Re-signing every dev build with a fixed self-signed certificate.** This works as far as it
  goes: the requirement becomes `identifier "…" and certificate leaf = H"…"`, it survives a
  relink byte-identically, and the ACL ends up with one live entry instead of a growing pile of
  dead ones. The prompt still appeared on every build.
- **Clearing the item's partition list** (`security set-generic-password-partition-list -S ""`).
  This made it worse — two prompts became three. macOS re-populates the list on first access and
  asks for the password in order to do so.

The binding gate is the **partition list**, and its entries name a code-signing partition:
`apple:`, `apple-tool:`, `teamid:<TEAMID>`, or `cdhash:<hash>`. Code that carries no team
identifier gets `cdhash:`, which is new on every relink, and there is no wildcard partition to
fall back to. A self-signed certificate does not supply a team identifier either — setting `OU`
on one and signing with it still reports `TeamIdentifier=not set`.

So an ad-hoc or self-signed dev binary will be asked once per build per item, and the two Hue
secrets are two items: `hue-app-key` on the first CLIP v2 call at startup, `hue-client-key` when
a lighting mode opens the DTLS stream. **Only a Developer ID certificate removes it**, because
only that makes the partition `teamid:` and therefore stable.

**So debug builds stopped asking the keychain anything.** `lib.rs` seeds the credential store with
a `DevFileStore` — plaintext JSON, `0600`, in the app data dir — before any Hue command can run, so
a dev session never reaches Keychain Services, and the CI launch smoke's debug binary touches
neither a keychain nor D-Bus. The cost is that a debug build cannot see credentials a release build
stored: a dev session pairs the bridge once and keeps it in its own file. `LUMASYNC_DEV_USE_KEYCHAIN=1`
skips the seeding for anyone who needs the real path back. The consequences for the wire label are
in [`hue.md`](hue.md).

**Released builds have the same defect, and there it reaches users.** `tauri.conf.json` sets no
`signingIdentity` and no workflow carries `APPLE_*` credentials, so shipped macOS builds are
ad-hoc signed as well and their identity changes with every version. A user who has paired a
bridge is asked again after each update — twice, for the same two items. That per-item cost is
why Hue bridge certificate pins are a file in the app data dir rather than keychain items (see
[`hue.md`](hue.md)): a pin per bridge would have added a prompt per update. That is the strongest
argument for Developer ID signing, and it is a user-facing one rather than a developer
convenience.

## Accepted risks

- **Windows embedded-debug launch needs a visible smoke window.** Reproducing [#181](https://github.com/voyvodka/LumaSync/issues/181) on bare-metal Windows isolated a WebView2 race: `tauri dev`, release `--no-bundle`, and the release MSI load, but a debug embedded webview starting hidden falls through to `chrome-error://chromewebdata/`. Disabling the automatic DevTools window does not change it; starting the same binary visible makes the custom-protocol document and frontend IPC load. Production remains hidden to avoid a startup flash. CI merges `tauri.windows-smoke.conf.json`, which changes only the smoke window to visible and disables DevTools. The apparently separate missing frontend logs were a logger-filter bug: plugin-log's `webview:<location>` target does not inherit fern's `level_for("webview", Info)`, because fern only walks `::` module separators. Debug logging now uses a global `Info` floor, allowing the startup marker to reach the file sink. (plugin-log 2.9.2 changed the target to `webview::<location>`, so a `level_for("webview", ..)` would now match; the global floor stays.)
- **The updater key is one key, and a compromised build still reaches users.** `sign` keeps build code away from the key, but signs whatever `build` produced: code that changes the installers is signed with them. The approval is a pause, not a review of the bytes. The lockfiles, the pinned actions and the advisory checks are what guards that side.
- **The `.deb` is not launched in CI.** The release Ubuntu job has every webkit/gtk dev package installed, so installing it there resolves trivially and proves nothing about declared runtime dependencies on a clean machine. Testing it honestly needs a clean container.

## Resolved

- **v1.5.2 shipped a macOS build that could not launch** ([#115](https://github.com/voyvodka/LumaSync/issues/115)). Linking with a deployment target below 12.0 made dyld abort at launch on users' machines. An app that cannot start cannot run its own updater, so the fault was unrecoverable by the mechanism that exists to recover from faults, and affected users had to reinstall by hand. The deployment-target pin, `scripts/verify/macos-swift-runtime.sh`, and the entire launch smoke test all exist because of this one incident. [#179](https://github.com/voyvodka/LumaSync/issues/179) stays open and pinned on purpose: it is the notice for users stranded on 1.5.2, not a defect to close.
