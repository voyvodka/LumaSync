# Philips Hue

Everything about driving a Hue bridge that the code cannot tell you itself. Several of these are
protocol limits rather than preferences — changing them breaks the stream rather than tuning it.

Implementation lives in `src-tauri/src/commands/hue/`, the contract in
`src/shared/contracts/hue.ts`, and the frontend state in `src/features/hue/`.
Its `ui/` holds the bridge page the Devices rail opens (`HuePage.tsx`), and
`HueLamps.tsx` lists the area's lamps, each with where its colour is from: "From its place in the room" (which opens
the room with it picked), "From its place in Hue", or "Set by you" with the way back. Which one it is comes from what the
lights read (`model/lampPlace.ts`): the step Rust answers with (`read_light_areas`), then the room's record against the
bridge's own position, height included where both are known. Where Rust cannot read the room there is no word. A record alone says nothing, since every lamp gets one as it is first read; after "Save to
bridge" the two are the same again, and it is Hue's place. The bridge sync is in the area's Edit
(`HueBridgePlaces.tsx`); while it writes, and until the area is read again, the open draft is held, since the
positions are part of the revision a save is checked against. A list of lamps carries the area it was read from and is
never shown, saved or taken under another: with the next area's bridge silent, the lamps of the one before went out
under its id. Neither places a channel; that is the room map's. The one exception is the nine spots of an area being edited ("Areas are
changed from here").

## Decisions

**The streaming interval floor is 50 ms (20 Hz).** `HUE_SENDER_MIN_INTERVAL_MS` in
`commands/hue/sender/dtls_loop.rs`. Going faster does not give a faster response — the bridge
throttles and drops the stream. Treat it as a protocol constant.

**Transport is HTTPS-first.** Bridge Pro serves its local API over HTTPS only, so every bridge call
goes to HTTPS first; only IP verification may then fall back to plain HTTP for older bridges (see
below). A plain-HTTP-only client silently fails to reach a Bridge Pro and the failure surfaces as a
generic pairing error on a bridge that discovery found without trouble.

**Only a 401 or 403 carrying a Hue-shaped auth body means the credential is dead.** Any other
failure is a transport problem. Re-pairing on a timeout or a 5xx destroys a working pairing and
forces the user back to the link button for no reason. So a check with no answer leaves
`credentialState` at `unknown` and saves no `hueCredentialStatus`.

Both halves of that rule are load-bearing (`classify_status` in `commands/hue_http.rs`). CLIP v2
documents 401 alongside 403 for a rejected application key, so keying on 403 alone misses a real
re-pair. And the body check is not belt-and-braces: a reverse proxy or a captive portal in front
of the bridge answers with its own 403, and treating that as a dead credential throws away a
pairing that was fine. A new bridge call goes through `classify_hue_response` (or its `_blocking`
twin) like every existing one; `error_for_status` folds a revoked key into a generic HTTP error that
never reaches re-pair.

A new CLIP v2 call goes through `send_clip` (or `send_clip_blocking`) in `hue/transport`, which adds
the key and classifies the answer, and a URL with an id in it comes from `clip_url`, which refuses
an unsafe id.

**"Hue-shaped" includes the bridge's HTML page, because real bridges do not send JSON here.** On a
BSB002 (fw 1978293000, API 1.78.0, checked 2026-09-23) CLIP v2 with a bogus or missing
`hue-application-key` answers `403`, `Content-Type: text/html`, with a ~0.4 KB page titled
"hue personal wireless lighting" ("Oops, there appears to be no lighting here"). The OpenHue spec
documents a JSON `{"errors":[…]}` body for 401/403, and that path is kept for any firmware that
sends it — but a JSON-only rule meant a revoked key never reached re-pair on the bridge most users
own: readiness logged `HUE_TRANSIENT: HTTP 403 — <!DOCTYPE HTML…`, the start gate showed Off, and
Lights said it was fine. The HTML page is accepted only when **every** term holds
(`is_bridge_auth_page`): status 401/403, an HTML content type, that exact `<title>`, a body under
4 KB, and a final URL — after any redirect reqwest followed — that is still an IPv4 literal on
`/api…` or `/clip/v2/…`. A captive portal redirects to its own host and fails the last term; a
proxy page does not carry Signify's title. (Bridge clients no longer follow redirects at all, so
the last term now backs up the transport rather than standing alone.) Something that impersonates
the page *from the bridge's own address* could equally forge the JSON body — and would first have
to present that bridge's certificate — so this admits nothing the JSON rule did not.
Home Assistant's `aiohue` goes further and treats any CLIP v2 403 as unauthorized; we do not.

**Credential validation reads `GET /clip/v2/resource/bridge`, never v1 `/api/<key>/config`.** The
bridge answers the v1 config for *any* key with its public subset, `bridgeid` included, so that
probe validated a bogus key ("Hue credentials validated" in the log, and no word of trouble in the window).
The v2 bridge resource is served only to a working key; a refusal comes back through the
classifier as `HUE_CREDENTIAL_INVALID`, which the health monitor's probe and the Devices view's boot
validation already route to the re-pair card. A 2xx is valid only with a `data[].bridge_id`; a 2xx carrying a
v1 `error.type 1` envelope or a v2 auth `errors[]` is still a refusal.

**The HTTP fallback must never run on a request whose response carries a secret.** The pairing POST
returns the DTLS `clientkey`: if that call fell back the way IP verification does, an attacker who
blackholes TCP/443 could force the downgrade and read the pre-shared key off plain HTTP.
`send_clip_v1` takes a plain-HTTP client (`http_fallback`) only for IP verification
(`/api/config`) and `None` for pairing; credential validation is CLIP v2 over HTTPS and never goes
through it. The fallback itself only triggers on a connect-level failure, and never on a failed TLS
handshake, because that handshake failure is exactly the signal such an attacker manufactures.
reqwest files a TLS failure under `is_connect()` too — the same kind as a closed port — so this was
not true until `send_clip_v1` checked `transport::is_tls_failure` explicitly; a refused bridge
certificate is one such failure.

**The bridge's certificate is checked, not trusted.** Every bridge client used to set
`danger_accept_invalid_certs`, so anything answering on the bridge's address during pairing could
read the application key and the DTLS client key. `commands/hue/bridge_identity.rs` now verifies
each handshake (a `rustls` `ServerCertVerifier`, handed to reqwest as a preconfigured
`ClientConfig`):

- **The CN must be a bridge id** — 16 hex digits, compared lower-case. The square bridge writes it
  lower-case; a real Bridge Pro (BSB003) certificate reads `CN=C42996FFFEC4E2D8, OU=BSB003`, so a
  case-sensitive match would lock every Bridge Pro out. The server name is an IP literal and the
  certificate carries no IP SAN, so ordinary hostname verification has nothing to compare; identity
  is the CN.
- **Signify-signed certificates are anchored** to the two roots Signify publishes in "Using HTTPS"
  (https://developers.meethue.com/develop/application-design-guidance/using-https/ — behind a
  developer login): `C=NL, O=Philips Hue, CN=root-bridge` (2017-01-01 → 2038-01-19, SHA-256
  `F0:BD:8E:65:09:E8:2F:77:4D:63:BC:00:9D:53:88:C9:69:FE:3D:CF:7D:6D:54:1D:63:51:B7:2B:89:8D:8A:CF`)
  and `C=NL, O=Signify Hue, CN=Hue Root CA 01` (2025-02-25 → 2050-12-31, SHA-256
  `D8:B8:94:48:B2:AF:8E:16:76:18:5A:C0:72:19:EE:9D:CB:C8:F0:1C:12:2A:02:6A:2A:4B:7B:5C:FE:03:28:B8`).
  The PEM text was taken from openHAB's Hue binding (`huebridge_cacert.pem`) and openhue-go
  (`certs.go`), which both cite that page, and the two agree byte for byte. Intermediates the
  bridge sends are used for the chain. The Bridge Pro certificate above chains to `root-bridge`.
- **Older bridges sign their own certificate**, so a certificate that does not chain is pinned on
  first use: its SHA-256 is recorded as `{ "kind": "selfSigned", "sha256": "<hex>" }`, and a
  later, different certificate for that bridge id is refused. A bridge that has once shown a
  Signify-signed certificate is recorded as `"kind": "signify"`, and a self-signed one for it
  afterwards is refused as a downgrade — without that record an impostor presenting a self-signed
  certificate under the real bridge id would simply be pinned. A self-signed bridge that later
  presents a Signify-signed certificate (a firmware reissue) is re-recorded as `signify`.
- **Pins are a file, not keychain items.** `hue-bridge-pins.json` in the app data dir
  (`commands/hue/pin_store.rs`), keyed by bridge id, set up in `lib.rs` before any Hue command
  runs. A pin is not a secret; it needs integrity, and anything that can write the app data dir
  already owns `shell-state.json` and the app's own configuration. The keychain would have cost
  more than it protects: an ad-hoc-signed macOS build is asked once per keychain item after every
  update (see `build-and-release.md`), so each bridge would have added a prompt per update, and on
  a Linux box without Secret Service (`NoopStore`) nothing would have been stored at all. The file
  is written atomically (temp file, fsync, rename) under a process mutex; a missing or corrupt
  file reads as no pins, is logged, and never blocks Hue — the next pin written replaces it. The
  keychain keeps what is secret: the application key, the client key, and the pair's owner.
- **Link-button pairing re-learns a changed self-signed pin**, and only that: a factory reset
  regenerates the self-signed certificate, and without this such a bridge could never be paired
  again. Pairing is as trust-on-first-use as the very first pairing was; a `signify` record is
  never relaxed, not even here.
- **A refusal reads as `HUE_BRIDGE_IDENTITY_MISMATCH`** on `verify_hue_bridge_ip`,
  `pair_hue_bridge` and `validate_hue_credentials`; every other command keeps its own failure code
  with the rejection's text (which starts with that token) in `details`. The Devices card shows it as
  a failed pairing with its own explanation, and the reachability probe treats it as an answer that
  needs a re-pair — never as an offline bridge, and never counted against the poll budget.
- **Accepted costs.** First contact is trust-on-first-use for a self-signed bridge, and every
  existing pairing learns its bridge's certificate on the first connection after the update. A
  corrupt pins file, or a process that found no app data dir (pins then last for the session),
  loses the record, so the next contact is first use again; a Signify-signed bridge is still
  checked against the roots either way. The
  handshake signature is verified against the leaf's public key read by openssl
  (`webpki::RawPublicKeyEntity`), not by parsing the leaf with `webpki`, which refuses some
  certificate shapes an old bridge may hold. TLS session resumption is off, because a resumed
  session skips the verifier.

**One transport, bound to the key's bridge.** `commands/hue/transport/` is the only place a
bridge client is built. A client is chosen by what it may send: `*_for_key(app_key)` binds the
connection to the pair's owner (`KEY_HUE_BRIDGE_ID`) when `app_key` is the keychain's own key, so
the handshake fails before the key leaves the machine if anything else answers on that address.
The app-key resolver cannot make that check itself — every caller holds an address, and only the
handshake learns which bridge is there. Clients are cached per trust for the process, so a poll
reuses a pooled connection instead of paying a handshake per tick; they never follow redirects,
refuse plain `http://`, and read at most 1 MiB of a body (`HUE_MAX_RESPONSE_BYTES`). The only
client that can speak plain HTTP to a bridge is IP verification's fallback, which never carries a
key. `validate_bridge_addr` (`transport/address.rs`) is the one address guard: a bare IPv4 literal
in RFC 1918, link-local, or RFC 6598 shared space — no hostname, port, loopback, public, multicast
or broadcast address — so the webview cannot aim a request carrying the key at an arbitrary host.
No bridge client uses a proxy (`no_proxy()`): reqwest takes the system's by default, and the updater's
`system-proxy` feature adds the Windows and macOS settings to the environment variables. A proxy
often has no route to the local network, and on macOS reqwest does not read the exception list, so
excluding local addresses there would not help. The discovery cloud call and the updater keep it.

**The pair belongs to a bridge id, not an address.** Pairing records the bridge id from the
certificate of the pairing answer itself. Releases up to 1.5.5 recorded the bridge's IP address,
and `resolve_hue_credentials` compared it with the address being streamed to — so after a DHCP
renewal the DTLS pair stopped resolving and streaming fell back to HTTP without a word. An
IP-shaped owner is now read as `PairOwner::LegacyAddress` and serves any caller, as an unscoped pair
does, and `adopt_bridge_owner` rewrites it (or an unscoped one) to the bridge id the first time
that bridge accepts the key (`validate_hue_credentials`, which runs at boot and every 30 s while
idle). A 2xx to a request carrying the key is the proof: bridges issue their own keys. The DTLS
pair is resolved without comparing owners at all, because the readiness read and the activate PUT
that precede the handshake already went through a client bound to the owner. A pair written with
no bridge id in hand (the boot migration) clears the previous owner instead of inheriting it.

**Credentials live in the OS keychain, not in the state file.** macOS Keychain, Windows CredMan,
Linux Secret Service, via `commands/hue/credential_store.rs` over the one
store of `commands/secret_store.rs`. `shell-state.json` holds neither the
DTLS pre-shared key nor the application key — on a platform where the keychain works. Where it does
not (a Linux box with no D-Bus), `default_store()` degrades to `NoopStore` and both keys stay on
disk, because the alternative is an app that cannot pair. A new secret goes the same way, never
into `shell-state.json`. Describe this as "Hue keys are in the OS keychain", not "encrypted at
rest": the rest of the state file is plaintext, and the NoopStore case keeps the keys there too.

**The types that carry keys write their own `Debug`.** `StartHueStreamRequest`,
`HueActiveStreamContext`, `HueLightRestore` and the resolved credential types redact the app key and
client key by hand. The log file is what users attach to issues, and a derived `Debug` puts the keys
into any `{:?}` line. The cost is that a new field has to be added to the impl by hand; trusting
review to catch a debug print was the rejected option.

**`default_store()` is one process-wide handle with a read cache, and writes evict it.** Every
resolver call used to allocate a fresh probe entry and re-read the backend, which on a single stream
start meant two probes and four keychain reads for two accounts — and on macOS each read is another
chance for the Keychain ACL prompt. `CachedStore` holds each successful read for the process
lifetime. Three rules keep that safe, and the tests in `credential_store.rs` fail without any of
them: a write **evicts** its own entry, and no other light's, rather than populates, so `migrate_hue_credentials_to_keychain` still
proves itself against the real backend instead of comparing a value to itself; errors are never
cached, so one flaky D-Bus call cannot pin the session to the plaintext fallback; and a read that
raced a write of the same account is discarded via a generation counter, because a stale key surviving a re-pair is
worse than the reads the cache removes. The accepted cost: a credential edited outside the app is
not seen until restart.

So the many `effective_hue_app_key` call sites are **not** as many components each resolving
independently — they all go through that one cached handle, and an unpaired launch costs one
backend read. What an unpaired launch *does* produce is several identical
`[hue-cred] no application key available` lines within a second, which reads like a loop until you
know that. `resolve_hue_app_key` is `#[track_caller]` so the line names the command that asked;
that attribute has to stay on `effective_hue_app_key` too, or every line reports the wrapper
instead.

**A debug build does not use the OS keychain at all.** `lib.rs` seeds the shared store with a
`DevFileStore` — a plaintext JSON file, `dev-credentials.json`, `0600` in the app data dir —
before any Hue command can run. The reason is the macOS keychain prompt on every `bun run tauri dev`
relink, which nothing on the keychain side fixes; see `build-and-release.md`. Three consequences,
and they are the whole cost: a debug build cannot see credentials a release build stored, so a dev
session pairs the bridge once and keeps it in the file; the file is plaintext, which is the right
trade for a developer convenience on a developer's machine and would only look safer encrypted
under a key stored beside it; and the CI launch smoke's debug binary now touches no keychain and no
D-Bus at all. `LUMASYNC_DEV_USE_KEYCHAIN=1` skips the seeding when the real keychain path is what
needs exercising.

`MigrationOutcome::backend` therefore reports the store's own label rather than a constant
`Keychain`, and the new `dev-file` value is additive on the TS `HueCredentialBackend` union. It
reads exactly like `plaintext-legacy` on the frontend: only the literal `"keychain"` licenses
deleting the plaintext copy, and licensing that on a file no release build can read would strand
the pairing.

**An empty `username` on the wire means "resolve from the OS keychain".** Same idiom as
`clientKey`, applied to the second secret so there is one rule rather than two. Every CLIP surface
runs the request value through `effective_hue_app_key` first; a non-empty value is used as-is and
remains the legacy fallback. Resolving nothing yields `AUTH_INVALID_RE_PAIR_REQUIRED` (credential
validation: its own `HUE_CREDENTIAL_INVALID`) rather than a new status code — a new code would fall through every shipped `switch` into the default branch and
render the wrong card, so the "we never called the bridge" distinction is carried in `details`.

**`start_hue_stream_on` and `restart_hue_stream_on` resolve before anything else runs.** The overwrite of
`request.username` sits above the readiness call and above the `credentials_valid` gate evidence,
which is computed from that same field. Resolving after either one makes an empty request username
refuse the start with no error the user can act on. Everything downstream is then free: the stored
`ActiveHueStream.username` carries the resolved key, so `stop_hue_stream_on`, `refresh_hue_stream_status`,
the deactivate PUTs and the whole reconnect monitor need no credential handling of their own.

**The app-key lookup is a sibling of `resolve_hue_credentials`, not a relaxation of it.**
`resolve_hue_app_key` accepts a keychain holding only the application key; `resolve_hue_credentials`
must keep refusing that shape, because a `Keychain`-labelled result with an empty `client_key` would
drive the DTLS handshake into a PSK negotiation with no key — a hard connect failure replacing a
working legacy path. The ~10 lines of overlap are the price of not touching the DTLS path inside a
credential change.

**The entertainment-area snapshot is cached process-wide, single-flight.** Several readers want the
same bridge payload through different paths — the health monitor's live-stream check and its area
check, the user's "Validate again", the launch restore's busy-area wait — and they can land within a
second of each other. `area_cache.rs` removes the duplication on this side of the IPC boundary: a
caller arriving mid-fetch waits on the slot and reuses the leader's result, a bridge-side mutation
bumps a generation counter so a fetch issued before it can never be served after, and every read
gating a mutation asks for `Force` to bypass the cache outright.

**The area-cache TTL is derived, not tuned — 1.5 s.** `HUE_AREA_CACHE_TTL_MS` in `area_cache.rs`.
It was sized against two frontend loops that co-fired within ~1.1 s of each other every few ticks;
any TTL at or above ~1.1 s caught all of it and a larger one caught nothing more. With one monitor
the co-firing is rarer, but the 3 s blocked-area cadence and a user's revalidate still meet it, and
1.5 s stays under that cadence, so a blocked area is never read off a snapshot older than the tick
before. Worst-case staleness is well under the 5 s live-stream check and the bridge's ~10 s
entertainment inactivity close. The value is purely observational: stream liveness is read from the
local `is_shutdown_signaled` probe and the reconnect monitor, never from this cache.

**Colour is clipped per-bulb to its gamut.** Hue bulbs come in gamuts A, B, and C, and a colour
outside a given bulb's triangle is not merely inaccurate — the bridge clamps it somewhere
unpredictable. Clip on our side so the result is deterministic.

**Where a Hue colour is gamma-encoded and where it is linear.** The ambilight path, stage by stage
(a strip shares stages 1, 3 and 4, samples in its own way, and has its own copy of 5):

| # | Stage | Code | Values |
|---|---|---|---|
| 1 | Capture | `ambilight_capture.rs`, `CapturedFrame::pixels_rgb` | `u8`, sRGB-encoded — what the display shows |
| 2 | Sampling | `lighting_mode/sampling.rs`, `FrameSampler::lamp` | `f32` 0–1, **linear light**: every pixel decoded with `code^2.2`, and the mean taken of every fourth one |
| 3 | Scene stage | `ambilight_scene.rs`, `process` | `f32`, linear; how different two lights are is measured in Oklab |
| 4 | Smoothing | `lighting_mode/smoothing.rs`, `TimeSmoother` | `f32`, Oklab |
| 5 | Colour correction | `EncoderPlan::light`: saturation, the mode's and the device's as one Oklab factor, then dark areas, gamma as the difference to 2.2, white point and tint | Oklab in, `f32` 0–1 linear out |
| 6 | Effect floor | `frame_pipeline.rs`, `hold_hue_floor` (an effect on a few lamps only) | `f32` 0–1, linear |
| 7 | Mailbox → sender | `HueColorUpdate::channel_colors` | `f32` 0–1, linear |
| 8 | Gamut clip | `frame.rs`, `clip_channels_to_gamut` → `linear_rgb_to_xy` / `xy_to_linear_rgb` | linear in, linear out: matrix only, no transfer function |
| 9 | Easing | `hue/easing.rs`, `HueEasing` | `f32` 0–1, linear — a blend here is a physical mix |
| 10 | Brightness, 16-bit | `frame.rs`, `encode_huestream_frame` | `v × brightness × 65535`, linear |
| 11 | DTLS packet | colour-space byte `0x00` (RGB), 3 × `u16` BE per channel | the bridge converts RGB to xy + brightness per bulb |

The Solid colour path joins at stage 7 with `EncoderPlan::correct_precise` (`HueSolidColor`): the same
corrections without the dark areas, unrounded, so it is linear too. The HTTP fallback takes stage 7's
value, rounds it to `u8`, and turns it into a CLIP v2 `color.xy` through `linear_rgb_to_xy`. A chromaticity holds no level, so
`dimming` carries it: the colour's largest channel times the brightness scalar, and at 0 the light is
told off (`{"on":{"on":false}}` alone). `dimming` used to be the scalar alone, and the xy of black is
the white point, so a dark scene asked for full white. The largest channel rather than the luminance,
because over DTLS a pure blue is the lamp's whole blue, not the 5 % its luminance would give.

- **The clip used to linearise twice.** Until this was fixed, stage 8 ran the sRGB EOTF
  (`((c+0.055)/1.055)^2.4`) on a value the gamma stage had already decoded, and the inverse re-encoded the
  result into the linear slot. A colour inside the bulb's triangle was left alone, so greys and
  skin tones never changed; a clipped one gained a large share of the channels it lacked — pure red
  on a gamut B bulb went out as `[62083, 16104, 0]` instead of `[57956, 3223, 0]` — and the
  in-or-out test itself was made on a redder, more saturated chromaticity. The HTTP fallback's
  `color.xy` had the same second EOTF with no clip to hide it, so its mid-tones were redder and
  more saturated than the screen. `hue/colour_golden_tests.rs` pins the wire values.
- **What the 16-bit RGB on the wire means is not documented.** Signify's Entertainment API page
  says only that "RGB values are converted into xy+Brightness by the Hue bridge", that RGB gives
  "the widest range of colors for each bulb", and that xy+brightness is the choice "to get full
  color consistency over various types of lamps … and/or match with RGB values of typical
  displays"; it names no transfer function. Implementations disagree: Q42's HueApi (Signify's
  own app agency) streams display RGB bytes as they are, HyperHDR sends xy+brightness from
  encoded values and linearises only as an opt-in, and we send stage 5's linear value. So the
  wire stays linear here, and whether a mid-grey reads as mid-grey on a lamp is a bridge check
  (grey ramp beside the screen), not something this code can settle. A ramp judged by eye on
2026-09-25 read 128 as mid-grey beside 255. That does not settle it, and it does not point towards
encoded: stage 5 has already put 128 on the wire as about 0.22, which a bridge taking the value as
light shows as mid-grey, while a bridge decoding it again would show it clearly dim. What would
settle it is numeric — stream a few known solid colours and read the bulb's `dimming` and
`color.xy` back over CLIP v2, against what each reading predicts. If the bridge turns out to
  expect encoded RGB, the fix is after stage 5 for Hue alone, or to move to colour space `0x01`
  (xy + brightness) and own the whole conversion; the strip's bytes must not move either way.

**Zones are Hue-only.** The v1.5 W4-F2 reversal collapsed a generic `Zone` discriminated by
`zoneType` back to `HueZone` alone. "Logical zone" was dropped because nothing in the field models
a name plus a channel-index list as a free-standing object — everyone models screen rectangles,
spatial 3D positions, or sink-internal addressing — and it confused users across two rounds of
testing. `ScreenZone` and `LedZone` will land later as separately prefixed types sharing no
discriminator with `HueZone`; a bare `Zone` is ambiguous across three industry namespaces.

**Entertainment positions are unitless and continuous, and zones exist only here.** Checked against a real bridge and the Hue app on 2026-10-18: each channel position is `x`, `y`, `z` in `[-1, 1]` — x −1 at the left, y +1 at the TV's wall, z −1 at the floor and +1 at the ceiling. The app shows no numbers; it places lights in a cube equal on all three axes, and what it saves lands on no grid (`-0.59078`, `0.46103`, `-0.54068`). The bridge keeps five decimals, cutting rather than rounding (`0.123456` is stored as `0.12345`), so the step is `0.00001` — a fraction of a millimetre in any room — and nothing needs snapping before a write. A value past `±1` on any axis fails the whole request, not just that channel. The bridge stores no zone geometry: a `HueZone` is LumaSync's own grouping, a cube in the room's metres and so a box of unequal scales in that space (`room-map.md`, "A zone is a cube in metres"), and only the positions resolved through it are written.

**`RoomMapConfig.zones` is the only zone array anything renders.** The deprecated `hueZones` field
is a migration *input*, not a second store. Zones are authored only in the room-map editor, and it
writes `zones`.

**Stranded zones are recovered, not dropped.** Through v1.5.4 the Lights dock's "Add Hue zone"
button wrote into `hueZones` at a point when the one-shot `schemaVersion 1 → 2` fold had already
run, so those zones were never rendered and never could be. A `3 → 4` step re-folds them. Reviving
persisted records is normally the wrong instinct — a fold that resurrects something the user
deleted is worse than the original bug — but here nothing in any released build ever displayed
`hueZones`, so a stranded record cannot be one the user chose to delete. The fold still dedupes by
id and reuses `migrateLegacyHueZone`, so a corrupt record is dropped with a warning rather than
half-migrated.

**One health monitor, in Rust, is the only thing that asks the bridge how it is.**
`commands/hue/health.rs` runs a single background task that owns bridge reachability, the stored
key's validity, the saved area's readiness (with the active streamer) and the stream's own state,
and publishes them as one `HueHealthSnapshot` with a revision — on `hue://health` to every window and
from `get_hue_health`. The frontend holds a copy in an external store
(`features/hue/state/hueHealthStore.ts`) and reads it through `useHueHealth(selector)`, so the status
chip, the Devices card and the notices re-render only on the slice they read. It replaced four
frontend loops (App's stream health and bridge probe, the Devices view's runtime status and area
readiness), a read cache and a restart bus. Those loops lived in different React trees, each with its
own cadence, visibility handling and give-up rules, and each asked the bridge on its own: two of them
could hit the same endpoint seconds apart, the dedupe had to be rebuilt twice (a frontend coalescer,
then `area_cache.rs`), and the runtime's state only reached a loop that happened to be awake. One
task sees the runtime directly, so it knows when a stream is live and when nothing needs asking.

What it reads, and when:

| Signal | Runs while | Cadence | Bridge call |
|---|---|---|---|
| Stream, local | Hue is live (Starting, Running, Reconnecting) | 1 s with a window visible, 5 s without | none — the runtime lock, the dead-sender probe, the pending-colour flush |
| Stream, readiness | Hue is live and a window is visible | 5 s | `GET …/entertainment_configuration` (area cache, `Ours`) |
| Bridge probe | configured, not live, a window visible (or the launch's first pass, or a boot Hue resume pending), not given up | 30 s; once at launch; 5 s then 15 s for at most 3 min while a boot resume is pending | `GET /clip/v2/resource/bridge` |
| Area readiness | configured, the Devices view mounted, a window visible, not fed by a live stream | 15 s; 3 s while another session holds the area; 15 → 30 → 60 → 120 s while the bridge does not answer | `GET …/entertainment_configuration` (area cache, `Ours` or `Foreign`) |

- **It idles when nothing needs it.** With no bridge, area and pairing saved (the `toHueStartConfig`
  rule, read in Rust through `hue_start_request`) nothing is scheduled. With no window visible and
  no live stream the task parks on a `Notify` and makes no call after the launch probe (next
  entry), however long the app sits in the tray; a live stream in the tray gets the 5 s local read
  only, which is what flushes a colour the tray queued while the stream was starting.
- **One probe at launch, whatever is visible.** The task's first pass may run the bridge probe
  with no window visible (`Inner::launch_probe`), so an app started into the tray has a bridge
  verdict — the light's word, the tray's line and the notices read it — before anything is
  shown. It used to have none until the window first appeared. The first pass spends it whether or
  not it probed: nothing configured, or a stream already live, and there is no hidden probe later
  either, not even after a pairing saved while hidden. After it the visible-only cadence holds as
  before: while hidden, no bridge call at all.
- **The hidden-traffic rule: one probe at launch; bounded probing only while a boot Hue resume is
  pending; otherwise zero.** Autostart at login often runs before Wi-Fi is up, so the launch probe
  finds the bridge silent and the launch restore parks its Hue resume until the bridge answers
  (`lighting-transaction.md`, "The launch's wait for the bridge"). With nothing else probing hidden
  that answer would never come until the window opened, so the park sets a flag the monitor reads
  (`set_boot_resume_pending`, `Inner::boot_resume_since`): the bridge probe runs hidden, at once,
  every 5 s for the first minute and every 15 s after, for 3 minutes at most
  (`BOOT_RESUME_PROBE_*`). 5 s is `HUE_HTTP_TIMEOUT_MS`, so a silent bridge never has two probes in
  flight; a minute at 5 s covers the usual time to join Wi-Fi after login, and the whole window is
  about twenty `GET /clip/v2/resource/bridge` calls — nothing against the bridge's rate budget, and
  bounded however long the machine stays offline. The failure budget does not stop it inside that
  window (four failures and 90 s would end it halfway); after it the budget applies as always. The
  flag drops the moment the resume runs, is cancelled or times out, and the monitor also ends it by
  itself once the window has passed. The window says what it needs with
  `watch_hue_health({ visible, areaReadiness })` whenever its visibility changes — the old convention,
  moved from each loop into the one store. `visible` is `isWindowVisible` (the document and Rust's
  read of the native window, `ui-and-shell.md`), since WebView2 can report a window hidden in the
  tray as visible — and the Devices view adds `areaReadiness` while it is
  mounted. What wakes it: a window's watch, a start, stop or restart finishing (`WakeOnDrop` on
  those three commands and a wake in `set_active_stream`), a window saving one of the pairing keys
  (`lastHueBridge`, `lastHueAreaId`, `hueAppKey`, `hueClientKey`, `credentialStorageBackend`), and
  the manual retry. A snapshot is published only when its content moved.
- **A live stream is proof enough on its own**, so the credential probe stops while one runs and is
  re-armed the moment it ends, and a live stream on the watched area feeds the area slice from its
  own readiness check instead of a second read.
- **The 5 s live-stream check is load-bearing beyond the light's word.** Its answer goes through
  `status_refresh_with_evidence`, which moves the runtime to `Reconnecting` on a transport fault,
  to `Failed` on a refused key, and counts a transient fault against the reconnect budget. Changing
  the cadence changes how fast a flaky bridge exhausts that budget; 5 s is the cadence of the App
  poll it replaced. A sender's death spends one slot, whoever sees it first: the 1 s dead-sender probe
  leaves a death the reconnect monitor has claimed to the monitor, and the monitor does not count
  one the probe already counted. Both used to count it, so the budget of three allowed one restart
  instead of two.
- **A reconnect monitor belongs to one session, named when it is spawned.** A sender can outlive the
  stop that gave up on it: the stop waits three seconds, the sender's own deactivate may take five. Its
  monitor used to read the session when it woke, so it took the next session for its own, marked it
  Reconnecting and took its stream down. Now it leaves before it claims anything. The claim
  (`reconnect_claim`) names its session too: a monitor asleep in a backoff when a restart overtakes it
  holds its claim until it wakes, and as a plain flag that kept a new stream that died meanwhile from
  ever being brought back. A newer session claims over an older one, and each clears only its own.
- **A health answer moves only the stream it asked about.** The bridge may take the whole request
  timeout to answer, and by then the sender may have died, a reconnect may be running, or a stop
  and a new start may have replaced the stream. `apply_health_answer` drops an answer whose stream
  is gone, dead or being reconnected. A late failure used to spend a second retry slot, or land on
  the next session; a late success wrote `Running` over a reconnect's `Starting`, and a stop then
  skipped its wait for that reconnect.
- **Hidden means nothing new.** The old loops paused while hidden too, so the idle tray costs what
  it cost before — one probe at launch and nothing after, bar the bounded window above while a boot
  resume waits — and now also with the Devices view open behind it.
- **The page follows the monitor's verdict on the saved bridge.** `useHueBridgeVerdict` hands every
  finished probe to `useHueOnboardingCore`: a silent bridge turns the card to Unreachable, and an answer
  after that makes the page check the key again, which also lists the areas. The page used to know only
  its own check at opening, so it stayed on Ready for a bridge that was unplugged and on Unreachable for
  one that had come back, while Lights said the opposite. One failed readiness read is not a
  verdict. The page's own check still counts, whichever asked last, and one that reaches a bridge the
  monitor calls silent, or is still asking, re-arms the monitor's probe. A verdict is ignored while
  another bridge is on show and beside a live stream, which stops the probe.
- **A probe that was overtaken does not announce its silence.** It can wait out the whole request
  timeout, and by then Retry may have reached the bridge or another bridge may have been paired. Its
  late failure used to be published over that and to push the re-armed probe 30 s away, so a card that
  had just read Ready, or a bridge paired a moment ago, turned Unreachable for that long. `apply_bridge`
  drops a silence once the probe was re-armed, and any answer once a pairing key was saved, and leaves
  `probing` on: the next probe is due at once. An answer from the bridge still settles a retry.
- **`get_hue_health` never calls the bridge.** It runs the local part of the runtime refresh first,
  so a caller that has just started or stopped the stream itself (the Hue page's
  Start again) reads the result rather than the state it changed away from.

**Background bridge probing gives up; it never re-discovers on its own.** A bridge paired on another
Wi-Fi network used to be polled for the whole session with nothing on screen to say so. The probe
and the area check each keep a failure budget (`FailureBudget` in `health.rs`): **4 consecutive
failures *and* a 90 s unbroken streak**, after which that signal stops and the snapshot's
`bridge.gaveUp` puts a manual retry on the notice. `retry_hue_health` re-arms both and reads at once.
The loops they replace also started over whenever their effect re-ran, and those restarts are kept:
the probe on a pairing change and when a live stream ends, the area check when the Devices view
mounts again. A window merely showing again restarts neither.

Both terms are load-bearing. A count alone gives up after 12 s on the 3 s blocked cadence; a
duration alone gives up on the first failed tick of a slow one. Telling a user their bridge is gone
because the Wi-Fi hiccupped for ten seconds is worse than the over-polling being fixed, so any
success resets the streak — two failures, a success, then two more is not four failures. The area
check also backs off (15 → 30 → 60 → 120 s) while the bridge does not answer, so it gives up at
105 s rather than at the seventh 15 s tick.

Only a bridge that did not *answer* counts (`HUE_CREDENTIAL_CHECK_FAILED`,
`HUE_STREAM_READINESS_FAILED`). `HUE_CREDENTIAL_INVALID`, `HUE_BRIDGE_IDENTITY_MISMATCH` and
`HUE_STREAM_NOT_READY` are answers from a reachable bridge, with their own recovery paths (re-pair,
release the area) — counting them would put a "check again" button in front of a problem retrying
cannot fix. `gaveUp` survives the retry until the bridge answers: clearing it on the press made the
retry button delete itself the instant it was pressed.

There is deliberately **no network-change listener** and no slow background heartbeat: a window
coming back, a pairing change or the next launch re-arms the probe, which covers returning to the
right network later.

**Hue is not retried in the background — except once, at launch, for a busy area.** The rule is that
a Hue start the bridge refuses is settled on the spot (Off, or USB alone with a notice) and only the
user or the next launch tries again. The one exception is the launch restore's wait, in the
lighting transaction (`lighting_mode/outputs/boot.rs`, `origin: "boot"`). After an
unclean exit the bridge keeps counting the dead process as the area's streamer for 10–20 s, so a
relaunch inside that window has its restore refused and used to land on Off for no reason the user
could see or fix. When the Hue start answered `CONFIG_NOT_READY_GATE_BLOCKED` at boot, Rust
probes the area's readiness every 3 s for up to 25 s and, the moment the area is free, acts once. What it does depends on how the restore ended:

- **Off (a Hue-only restore) — resume.** The restore runs again, once.
- **Running on USB with Hue left out (a `[usb, hue]` restore) — rejoin.** USB runs at once, as the
  A2 rule says, and Hue is added back to the session's selection: the transaction brings the stream
  up and re-applies the mode on both targets, which restarts the running worker — the same brief
  glitch the user's own add costs. It never writes `lastOutputTargets`: the drop was session-only,
  and the saved set still holds Hue.
- **Busy is decided by readiness, not by the start code.** The gate code also covers an unreachable
  bridge and an unusable area, and its `details` only name the missing prerequisite. Busy means
  the readiness reasons are exactly the `HUE_STREAM_NOT_READY_ACTIVE_STREAMER` sentinel; any other
  answer (unreachable, re-pair, no channels, area gone) ends the wait at the first probe. An auth
  code from the start never qualifies at all. For a rejoin this is also why the left-out notice
  waits for that first probe: by the gate code alone a held area would read "can't reach the
  bridge". A busy answer raises the `busy` variant (Hue joins by itself), which stays up for the
  whole wait; any other answer raises the notice the restore would have raised.
- **Boot only.** The interactive paths never schedule either retry; an interactive `[usb, hue]`
  start the gate refuses keeps A2's notice and waits for the user.
- **The user always wins.** Any lighting-mode choice, any output-target change, or any Hue
  release cancels the wait — the resume keeps running through a target change that still includes
  Hue, the rejoin does not. A retune of the running mode is not a mode choice and cancels nothing.
  Unplugging the strip a rejoin was waiting beside ends the mode and cancels the rejoin with it,
  since there is no running mode left to add Hue to (`ui-and-shell.md`). A choice made after the
  wait already gave up takes the gave-up notice down as well; it used to outlive the choice
  whenever the wait ended first. The resume's notice says lighting
  will resume by itself and, if the window closes first, that it stayed off; the rejoin's says Hue
  will join, is cleared when it does, and turns into "stayed busy, running on USB only" if the
  window closes first.

**Lights return to their pre-stream state when Hue output ends — unless the user pressed Off.**
Ending entertainment (`action: stop`) makes the bridge put its own post-stream state on each light
and leave it **on** —
a lamp that was off before Ambilight stayed on afterwards (seen on hardware, 2026-09-23), and a lamp
that was on came back at another brightness and colour temperature than it had (2026-09-24). Hue
Sync puts it back as it was, and so do we now (`commands/hue/light_restore.rs`).

- **Snapshot point.** The start already GETs every area light (`/clip/v2/resource/light/{id}`) for
  its gamut right before the sender PUTs `action: start`; the same response now yields `on`,
  `dimming.brightness` and the colour. That is the last read before we touch the lights, so nothing
  streamed can be captured. The window is the few tens of ms until activation: a change another
  client makes to a light in that gap is lost and the older state comes back. A light already in
  `mode: streaming` is not snapshotted. The area's lights are the channel members resolved to light
  services, i.e. exactly the lights we drive.
- **One snapshot per logical session, keyed by bridge + area** (`HueRuntimeOwner::light_restore`).
  Reconnects never read it and never touch it (they use the metadata-only fetch), a restart or a
  later start of the same area keeps the first one — by then the lights show our stream or the
  bridge's "restored but on" state — and a `Failed` runtime keeps it for the next stop.
- **A snapshot from before the area's lights changed is outdated** (`restore_is_outdated`). The pause for that
  change (`let_go_of_hue_stream_on`) ends the stream and leaves the lamps owed, since only what comes next knows
  whether they go back or off. The next start of the area puts them back, the one that has left it too, and
  only then reads the lamps the area has now. An Off that comes first switches off what was lit. A session that
  had read no lamp holds an empty snapshot for as long as it is let go of: a mode on Hue goes by it
  (`hue_is_carried`), and a restore of one would be refused. The Solid colour stays held as well.
- **Which stops restore.** Every stop but a user's Off: Hue deselected, a mode without Hue, a start
  the mode apply left out, the lease giving back a stream it opened for a test or a picture, the Hue page's Stop,
  every light switched off, an unplug, a refused boot restore, and the quit
  (`stop_hue_stream_before_exit` passes `Restore` unconditionally). Every stop goes through the
  lighting transaction's `stop_hue_stream_on`; a user's Off asks it to switch the lights off instead unless the user chose otherwise ("Off turns the lights off",
  below). A mode change that keeps Hue never stops the
  stream (a start answers NOOP), and `stop_led_test_pattern` does not touch the Hue
  runtime. A start or restart onto *another* area restores the held one first, before reading the
  new area, so a light in both is snapshotted in its real state. A start that a stop overtook while
  its sender was being built restores too, because that stop found nothing to deactivate or restore.
- **Order.** The restore runs after the stop's deactivate and after the sender has signalled exit
  (it signals only after its own deactivate): during entertainment the bridge overrides light
  writes. A stop that finds the token already held by the sender skips its own PUT — the
  `deactivate_with_token: skip` debug line, expected — and the sender's PUT is then awaited through
  the shutdown wait. If that PUT failed, the sender handed the token back and nobody else would send
  one, so the stop sends it again after the wait, before restoring — unless the stop's own PUT had
  already failed, since a bridge that did not answer once would only double the wait.
- **The bridge's own post-stream state lands after ours, so the restore watches.** Acknowledging
  `action: stop` is not the end of it. On a BSB002 (2026-09-24, two lights at 56.92 % / 446 mirek
  before the stream, polled every ~300 ms) the restore landed — a read straight after it showed our
  values — and 300–600 ms later the bridge put its own post-stream state on both lights
  (30.83 % / 367 mirek, *not* their pre-stream state) and kept it. After a DTLS drop the same state
  was on the lights at the drop, and after the reconnected session's stop it landed on top of the
  restore again. Waiting for it before writing was rejected: nothing says when it has landed — when
  it happens to equal the snapshot there is no change to wait for — and a fixed settle delay is a
  guess that also postpones switching an off lamp off. So the restore writes at once and then
  watches: every 250 ms one `GET /clip/v2/resource/light` (every light in one request, so no light
  budget) compares each light with its snapshot (1 % brightness, 2 mirek, 0.01 xy), and a light that
  no longer reads as it is written again through the same pacer. The watch ends once every light
  has been written again and read back holding — about a second after the stop on that bridge — or
  `HUE_LIGHT_RESTORE_WATCH` (1.5 s) after the first pass; a bridge that never undoes the restore
  costs the whole window. A light is written again at most twice (`HUE_LIGHT_RESTORE_MAX_REAPPLY`),
  so a change made in the Hue app during the window is fought at most twice. The log shows the
  first pass (`restored n/n light(s)`) and then the watch (`watched …, re-applied n write(s) the
  bridge undid`). `FakeHue::after_our_restore_bridge_sets` plays the measured bridge in the tests.
- **Never under another stream.** Before writing, the restore reads the area (`status` /
  `active_streamer`, as readiness does). Our stream is over by then, so an active area is another
  app, and the restore waits up to the watch window for it to come free, then leaves the lights
  alone. A reconnect of ours the stop overtook mid-build (the runtime `Starting` under a claimed
  reconnect) is not left to that window: its handshake can outlast it, and the deactivate it sends
  on abandoning let the bridge switch the lamps on after an Off that had given up. The stop waits
  for it first — the reconnect abandons at its next check, drops its sender and waits for that
  sender's deactivate before it clears `reconnect_claim` — for up to `HUE_STOP_TIMEOUT_SECS`,
  and a reconnect a stop overtook during its channel fetch abandons before it builds at all. Only a
  read that says the area is free lets the writes go (a 404 counts: nobody streams to an area the
  bridge no longer has). A read that could not be understood — a garbled body, or a first read the
  window cut off because the client took long to come up on a loaded machine — is asked again, never
  taken for free: it once was, and a CI run on macOS restored both lamps under another app's stream.
  A window that ends without one clear answer leaves the lights alone (`AreaUnknown`). A read gets
  only what is left of its window, so one that times out on a timeout clipped below the full
  request ceiling was cut short by us, and counts as unanswered too — not as `Unreachable`, which
  is kept for a full-length timeout or a connection error. The watch's reads follow the same rule. During the
  watch a light reading `mode: streaming` is never written, and if the area is active the watch
  ends. A restore also asks the runtime before every write and read: once a newer session of ours
  has begun (`Starting`, `Running`, `Reconnecting`) it writes nothing more. `stop_hue_stream_on`
  already holds starts back (next entry); the guard covers an abandoned start's restore, which has
  no such gate.
- **A start waits for a stop's restore.** `mark_stopped` leaves the runtime `Idle` at once,
  and the deactivate, the sender wait and the restore all run after it, so a start issued in that
  window (another webview, the test lease, a tray action) used to read the lights while the restore
  was still walking through them: the ones it had not reached yet were snapshotted "on", and that
  session's own stop switched them back on. `stop_hue_stream_on` now holds
  `HueRuntimeStateStore::stop_in_flight` from its first lock until the restore returns, and
  `start_hue_stream_on` / `restart_hue_stream_on` wait for it before they read the bridge. They only
  wait — nothing is held across a start, so a stop can still overtake a start as described above.
  The wait includes the watch, so a start issued right after Off waits up to ~1.6 s longer than it
  used to, and it reads the lights as restored rather than as the bridge was about to leave them.
  The quit path waits for it too, up to its own deadline: an Off, a restore or a Stop Hue already
  writing the lights has taken the snapshot with it, so the quit's stop found nothing to do and the
  process ended with some lamps not yet switched off, or switched back on by the bridge.
- **A stop or a quit that lands during a start's readiness read stands.** The lighting transaction
  takes turns, but the quit does not wait for it, and the runtime does not rely on its caller for
  this. `open_stream` compares `HueRuntimeOwner::stops` with the count the start was let
  in at, asks `GiveUp` (the app is quitting, or a newer lighting request runs without Hue), and gives up on either. A restart used to clear the stop it had missed: Off was
  then followed by a stream that no mode fed and that held the bridge's streamer slot. Only a stop
  somebody asked for counts: a restart opens with a stop of its own, and counting that one made a
  restart cancel a start under way. While the app
  quits a restart does not even stop the old stream, since the quit's own stop waits for its sender.
- **A start nobody wants any more stops short.** Each step before the build can wait seconds on the
  bridge, so `GiveUp` is asked again before readiness, after the channel read, before and during the
  switch-on and before the build, which activates the area. The start never writes the lights itself:
  what it read, lamps it had just switched on included, is held as the session's snapshot
  (`leave_to_the_next_stop`), because only the stop that follows knows whether they go back or off.
  Once the stream is stored nothing asks; that stop takes it down like any other.
- **A restart waits for the old sender before it reads readiness.** The bridge admits one streamer
  and the start gate reads any as foreign. The old sender may already hold the deactivate token, so
  the restart's own deactivate returns at once while that PUT is still on its way; a readiness read
  sent then could find our own old session and refuse a healthy stream as "area in use".
  `release_area`, shared with the stop, waits for the sender (3 s at most) and sends the deactivate
  again if the sender's failed. A reconnect that was building its sender is waited for as well.
- **Work for an older session never touches a newer one.** `HueRuntimeOwner::sessions` counts the
  sessions a start or restart began, and whoever is still busy with an earlier one checks it
  (`overtaken`): a stop followed by a start leaves no other trace. Without it a start's late channel
  read ended the stream that had replaced it, and Reconnect pressed during the reconnect monitor's
  backoff opened a stream the monitor then took down when it woke.
- **A channel list that could not be read is not an empty one.** A start that passed readiness and
  then failed to read the area's channels stores no stream: a refused key ends as
  `AUTH_INVALID_CREDENTIALS`, anything else as the readiness gate's own refusal
  (`CONFIG_NOT_READY_GATE_BLOCKED` with `HUE_STREAM_READINESS_FAILED` in `details`). It used to store
  a sender with no channels under `HUE_STREAM_RUNNING_NO_LIGHTS`, and the next choice took that dead
  stream for a live one. A reconnect that cannot read the channels, or reads none, spends a retry
  slot like any other failed attempt.
- **The sender exits only when every handle is gone.** Both senders (DTLS and HTTP fallback) leave
  their loop once the frame mailbox closes, which happens when the last `HueColorSender` clone
  drops, and the stop drops only the runtime's handles. An ambilight worker driving Hue holds
  another one, and it used to take it once, at start (a `HueActiveOutputContext` snapshot), so a
  stop under a worker that still drove Hue waited out `HUE_STOP_TIMEOUT_SECS`, reported
  `HUE_STOP_TIMEOUT_PARTIAL`, and restored with the sender still running — the fallback's next
  light PUT undid the restore. The worker now follows the runtime's live output slot instead (next
  entry), and lets go of the handle within a frame of the stop. What follows is the ordering that
  made the stop safe before the slot existed; the lighting transaction keeps it
  (`lighting-transaction.md`), and the next entry says which parts the slot now guarantees on its own. `apply_mode_change` hands the worker the
  Hue slot only when `targets` names Hue, and removing
  Hue from `[usb, hue]` re-applies the mode on `[usb]` and awaits it before the stop
  (`ui-and-shell.md`). Off stops the worker before the stream whenever a mode is running, whatever
  its targets. The frontend used to call `stop_lighting` only when `usb` was an active target, so
  Off from a Hue-only mode sent `stop_hue_stream` alone: the worker kept capturing the
  screen and holding its handle, the stop timed out partial, and on the fallback the worker went on
  driving the lights after the restore, with nothing left to stop it. Off from `[usb, hue]` ran
  the two stops side by side, which held only because the worker's join landed inside the stop's
  wait; it is sequential now as well. The quit path already had this order (`[shutdown]` step 1
  stops the worker, step 2 stops Hue). The Hue page's Stop, Stop retrying and Retry stop go through
  the same removal (Hue's switch, `lighting-transaction.md`); they used to call
  `stop_hue_stream` directly. A Retry stop comes after a partial stop, so the runtime already reads `Idle` and the
  health poll has dropped `hue` from the active set, but a worker whose mode still names Hue keeps
  its handle: that, not the active set, decides whether the mode has to let go first. The retry
  itself is unchanged — a second `stop_hue_stream`, which finds no stream to deactivate and no
  snapshot left to restore.
- **The worker follows the live stream, not the one it started with.** `HueRuntimeOwner` owns a
  `HueOutputLive` slot: the active stream's channels and sender plus a generation counter, written
  in `set_active_stream` together with `active_stream`, which is the only production writer of
  that field. A start, a reconnect and a restart publish the new stream and bump the generation;
  a stop, a reconnect's teardown and a start the gate refuses publish `None`. The worker keeps a
  copy and checks the generation once per frame, one relaxed atomic load with no lock and no
  allocation while nothing moved (the same shape as `RoomGeometryLive`). When it moved, the worker
  drops its old handle first, then takes the new context and rebuilds its Hue sample table; on
  `None` it stops sampling Hue and keeps driving USB or WLED. It keeps no other clone of the
  sender. Before this, a reconnect replaced the stream while the worker went on writing to the
  sender it was handed at start: the status read Running and the lamps froze.
  - **Guaranteed by Rust now.** A stop under a worker whose targets name Hue sees the sender exit
    instead of timing out partial, because the worker releases its handle at its next frame; the
    sender still signals only after its own last write, so the restore still comes after every
    frame the worker sent. After a reconnect or restart the worker drives the new sender. A worker
    whose targets leave Hue out is never handed the slot, so it never samples or sends Hue.
  - **Owned by the Rust transaction, which every caller goes through.** The lighting transaction
    (`lighting_mode/outputs/`, [`lighting-transaction.md`](lighting-transaction.md)) runs every
    ordering above itself: Hue up before the worker, the worker let go before the stream stops, Off
    stopping the worker first whatever its targets, a stream no running mode feeds given back, and
    a test lease leaving an adopted stream to its mode. Every surface sends `apply_outputs`;
    `stop_lighting`, `set_lighting_mode` and `stop_hue_stream` are no longer registered, so no
    frontend code orders these steps any more. Off still stops the worker explicitly: Rust does
    not end a mode because its Hue output ended, so a Hue-only worker would go on capturing the
    screen with nothing to send.
- **A lamp in a colour of its own under Solid is laid out when it is sent, not when it is chosen**
  (`HueSolidColor::send_to`, `hue_colours`). It is painted under `hue:<service>`, the front of its `light_key`, so the
  colour is the lamp's: a stream after a reconnect, another area, or one the bridge numbered anew finds it by itself.
  The channels of a gradient lamp are its zones, taken in the order of their segments and spread evenly over the lamp's
  length. A channel of two lamps is neither's, as in the room (`segmentOf`), and has the colour of all. One frame holds
  all channels at once as before, so the 50 ms floor sees nothing of it. Without the stream a lamp takes one colour, and
  a gradient lamp gets the mean of its zones (`LightState::of_zones`); before, the first zone's went to all of it. A
  lamp's share of the brightness travels beside its colour (`HueColorUpdate::shares`), since the few steps an 8-bit
  colour has left when it is dim would change its hue.
- **A Solid colour is held in the live slot, because nothing re-sends it.** Solid sends once when it
  is applied and once per retune, one of the colour correction included, and no worker follows the stream for it. A new DTLS session starts
  from black and its keep-alive repeats that, so a reconnect or a restart used to leave the lamps
  black under a card that read Streaming. `HueOutputLive::hold_solid` keeps the colour (after colour
  correction) beside the stream's context, and `publish` hands it to every stream that comes up while
  it is held. A retune while no stream is up is held the same way. Letting go matters as much: the
  lighting runtime's `HueSolidHold` releases it in `stop_previous`, so Off and every other mode or
  target set end it, and `stop_hue_runtime` releases it with the stream. A `Failed` runtime and a
  restart keep it: the mode still runs, and the retry has to bring its colour back. The HTTP fallback
  has no stream to lose, so a network drop reaches it as a light PUT nobody answered
  (`LightPutOutcome::Unanswered`): the light stays owed and is sent again, at a pace that widens while
  the silence lasts and goes back with the next success, or gives way to the one a throttle asks for. It
  used to count as sent, and the lamp kept its old colour. A PUT the bridge
  refused on its merits still counts as sent.
- **The sender streams the newest frame, never an older one.** The worker hands frames to the
  sender through a newest-wins mailbox (`HueFrameMailbox` in `frame.rs`): a put replaces a frame
  the sender has not taken yet. It replaced a two-slot `sync_channel`, whose `try_send` dropped the
  *newest* frame when full. The DTLS loop (`DtlsSendLoop`) waits for a frame, sleeps out the rest of
  the 50 ms floor, and only then takes the newest frame on hand. It used to take the frame first
  and send it after the sleep, 50–67 ms stale. The floor and the 2 s keep-alive are unchanged; the
  HTTP fallback loop already took the newest frame when a request slot came up.
- **The sender eases between targets.** A packet carries a step from what the lamps were last sent
  towards the newest target, not the target itself (`HueEasing` in `commands/hue/easing.rs`). With
  a newest-wins mailbox and no easing the lamps received a jump every 50 ms, and an irregular one:
  the worker's frames and the sender's ticks run on different clocks, so a tick finds one new target,
  none, or two, and the size of each jump followed that beat. That judder is what read as colours
  "stepping" next to Hue Sync. The step is `1 − exp(−dt/τ)` of the remaining gap with `τ` one
  tick (the 50 ms floor), `dt` the time since the previous packet capped at two ticks: about 63 % of
  the gap per packet, so a cut still lands in two or three packets and the easing costs roughly one
  tick of lag. While still gliding the loop wakes for the next tick with no new frame; once arrived
  it goes back to waiting on the mailbox and the 2 s keep-alive. Newest-wins is kept: a target
  replaced before a tick is never eased towards. The first target of a session, the Solid colour
  path and test patterns (`HueMotion::Snap`) are shown as they are. Easing runs in wire space —
  after the pipeline's gamma stage, before brightness — which is linear light, so a halfway packet
  is the physical mix of the two colours rather than a gamma-encoded average that dips dark. The
  gamut clip runs once per target on arrival, not per packet: a blend of two in-gamut colours stays
  in gamut. Colours reach the sender as `f32` on the 16-bit wire scale; they used to be `u8` after
  the gamma stage, which leaves a dark scene only a few levels to step through. The 50 ms floor is
  untouched — easing changes what a packet carries, never how often one goes out. The HTTP fallback
  does not ease: at its ~10 requests a second per light, a glide would only spend the budget.
- **A target that changes nothing on the wire is no reason for a packet.** The worker hands over a target
  every 25 ms while anything may move, and each used to be sent, so a still screen cost the bridge 20
  packets a second for as long as it stood still. The loop now compares the encoded packet with the last
  one sent. What the lamps come to rest on goes out three times, 50 ms apart (`FINAL_REPEATS`), because
  the stream is UDP and a lost last packet would leave them between two colours; after that only the 2 s
  keep-alive does, which is far inside the ~10 s the bridge waits. A change at rest is sent the moment
  it arrives.
- **Colour mode.** CLIP v2 reports `color.xy` in both modes, so the mode is read from
  `color_temperature.mirek_valid` (`mirek` is null outside the ct spectrum). An on light gets one PUT
  with `on`, `dimming.brightness` and either `color_temperature.mirek` or `color.xy`, never both. An
  off light gets `{"on":{"on":false}}` alone: v1 refused colour writes to an off light, and the
  bridge has already put its colour back. The HTTP fallback sender has no entertainment session to
  end, so an off light it drove keeps the last streamed colour for its next switch-on.
- **Pacing and bounds.** One PUT per light through the fallback's `RequestPacer` at the ~10 req/s
  light budget, so ten lights take about a second. An interactive stop gives the restore
  `HUE_LIGHT_RESTORE_BUDGET` (4 s: a first pass over ~25 lights, then the watch in what is left);
  `stop_hue_stream_on` is `async` for this, and runs the work on the blocking pool: the stop was
  once a sync command, which runs on the main thread, and froze the window. A refused key (the classifier's `AuthInvalid`,
  #418's HTML page included) or an unanswered request ends the restore; a throttle is retried once;
  a light rejected on its merits is skipped. None of it changes the stop's status: logged, never
  fatal, and a snapshot that could not be written is dropped, not retried.
- **Quit.** `[shutdown]` step 2 calls `stop_hue_stream_before_exit` with a deadline 3.3 s after
  cleanup starts; the deactivate PUT, the sender wait and every restore request honour it, so a
  slow bridge ends the step at that deadline rather than at the 4 s watchdog, and the thread is
  abandoned 100 ms after it regardless. Each of those waits aims at `HUE_STOP_DEADLINE_RESERVE`
  (100 ms) *before* the deadline, not at the deadline: a request timed out on the deadline itself
  still has to unwind, so the call used to return a few ms past it every time a request was still
  in flight at the end — a watch read the bridge was slow to answer, say. A deactivate with under
  50 ms left is not sent at all rather than given a floor that outlasts the deadline. A slow
  step 1 leaves step 2 about 1.8 s. The watch honours the same deadline: on the measured bridge
  it adds about a second to step 2, at most the 1.5 s window, and a slow step 1 cuts it short
  rather than moving the exit.
- **Unclean exit cannot restore.** A crash or kill never reaches the stop; the bridge times the
  session out and the lights stay on in their restored colour. Accepted — nothing on disk carries the
  snapshot to the next launch, and a snapshot taken then would read the lights already on.

**Off turns the lights off.** Pressing Off in a window or the tray used to mean "let
go": the stream stopped and the restore above put each lamp back — so a user whose lamps were on
before Ambilight saw them stay on after Off. Off now switches the area's lights off, and the
restore is kept for every other way Hue output ends (list above). A user who wants the old
behaviour picks "Go back" on the bridge's page in Devices (`ShellState.hueOffBehavior: "restore"`, the row's `afterOff`);
absent is `turnOff`, for existing installs as well, so no migration step writes it. The lighting
transaction reads the setting from the saved state when the Off runs (`lighting-transaction.md`)
and hands the stop a `HueLightsAfterStop`.

- **It is the restore, with every light's target set to off** (`HueLightRestore::switched_off`).
  The measured bridge switches the lamps back on 300–600 ms after acknowledging `action: stop`, so
  a single `{"on":{"on":false}}` per light would lose to it exactly as a single restore did. Off
  therefore takes everything the restore has: the stop's deactivate and sender wait first, the
  `active_streamer` check before any write, one PUT per light paced to the light budget, then the
  watch — the bulk `GET` every 250 ms, a light that reads `on: true` written off again, at most
  twice, until every light has been rewritten and read back off or 1.5 s after the first pass —
  inside the same 4 s budget, with a 429 retried once and a refused key or a silent bridge ending
  it. An off light is compared on `on` alone, and its PUT carries nothing else. The log says
  `Off chosen, switching n light(s) off instead of restoring`, then the restore's usual lines.
- **The same guards.** Another app streaming to the area keeps it, Off or not. `stop_in_flight`
  holds a start issued after Off (Ambilight chosen straight after, say) until the watch ends, so the
  switch-off never lands under the new stream, and the new session snapshots the lamps as Off left
  them — off — which is what its own later restore puts back. A newer session of ours that begins
  some other way stops the writes the same way it stops a restore's.
- **The lights it knows are the snapshot's.** Off switches off the lights the session snapshotted
  at its start: every channel member resolved to a light service and read successfully. A light
  whose read failed, or that was already `streaming`, is left as the bridge leaves it, as the
  restore leaves it. An Off with no session to end — nothing ran, or a second Off — has no snapshot
  and writes nothing; so does a launch whose saved mode is Off, which never stops anything.
- **A start switches the off lights on first.** After Off every lamp of the area reads `on: false`,
  and the bridge is not documented to switch a lamp on for a stream — during entertainment the light
  resource keeps reading off. So the start, right after capturing the snapshot and before the sender
  activates the area, PUTs `{"on":{"on":true}}` to each light the capture read off
  (`off_lights_switched_on`, `switch_on_lights`): one read of the area first, written only if it
  says nobody streams there, then paced to the light budget within `HUE_LIGHT_SWITCH_ON_BUDGET`
  (1.5 s), no watch, errors logged and never fatal, abandoned if a stop overtakes the start. The
  snapshot keeps them off, so the session's restore — or a later Off — leaves them off again. A
  reconnect does not do it: its lamps were on the stream a moment ago. The cost is a brief glimpse
  of each lamp's own colour before the first frame.
- **Not covered: a start that a stop overtook.** Only the quit does. Such a start restores what it
  captured when it settles (`settle_abandoned_start`), since the stop that overtook it found nothing to
  act on. Overtaken before its build it opens no stream at all, and puts back only the lamps it had
  switched on (`switch_off_again`). The
  lighting transaction takes turns, so a user's Off never stops Hue under a transaction's own start;
  it makes that start give up.

**Forgetting a bridge removes everything the app keeps about it.** The card's Forget used to drop
the selection in the window and nothing else: `lastHueBridge`, the area and the keychain pair
stayed, a running stream kept streaming, and the next launch brought the bridge straight back.
`forget_hue_bridge` (`commands/hue/forget.rs`) now does it in Rust, after a confirmation:

- **Hue leaves the lighting through the transaction.** `release_hue_with` stops the stream the way
  its switch does (the mode lets go first, the lights go back); the mode keeps running
  on the other lights, or ends if Hue was its only one. Then, if the saved selection names `hue`,
  an `apply_outputs` user choice without it saves the rest (`lastOutputTargets`, possibly `[]`),
  which keeps the transaction's own record of the saved selection in step. That selection is read once
  the stream has stopped, so a light switched in those seconds stays as it was switched. No second stop path.
- **The saved pairing goes** — `HUE_BRIDGE_STATE_KEYS`: `lastHueBridge`, `lastHueAreaId`,
  `hueBridgeSyncedPositions`, `hueChangeableAreas`, the legacy `hueAppKey` / `hueClientKey`, `hueCredentialStatus`,
  `hueOnboardingStep`, `credentialStorageBackend` — and the health monitor is told, so it stops
  probing at once. `hueOffBehavior` stays: it is a preference about Off, not about this bridge.
- **Room-map placements stay.** `roomMap.hueChannels` and the Hue zones are the user's layout,
  scoped by entertainment-area id, and the room map already treats them as never-deleted by anything
  but the user (`room-map.md`: a template keeps them, the editor never deletes a channel), in the rooms kept
  beside the open one as in it. Pairing the same
  bridge again finds them; another bridge's areas have other ids and never see them.
- **The keychain pair is deleted only if it is this bridge's** (`forget_pair_for_bridge`): a pair
  recorded for another bridge id stays; an unscoped or address-owned one is deleted, since it serves
  any bridge and the app keeps one pairing. A store that refuses the delete makes the answer
  `HUE_FORGET_PARTIAL` rather than a failure — the saved state is already clear. So does a saved id
  that is no bridge id (mDNS falls back to the end of the advertised name): a recorded owner can
  never match it, so the pair stays without anyone knowing whose it is. The certificate pin
  is kept: it is not a secret, and it is what refuses an impostor if the same bridge is paired again.
- **The saved bridge must be the one being forgotten.** If `lastHueBridge` names another bridge id
  the command changes nothing and answers `HUE_FORGET_FAILED`. A card whose bridge has no key (a
  first pairing that failed) has nothing saved, so its Forget only lets go of the selection, with no
  confirmation.
- **The bridge keeps its whitelist entry, and we cannot remove it.** Signify removed the local API
  call that deleted a whitelist entry ("Hue whitelist security update",
  https://developers.meethue.com/hue-whitelist-security-update/): an application key can only be
  revoked from the user's Hue account at https://account.meethue.com/apps, and CLIP v2 has no
  resource for it. The confirmation and the result say so and name the address.

**Pairing says that the app is not Signify's and what fast light can do.** The
[Hue developer terms](https://developers.meethue.com/terms-of-use-and-conditions/) (December 2026, section 8.3)
want end users told that the app "is not a Signify app, product or service", and told in writing, before use,
about the possible adverse effects of certain light combinations. `hue:pair.safetyNote` follows the text a user
already reads there: on the page that waits for the bridge's button (`setup/ui/BridgeButton.tsx`), which stays for two
seconds at least, and in the bridge's row when it is paired again. No dialog and no box to tick. The first half also stands in Settings →
About, and both are in the README and the Hue guide. The button pressed
beforehand does not skip the page: it is there for those two seconds.

**Light names and Identify.** The channel map's rows read `#0 · 1 light` and nothing said which
lamp that was. `get_hue_light_names` (`commands/hue/lights.rs`) reads every light in one
`GET /clip/v2/resource/light` — no light budget, the restore's watch uses the same read — and
answers the names of the ids asked for; a light listed without a name is left out and the row falls
back to its count, never to an id. The frontend asks once per bridge and set of light ids and keeps
the answer for the session (`hueLightCache`, which the names and the 3D room's lamp shapes both read);
nothing polls, and Revalidate drops it for both. The
stream-start metadata fetch is per light and carries no name, so the same bulk read serves a running
stream too. Each name carries the light's `metadata.archetype` as the bridge spells it (`null` when
it names none): an open set, so it stays a string on the wire. Rust reads it for the place an
area's light is guessed at (`areas/place.rs`), and at stream start from the same answer that brings the light's
gamut (`name_fixtures`), for how much of the picture the lamp takes (`picture-quality.md`, "A light judges its
side as a whole"). The user's own word in the room, `HueChannelPlacementOverride.fixture`, goes over it live, with the
places; taken back, the bridge's stands again. The 3D
room maps it to a fixture — a Play bar, a floor or table lamp, a pendant, a lightstrip — in
`room-view/model/lampFamily.ts`, where a word it does not know draws as a bulb, and reads it only
while the room is open (`useHueLampFamilies`).

- **With nothing streaming, the bridge toggles the light where it can.** The device's own identify
  (`identify: {action: "identify"}` on `device`) is one breathe cycle, and on a light already at full brightness it read as
  nothing happening — the maintainer pressed it and saw only the button. A light whose `signaling`
  lists `on_off` (read from the same bulk light list, so no extra request) gets
  `{"signaling":{"signal":"on_off","duration":HUE_IDENTIFY_SIGNAL_MS}}` on `/clip/v2/resource/light/{id}`
  and toggles between full and off for four seconds; any other light falls back to its owning device's
  identify, once per device. The bridge answers at once, so the button holds "Blinking…" for the same
  `HUE_IDENTIFY_SIGNAL_MS` (paired in `hue.ts`, checked by `verify:shell-contracts`); it used to flick
  back before the light had started. That the light returns to its own state when the signal ends is
  what the spec implies but has not been watched on hardware yet.
- **Paced to the light budget** by one process-wide `RequestPacer` at
  `HUE_HTTP_FALLBACK_MAX_REQUESTS_PER_SEC`, held across a whole press so two presses queue rather
  than burst; a 429 widens it and is retried once.
- **While our stream runs, its sender blinks the light** (`commands/hue/pulse.rs`). A press used to be
  refused for as long as Hue ran. The request goes into the frame mailbox and the DTLS loop lays the
  pulse over each packet, after the easing and before the encoder. So the mode keeps the frame,
  whichever it is, the easing never learns of the pulse, and what is left when it ends is the picture
  of that moment: no colour is saved and put back. Drawing it in the producers was rejected, since
  Solid has none that runs; so was stopping the stream for the bridge's own identify, which takes the
  whole area down and lets the bridge put its own state on every lamp.
  - *Shape.* Three raised-cosine pulses in `HUE_IDENTIFY_SIGNAL_MS`, 0.75 a second, well under the
    three flashes a second photosensitivity guidance allows. A light dips to a tenth of its picture; one
    too dark for a dip to show, by luminance and not by its largest component, rises to white at the
    user's brightness held between 0.05 and 0.25 linear, so a light under a 5 % brightness may rise
    above it. The way and the height are fixed at the start of each pulse, where it weighs nothing, for
    all of a light's channels at once: a slider moved mid-pulse would make the lamp jump, and a gradient
    light's segments would pull against each other.
  - *Pacing.* A pulse makes packets due at every tick and leaves the 50 ms floor as it is. A waiting
    request cuts the mailbox wait short, and the loop takes it on every pass: read only when no frame
    waits, it would never be seen under Ambilight. The end is decided when a packet is about to go out,
    so the last one is always the plain picture; under a Solid colour it is what the lamp keeps until
    the keep-alive. A blink's packets are written where they repeat the bytes of the one before, too: the
    first weighs nothing, and it is the one the answer waits for.
  - *Presses.* One pulse at a time in a sender. A newer request, the newest only, starts where the
    running pulse ends, so no run of presses pulses a light faster.
  - *Ending.* The request holds no sender handle, so a stop, a quit, a restart or an area move closes the
    mailbox and the pulse goes with it, and the light restore writes the pre-stream snapshot as always. A
    reconnect does not bring it back. A mode change that keeps Hue pulses on over the new picture.
  - *Answer.* `HUE_IDENTIFY_OK` once a packet with the pulse is written, `HUE_IDENTIFY_FAILED` when none
    was within two seconds or the stream ended first. A wait that ends as the first packet is written ends
    the pulse with it: that packet weighs nothing, so no lamp blinks under "did not blink". A loop that has returned marks its mailbox unread,
    because its thread still has a deactivate PUT to send, up to five seconds in which the runtime holds
    the stream. A pulse cut short after its OK is not reported.
  - *Lights.* A channel is what the protocol addresses, so a light on several channels blinks on all of
    them and lights sharing one blink together. If only some of the lights are in the stream the answer is
    `HUE_IDENTIFY_PARTIAL`.
  - *What does not show it.* The overlay and the 3D room draw the colours the worker made, before the
    sender, so their lamps stay as they are. The packet rate in the telemetry rises to about 20 a second
    on a still Solid colour while a pulse runs; that is real.
- **Refused where no frame of ours carries the light** (`HUE_IDENTIFY_BLOCKED_STREAMING`): a stream
  starting or being brought back, a light outside the streamed area (a CLIP write beside a running stream
  has not been measured), and the HTTP fallback, which writes each light at the shared request budget and
  has no frame to lay a pulse over. It is decided by the stream the runtime holds and not by `Running`,
  which the status poll takes away from a live stream. The button stays enabled and the refusal says what
  to do. A stream that comes up while a press is still on its way to the bridge blinks the lights that
  press had not reached.

**Areas are changed from here.** `commands/hue/areas/` reads what an entertainment area can be made of,
and makes, saves, deletes and undoes (`src/shared/contracts/hueAreas.ts`). The Hue page in Devices is what
calls them, and the main window alone is granted them ("The page that edits an area", below).

- **Read again before a write, and the second read believed.** A save and a delete carry the `revision`
  of the area as it was shown, a digest of its name, its lights and their places. The area is read again
  first: with another revision nothing is written, and the answer (`HUE_AREA_CHANGED_ELSEWHERE`) brings the
  area as it is. After the write it is read once more, and what the command says is what stands there. A
  bridge can answer a write "partly done" (207), or not at all and have done it, so an answer is only ever
  the reason given for a change that is not there. A creation is found by the id in the answer or, without
  one, as the new area of that name with those lights. It is made only if the list holds none that the page
  had not seen (`seenAreaIds`), so an area made on the phone meanwhile is shown and gets no twin.
- **When the second read fails nobody knows what was done** (`HUE_AREA_OUTCOME_UNKNOWN`), and the next change
  settles it by the list it reads first (`Work::list`). A creation then shows as an area not seen before. A
  delete keeps its copy and offers the undo at once, the copy being all there is of the area: found gone, it is
  made again; found there, it is chosen again, none is made, and the undo is over. An undone delete whose own end nobody saw
  looks on the next try for an area like the copy that was not there before the first, and takes that one over.
- **Only what differs is sent.** A name goes alone. The bridge takes no less than the whole list of lights,
  so a moved one sends every entry as it was read, its brightness share included, with new points in its own.
  The name and the lights are two writes: one that is refused then says nothing about the other.
- **A place is one of nine spots, or the points as they were offered.** Rust moves a light to a spot: all its
  points together, so a light with two ends keeps its length, its direction and its height, and stops whole at
  a wall. The spots are the one place besides the room where a light is given a position, on purpose: someone
  who never opens the room still needs one. They write the bridge's single record and store nothing of their
  own; distance and height stay the room's.
- **What is guessed** (`place.rs`, `offer.rs`). A light can join when its `entertainment` service says
  `renderer: true`. It stands where the user has it in the room, else where a word in its name says (left,
  right, back, ceiling, in both languages, whole words only), else where its kind does. What nothing places
  spreads along the front beside the others of its Hue room, and is marked (`placeFrom: "spread"`). Its height
  is its kind's. Ticked at first are the lights of one Hue room, ten at most: the room of a light that says TV
  or Play, else the one with the most.
- **The bridge does not say who made an area**, so the app keeps a list of those this computer may change
  (`hueChangeableAreas`): a creation adds one, and the user's yes to the question (`allow_hue_area_change`)
  another. Any other is answered with `HUE_AREA_ASK_FIRST`. The list goes when the bridge is forgotten.
- **One that another app streams to is left alone** (`HUE_AREA_IN_USE`). One this app lights takes a name and
  places without a pause.
- **Lights that come or go make Hue pause.** The bridge numbers the channels anew, so the stream is let go of,
  the area read, written and read again, and a new stream opened on what stands there. An undo of such a change
  does the same. It is one turn of the lighting (`change_area_with_hue_let_go`, `lighting-transaction.md`, "Hue
  pauses while its area's lights change"); the strip goes on. If the stream does not confirm its end, or the
  bridge still reports one, nothing is written and Hue comes back (`HUE_AREA_STILL_LIT`).
- **An area is ours from a start's first step.** The start takes seconds before the bridge says anything of it, so
  it names its area before it reads readiness (`open_area`), and the session keeps the name (`session_area`),
  never the last stream's. A write that takes lights out, or the area away, holds starts off while it is sent
  (`hold_starts_off`) and looks inside that whether one is at work; a start that comes meanwhile waits, and reads
  the area as it then is. The release of a lit area is not under that hold: it waits for the lighting's turn,
  which the waiting start may have.
- **A lit area is let go of before it is deleted.** `release_hue_of_its_area` takes Hue out of the running mode, as its
  switch does, and leaves the switch as it is: a strip goes on and a mode on Hue alone
  ends, for this session. Hue is only missing from it then, as after a start that left it out, so an area that is made
  again needs one press or one more try, which the window makes itself (`useFinishedHueOn`), also while the lights are off. If the stream does not confirm its
  end, or the bridge still reports a stream right after it, the area stays (`HUE_AREA_STILL_LIT`). So it does when
  the user switches Hue on again meanwhile: the delete asks what the mode should run on (`mode_is_on_hue`), not only
  whether a stream is up, since that press may still wait for its turn when the delete looks. A delete
  pressed again while the bridge still does reads as another app's: nothing of ours is left to tell them apart
  by. The choice of the area is dropped before the delete, so that no start finds it on its way out, and comes
  back if the bridge keeps it. No other area is chosen in its place.
- **A list that comes with an error is not read.** An area it lacks would count as deleted, and the choice of it
  would go.
- **One step can be undone**, until the next change, another bridge or the app's end (`HueAreaChanges`, in
  memory). An undo goes by the same rules: an area changed since is left as it is, and what somebody else
  changed while we saved is no part of it (`traces_in`). Theirs among the lights takes all of the lights out of
  the undo, the list being written whole. A deleted area is made again from the copy read just before, with its
  type, a relay chosen by hand, and the brightness shares in a write of their own, since a creation takes none;
  a relay or a share that did not come back is named in `notSaved`. **It has a new id**, so everything kept
  under the old one moves to it in one save (`move_area`): places, zones and lights set aside, in the open room
  and in every room kept beside it, the bridge's positions as last known, the leave to change it, and the choice
  if nothing was chosen since. Hue stays off until it is turned on.
- **What nobody has watched a bridge do is in one file.** `areas/assumptions.rs` lists it, each documented and
  none measured. When one turns out otherwise, that file changes.

### A room lights at once

Once the bridge is paired the list of lights asks which room (`setup/state/useHueSetup.ts`), not for an area: that is
Hue's word, and its settings are for whoever wants them. One press makes an area of the room, chooses it and lights it.

- *What is there decides.* An area the bridge has comes before the rooms, those for a screen first. The only area is
  taken without a question if its `kind` is `screen`, and so is the only room of a bridge without areas. Any other lone
  area is asked about. No area is chosen for the user any more after a pairing: the first by name used to be, and the
  lamps of another room came on.
- *The rooms are Rust's* (`rooms_of` in `offer.rs`, `rooms` on the answer of `read_hue_area`): the one by the screen
  first, ten lights of each at most, and rooms whose lights all cannot join, which say so and have no button.
- *Guesses are asked about afterwards*, on the page that says that Hue is lit: at most two lamps nothing placed
  (`placeFrom: "spread"`), four answers each, sent one after the other and shown once the lamp stands there. The rest is
  on the area's page. Where a room has more than ten lights, the ten that are taken share the front among themselves.
- *Nothing is taken for a user who has left.* "Back" and another page end the question while the bridge is still read.
- *"Change" leaves nothing behind.* The area made a moment ago is deleted before another is made, and one that was there
  before is left alone. It is deleted by the revision this page last wrote, so one that somebody has worked on since
  stays, beside the next. If it cannot be deleted it stays lit, and the page says why. The page forgets that it made it
  with "Done", and once another area is chosen elsewhere.
- *A creation nobody saw the end of* is looked for by its name and its lights, and allowed (`allow_hue_area_change`),
  since Rust does not know it for ours. One of that name with other lights is somebody else's.
- *Lit is what the list of lights says*, not that the press went through: the switch, the area and the start each have
  their own turn. The mode comes on once Hue is ready (`useLitOnceReady`), for a minute after the press at most, not
  after an Off from any surface, and not behind a lock (`unlessAway` on `apply_outputs`).

### The page that edits an area

The Area row turns into the area being made or changed and back: `HueAreaRow` and `HueAreaLights`, over
`state/useHueAreaEditor.ts`. The rows of the page that say how the area is lit (colour, off, channels) leave
while it does.

- **A paired bridge with no area shows the area to be made, filled in.** It is the offer Rust gives, so one press
  makes it. It opens only where the bridge itself said that it has none and none is chosen; a list that was not
  read opens nothing. Any other new area starts at the end of the list of areas.
- **What can be undone is said with its undo, in one line**, until the next change, the undo itself, or a reload.
  A press that did nothing gets the other line under it, with the code behind ⓘ. It is answered with the step
  before it, which keeps what the page knows of that step: the area chosen before, the places in the room. Every code of every command has
  its sentence in `model/hueAreaMessage.ts`; a code added to the contract does not compile without one.
- **A delete whose end nobody saw is looked up by the page itself.** It lists the areas once: without the area it was
  deleted, with it nothing was, and it is chosen again unless another one is by then. Rust offers the undo until it has
  read a list of its own; the page drops it at once. Only a list that fails too leaves "not known", with the undo.
- **Hue's pause is said before it happens.** Once lights come or go while the area is lit, the line under the name says
  that Hue stops for a few seconds, until the save is over. The runtime reads idle meanwhile; the page stays the lit
  one and its word is Connecting.
- **A light being placed blinks**, as Blink on the page does, and that cannot be while Hue is on; the place can still
  be picked. A spot nobody picked and no name gave is marked as a guess.
- **A bridge takes about ten lights in one area.** More are let through with a line that says it may refuse them: the
  number is documented, not measured.
- **A picked place reaches the room.** The stream and the room read the room's records, not the bridge's, so the
  page writes each picked place into `roomMap.hueChannels` by the light's key (`model/hueAreaPlaces.ts`) and an undo
  puts the record back as it was. The light leaves the zone it was in when the place is outside it. While Hue is on
  the bridge can refuse the places; they are kept in the room all the same, and the line says so. A name it refused
  with them stays in the open field. A pick reaches the room also where the bridge has the light at that spot already
  (`HUE_AREA_NOTHING_TO_SAVE`): the room can have it elsewhere. Such a light reads "As in the room", and the picker
  marks no spot for it.
- **An open room follows.** An undone delete brings an area back under another id, and Rust moves the file; the room
  held in memory is moved by `hueAreaMoves`, or its next save would write the old id beside the new one.
- **What is chosen is what the file says.** Rust chooses the area that was made and lets a deleted one go, so the page,
  the start configuration and the room follow each save of `lastHueAreaId` (`shellStore.onSaved`) instead of
  keeping a choice of their own.

**A bridge without an area is a state of its own.** Rust gives its row the reason of an empty one (`noLights`). The
shell tells them apart (`state/missingHueArea.ts`): paired with no area chosen, it asks the bridge once whether it
has any, and again when the pairing or the choice changes. Compact, Lights and the room then offer to
make one or to choose one, and lead to the Hue page. A bridge that does not answer counts as having some.

## Hue state vocabulary

One name per state on every surface — the bridge row's state word, the Lights row
and any notice. The state comes from `deriveHueBridgeCardState`; its row in `HUE_STATE_VIEW`
(`features/hue/ui/hueStateView.ts`) picks the word, the dot, the note and the one amber action. A state Lights
knows too takes its word from there (`LIGHT_VIEW`; `ui-and-shell.md`, "One word for how a light is"); at rest that is Ready or Off, and for a Hue the run left out whatever Lights says of it. Words the table does not use (TR "Entertainment alanı", "kimlik", "hazırlık",
"akış", abbreviations such as "KİM. HATASI") are retired; the area is an **Eğlence alanı** in
Turkish and the pairing secret is the **key / anahtar**, never "credentials". Turkish copy is
informal (**sen**) throughout.

| State | Word (EN / TR) | Means |
|---|---|---|
| `unpaired` | Not paired / Eşleşmedi | A bridge is selected and no key exists for it yet. Never "credentials expired". |
| `checkingCredentials` | Checking… / Bakılıyor… | A saved key the bridge has not answered about yet. |
| `pairing` | Pairing… / Eşleştiriliyor… | A pairing run has started. |
| `pairingLinkButton` | Press the button / Düğmeye bas | A pairing run, waiting for the link button. |
| `pairingTimedOut` | Timed out / Süre doldu | The link-button window ran out. |
| `pairingDeferred` | Try again soon / Biraz sonra dene | The bridge asked us to wait (busy, rate-limited). |
| `pairingFailed` | Pairing failed / Eşleşme başarısız | The pairing request was refused. |
| `authError` | Key refused / Anahtar geçersiz | A saved key the bridge refuses (the 401/403 re-pair rule). |
| `offline` | Unreachable / Ulaşılamıyor | The bridge does not answer. Outranks every state but a running stream, including a gate-blocked start. |
| `areaSelect` | Paired / Eşleşti | Paired, no entertainment area chosen: the area row under it holds the choice, or the area to be made. |
| `areaBusy` | Used elsewhere / Başka uygulamada | Another app streams to the area (`HUE_STREAM_NOT_READY_ACTIVE_STREAMER` in the readiness reasons). |
| `gateBlocked` | Couldn't start / Başlatılamadı | A start the readiness gate refused for a reachable, free area. |
| `gateCleared` | Ready / Hazır | A refused start with a readiness check passed since; its one action is Start again. The refusal stays the runtime's last status until the next start or stop, so without it Revalidate passed and nothing on the page could bring Hue back. After a launch resume that lapsed lighting is Off: the action is disabled and its reason points at Lights, where choosing a mode starts Hue too. |
| `leftOut` | the reason's own: Used elsewhere, No lights in area, Re-pair; Ready / Hazır once a bridge that did not answer does | The running mode goes on without Hue (`hueHeldOutReason`), and nothing else is wrong: the reason, and Start again. A start refused beside a strip ends in a stop that puts the lights back, so the runtime itself reads "stopped". Not shown for `busy`, where the launch's own wait brings Hue back. |
| `stale` | Needs a check / Doğrulanmalı | The last readiness check is too old to start on. |
| `idle` | Ready / Hazır | Paired, area chosen, free, readiness current. |
| `streaming` | Lit / Yanıyor | Our stream runs. |
| `reconnecting` | Connecting… / Bağlanıyor… | Our stream dropped and the runtime is retrying. |
| `streamFailed` | Stream stopped / Yayın durdu | The runtime gave up; Used elsewhere / Başka uygulamada when another app took the area. |
| `stopPartial` | Didn't fully stop / Tam durmadı | A stop timed out. |
| `statusUnknown` | Status unknown / Durum okunamadı | The runtime status read itself failed. |

The code behind a note's ⓘ is a failure's code: runtime states show the runtime's code, and a
success code (`HUE_DISCOVERY_OK`, `…_VALID`, `…_READY`) never stands for a failure
(`failureCaptionCode` in `hueStateView.ts`).

## Gotchas

- **Hue `+y` is the TV wall, and it is at the *top* of the room seen from above.** `x` is left/right, `y` is depth with `+1` at the screen and `-1` behind the viewer, `z` is height. `hueToPlanMetres` maps `+1` to 0 m from the TV wall. No first-party Signify statement is quotable here: the Entertainment reference is behind a developer-portal login and OpenHue types the field with no description, so the axis is established from two independent implementations — diyHue synthesises the TV-mounted gradient strip at a constant `y = 0.8`, and HyperHDR treats `y >= 0.75` at TV height as the screen's own edge. Height (`z`) picks the band of the picture a lamp reads, round the TV or, with none placed, round a screen taken to stand at the front wall, and depth only feeds the ambience blend — see `room-map.md`. Anything naming that axis must therefore name it for the room (far/near), not for the screen.
- **`get_hue_area_channels` does not always answer with the bridge's own numbers.** It has a fast path (`channels_to_info_via_owner`) that serves the running stream's channel list instead of fetching, and that list is the one `apply_channel_placements` overwrote with the user's local placements before `store_active_stream_context` stored it. So **while lighting is on, the "bridge positions" it returns are ours**, and any code comparing local placement against them compares our numbers with themselves — reporting "in sync" most confidently at exactly the moment a user is looking. So a read counts as the bridge's only when the runtime was `Idle` on both sides of it: `useHueAreaChannels` asks `get_hue_health` — a local runtime read, no bridge call — before and after the fetch and exposes the answer as `channelsFromBridge`, and a failed status read counts as not idle. (The snapshot the Devices view holds may lag an event behind, so the hook asks fresh on both sides of the fetch rather than trusting it.) A trusted read is what the channel map's "does the bridge have this arrangement" verdict compares against, and it is persisted as `ShellState.hueBridgeSyncedPositions` (per area) — the bridge's arrangement as last known — which the verdict falls back to while lighting is on. Comparing against a snapshot of the last push instead meant the verdict never noticed a layout changed in the Hue app. The list is re-read when the runtime returns to `Idle`, on "Revalidate", after every save, and before every pull: "Take bridge's" adopts only a fresh read that is the bridge's own and refuses otherwise, since the same fact that rules out the verdict rules out adopting a list fetched mid-stream — it would pull our own placements back and look like it worked. The pull takes the bridge's height too, stamped `zOrigin: "bridge"` (a zone-bound channel's `zoneRelativePosition` is re-derived through its zone, clamping where the zone cannot reach the bridge's position, and the panel names those channels); a channel the bridge reports no height for keeps its own. The snapshot it records is the bridge's read, so a pull always settles the verdict unless a zone clamped. A save records what it sent for the channels the bridge took and the bridge's previous position for the ones it skipped — the skipped ids exist only in the English prose of `details` (`skipped_details`), which `hueWritebackResult.ts` parses — and the re-read that follows corrects the record either way. The bridge keeps five decimals of what it stores (see "Entertainment positions"), far below the verdict's 0.005 tolerance. The fast path answers only for the area it was asked about, by the stream's own `area_id`: without that check, clicking area B while A streamed returned A's channels as B's, and the placements the user then edited were saved under B's id, so the damage outlived a restart.

- **A channel's position is written through `locations`, never through `channels`.** A PUT carrying `channels` is refused with HTTP 400 (`Property [channels] cannot be specified for this request type`) — checked on a real bridge on 2026-09-23 — so until then "Save to bridge" had never saved anything. The official CLIP reference describes a channel's `position` as *the average position of its members*: it is derived, and the writable source is `locations.service_locations[].positions`, one entry per entertainment service. `update_hue_channel_positions` therefore GETs the area, replaces positions inside the full list, and PUTs the whole list back (the bridge answers 200 and re-derives the channel, quantising the value slightly). The mapping is taken only when it is unambiguous: the channel has exactly one member, that member is segment `index` 0, no other channel references the same service, and the service has exactly one position. Anything else — a gradient strip (two positions spread over several segment channels, which the bridge interpolates), a channel grouping several services — is skipped and reported, never approximated; the lights beside it still save. A height of unknown origin (`zOrigin` absent) keeps the bridge's own `z` rather than writing the seeding placeholder. A 2xx whose `errors[]` is non-empty counts as a rejection, and a Hue-shaped 401/403 on either request is the usual re-pair signal. A 404 is the area itself gone (deleted in the Hue app, or an id from another bridge) and answers `CHAN_WB_AREA_NOT_FOUND`, not a network error. The command is `async` and runs its keychain read and two blocking HTTP calls on the blocking pool: as a sync command Tauri ran it on the main thread, and the window froze for up to ~10 s against a slow bridge.

- **Placement is authored in one place, and it is the room map**, but for the nine spots of an area being edited, which are written into the room's own records. The Devices page carried a drag pad, then five coarse presets; both are gone. It lists the lamps and owns the bridge sync, because that is bridge-side. Two writers for one value is what the earlier surfaces were, and the smaller of the two could not express distance and height in metres, which is what placement is for. The room map fetches the channel list itself (`useRoomMapHueChannels`) rather than waiting for the Devices page to have been opened; seeding is shared between both surfaces through `room-map/model/hueChannelSeeding.ts` so they cannot disagree about which channel is which.

- **`hueCredentialEvents.ts` exists because pairing is invisible to everything outside `useHueOnboardingCore`.** App owns the `hueStartConfig` mirror — the projection the reachability probe and `useFinishedHueOn` both read — and until this bus it was written on boot and on a lighting-mode change and nowhere else. So pairing a bridge, or picking an area, left every one of those consumers on `null` until the user happened to switch modes. Subscribers deliberately re-read `shellStore` rather than trusting a payload: no single emit site holds the whole projection (pairing knows the bridge and credentials but not the area; area selection knows the reverse), and a diff assembled from partial knowledge is how the mirror drifts. Emit *after* the write resolves, never beside it — firing early hands the subscriber the value the write is replacing. Third bus of this shape, after `lightAdded.ts` and `firmwareProfileEvents.ts`; when a fourth is needed, the shared-instance question in `device-output.md` is the one to reopen instead.
- **A rejected runtime-status read is not a runtime state.** The health commands never answer with an error, so an `invoke` that rejects means the read itself failed — it says nothing about whether the stream is up. `useHueRuntimeStatus` once minted a `Failed` status for it, which conflated the two: the bridge card, finding no Running/Reconnecting, fell through to Ready, and the Devices-tab loop of the time, which polled only in Starting/Running/Reconnecting, went silent — one IPC blip mid-stream left the card on Ready. The health store keeps the last snapshot Rust published and holds the rejection beside it (`readFailure`, surfaced as `runtimeStatusReadFailure`, code `HUE_STREAM_STATUS_UNAVAILABLE`). While it is set, `deriveHueBridgeCardState` ignores the stale status for the runtime-derived states and shows `statusUnknown` where it would have said Ready, and the store re-asks, backing off 2 → 4 → 8 → 16 → 30 s (`runtimeStatusRetryDelayMs`) until a read lands; an event from Rust clears it too. A backend-reported `Failed` is a real answer and keeps its own mapping (next entry). This is not under the bridge give-up budget above: it is a local IPC read, and giving up would bring back the stuck card.
- **A backend-reported `Failed` is a stopped stream, not a Ready bridge.** The runtime enters `Failed` with four codes: `TRANSIENT_RETRY_EXHAUSTED` (the reconnect budget ran out, `retry.rs`), `HUE_AREA_TAKEN_OVER` (a reconnect found another app streaming the area, so retrying could not win it back — `lighting-transaction.md`), `HUE_STREAM_START_ABORTED` (the start unwound before a stream context existed, `StartAbortGuard` in `reconnect.rs`) and `AUTH_INVALID_CREDENTIALS` (the bridge refused the key at start or mid-stream). Every way into it lets go of the stream — the runtime's sender handles and the worker's live slot are dropped, so the sender ends and deactivates the area; the health poll's exhausted budget and refused key used to skip that, and the lamps went on following the screen under a card that read Stopped. It stays there until the next start or stop, and `deriveHueBridgeCardState` used to have no branch for it: the card fell through to Ready, and `TRANSIENT_RETRY_EXHAUSTED`, matching the `TRANSIENT_` prefix, to a reconnect that was no longer happening. It now maps to `streamFailed` — FAILED pill, the code's own text via `hueStreamFailureReasonKey` (a generic "stream stopped" line for any code without one), and Start again, a restart through the lighting transaction, which re-reads readiness itself, so a stale check on the card cannot block the way back. Re-pair is added only when the status carries the repair hint; the runtime auth failure does not flip `credentialState`, and routing it to `authError` would keep asking for a re-pair after one had succeeded, since the runtime stays `Failed` until the next start. An unreachable bridge, a refused credential, a pairing run and a missing area keep their own cards ahead of it, and `statusUnknown` stays separate: a rejected read over a held `Failed` shows as unknown. Lights says it from the light's row, and only while Hue is switched on. A held `Failed` cannot outlive the start or stop that ended it: the health monitor publishes the runtime's new state as that command returns, where it used to wait out a 15 s dead-stream poll or an invalidation bus.
- **Hue availability is read from the live stream, so a test pattern started with the mode off sees no bridge.** `start_led_test_pattern` asks `snapshot_hue_output_context`, which answers only while `active_stream` is `Some`. USB and WLED are read from the connection and the sink registry, which survive a mode change — so the same run reports a disconnected strip as available and a paired, reachable bridge as absent, and degrades to preview-only. The test lease does exactly that, in Rust: LED Setup's test sends `apply_outputs` with `origin: "leaseHue"` (`acquireHueForTest` / `releaseHueAfterTest` in `modeApi.ts`), and the transaction brings a stream up for the run from the saved bridge, area and pairing (`commands/hue/hue_config.rs`) and stops it afterwards ([`lighting-transaction.md`](lighting-transaction.md)). It must stop *only* what it opened — a stream that was already up belongs to a live mode or another surface, and releasing that switches off lights the test never turned on. It lives in Rust rather than in a window because the bridge call and what it is for are in one place there, whichever window asks. What it opened can change hands: a mode started during the run (tray, shortcut) finds the stream up and its worker drives it. So the release reads what runs first and leaves the stream to a running mode whose targets name Hue; a stop there would end that mode's Hue output (see "The worker follows the live stream").
- **Setting a lamp on the screen borrows the stream.** It lights Hue when Hue is among the chosen outputs, opening the stream when it is down and handing it back after ([`lighting-transaction.md`](lighting-transaction.md), "The Hue lease"). With no stream to be had there is no lamp to set, and it is refused (`ON_SCREEN_NO_LIGHT`).
- **A bridge allows one active entertainment streamer at a time.** `HUE_STREAM_NOT_READY_ACTIVE_STREAMER` in the log means something else holds the session — often a previous instance of this app that did not shut down cleanly, or the official Hue Sync app. It is not a pairing failure and must not be reported as one.
- **Our own running stream is not a foreign streamer, and only our own running stream is exempt.** The bridge names the holder only by an `auth_v1` id, and learning ours costs a `GET /auth/v1`, so ownership is read from this process's runtime instead (`streams_area`): state `Running`, an active stream for the same bridge and area, and a sender that has not exited. Only then does readiness (`ActiveStreamerView::Ours`) drop the sentinel — for the health monitor's poll and for `check_hue_stream_readiness` from the frontend, which used to report our own area as held by another app and log it every ~5 s. `list_hue_entertainment_areas` applies the same rule to each area's `activeStreamer` (`clear_own_stream`), so the area picker opened mid-stream does not mark our own area as in use. Every gate about to start a session — start, restart, reconnect — passes `Foreign`. A reconnect
still asks whether the holder could be its own dead session: the bridge keeps a session nobody
deactivated for about ten seconds, so until a deactivate PUT for that session has landed, a held
area is retried rather than reported as `HUE_AREA_TAKEN_OVER`. The monitor keeps the session's
`DeactivateToken` for this, and every attempt sends the PUT again through it — the stream context
it used to read the token from may already be gone (the dead-sender probe, a failed attempt). A session a previous run left on the bridge holds the area under the *same* key and must keep reading as busy: nobody has shown the bridge accepts a fresh start over it, and the boot retry waits on exactly that sentinel.
- **A gate-blocked start says why in `details`, as tokens.** `start_with_evidence` appends `"; readiness: <readiness code>[, HUE_STREAM_NOT_READY_ACTIVE_STREAMER]"` to `CONFIG_NOT_READY_GATE_BLOCKED`'s details, so the frontend can tell a busy area (the sentinel) from an unreachable bridge (`HUE_STREAM_READINESS_FAILED`) without a new code. A refused key never reaches that branch — it is `AUTH_INVALID_CREDENTIALS` with the `repair` hint.
- **`entertainment_configuration` deactivation can race between three call sites:** the sender thread's own cleanup, the foreground stop (`stop_hue_stream_on`), and the reconnect monitor's pre-restart cleanup. Uncoordinated, all three PUT `{"action":"stop"}` to the same area, which the bridge logs as duplicate stale-state mutations and which historically produced the "phantom active streamer" symptom (bug audit A1.3). `DeactivateToken` is the coordination primitive — whichever caller wins `try_acquire()` performs the PUT, every later caller sees the in-flight bit and no-ops. It gates one PUT *in flight*, not one PUT per lifetime: a PUT that fails hands the token back, because what it dedupes is concurrency, and a token burned on a failure means no later caller ever retries and the bridge keeps `active_streamer` until it is restarted. A PUT that succeeds keeps it burned — releasing there would reopen the race. That rule lives in `settle_deactivate`, separately from the HTTP call, so it is testable without a bridge; the log has to live there too, because four of the six call sites discard the `Result`.
- **The DTLS hello is held to 1.2, and must fit one packet.** The bridge speaks 1.2 alone and puts no pieces together: to a hello in several it answers nothing, the handshake runs out and the lights go by HTTP, slower and without an error of their own. OpenSSL 4 offers 1.3 as well, with a post-quantum key that makes it 1.5 kB in seven pieces; that came in with an update of the package and no test saw it. One reads the first packet now. After an update of OpenSSL, look at the log of a real bridge for `DTLS entertainment stream established`.
- **The DTLS socket's read timeout is OpenSSL's only retransmit clock.** rust-openssl's BIO ignores the timer hint OpenSSL sets (`BIO_CTRL_DGRAM_SET_NEXT_TIMEOUT`), so a lost handshake flight is resent only when a socket read returns. With a 5 s read timeout every stream start that lost its first ClientHello sat 5 s at Off, on every launch that resumed Hue, and a launch read as the app opening with the lights off. `connect_dtls` reads with a 200 ms timeout and re-enters the handshake on `WouldBlock` until a 7 s deadline, so OpenSSL resends on its own 1 s, 2 s, 4 s schedule. The caller's 8 s abandon (`DTLS_CONNECT_TIMEOUT_SECS`) also covers the entertainment activation PUT that runs before the handshake, so the 7 s deadline is not guaranteed to come first: a silent bridge after a quick PUT fails with a code, but a slow PUT can leave the end to the abandon. Windows reports a timed-out read as `TimedOut` and Unix as `WouldBlock`; only `WouldBlock` is a retry to rust-openssl, so `UdpSocketWrapper` maps one to the other. Nothing reads the socket after the handshake, so the short timeout stays.
- **`DTLS entertainment stream established` is the line that proves streaming actually started.** Pairing succeeding says nothing about the stream.
- **Bug H2 — gamut clipping used to discard luminance, not just chroma.** The fix converts RGB to CIE xy plus the input's own luminance (`big_y`), clips the xy point to the bulb's gamut triangle, then converts back using that *same* luminance rather than a hard-coded 1.0. Before the fix, the inverse transform renormalised so the largest channel saturated — preserving hue but discarding brightness, which the frame builder then tried to claw back through the brightness scalar, producing visibly dim saturated content and, on gamut-edge projections, momentary all-zero RGB that drove the ambilight-frame stutter.
- **A bridge keeps its id when DHCP moves it, so the id — not the address — decides which entry is current.** `dedupeBridges` keeps the *first* entry per id (case-insensitive: cloud discovery reports it in lower case, `/api/config` in upper case), and every caller lists the fresh answer first. It used to keep the last, which kept the old address. When a rediscovery or a typed address places the selected bridge somewhere new, `lastHueBridge` is saved with the new address (which also re-arms the health monitor) and the saved key is checked there. A scan does the same for the paired bridge while another one is on show, without checking the key: otherwise Cancel brings the pairing back at the new address while the monitor keeps asking the old one. A typed address that turns out to be a *different* bridge starts unpaired; the pair stays with the bridge that issued it (#352).
- **The saved pairing is set aside, never dropped, until a new key arrives.** The card can show something the stored pairing is not: another bridge (typed, picked, being paired) or a re-pair of the same one. `useHueOnboardingCore` keeps the pairing in `setAsideRef` meanwhile, and it comes back when that is cancelled, when its own bridge is shown again, or — for a re-pair of the same bridge — at once when the attempt ends without a key. The key is still in the keychain all along, so dropping it from the window read as unpaired until Devices was reopened, gave the next typed bridge the old bridge's key, and turned Forget into a no-op that asked nothing. While a pairing is on record only that bridge's own new address, or a finished pairing, writes `lastHueBridge`.
- **A scan selects a bridge for the user only when it found exactly one.** Selecting hides the list of found bridges, so auto-selecting the first of several hid the others behind a card for a bridge the user never chose. With nothing stored, the credential state is `unknown`, never `needs_repair` — the latter showed a first-time user "credentials expired" before they had paired anything.
- **`roomName` on an entertainment area is always null.** The room enrichment and its extra `GET /clip/v2/resource/room` were removed in #229 as a surface nothing used; the field stayed on the contract, so the area picker's room grouping (`normalizeAreas`) puts every area in one group. Filling it again means paying that request on every area list.
- **A failed area listing keeps the saved area.** `list_hue_entertainment_areas` answers every failure (`HUE_AREA_LIST_FAILED`, `AUTH_INVALID_RE_PAIR_REQUIRED`, `HUE_IP_INVALID`) with the same empty `areas` a bridge with no areas gives, so the frontend reads the code, not the list. Only `HUE_AREA_LIST_OK` and `HUE_AREA_LIST_EMPTY` reconcile the selection and save `lastHueAreaId`; anything else keeps the rows and the selection and shows the status, and a refused key moves the card to re-pair. A listing that keeps the stored area does not save it: Rust re-applies the running mode on every save that names `lastHueAreaId`, and opening the area list re-reads the areas, so the lights restarted each time it was opened. Reconciling a failure once deleted the saved area on a Wi-Fi blip, turned Start off, and picked the first area when the bridge came back.
- **A saved area the bridge no longer lists is let go, and no other is picked.** The first one listed used to be picked and saved without a word, and that save moves a running stream (`hue_area_moved`): the lamps of another room lit up. Now the selection is empty, the page's amber button is the choice (or, with none on the bridge, the area to be made), and the room shows no Hue lights. Checked as the page opens and each time the areas are listed. A running stream stays where it is, since an empty `lastHueAreaId` names no area to move to, and its lights keep following the room: with no area saved, the placements are the ones of the stream's own area (`room_sampling_from_state`), or a light moved since the start went back to the colours of its old place. A new pairing chooses none either ("A room lights at once").
- **Discovery touches the cloud only behind a press; the manual-IP path never does.** `discover_hue_bridges` queries `discovery.meethue.com` beside LAN-only mDNS, unless `localOnly` is set, as it is for the list of lights, which looks by itself; that endpoint is one of the app's three outbound calls (see the README), and the manual-IP path exists precisely so a user can avoid it. Its answer is a bridge only when `/api/config` or the certificate names a bridge id: on the plain-HTTP fallback any device that answers with JSON used to be shown, saved and offered for pairing.
- **A failed read-back rolls back BOTH keychain halves, never just the bad one.** `migrate_hue_credentials_to_keychain` writes, reads back, compares, and only then reports success; on any mismatch, and on a write the store refuses, it deletes both entries and their owner. Deleting only the mismatched half looks tidier and is wrong — `resolve_hue_credentials` prefers a complete keychain pair over the request fallback, so a stale pair left behind shadows the working plaintext credentials and yields a broken bridge that reports a keychain success. Rolling both back degrades to the plaintext path, which works. The order is fixed: write, read back, *then* clear plaintext. Never clear on a write acknowledgement alone.
- **Only the literal `"keychain"` licenses deleting the plaintext copy.** An absent `credentialStorageBackend` — every pairing failure path, and any Rust build predating the migration — means there is no evidence the keychain holds anything, and the only safe response to no evidence is to keep the copy. `CredentialBackend::as_str` can also emit `"noop"`, which is outside the TS union. Test for the one permitting value; never switch exhaustively over the union.
- **"Paired" is `hueAppKey || credentialStorageBackend === "keychain"`, never the app key alone.** The same trap caught the client key one release earlier: a condition that reads a *present secret on disk* as proof of pairing silently reports "unpaired" the moment that secret legitimately moves to the keychain. Both `toHueStartConfig` and the `useHueOnboardingCore` boot restore carry the two-armed predicate; getting it wrong there kills Hue at boot and on every seamless target switch with no status code and no toast, because both call sites read `null` as "no bridge configured" and skip. The empty username and client key they pass downstream are exactly what make Rust resolve from the keychain.
- **Credential cleanup is not a store migration.** `migrateShellState` is a pure function with no Tauri access, so it can never prove the keychain holds a copy before deleting the plaintext one — on a machine with a locked or unavailable keychain that would destroy the pairing. The one-shot cleanup for old installs is a Tauri command called at boot instead, and it clears nothing unless the response comes back `keychain`.
- **A Hue command's `Result` is structural, not a throwing surface.** Every command in `commands/hue/commands.rs` returns `Ok` on every path; coded failures ride the status object. The `Result` cannot simply be narrowed away either — Tauri fails an `async` command that takes a reference (`State<'_, _>`) and does not return one, with an `AsyncCommandMustReturnResult` trait-bound error. `get_hue_area_channels` is the shape to copy: `{ status, channels }`, `channels` empty on every failure arm, and `HUE_AREA_CHANNELS_EMPTY` kept distinct from `HUE_AREA_CHANNELS_FAILED` so an area with no lights never reads as an unreachable bridge.
