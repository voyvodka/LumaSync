//! Hue credential secret store.
//!
//! Privacy-positive credential storage backed by the OS-native keychain:
//!
//! - **macOS**: Keychain Services via `Security.framework` (`apple-native`)
//! - **Windows**: Credential Manager (`windows-native`)
//! - **Linux**: Secret Service / libsecret over D-Bus (`linux-native`)
//!
//! Falls back to a `NoopStore` when the keychain is genuinely unavailable
//! (CI containers without D-Bus, headless test fixtures). The runtime
//! migration prefers `KeychainStore`, falls back to the legacy
//! plaintext shellStore fields, and never silently fails — every error
//! collapses onto a coded `CommandStatus` so the Tauri pipeline preserves
//! the project-wide "commands never throw" pattern.
//!
//! ## Key shape
//!
//! Every secret is namespaced under the LumaSync bundle identifier so the
//! macOS Keychain UI shows it grouped under "LumaSync":
//!
//! ```text
//!   service = "com.lumasync.app"
//!   account = "hue-app-key"   |   "hue-client-key"
//! ```
//!
//! The service is the running build's identifier, so a build with one of its own, as the load
//! measurement's, never reads or overwrites the installed app's pair.
//!
//! Bridge ID is intentionally NOT part of the key. v1.4 / v1.5 LumaSync
//! tracks a single active bridge in `lastHueBridge` — adding bridge ID to
//! the key would force a re-pair every time the user swapped bridges,
//! which is the opposite of what the keychain is for.
//!
//! ## Status codes (frontend contract additive)
//!
//! - `HUE_CREDENTIAL_STORE_UNAVAILABLE` — backend cannot be reached
//!   (no D-Bus, no Keychain, locked CredMan, etc). Caller should fall
//!   back to plaintext shellStore.
//! - `HUE_CREDENTIAL_MIGRATION_OK` — pairing succeeded AND the new
//!   credentials were written into the keychain. Frontend can clear
//!   the legacy plaintext fields safely.
//! - `HUE_CREDENTIAL_MIGRATION_SKIPPED` — credentials already live in
//!   the keychain and match what we just received; no write performed.
//! - `HUE_CREDENTIAL_MIGRATION_FAILED` — keychain write failed; caller
//!   keeps the plaintext fallback so the bridge stays usable.

use log::{debug, info, warn};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
#[cfg(any(debug_assertions, test))]
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

/// The shipped app's service. A change would leave every paired user's credentials behind.
pub(crate) const KEYCHAIN_SERVICE: &str = "com.lumasync.app";

static SERVICE: OnceLock<String> = OnceLock::new();

/// Before anything reads a credential; the first call counts.
pub(crate) fn name_keychain_after(identifier: &str) {
    let _ = SERVICE.set(identifier.to_string());
}

#[cfg(not(test))]
fn keychain_service() -> &'static str {
    SERVICE.get().map_or(KEYCHAIN_SERVICE, String::as_str)
}

/// Account identifier for the Hue application key (CLIP v2 username).
pub(crate) const KEY_HUE_APP_KEY: &str = "hue-app-key";

/// Account identifier for the Hue clientkey (DTLS PSK, 16 raw bytes / 32 hex chars).
pub(crate) const KEY_HUE_CLIENT_KEY: &str = "hue-client-key";

/// Which bridge the stored pair was issued by.
///
/// The keychain holds one credential pair and nothing recorded whose it was,
/// while the selected bridge lives in `shell-state.json` with no transactional
/// link to it. Streaming to any bridge other than the most recently paired one
/// therefore sent that bridge someone else's PSK identity — the handshake
/// fails, or CLIP v2 answers with an auth error that classifies as
/// "credentials dead" and prompts a re-pair that was never needed.
///
/// Absent means "paired before this key existed". Those credentials are
/// treated as belonging to whoever asks, which is the behaviour they already
/// had, and the owner is recorded the next time they are written.
///
/// The value is the bridge id from the bridge's certificate. Releases up to
/// 1.5.5 wrote the bridge's IP address here instead, which a DHCP renewal
/// invalidates; such a value is read as [`PairOwner::LegacyAddress`] and
/// replaced by `adopt_bridge_owner` on the next authenticated contact.
pub(crate) const KEY_HUE_BRIDGE_ID: &str = "hue-bridge-id";

/// Frontend-visible status codes (mirrors `HUE_STATUS` additions in `hue.ts`).
pub mod status {
    pub const STORE_UNAVAILABLE: &str = "HUE_CREDENTIAL_STORE_UNAVAILABLE";
    pub const MIGRATION_OK: &str = "HUE_CREDENTIAL_MIGRATION_OK";
    pub const MIGRATION_SKIPPED: &str = "HUE_CREDENTIAL_MIGRATION_SKIPPED";
    pub const MIGRATION_FAILED: &str = "HUE_CREDENTIAL_MIGRATION_FAILED";
}

/// Backend label surfaced to the optional `credentialStorageBackend` field.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CredentialBackend {
    /// OS-native keychain (Keychain / CredMan / Secret Service).
    Keychain,
    /// Legacy plaintext field on `shellStore` — only used as a downgrade-safe fallback.
    PlaintextLegacy,
    /// No persistent backend (test fixtures, CI containers without D-Bus).
    /// Constructed by `default_store()` when the platform has no keychain;
    /// callers handle it transparently via `resolve_hue_credentials`'s
    /// fallback path so they never need to match on this variant directly.
    Noop,
    /// Plaintext JSON file in the app data dir, seeded by debug builds only.
    /// Reaches the frontend so a dev session never clears its plaintext copy
    /// on the strength of a file a release build cannot read — see
    /// `DevFileStore`.
    DevFile,
}

impl CredentialBackend {
    /// Stable string identifier consumed by the optional TS `credentialStorageBackend` field.
    pub fn as_str(&self) -> &'static str {
        match self {
            CredentialBackend::Keychain => "keychain",
            CredentialBackend::PlaintextLegacy => "plaintext-legacy",
            CredentialBackend::Noop => "noop",
            CredentialBackend::DevFile => "dev-file",
        }
    }

    /// Where a resolved credential was read from, for the `[hue-cred]` log.
    /// The `Keychain` label on a resolved pair means "from the store" — in a
    /// debug build that store is the dev file, and the log must say so.
    pub fn source_label(&self) -> &'static str {
        match self {
            CredentialBackend::Keychain => "the OS keychain",
            CredentialBackend::PlaintextLegacy => "the plaintext fallback",
            CredentialBackend::Noop => "the no-op store",
            CredentialBackend::DevFile => "dev-credentials.json (debug DevFileStore)",
        }
    }
}

/// Where the frontend is told the pair now lives — `HueCredentialBackend` in
/// `hue.ts`, and only on the pairing and migration responses. It has no
/// `noop`: a `NoopStore` can never report a pair as persisted, so that label
/// has nothing to tell the frontend and no way onto the wire.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum HueCredentialBackend {
    #[serde(rename = "keychain")]
    Keychain,
    #[serde(rename = "plaintext-legacy")]
    PlaintextLegacy,
    #[serde(rename = "dev-file")]
    DevFile,
}

impl HueCredentialBackend {
    pub fn as_str(&self) -> &'static str {
        match self {
            HueCredentialBackend::Keychain => "keychain",
            HueCredentialBackend::PlaintextLegacy => "plaintext-legacy",
            HueCredentialBackend::DevFile => "dev-file",
        }
    }
}

/// Abstract credential store. Tested against `KeychainStore`, `NoopStore`,
/// and the in-memory test double under `tests::InMemoryStore`.
///
/// `slot` is the keychain account name — one of the fixed `KEY_HUE_*` labels —
/// and is safe to log. `value` is the secret and never is.
pub trait SecretStore: Send + Sync {
    /// Persist `value` under `slot`. Idempotent: existing entry is overwritten.
    fn set(&self, slot: &str, value: &str) -> Result<(), String>;
    /// Read the value at `slot`. `Ok(None)` means "no entry" (NotFound),
    /// distinct from `Err(_)` which means the backend itself is unavailable.
    fn get(&self, slot: &str) -> Result<Option<String>, String>;
    /// Delete the entry at `slot`. Idempotent: deleting a missing entry is `Ok(())`.
    fn delete(&self, slot: &str) -> Result<(), String>;
    /// Backend label for the `credentialStorageBackend` surface.
    fn backend(&self) -> CredentialBackend;
}

// ---------------------------------------------------------------------------
// KeychainStore — production backend
// ---------------------------------------------------------------------------

/// Production secret store backed by the OS-native keychain (`keyring` v4).
#[derive(Default)]
#[cfg_attr(test, allow(dead_code))]
pub struct KeychainStore;

#[cfg_attr(test, allow(dead_code))]
impl KeychainStore {
    /// Construct a `KeychainStore` handle. No I/O happens until a method is
    /// called.
    pub fn new() -> Self {
        Self
    }

    #[cfg(not(test))]
    fn entry(slot: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(keychain_service(), slot)
            .map_err(|e| format!("KEYCHAIN_ENTRY_FAILED: {e}"))
    }

    /// A test binary never reaches the developer's keychain, even through a
    /// `KeychainStore` built by hand: every call fails as an unavailable backend.
    #[cfg(test)]
    fn entry(slot: &str) -> Result<keyring::Entry, String> {
        Err(format!(
            "KEYCHAIN_ENTRY_FAILED: the OS keychain is off limits to tests ({slot})"
        ))
    }
}

impl SecretStore for KeychainStore {
    fn set(&self, slot: &str, value: &str) -> Result<(), String> {
        let entry = Self::entry(slot)?;
        entry
            .set_password(value)
            .map_err(|e| format!("KEYCHAIN_SET_FAILED: {e}"))?;
        debug!("[hue-cred] keychain SET ok ({slot})");
        Ok(())
    }

    fn get(&self, slot: &str) -> Result<Option<String>, String> {
        let entry = Self::entry(slot)?;
        match entry.get_password() {
            Ok(value) => {
                debug!("[hue-cred] keychain GET ok ({slot})");
                Ok(Some(value))
            }
            // `keyring::Error::NoEntry` is the only "soft" miss — caller falls back to plaintext.
            Err(keyring::Error::NoEntry) => {
                debug!("[hue-cred] keychain GET miss ({slot})");
                Ok(None)
            }
            Err(err) => {
                warn!("[hue-cred] keychain GET failed ({slot}): {err}");
                Err(format!("KEYCHAIN_GET_FAILED: {err}"))
            }
        }
    }

    fn delete(&self, slot: &str) -> Result<(), String> {
        let entry = Self::entry(slot)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {
                debug!("[hue-cred] keychain DELETE ok/idempotent ({slot})");
                Ok(())
            }
            Err(err) => {
                warn!("[hue-cred] keychain DELETE failed ({slot}): {err}");
                Err(format!("KEYCHAIN_DELETE_FAILED: {err}"))
            }
        }
    }

    fn backend(&self) -> CredentialBackend {
        CredentialBackend::Keychain
    }
}

// ---------------------------------------------------------------------------
// NoopStore — used when the OS keychain is genuinely unavailable
// ---------------------------------------------------------------------------

/// Sentinel store returned when the platform has no keychain.
/// All calls return `STORE_UNAVAILABLE`-shaped errors; the migration
/// falls back to the legacy plaintext fields without crashing the app.
#[derive(Default)]
pub struct NoopStore;

impl NoopStore {
    /// Construct a `NoopStore` handle — no I/O, used as the unavailable-
    /// keychain fallback.
    pub fn new() -> Self {
        Self
    }
}

impl SecretStore for NoopStore {
    fn set(&self, _slot: &str, _value: &str) -> Result<(), String> {
        Err(format!("{}: noop backend", status::STORE_UNAVAILABLE))
    }
    fn get(&self, _slot: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn delete(&self, _slot: &str) -> Result<(), String> {
        Ok(())
    }
    fn backend(&self) -> CredentialBackend {
        CredentialBackend::Noop
    }
}

// ---------------------------------------------------------------------------
// DevFileStore — debug builds only, keeps `tauri dev` out of the OS keychain
// ---------------------------------------------------------------------------

/// File name of the debug-only credential store inside the app data dir.
#[cfg(any(debug_assertions, test))]
pub const DEV_CREDENTIAL_FILE: &str = "dev-credentials.json";

/// Plaintext JSON secret store used by debug builds in place of the keychain.
///
/// A dev binary is ad-hoc signed, so its keychain partition entry is a
/// `cdhash:` that changes on every relink and macOS asks for the login
/// password once per secret per build. Re-signing and partition-list edits
/// were both measured and neither works — see
/// `docs/architecture/build-and-release.md`. Debug builds therefore skip the
/// keychain altogether rather than keep negotiating with it.
///
/// Plaintext is deliberate: this is a developer convenience on a developer's
/// machine, and encrypting it under a key stored beside it would only look
/// safer. The file is created `0600` on Unix, lives in the app data dir, and
/// no release build ever compiles this type.
#[cfg(any(debug_assertions, test))]
pub struct DevFileStore {
    path: PathBuf,
    /// Serialises the read-modify-write cycle. Migration writes both accounts
    /// back to back, and an interleaved cycle would drop the first one.
    write_lock: Mutex<()>,
}

#[cfg(any(debug_assertions, test))]
impl DevFileStore {
    /// Handle over `path`. No I/O until a method is called; a missing file
    /// reads as an empty store.
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            write_lock: Mutex::new(()),
        }
    }

    fn read_all(&self) -> Result<HashMap<String, String>, String> {
        match std::fs::read_to_string(&self.path) {
            Ok(raw) if raw.trim().is_empty() => Ok(HashMap::new()),
            Ok(raw) => {
                serde_json::from_str(&raw).map_err(|err| format!("DEV_FILE_PARSE_FAILED: {err}"))
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(HashMap::new()),
            Err(err) => Err(format!("DEV_FILE_READ_FAILED: {err}")),
        }
    }

    /// Write via temp file + rename so a crash mid-write cannot leave a
    /// half-written file that reads as "no credentials" and forces a re-pair.
    fn write_all(&self, entries: &HashMap<String, String>) -> Result<(), String> {
        use std::io::Write;

        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|err| format!("DEV_FILE_MKDIR_FAILED: {err}"))?;
        }

        let body = serde_json::to_string_pretty(entries)
            .map_err(|err| format!("DEV_FILE_SERIALIZE_FAILED: {err}"))?;
        let temp_path = self
            .path
            .with_extension(format!("{}.tmp", std::process::id()));

        let write = (|| -> std::io::Result<()> {
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create(true).truncate(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options.open(&temp_path)?;
            file.write_all(body.as_bytes())?;
            file.sync_all()
        })();
        if let Err(err) = write {
            let _ = std::fs::remove_file(&temp_path);
            return Err(format!("DEV_FILE_WRITE_FAILED: {err}"));
        }

        if let Err(err) = std::fs::rename(&temp_path, &self.path) {
            let _ = std::fs::remove_file(&temp_path);
            return Err(format!("DEV_FILE_RENAME_FAILED: {err}"));
        }

        // `OpenOptions::mode` only applies when it creates the file, so a
        // reused temp path could carry the wrong mode into the rename.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&self.path, std::fs::Permissions::from_mode(0o600))
                .map_err(|err| format!("DEV_FILE_CHMOD_FAILED: {err}"))?;
        }

        Ok(())
    }

    fn lock(&self) -> MutexGuard<'_, ()> {
        self.write_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[cfg(any(debug_assertions, test))]
impl SecretStore for DevFileStore {
    fn set(&self, slot: &str, value: &str) -> Result<(), String> {
        let _guard = self.lock();
        let mut entries = self.read_all()?;
        entries.insert(slot.to_string(), value.to_string());
        self.write_all(&entries)?;
        debug!("[hue-cred] dev-file SET ok ({slot})");
        Ok(())
    }

    fn get(&self, slot: &str) -> Result<Option<String>, String> {
        let entries = self.read_all()?;
        Ok(entries.get(slot).cloned())
    }

    fn delete(&self, slot: &str) -> Result<(), String> {
        let _guard = self.lock();
        let mut entries = self.read_all()?;
        if entries.remove(slot).is_none() {
            return Ok(());
        }
        self.write_all(&entries)?;
        debug!("[hue-cred] dev-file DELETE ok ({slot})");
        Ok(())
    }

    fn backend(&self) -> CredentialBackend {
        CredentialBackend::DevFile
    }
}

// ---------------------------------------------------------------------------
// CachedStore — process-lifetime read cache in front of a backing store
// ---------------------------------------------------------------------------

/// Read-through cache over another `SecretStore`.
///
/// The resolvers below sit on every CLIP v2 command and on stream start, so
/// the same two accounts were being fetched dozens of times per session. On
/// macOS each of those reads is a fresh opportunity for the Keychain ACL
/// prompt; on every platform it is pointless work. A successful read is held
/// for the lifetime of the process.
///
/// Three rules make the cache safe to hold that long:
///
/// - **Writes evict, they never populate.** `migrate_hue_credentials_to_keychain`
///   proves its own write by reading back, and a cache primed from the value
///   we just wrote would make that verification vacuous.
/// - **Errors are never cached**, so one flaky D-Bus call cannot pin the rest
///   of the session to the plaintext fallback.
/// - **A read that races a write is discarded** rather than cached — see
///   `generation`. A stale key surviving a re-pair is worse than the reads
///   this cache removes.
///
/// The cost is that a credential edited outside the app (Keychain Access,
/// `secret-tool`) is not observed until restart. Nothing in LumaSync writes
/// these entries except the migration path, which goes through this store.
pub struct CachedStore {
    inner: Box<dyn SecretStore>,
    cache: Mutex<CacheState>,
}

#[derive(Default)]
struct CacheState {
    /// Bumped by every write. A read that began before the write landed sees
    /// the mismatch and drops its result instead of caching it.
    generation: u64,
    entries: HashMap<String, Option<String>>,
}

impl CachedStore {
    /// Wrap `inner` in a process-lifetime read cache.
    pub fn new(inner: Box<dyn SecretStore>) -> Self {
        Self {
            inner,
            cache: Mutex::new(CacheState::default()),
        }
    }

    /// The guarded value is a plain map with no invariant a panic could leave
    /// broken, so recovering from poisoning beats propagating it into a path
    /// that must never throw.
    fn lock(&self) -> MutexGuard<'_, CacheState> {
        self.cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn invalidate(&self) {
        let mut state = self.lock();
        state.generation = state.generation.wrapping_add(1);
        state.entries.clear();
    }
}

impl SecretStore for CachedStore {
    fn set(&self, slot: &str, value: &str) -> Result<(), String> {
        // Evict on failure too: a rejected write may still have landed.
        let result = self.inner.set(slot, value);
        self.invalidate();
        result
    }

    fn get(&self, slot: &str) -> Result<Option<String>, String> {
        let generation = {
            let state = self.lock();
            if let Some(cached) = state.entries.get(slot) {
                return Ok(cached.clone());
            }
            state.generation
        };

        let value = self.inner.get(slot)?;

        let mut state = self.lock();
        if state.generation == generation {
            state.entries.insert(slot.to_string(), value.clone());
        }
        Ok(value)
    }

    fn delete(&self, slot: &str) -> Result<(), String> {
        let result = self.inner.delete(slot);
        self.invalidate();
        result
    }

    fn backend(&self) -> CredentialBackend {
        self.inner.backend()
    }
}

// ---------------------------------------------------------------------------
// Default factory — tries Keychain, falls back to Noop on platform error
// ---------------------------------------------------------------------------

/// The one store handle for the process. Built once because the probe in
/// `platform_store` allocates a keychain entry every time it runs, and
/// because a per-call cache would cache nothing.
static SHARED_STORE: OnceLock<Arc<CachedStore>> = OnceLock::new();

/// The process-wide `SecretStore`: the platform backend behind a read cache.
///
/// Every production credential read and write goes through this handle, which
/// is what lets the cache invalidate itself on a re-pair.
pub fn default_store() -> Arc<CachedStore> {
    Arc::clone(SHARED_STORE.get_or_init(|| Arc::new(CachedStore::new(platform_store()))))
}

/// Seed the process-wide store with a `DevFileStore` so a debug build never
/// touches the OS keychain. Called from `lib.rs` `setup`, before any Hue
/// command can run.
///
/// `LUMASYNC_DEV_USE_KEYCHAIN=1` skips the seeding, so a debug build can still
/// exercise the real keychain path when that is what is being tested. Once the
/// shared store exists it is never replaced — swapping the backend under a
/// live cache is how a stale credential outlives a re-pair.
#[cfg(debug_assertions)]
pub fn init_store_for_debug(app_data_dir: PathBuf) {
    if std::env::var_os("LUMASYNC_DEV_USE_KEYCHAIN").is_some() {
        info!("[hue-cred] LUMASYNC_DEV_USE_KEYCHAIN set — debug build keeps the OS keychain");
        return;
    }

    let path = app_data_dir.join(DEV_CREDENTIAL_FILE);
    let store = Arc::new(CachedStore::new(Box::new(DevFileStore::new(path.clone()))));
    if SHARED_STORE.set(store).is_err() {
        warn!("[hue-cred] shared store already built — keeping it, dev file store not installed");
        return;
    }

    info!(
        "[hue-cred] debug build: Hue credentials live in {} — not the OS keychain",
        path.display()
    );
}

/// Construct the platform-appropriate backing `SecretStore`.
///
/// Probes `KeychainStore` by attempting to allocate a throwaway entry. If
/// the backend itself is missing (no D-Bus on Linux, sandbox-blocked
/// Keychain on macOS) we degrade to `NoopStore` so the app keeps running
/// on the legacy plaintext fallback.
#[cfg(not(test))]
fn platform_store() -> Box<dyn SecretStore> {
    let probe = keyring::Entry::new(keychain_service(), "__lumasync_probe__");
    match probe {
        Ok(_) => Box::new(KeychainStore::new()),
        Err(err) => {
            warn!("[hue-cred] keychain unavailable on this platform — falling back to noop: {err}");
            Box::new(NoopStore::new())
        }
    }
}

/// Tests drive the real transport against local bridges, and its certificate
/// pins are written through the shared store: that must never be the
/// developer's keychain.
#[cfg(test)]
fn platform_store() -> Box<dyn SecretStore> {
    Box::new(tests::InMemoryStore::default())
}

// ---------------------------------------------------------------------------
// Migration + credential resolver
// ---------------------------------------------------------------------------

/// Outcome of a one-shot migration write into the keychain.
///
/// Frontend uses this to decide whether to clear the legacy plaintext
/// fields (`hueAppKey` / `hueClientKey`) on `shellStore`. The migration is
/// silent (logged but not surfaced as an error toast) so legacy v1.4 users
/// upgrading to v1.5 do not see a pop-up on first launch — the secret
/// just moves under the hood.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MigrationOutcome {
    /// Both keys were written to the keychain. Caller may clear plaintext fields.
    Migrated,
    /// Keychain already held the same values. No write needed; safe to clear plaintext.
    Skipped,
    /// Keychain write failed (or backend unavailable). Caller MUST keep plaintext.
    Failed,
}

impl MigrationOutcome {
    /// Coded status string for this migration outcome, mirrored in the
    /// `hue.ts` status contract.
    pub fn status_code(&self) -> &'static str {
        match self {
            MigrationOutcome::Migrated => status::MIGRATION_OK,
            MigrationOutcome::Skipped => status::MIGRATION_SKIPPED,
            MigrationOutcome::Failed => status::MIGRATION_FAILED,
        }
    }

    /// Which backend now holds the credentials after this outcome — informs
    /// whether the caller may clear its plaintext copy.
    ///
    /// The label is the store's own, not a constant: a debug build writes to
    /// `DevFileStore`, and reporting that as `keychain` would license the
    /// frontend to delete a plaintext copy that only a dev-only file replaces.
    /// `NoopStore` cannot reach the success arms: its `set` always fails and
    /// its `get` never holds a pair to skip on. Were one to, "keep the
    /// plaintext copy" is the only safe thing to report.
    pub fn backend(&self, store: &dyn SecretStore) -> HueCredentialBackend {
        match self {
            MigrationOutcome::Migrated | MigrationOutcome::Skipped => match store.backend() {
                CredentialBackend::Keychain => HueCredentialBackend::Keychain,
                CredentialBackend::DevFile => HueCredentialBackend::DevFile,
                CredentialBackend::PlaintextLegacy | CredentialBackend::Noop => {
                    HueCredentialBackend::PlaintextLegacy
                }
            },
            MigrationOutcome::Failed => HueCredentialBackend::PlaintextLegacy,
        }
    }
}

/// Delete both keys and their owner, naming each slot the store refused.
fn delete_pair(store: &dyn SecretStore) -> Vec<String> {
    [KEY_HUE_APP_KEY, KEY_HUE_CLIENT_KEY, KEY_HUE_BRIDGE_ID]
        .into_iter()
        .filter_map(|slot| store.delete(slot).err().map(|err| format!("{slot}: {err}")))
        .collect()
}

/// A pair left behind would win over the plaintext one the caller now keeps:
/// docs/architecture/hue.md (keychain rollback).
fn roll_back_migration(store: &dyn SecretStore) -> MigrationOutcome {
    let failures = delete_pair(store);
    if !failures.is_empty() {
        warn!(
            "[hue-cred] migration rollback left a pair behind ({})",
            failures.join("; ")
        );
    }
    MigrationOutcome::Failed
}

/// Migrate a `(username, client_key)` pair into the keychain.
///
/// Idempotent + downgrade-safe:
/// - If the same value is already there → `Skipped` (no write).
/// - If a different value is there → overwritten (Hue treats every pairing
///   as a fresh credential pair, so overwriting with the latest pair is the
///   correct behaviour for re-pair flows).
/// - If the write fails → `Failed`, with any older pair deleted; caller keeps
///   plaintext fallback.
pub fn migrate_hue_credentials_to_keychain(
    store: &dyn SecretStore,
    bridge_id: &str,
    username: &str,
    client_key: &str,
) -> MigrationOutcome {
    if username.is_empty() || client_key.is_empty() {
        warn!("[hue-cred] migration aborted — empty credential value");
        return MigrationOutcome::Failed;
    }

    // Read existing values; only "true unavailable" backend errors degrade
    // to Failed. `Ok(None)` is the "first migration" happy path.
    let existing_username = store.get(KEY_HUE_APP_KEY).unwrap_or_else(|err| {
        warn!("[hue-cred] migration GET app-key failed ({err})");
        None
    });
    let existing_client_key = store.get(KEY_HUE_CLIENT_KEY).unwrap_or_else(|err| {
        warn!("[hue-cred] migration GET client-key failed ({err})");
        None
    });

    if existing_username.as_deref() == Some(username)
        && existing_client_key.as_deref() == Some(client_key)
    {
        info!("[hue-cred] migration skipped — keychain already holds matching credentials");
        return MigrationOutcome::Skipped;
    }

    if let Err(err) = store.set(KEY_HUE_APP_KEY, username) {
        warn!("[hue-cred] migration SET app-key failed ({err}) — keeping plaintext");
        return roll_back_migration(store);
    }
    if let Err(err) = store.set(KEY_HUE_CLIENT_KEY, client_key) {
        warn!("[hue-cred] migration SET client-key failed ({err}) — keeping plaintext");
        return roll_back_migration(store);
    }

    // Record whose pair this is. Best-effort: a store that refuses this but
    // accepted both halves leaves the pair anonymous, which is the pre-fix
    // behaviour rather than a new failure. With no bridge id in hand the
    // previous pair's owner is cleared, never inherited by the new pair.
    let recorded = super::bridge_identity::normalize_bridge_id(bridge_id)
        .map(|owner| store.set(KEY_HUE_BRIDGE_ID, &owner));
    if !matches!(recorded, Some(Ok(()))) {
        if let Some(Err(err)) = recorded {
            warn!("[hue-cred] could not record the owning bridge ({err}) — pair stays unscoped");
        }
        let _ = store.delete(KEY_HUE_BRIDGE_ID);
    }

    // The read-back is not optional — see docs/architecture/hue.md (keychain
    // rollback).
    match resolve_hue_credentials(store, bridge_id, "", "") {
        Some(resolved)
            if resolved.username == username
                && resolved.client_key == client_key
                && resolved.backend == CredentialBackend::Keychain =>
        {
            info!("[hue-cred] credentials migrated to keychain");
            MigrationOutcome::Migrated
        }
        _ => {
            warn!("[hue-cred] migration read-back mismatch — rolling back, keeping plaintext");
            roll_back_migration(store)
        }
    }
}

/// Resolved Hue credentials returned by `resolve_hue_credentials`.
///
/// `backend` mirrors the source of the values:
/// - `Keychain` — keychain held both keys; the request fallback was unused.
/// - `PlaintextLegacy` — keychain miss / unavailable; using request values.
/// - `Noop` — no backend AND no fallback values; caller must surface
///   `AUTH_INVALID_RE_PAIR_REQUIRED`.
#[derive(Clone, PartialEq, Eq)]
pub struct ResolvedHueCredentials {
    pub username: String,
    pub client_key: String,
    pub backend: CredentialBackend,
}

impl std::fmt::Debug for ResolvedHueCredentials {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ResolvedHueCredentials")
            .field("username", &REDACTED)
            .field("client_key", &REDACTED)
            .field("backend", &self.backend)
            .finish()
    }
}

/// What a `Debug` of a key-carrying struct prints in place of the key.
pub(crate) const REDACTED: &str = "<redacted>";

/// Whose the stored pair is, as read from [`KEY_HUE_BRIDGE_ID`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum PairOwner {
    /// Nothing recorded — paired before owners existed, or moved in by the
    /// boot migration, which has no bridge in hand.
    Unscoped,
    /// A bridge id, lower-case.
    Bridge(String),
    /// An IP address, as releases up to 1.5.5 recorded it.
    LegacyAddress(String),
}

pub(crate) fn pair_owner(store: &dyn SecretStore) -> PairOwner {
    let Some(value) = store.get(KEY_HUE_BRIDGE_ID).ok().flatten() else {
        return PairOwner::Unscoped;
    };
    if let Some(bridge_id) = super::bridge_identity::normalize_bridge_id(&value) {
        PairOwner::Bridge(bridge_id)
    } else if value.parse::<std::net::Ipv4Addr>().is_ok() {
        PairOwner::LegacyAddress(value)
    } else {
        PairOwner::Unscoped
    }
}

/// Record `bridge_id` as the owner of the stored pair once that bridge has
/// accepted `app_key`: a 2xx to a request carrying the key proves the bridge
/// that answered issued it. Only an owner that is not yet a bridge id is
/// replaced, and only when `app_key` is the keychain's own key.
pub(crate) fn adopt_bridge_owner(store: &dyn SecretStore, app_key: &str, bridge_id: &str) {
    let Some(bridge_id) = super::bridge_identity::normalize_bridge_id(bridge_id) else {
        return;
    };
    if app_key.is_empty() || store.get(KEY_HUE_APP_KEY).ok().flatten().as_deref() != Some(app_key) {
        return;
    }
    let previous = pair_owner(store);
    if matches!(previous, PairOwner::Bridge(_)) {
        return;
    }
    match store.set(KEY_HUE_BRIDGE_ID, &bridge_id) {
        Ok(()) => info!("[hue-cred] pair owner recorded as bridge {bridge_id} (was {previous:?})"),
        Err(err) => warn!("[hue-cred] could not record the pair owner ({err})"),
    }
}

/// What forgetting a bridge did to the stored pair.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum PairForget {
    /// Both keys and the owner record are gone.
    Deleted,
    /// The pair belongs to another bridge and was left alone.
    OtherBridge,
    /// The store refused a delete; what is left may still resolve.
    Failed(String),
}

/// Delete the stored pair when it is `bridge_id`'s. An unscoped or
/// address-owned pair is deleted too: it serves any bridge, and the app keeps
/// one pairing, so it is the one being forgotten.
pub(crate) fn forget_pair_for_bridge(store: &dyn SecretStore, bridge_id: &str) -> PairForget {
    if let PairOwner::Bridge(owner) = pair_owner(store) {
        let asked = super::bridge_identity::normalize_bridge_id(bridge_id);
        if asked.as_deref() != Some(owner.as_str()) {
            info!("[hue-cred] forget: the stored pair belongs to another bridge; kept");
            return PairForget::OtherBridge;
        }
    }
    let failures = delete_pair(store);
    if failures.is_empty() {
        info!("[hue-cred] forget: pair deleted");
        PairForget::Deleted
    } else {
        warn!(
            "[hue-cred] forget: pair not fully deleted ({})",
            failures.join("; ")
        );
        PairForget::Failed(failures.join("; "))
    }
}

/// Resolve Hue credentials with keychain-first preference, falling back to
/// the request-supplied values for legacy v1.4 users.
///
/// This is the only credential lookup path that the DTLS connect should
/// use. Returns:
/// - `Some(creds)` from keychain if both keys are present there.
/// - `Some(creds)` from `(fallback_username, fallback_client_key)` when
///   keychain miss but the request carries non-empty values.
/// - `None` only when both sources are empty (re-pair required).
///
/// `peer_bridge_id` is the bridge the caller knows it is talking to, or empty.
/// A pair owned by an address (a legacy record) serves any caller: comparing
/// addresses is what stranded the pair after a DHCP renewal.
pub fn resolve_hue_credentials(
    store: &dyn SecretStore,
    peer_bridge_id: &str,
    fallback_username: &str,
    fallback_client_key: &str,
) -> Option<ResolvedHueCredentials> {
    let kc_username = store.get(KEY_HUE_APP_KEY).ok().flatten();
    let kc_client_key = store.get(KEY_HUE_CLIENT_KEY).ok().flatten();
    let peer = super::bridge_identity::normalize_bridge_id(peer_bridge_id);

    if let (Some(u), Some(k)) = (kc_username.as_ref(), kc_client_key.as_ref()) {
        if !u.is_empty() && !k.is_empty() {
            // A recorded owner that disagrees with the caller means these
            // credentials belong to a different bridge. Using them anyway is
            // what produced the spurious re-pair prompt, so fall through to
            // the request's own values instead.
            match (pair_owner(store), peer) {
                (PairOwner::Bridge(owner), Some(peer)) if owner != peer => {
                    debug!("[hue-cred] keychain pair belongs to another bridge — not using it");
                }
                _ => {
                    debug!(
                        "[hue-cred] resolved from {}",
                        store.backend().source_label()
                    );
                    return Some(ResolvedHueCredentials {
                        username: u.clone(),
                        client_key: k.clone(),
                        backend: CredentialBackend::Keychain,
                    });
                }
            }
        }
    }

    if !fallback_username.is_empty() && !fallback_client_key.is_empty() {
        debug!("[hue-cred] resolved from plaintext fallback (legacy v1.4 user)");
        return Some(ResolvedHueCredentials {
            username: fallback_username.to_string(),
            client_key: fallback_client_key.to_string(),
            backend: CredentialBackend::PlaintextLegacy,
        });
    }

    debug!("[hue-cred] no credentials available — re-pair required");
    None
}

/// Resolved application key returned by `resolve_hue_app_key`.
#[derive(Clone, PartialEq, Eq)]
pub struct ResolvedHueAppKey {
    pub username: String,
    pub backend: CredentialBackend,
}

impl std::fmt::Debug for ResolvedHueAppKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ResolvedHueAppKey")
            .field("username", &REDACTED)
            .field("backend", &self.backend)
            .finish()
    }
}

/// Resolve the Hue application key alone, keychain-first.
///
/// The CLIP v2 HTTP surface never touches the DTLS pre-shared key, so it must
/// not be gated on the client key being present — that is what
/// `resolve_hue_credentials` requires, and why it cannot serve this path.
/// Relaxing that both-keys rule instead of adding this sibling would let a
/// half-populated keychain drive the DTLS handshake into a PSK negotiation
/// with no key; `resolver_falls_through_when_keychain_holds_only_one_half`
/// pins that behaviour.
///
/// `fallback_username` is the request-supplied value, kept for legacy installs
/// and for platforms where `default_store()` degraded to `NoopStore`.
///
/// The owner check for this key is made where it is sent, not here: callers
/// hold an address, and only the TLS handshake learns which bridge is there.
/// `transport::*_for_key` binds the connection to the pair's owner.
///
/// `#[track_caller]` so the "no key" line below names the command that asked.
/// Seven call sites reach this through `effective_hue_app_key`, and an unpaired
/// launch runs several of them within a second — four identical lines with no
/// referent read as a loop rather than as four commands each doing their job.
#[track_caller]
pub fn resolve_hue_app_key(
    store: &dyn SecretStore,
    fallback_username: &str,
) -> Option<ResolvedHueAppKey> {
    if let Some(username) = store.get(KEY_HUE_APP_KEY).ok().flatten() {
        if !username.is_empty() {
            debug!(
                "[hue-cred] app key resolved from {}",
                store.backend().source_label()
            );
            return Some(ResolvedHueAppKey {
                username,
                backend: CredentialBackend::Keychain,
            });
        }
    }

    if !fallback_username.is_empty() {
        debug!("[hue-cred] app key resolved from plaintext fallback (legacy user)");
        return Some(ResolvedHueAppKey {
            username: fallback_username.to_string(),
            backend: CredentialBackend::PlaintextLegacy,
        });
    }

    debug!(
        "[hue-cred] no application key available — re-pair required (asked by {})",
        std::panic::Location::caller()
    );
    None
}

/// Keychain-first application key for the CLIP v2 command surface, or `""`
/// when neither the keychain nor the request carries one.
///
/// Returning a bare `String` keeps the call sites flat — each of them already
/// has an "empty username" arm to surface `AUTH_INVALID_RE_PAIR_REQUIRED`.
#[track_caller]
pub fn effective_hue_app_key(fallback_username: &str) -> String {
    resolve_hue_app_key(default_store().as_ref(), fallback_username)
        .map(|resolved| resolved.username)
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn a_test_binary_cannot_reach_the_os_keychain() {
        let store = KeychainStore::new();
        assert!(store.get(KEY_HUE_APP_KEY).is_err());
        assert!(store.set(KEY_HUE_APP_KEY, "never-written").is_err());
        assert!(store.delete(KEY_HUE_APP_KEY).is_err());
    }

    /// In-memory `SecretStore` used by the migration scenarios. Mirrors
    /// the trait surface so we can deterministically test both happy-path
    /// and "set failed" branches without touching the real keychain.
    #[derive(Default)]
    pub struct InMemoryStore {
        inner: std::sync::Mutex<std::collections::HashMap<String, String>>,
        force_set_failure: std::sync::atomic::AtomicBool,
        force_get_failure: std::sync::atomic::AtomicBool,
        get_calls: std::sync::atomic::AtomicUsize,
    }

    impl InMemoryStore {
        pub fn fail_next_set(&self) {
            self.force_set_failure
                .store(true, std::sync::atomic::Ordering::SeqCst);
        }
        pub fn fail_next_get(&self) {
            self.force_get_failure
                .store(true, std::sync::atomic::Ordering::SeqCst);
        }
        /// How many times the backend was actually asked for a value —
        /// the number `CachedStore` exists to hold down.
        pub fn get_calls(&self) -> usize {
            self.get_calls.load(std::sync::atomic::Ordering::SeqCst)
        }
    }

    impl SecretStore for InMemoryStore {
        fn set(&self, slot: &str, value: &str) -> Result<(), String> {
            if self
                .force_set_failure
                .swap(false, std::sync::atomic::Ordering::SeqCst)
            {
                return Err("forced failure for test".into());
            }
            self.inner
                .lock()
                .map_err(|_| "poisoned".to_string())?
                .insert(slot.to_string(), value.to_string());
            Ok(())
        }
        fn get(&self, slot: &str) -> Result<Option<String>, String> {
            self.get_calls
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if self
                .force_get_failure
                .swap(false, std::sync::atomic::Ordering::SeqCst)
            {
                return Err("forced GET failure for test".into());
            }
            Ok(self
                .inner
                .lock()
                .map_err(|_| "poisoned".to_string())?
                .get(slot)
                .cloned())
        }
        fn delete(&self, slot: &str) -> Result<(), String> {
            self.inner
                .lock()
                .map_err(|_| "poisoned".to_string())?
                .remove(slot);
            Ok(())
        }
        fn backend(&self) -> CredentialBackend {
            CredentialBackend::Keychain
        }
    }

    #[test]
    fn key_constants_use_lumasync_namespace() {
        assert_eq!(KEYCHAIN_SERVICE, "com.lumasync.app");
        assert_eq!(KEY_HUE_APP_KEY, "hue-app-key");
        assert_eq!(KEY_HUE_CLIENT_KEY, "hue-client-key");
    }

    #[test]
    fn backend_str_labels_are_stable() {
        assert_eq!(CredentialBackend::Keychain.as_str(), "keychain");
        assert_eq!(
            CredentialBackend::PlaintextLegacy.as_str(),
            "plaintext-legacy"
        );
        assert_eq!(CredentialBackend::Noop.as_str(), "noop");
        assert_eq!(CredentialBackend::DevFile.as_str(), "dev-file");
    }

    #[test]
    fn status_codes_are_stable() {
        assert_eq!(
            status::STORE_UNAVAILABLE,
            "HUE_CREDENTIAL_STORE_UNAVAILABLE"
        );
        assert_eq!(status::MIGRATION_OK, "HUE_CREDENTIAL_MIGRATION_OK");
        assert_eq!(
            status::MIGRATION_SKIPPED,
            "HUE_CREDENTIAL_MIGRATION_SKIPPED"
        );
        assert_eq!(status::MIGRATION_FAILED, "HUE_CREDENTIAL_MIGRATION_FAILED");
    }

    #[test]
    fn noop_store_get_returns_none_set_returns_unavailable() {
        let store = NoopStore::new();
        assert_eq!(store.get(KEY_HUE_APP_KEY).unwrap(), None);
        let err = store.set(KEY_HUE_APP_KEY, "abc").unwrap_err();
        assert!(err.contains("HUE_CREDENTIAL_STORE_UNAVAILABLE"));
        // Delete is a soft no-op so callers can run a unified cleanup.
        assert!(store.delete(KEY_HUE_APP_KEY).is_ok());
        assert_eq!(store.backend(), CredentialBackend::Noop);
    }

    #[test]
    fn a_noop_store_never_reports_a_persisted_pair() {
        let store = NoopStore::new();
        let outcome =
            migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "user-123", "deadbeef");
        assert_eq!(outcome, MigrationOutcome::Failed);
        assert_eq!(
            outcome.backend(&store),
            HueCredentialBackend::PlaintextLegacy
        );
        // Not even a success arm can put `noop` on the wire.
        for outcome in [MigrationOutcome::Migrated, MigrationOutcome::Skipped] {
            assert_eq!(
                outcome.backend(&store),
                HueCredentialBackend::PlaintextLegacy
            );
        }
    }

    #[test]
    fn the_wire_backend_serializes_to_the_contract_literals() {
        for (backend, literal) in [
            (HueCredentialBackend::Keychain, "keychain"),
            (HueCredentialBackend::PlaintextLegacy, "plaintext-legacy"),
            (HueCredentialBackend::DevFile, "dev-file"),
        ] {
            assert_eq!(
                serde_json::to_value(backend).unwrap(),
                serde_json::json!(literal)
            );
            assert_eq!(backend.as_str(), literal);
        }
    }

    #[test]
    fn in_memory_store_round_trips_and_overwrites() {
        let store = InMemoryStore::default();
        assert_eq!(store.get(KEY_HUE_APP_KEY).unwrap(), None);

        store.set(KEY_HUE_APP_KEY, "abc").unwrap();
        assert_eq!(store.get(KEY_HUE_APP_KEY).unwrap().as_deref(), Some("abc"));

        // Idempotent overwrite — same key, new value.
        store.set(KEY_HUE_APP_KEY, "xyz").unwrap();
        assert_eq!(store.get(KEY_HUE_APP_KEY).unwrap().as_deref(), Some("xyz"));

        store.delete(KEY_HUE_APP_KEY).unwrap();
        assert_eq!(store.get(KEY_HUE_APP_KEY).unwrap(), None);

        // Deleting a missing key is idempotent.
        store.delete(KEY_HUE_APP_KEY).unwrap();
    }

    #[test]
    fn in_memory_store_set_failure_propagates() {
        let store = InMemoryStore::default();
        store.fail_next_set();
        assert!(store.set(KEY_HUE_APP_KEY, "abc").is_err());
        // After consuming the forced-failure flag, the next set succeeds.
        store.set(KEY_HUE_APP_KEY, "abc").unwrap();
        assert_eq!(store.get(KEY_HUE_APP_KEY).unwrap().as_deref(), Some("abc"));
    }

    #[test]
    fn default_store_constructs_some_backend() {
        // We don't assert which backend, only that the factory returns
        // a usable handle (KeychainStore on macOS dev, Noop on bare CI).
        let store = default_store();
        let backend = store.backend();
        assert!(matches!(
            backend,
            CredentialBackend::Keychain | CredentialBackend::Noop
        ));
    }

    // ---------------------- DevFileStore (debug-only backend) ----------------------

    /// Unique directory under the system temp dir, removed on drop. The crate
    /// carries no `tempfile` dev-dependency and this is the only test that
    /// needs one.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "lumasync-cred-{}-{}",
                std::process::id(),
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn store(&self) -> DevFileStore {
            DevFileStore::new(self.0.join(DEV_CREDENTIAL_FILE))
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// The `[hue-cred] … resolved from …` line reads the store's own label, so
    /// a debug build seeded with the dev file must not claim the keychain —
    /// including through the process-wide `CachedStore` wrapper.
    #[test]
    fn a_dev_file_credential_is_not_logged_as_from_the_keychain() {
        let dir = TempDir::new();
        let cached = CachedStore::new(Box::new(dir.store()));

        let label = cached.backend().source_label();
        assert!(label.contains("dev-credentials.json"), "{label}");
        assert!(!label.contains("keychain"), "{label}");
        assert_eq!(
            CredentialBackend::Keychain.source_label(),
            "the OS keychain"
        );
    }

    #[test]
    fn dev_file_store_round_trips_and_labels_itself() {
        let dir = TempDir::new();
        let store = dir.store();

        assert_eq!(store.backend(), CredentialBackend::DevFile);
        assert_eq!(store.backend().as_str(), "dev-file");
        // A missing file is an empty store, not an error.
        assert_eq!(store.get(KEY_HUE_APP_KEY).unwrap(), None);

        store.set(KEY_HUE_APP_KEY, "user-123").unwrap();
        store.set(KEY_HUE_CLIENT_KEY, "deadbeef").unwrap();
        assert_eq!(
            store.get(KEY_HUE_APP_KEY).unwrap().as_deref(),
            Some("user-123")
        );
        assert_eq!(
            store.get(KEY_HUE_CLIENT_KEY).unwrap().as_deref(),
            Some("deadbeef")
        );

        store.set(KEY_HUE_APP_KEY, "user-456").unwrap();
        assert_eq!(
            store.get(KEY_HUE_APP_KEY).unwrap().as_deref(),
            Some("user-456")
        );
        // The second account survives the first being rewritten.
        assert_eq!(
            store.get(KEY_HUE_CLIENT_KEY).unwrap().as_deref(),
            Some("deadbeef")
        );

        store.delete(KEY_HUE_APP_KEY).unwrap();
        assert_eq!(store.get(KEY_HUE_APP_KEY).unwrap(), None);
        assert_eq!(
            store.get(KEY_HUE_CLIENT_KEY).unwrap().as_deref(),
            Some("deadbeef")
        );
    }

    #[test]
    fn dev_file_store_delete_of_a_missing_account_is_ok() {
        let dir = TempDir::new();
        let store = dir.store();
        // Missing file, then missing key inside an existing file.
        store.delete(KEY_HUE_APP_KEY).unwrap();
        store.set(KEY_HUE_CLIENT_KEY, "deadbeef").unwrap();
        store.delete(KEY_HUE_APP_KEY).unwrap();
        store.delete(KEY_HUE_APP_KEY).unwrap();
        assert_eq!(
            store.get(KEY_HUE_CLIENT_KEY).unwrap().as_deref(),
            Some("deadbeef")
        );
    }

    #[cfg(unix)]
    #[test]
    fn dev_file_store_writes_owner_only_permissions() {
        use std::os::unix::fs::PermissionsExt;

        let dir = TempDir::new();
        let store = dir.store();
        store.set(KEY_HUE_APP_KEY, "user-123").unwrap();

        let path = dir.0.join(DEV_CREDENTIAL_FILE);
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600, "dev credential file must be 0600");

        // A rewrite must not widen it either.
        store.set(KEY_HUE_APP_KEY, "user-456").unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn dev_file_store_leaves_no_temp_file_behind() {
        let dir = TempDir::new();
        let store = dir.store();
        store.set(KEY_HUE_APP_KEY, "user-123").unwrap();
        store.set(KEY_HUE_CLIENT_KEY, "deadbeef").unwrap();
        store.delete(KEY_HUE_APP_KEY).unwrap();

        let names: Vec<String> = std::fs::read_dir(&dir.0)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec![DEV_CREDENTIAL_FILE.to_string()], "{names:?}");
    }

    #[test]
    fn dev_file_store_serves_the_migration_and_resolver_path() {
        let dir = TempDir::new();
        let store = dir.store();

        let outcome =
            migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "user-123", "deadbeef");
        assert_eq!(outcome, MigrationOutcome::Migrated);
        // Never `keychain`: the frontend clears its plaintext copy on that
        // literal alone, and a release build cannot read this file.
        assert_eq!(outcome.backend(&store), HueCredentialBackend::DevFile);

        let resolved = resolve_hue_credentials(&store, "", "", "").unwrap();
        assert_eq!(resolved.username, "user-123");
        assert_eq!(resolved.client_key, "deadbeef");

        // Re-running the same pair is a no-op write.
        assert_eq!(
            migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "user-123", "deadbeef"),
            MigrationOutcome::Skipped
        );
    }

    #[test]
    fn dev_file_store_reports_a_corrupt_file_rather_than_reading_it_empty() {
        let dir = TempDir::new();
        let store = dir.store();
        std::fs::write(dir.0.join(DEV_CREDENTIAL_FILE), "{ not json").unwrap();

        // An unreadable file must not look like "no credentials stored" —
        // the resolver degrades to the plaintext fallback on an `Err`, but
        // would treat `Ok(None)` as proof the keychain is empty.
        assert!(store.get(KEY_HUE_APP_KEY).is_err());
    }

    // -------------------------- migration scenarios -------------------------

    #[test]
    fn migration_writes_both_keys_to_empty_store() {
        let store = InMemoryStore::default();
        let outcome =
            migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "user-123", "deadbeef");
        assert_eq!(outcome, MigrationOutcome::Migrated);
        assert_eq!(outcome.status_code(), "HUE_CREDENTIAL_MIGRATION_OK");
        assert_eq!(outcome.backend(&store), HueCredentialBackend::Keychain);
        assert_eq!(
            store.get(KEY_HUE_APP_KEY).unwrap().as_deref(),
            Some("user-123")
        );
        assert_eq!(
            store.get(KEY_HUE_CLIENT_KEY).unwrap().as_deref(),
            Some("deadbeef")
        );
    }

    #[test]
    fn migration_idempotent_when_values_already_match() {
        let store = InMemoryStore::default();
        let _ =
            migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "user-123", "deadbeef");
        let outcome =
            migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "user-123", "deadbeef");
        assert_eq!(outcome, MigrationOutcome::Skipped);
        assert_eq!(outcome.status_code(), "HUE_CREDENTIAL_MIGRATION_SKIPPED");
        assert_eq!(outcome.backend(&store), HueCredentialBackend::Keychain);
    }

    #[test]
    fn migration_overwrites_when_values_differ() {
        let store = InMemoryStore::default();
        let _ = migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "old-user", "0011");
        let outcome =
            migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "new-user", "ffee");
        assert_eq!(outcome, MigrationOutcome::Migrated);
        assert_eq!(
            store.get(KEY_HUE_APP_KEY).unwrap().as_deref(),
            Some("new-user")
        );
        assert_eq!(
            store.get(KEY_HUE_CLIENT_KEY).unwrap().as_deref(),
            Some("ffee")
        );
    }

    #[test]
    fn migration_rejects_empty_values() {
        let store = InMemoryStore::default();
        assert_eq!(
            migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "", "deadbeef"),
            MigrationOutcome::Failed
        );
        assert_eq!(
            migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "user-123", ""),
            MigrationOutcome::Failed
        );
        assert_eq!(store.get(KEY_HUE_APP_KEY).unwrap(), None);
        assert_eq!(store.get(KEY_HUE_CLIENT_KEY).unwrap(), None);
    }

    #[test]
    fn migration_failed_when_set_fails_and_reports_plaintext_backend() {
        let store = InMemoryStore::default();
        store.fail_next_set();
        let outcome =
            migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "user-123", "deadbeef");
        assert_eq!(outcome, MigrationOutcome::Failed);
        assert_eq!(outcome.status_code(), "HUE_CREDENTIAL_MIGRATION_FAILED");
        assert_eq!(
            outcome.backend(&store),
            HueCredentialBackend::PlaintextLegacy
        );
        // First set was the app-key, which failed before any write happened.
        assert_eq!(store.get(KEY_HUE_APP_KEY).unwrap(), None);
        assert_eq!(store.get(KEY_HUE_CLIENT_KEY).unwrap(), None);
    }

    /// The resolver prefers a complete keychain pair, so an older one left
    /// behind would hide the pair the caller now keeps in plaintext.
    #[test]
    fn a_refused_write_leaves_no_older_pair_to_hide_the_new_one() {
        struct RefusesSet {
            inner: InMemoryStore,
            slot: &'static str,
        }
        impl SecretStore for RefusesSet {
            fn set(&self, slot: &str, value: &str) -> Result<(), String> {
                if slot == self.slot {
                    return Err("KEYCHAIN_SET_FAILED: simulated".into());
                }
                self.inner.set(slot, value)
            }
            fn get(&self, slot: &str) -> Result<Option<String>, String> {
                self.inner.get(slot)
            }
            fn delete(&self, slot: &str) -> Result<(), String> {
                self.inner.delete(slot)
            }
            fn backend(&self) -> CredentialBackend {
                CredentialBackend::Keychain
            }
        }
        for refused in [KEY_HUE_APP_KEY, KEY_HUE_CLIENT_KEY] {
            let store = RefusesSet {
                inner: InMemoryStore::default(),
                slot: refused,
            };
            migrate_hue_credentials_to_keychain(
                &store.inner,
                "001788fffe000a01",
                "old-user",
                "0011",
            );

            let outcome =
                migrate_hue_credentials_to_keychain(&store, "001788fffe000a02", "new-user", "ffee");

            assert_eq!(outcome, MigrationOutcome::Failed);
            assert_eq!(
                resolve_hue_app_key(&store, "new-user").map(|key| key.username),
                Some("new-user".to_string()),
                "{refused} refused"
            );
            for slot in [KEY_HUE_APP_KEY, KEY_HUE_CLIENT_KEY, KEY_HUE_BRIDGE_ID] {
                assert_eq!(store.get(slot).unwrap(), None, "{slot}, {refused} refused");
            }
        }
    }

    #[test]
    fn migration_rolls_back_partial_write_when_second_set_fails() {
        // Simulate a backend that lets the first SET succeed but blows up
        // on the second one. The migration MUST clean up the orphan
        // app-key entry so we never end with mismatched halves.
        struct FailingSecond {
            inner: InMemoryStore,
            calls: std::sync::atomic::AtomicUsize,
        }
        impl SecretStore for FailingSecond {
            fn set(&self, slot: &str, value: &str) -> Result<(), String> {
                let n = self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                if n == 1 {
                    return Err("KEYCHAIN_SET_FAILED: simulated".into());
                }
                self.inner.set(slot, value)
            }
            fn get(&self, slot: &str) -> Result<Option<String>, String> {
                self.inner.get(slot)
            }
            fn delete(&self, slot: &str) -> Result<(), String> {
                self.inner.delete(slot)
            }
            fn backend(&self) -> CredentialBackend {
                CredentialBackend::Keychain
            }
        }
        let store = FailingSecond {
            inner: InMemoryStore::default(),
            calls: std::sync::atomic::AtomicUsize::new(0),
        };
        let outcome =
            migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "user-123", "deadbeef");
        assert_eq!(outcome, MigrationOutcome::Failed);
        // Rollback: the orphan app-key entry was cleaned up.
        assert_eq!(store.inner.get(KEY_HUE_APP_KEY).unwrap(), None);
        assert_eq!(store.inner.get(KEY_HUE_CLIENT_KEY).unwrap(), None);
        // The frontend keys its delete decision on this value.
        assert_eq!(
            outcome.backend(&store),
            HueCredentialBackend::PlaintextLegacy
        );
    }

    #[test]
    fn migration_verifies_readback_before_reporting_migrated() {
        // A store that acknowledges every write but hands back something else
        // on read — the exact shape that makes a write acknowledgement an
        // unsafe basis for deleting the plaintext copy.
        struct LyingStore {
            inner: InMemoryStore,
        }
        impl SecretStore for LyingStore {
            fn set(&self, slot: &str, value: &str) -> Result<(), String> {
                self.inner.set(slot, value)
            }
            fn get(&self, slot: &str) -> Result<Option<String>, String> {
                Ok(self.inner.get(slot)?.map(|_| "tampered".to_string()))
            }
            fn delete(&self, slot: &str) -> Result<(), String> {
                self.inner.delete(slot)
            }
            fn backend(&self) -> CredentialBackend {
                CredentialBackend::Keychain
            }
        }

        let store = LyingStore {
            inner: InMemoryStore::default(),
        };
        let outcome =
            migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "user-123", "deadbeef");
        assert_eq!(outcome, MigrationOutcome::Failed);
        assert_eq!(
            outcome.backend(&store),
            HueCredentialBackend::PlaintextLegacy
        );
        // No half-written entry survives a failed verification.
        assert_eq!(store.inner.get(KEY_HUE_APP_KEY).unwrap(), None);
        assert_eq!(store.inner.get(KEY_HUE_CLIENT_KEY).unwrap(), None);
    }

    // --------------------------- resolver scenarios --------------------------

    #[test]
    fn resolver_prefers_keychain_when_both_keys_present() {
        let store = InMemoryStore::default();
        store.set(KEY_HUE_APP_KEY, "kc-user").unwrap();
        store.set(KEY_HUE_CLIENT_KEY, "kc-key").unwrap();
        let resolved = resolve_hue_credentials(&store, "", "fb-user", "fb-key").unwrap();
        assert_eq!(resolved.username, "kc-user");
        assert_eq!(resolved.client_key, "kc-key");
        assert_eq!(resolved.backend, CredentialBackend::Keychain);
    }

    #[test]
    fn resolver_uses_keychain_when_the_request_carries_no_client_key() {
        // The post-Phase-1 shape: shell-state.json no longer holds the PSK, so
        // the start-stream request arrives with an empty client key and the
        // DTLS sender must still resolve a full pair.
        let store = InMemoryStore::default();
        store.set(KEY_HUE_APP_KEY, "kc-user").unwrap();
        store.set(KEY_HUE_CLIENT_KEY, "kc-key").unwrap();

        let resolved = resolve_hue_credentials(&store, "", "kc-user", "").unwrap();
        assert_eq!(resolved.username, "kc-user");
        assert_eq!(resolved.client_key, "kc-key");
        assert_eq!(resolved.backend, CredentialBackend::Keychain);
    }

    #[test]
    fn resolver_falls_back_to_plaintext_for_legacy_v1_4_user() {
        // Legacy v1.4 user: keychain is empty (NoopStore) but plaintext
        // shellStore fields still hold the credentials.
        let store = NoopStore::new();
        let resolved = resolve_hue_credentials(&store, "", "legacy-user", "legacy-key").unwrap();
        assert_eq!(resolved.username, "legacy-user");
        assert_eq!(resolved.client_key, "legacy-key");
        assert_eq!(resolved.backend, CredentialBackend::PlaintextLegacy);
    }

    #[test]
    fn resolver_returns_none_when_both_sources_empty() {
        let store = NoopStore::new();
        assert!(resolve_hue_credentials(&store, "", "", "").is_none());
    }

    #[test]
    fn resolver_falls_through_when_keychain_holds_only_one_half() {
        // Defensive: a half-migrated keychain (only app-key, missing
        // client-key) should NOT be considered authoritative — we drop
        // through to the plaintext fallback so the bridge stays usable.
        let store = InMemoryStore::default();
        store.set(KEY_HUE_APP_KEY, "kc-user").unwrap();
        let resolved = resolve_hue_credentials(&store, "", "fb-user", "fb-key").unwrap();
        assert_eq!(resolved.username, "fb-user");
        assert_eq!(resolved.backend, CredentialBackend::PlaintextLegacy);
    }

    // -------------------- bridge scoping --------------------

    /// The bug this scoping exists for: the keychain holds one pair, nothing
    /// recorded whose it was, and the selected bridge lives in a separate
    /// store. Streaming to a bridge other than the one that issued the pair
    /// sent that bridge someone else's PSK identity.
    const OWNER: &str = "001788fffe000a01";
    const OTHER_BRIDGE: &str = "001788fffe000b02";

    fn scoped_pair(owner: &str) -> InMemoryStore {
        let store = InMemoryStore::default();
        store.set(KEY_HUE_APP_KEY, "kc-user").unwrap();
        store.set(KEY_HUE_CLIENT_KEY, "kc-key").unwrap();
        store.set(KEY_HUE_BRIDGE_ID, owner).unwrap();
        store
    }

    #[test]
    fn resolver_refuses_a_pair_that_belongs_to_a_different_bridge() {
        let store = scoped_pair(OWNER);

        let resolved = resolve_hue_credentials(&store, OTHER_BRIDGE, "fb-user", "fb-key").unwrap();

        assert_eq!(
            resolved.username, "fb-user",
            "the other bridge's key must not be used"
        );
        assert_eq!(resolved.backend, CredentialBackend::PlaintextLegacy);
    }

    /// Same mismatch with nothing to fall back to: better to report no
    /// credentials and prompt a pairing than to hand over the wrong identity
    /// and draw an auth error that reads as a dead key.
    #[test]
    fn resolver_returns_none_when_the_pair_is_another_bridges_and_there_is_no_fallback() {
        let store = scoped_pair(OWNER);

        assert!(resolve_hue_credentials(&store, OTHER_BRIDGE, "", "").is_none());
    }

    #[test]
    fn resolver_uses_the_pair_for_the_bridge_that_issued_it() {
        let store = scoped_pair(OWNER);

        let resolved =
            resolve_hue_credentials(&store, "001788FFFE000A01", "fb-user", "fb-key").unwrap();

        assert_eq!(resolved.username, "kc-user");
        assert_eq!(resolved.backend, CredentialBackend::Keychain);
    }

    /// Everyone who paired before this key existed. Their pair is anonymous
    /// and must keep working exactly as it did, or the fix breaks every
    /// upgrading install to close a bug most of them never hit.
    #[test]
    fn resolver_still_uses_an_unscoped_pair_from_before_this_change() {
        let store = InMemoryStore::default();
        store.set(KEY_HUE_APP_KEY, "kc-user").unwrap();
        store.set(KEY_HUE_CLIENT_KEY, "kc-key").unwrap();

        let resolved = resolve_hue_credentials(&store, OTHER_BRIDGE, "fb-user", "fb-key").unwrap();

        assert_eq!(resolved.username, "kc-user");
        assert_eq!(resolved.backend, CredentialBackend::Keychain);
    }

    /// A caller with no bridge in hand — the stream start — must not be
    /// locked out of a scoped pair.
    #[test]
    fn resolver_uses_a_scoped_pair_when_the_caller_names_no_bridge() {
        let store = scoped_pair(OWNER);

        let resolved = resolve_hue_credentials(&store, "", "fb-user", "fb-key").unwrap();

        assert_eq!(resolved.username, "kc-user");
        assert_eq!(resolved.backend, CredentialBackend::Keychain);
    }

    /// Releases up to 1.5.5 recorded the owner as an IP address. After a DHCP
    /// renewal the bridge answers elsewhere, and comparing addresses stranded
    /// the DTLS pair on the HTTP fallback.
    #[test]
    fn a_pair_owned_by_a_legacy_address_still_resolves_after_the_address_changed() {
        let store = scoped_pair("192.168.1.180");
        assert_eq!(
            pair_owner(&store),
            PairOwner::LegacyAddress("192.168.1.180".to_string())
        );

        let resolved = resolve_hue_credentials(&store, OTHER_BRIDGE, "", "").unwrap();

        assert_eq!(resolved.username, "kc-user");
        assert_eq!(resolved.backend, CredentialBackend::Keychain);
    }

    #[test]
    fn a_legacy_address_owner_is_rewritten_to_the_bridge_that_accepted_the_key() {
        let store = scoped_pair("192.168.1.180");

        adopt_bridge_owner(&store, "kc-user", "001788FFFE000A01");

        assert_eq!(pair_owner(&store), PairOwner::Bridge(OWNER.to_string()));
    }

    #[test]
    fn an_owner_is_adopted_only_for_the_keychain_key_and_never_replaces_a_bridge_id() {
        let store = scoped_pair("192.168.1.180");
        adopt_bridge_owner(&store, "plaintext-user", OWNER);
        assert_eq!(
            pair_owner(&store),
            PairOwner::LegacyAddress("192.168.1.180".to_string()),
            "a key the keychain does not hold proves nothing about its pair"
        );

        let store = scoped_pair(OWNER);
        adopt_bridge_owner(&store, "kc-user", OTHER_BRIDGE);
        assert_eq!(pair_owner(&store), PairOwner::Bridge(OWNER.to_string()));
    }

    #[test]
    fn migration_records_which_bridge_the_pair_belongs_to() {
        let store = InMemoryStore::default();
        let outcome =
            migrate_hue_credentials_to_keychain(&store, "001788FFFE000A01", "kc-user", "kc-key");

        assert_eq!(outcome, MigrationOutcome::Migrated);
        assert_eq!(
            store.get(KEY_HUE_BRIDGE_ID).unwrap().as_deref(),
            Some(OWNER)
        );
    }

    /// A new pair written with no bridge in hand (the boot migration) must not
    /// inherit the previous pair's owner — that would bind the new key to a
    /// bridge that never issued it.
    #[test]
    fn a_new_pair_without_a_bridge_id_drops_the_previous_owner() {
        let store = scoped_pair(OWNER);

        let outcome = migrate_hue_credentials_to_keychain(&store, "", "new-user", "new-key");

        assert_eq!(outcome, MigrationOutcome::Migrated);
        assert_eq!(pair_owner(&store), PairOwner::Unscoped);
    }

    #[test]
    fn forgetting_a_bridge_deletes_only_its_own_pair() {
        let other = scoped_pair(OTHER_BRIDGE);
        assert_eq!(
            forget_pair_for_bridge(&other, &OWNER.to_uppercase()),
            PairForget::OtherBridge
        );
        assert_eq!(
            other.get(KEY_HUE_APP_KEY).unwrap().as_deref(),
            Some("kc-user")
        );

        let own = scoped_pair(OWNER);
        assert_eq!(
            forget_pair_for_bridge(&own, &OWNER.to_uppercase()),
            PairForget::Deleted,
            "the id is compared the way the certificate spells it"
        );
        for slot in [KEY_HUE_APP_KEY, KEY_HUE_CLIENT_KEY, KEY_HUE_BRIDGE_ID] {
            assert_eq!(own.get(slot).unwrap(), None, "{slot} left behind");
        }
        assert!(resolve_hue_credentials(&own, OWNER, "", "").is_none());
    }

    #[test]
    fn forgetting_deletes_an_unscoped_or_address_owned_pair() {
        let unscoped = InMemoryStore::default();
        unscoped.set(KEY_HUE_APP_KEY, "kc-user").unwrap();
        unscoped.set(KEY_HUE_CLIENT_KEY, "kc-key").unwrap();
        assert_eq!(
            forget_pair_for_bridge(&unscoped, OWNER),
            PairForget::Deleted
        );
        assert_eq!(unscoped.get(KEY_HUE_APP_KEY).unwrap(), None);

        let legacy = scoped_pair("192.168.1.180");
        assert_eq!(forget_pair_for_bridge(&legacy, OWNER), PairForget::Deleted);
        assert_eq!(legacy.get(KEY_HUE_CLIENT_KEY).unwrap(), None);
    }

    #[test]
    fn a_store_that_refuses_the_delete_says_so() {
        let refusing = KeychainStore::new();
        assert!(matches!(
            forget_pair_for_bridge(&refusing, OWNER),
            PairForget::Failed(_)
        ));
    }

    #[test]
    fn a_resolved_pair_does_not_print_its_keys() {
        let store = scoped_pair(OWNER);
        let resolved = resolve_hue_credentials(&store, "", "", "").unwrap();
        let app_key = resolve_hue_app_key(&store, "").unwrap();
        for printed in [format!("{resolved:?}"), format!("{app_key:?}")] {
            assert!(!printed.contains("kc-user"), "{printed}");
            assert!(!printed.contains("kc-key"), "{printed}");
            assert!(printed.contains(REDACTED), "{printed}");
        }
    }

    // -------------------- app-key-only resolver scenarios --------------------

    #[test]
    fn app_key_resolver_prefers_keychain_over_the_request_value() {
        let store = InMemoryStore::default();
        store.set(KEY_HUE_APP_KEY, "kc-user").unwrap();
        let resolved = resolve_hue_app_key(&store, "fb-user").unwrap();
        assert_eq!(resolved.username, "kc-user");
        assert_eq!(resolved.backend, CredentialBackend::Keychain);
    }

    #[test]
    fn app_key_resolver_accepts_a_keychain_holding_no_client_key() {
        // The case `resolve_hue_credentials` must keep refusing: the CLIP v2
        // HTTP surface needs only the application key, so a keychain without
        // the DTLS PSK is authoritative here and is not there.
        let store = InMemoryStore::default();
        store.set(KEY_HUE_APP_KEY, "kc-user").unwrap();

        assert_eq!(
            resolve_hue_app_key(&store, "").unwrap().backend,
            CredentialBackend::Keychain
        );
        assert_eq!(
            resolve_hue_credentials(&store, "", "fb-user", "fb-key")
                .unwrap()
                .backend,
            CredentialBackend::PlaintextLegacy
        );
    }

    #[test]
    fn app_key_resolver_falls_back_to_the_request_on_a_keychain_miss() {
        let store = NoopStore::new();
        let resolved = resolve_hue_app_key(&store, "legacy-user").unwrap();
        assert_eq!(resolved.username, "legacy-user");
        assert_eq!(resolved.backend, CredentialBackend::PlaintextLegacy);
    }

    #[test]
    fn app_key_resolver_returns_none_when_neither_source_has_a_key() {
        let store = InMemoryStore::default();
        assert!(resolve_hue_app_key(&store, "").is_none());
        assert!(resolve_hue_app_key(&NoopStore::new(), "").is_none());
    }

    #[test]
    fn app_key_resolver_ignores_an_empty_keychain_entry() {
        let store = InMemoryStore::default();
        store.set(KEY_HUE_APP_KEY, "").unwrap();
        let resolved = resolve_hue_app_key(&store, "fb-user").unwrap();
        assert_eq!(resolved.username, "fb-user");
        assert_eq!(resolved.backend, CredentialBackend::PlaintextLegacy);
    }

    #[test]
    fn app_key_resolver_treats_get_failure_as_keychain_miss() {
        let store = InMemoryStore::default();
        store.set(KEY_HUE_APP_KEY, "kc-user").unwrap();
        store.fail_next_get();
        let resolved = resolve_hue_app_key(&store, "fb-user").unwrap();
        assert_eq!(resolved.username, "fb-user");
        assert_eq!(resolved.backend, CredentialBackend::PlaintextLegacy);
    }

    #[test]
    fn resolver_treats_get_failure_as_keychain_miss() {
        // A transient backend error should not crash credential resolution —
        // we degrade to the plaintext fallback (still safer than denying
        // service outright on a flaky D-Bus / locked Keychain).
        let store = InMemoryStore::default();
        store.fail_next_get();
        let resolved = resolve_hue_credentials(&store, "", "fb-user", "fb-key").unwrap();
        assert_eq!(resolved.backend, CredentialBackend::PlaintextLegacy);
    }

    // ---------------------- CachedStore read-cache scenarios ----------------------

    /// Delegating handle so a test can keep counting the backing store after
    /// handing ownership of it to `CachedStore`.
    struct SharedBacking(Arc<InMemoryStore>);

    impl SecretStore for SharedBacking {
        fn set(&self, slot: &str, value: &str) -> Result<(), String> {
            self.0.set(slot, value)
        }
        fn get(&self, slot: &str) -> Result<Option<String>, String> {
            self.0.get(slot)
        }
        fn delete(&self, slot: &str) -> Result<(), String> {
            self.0.delete(slot)
        }
        fn backend(&self) -> CredentialBackend {
            self.0.backend()
        }
    }

    fn cached_over(backing: &Arc<InMemoryStore>) -> CachedStore {
        CachedStore::new(Box::new(SharedBacking(Arc::clone(backing))))
    }

    #[test]
    fn cached_store_reads_the_backend_once_per_account() {
        let backing = Arc::new(InMemoryStore::default());
        backing.set(KEY_HUE_APP_KEY, "kc-user").unwrap();
        backing.set(KEY_HUE_CLIENT_KEY, "kc-key").unwrap();
        let store = cached_over(&backing);

        for _ in 0..20 {
            let resolved = resolve_hue_credentials(&store, "", "", "").unwrap();
            assert_eq!(resolved.username, "kc-user");
            assert_eq!(resolved.client_key, "kc-key");
            assert_eq!(resolved.backend, CredentialBackend::Keychain);
            assert_eq!(resolve_hue_app_key(&store, "").unwrap().username, "kc-user");
        }

        // Three accounts, one backend read each — not sixty. The third is
        // the bridge the pair belongs to, read on the same path as the two
        // halves, so it must be cached alongside them rather than adding a
        // keychain round trip per resolve.
        assert_eq!(backing.get_calls(), 3);
    }

    #[test]
    fn cached_store_write_invalidates_the_cached_read() {
        // The failure this whole cache can introduce: a re-pair issues a new
        // application key and the app keeps authenticating with the old one.
        let backing = Arc::new(InMemoryStore::default());
        backing.set(KEY_HUE_APP_KEY, "old-user").unwrap();
        let store = cached_over(&backing);

        assert_eq!(
            resolve_hue_app_key(&store, "").unwrap().username,
            "old-user"
        );
        store.set(KEY_HUE_APP_KEY, "new-user").unwrap();
        assert_eq!(
            resolve_hue_app_key(&store, "").unwrap().username,
            "new-user"
        );
    }

    #[test]
    fn cached_store_delete_invalidates_the_cached_read() {
        let backing = Arc::new(InMemoryStore::default());
        backing.set(KEY_HUE_APP_KEY, "kc-user").unwrap();
        let store = cached_over(&backing);

        assert_eq!(resolve_hue_app_key(&store, "").unwrap().username, "kc-user");
        store.delete(KEY_HUE_APP_KEY).unwrap();
        assert!(resolve_hue_app_key(&store, "").is_none());
    }

    #[test]
    fn cached_store_sees_the_first_pairing_after_caching_an_empty_read() {
        // First run: nothing is stored yet, so the resolvers cache a miss.
        // The pairing that follows must not be invisible for the session.
        let backing = Arc::new(InMemoryStore::default());
        let store = cached_over(&backing);

        assert!(resolve_hue_credentials(&store, "", "", "").is_none());
        assert!(resolve_hue_app_key(&store, "").is_none());

        let outcome = migrate_hue_credentials_to_keychain(
            &store,
            "001788fffe000a01",
            "fresh-user",
            "fresh-key",
        );
        assert_eq!(outcome, MigrationOutcome::Migrated);

        let resolved = resolve_hue_credentials(&store, "", "", "").unwrap();
        assert_eq!(resolved.username, "fresh-user");
        assert_eq!(resolved.client_key, "fresh-key");
        assert_eq!(resolved.backend, CredentialBackend::Keychain);
    }

    #[test]
    fn cached_store_carries_a_re_pair_through_the_migration_path() {
        // The production shape: stream resolves, user re-pairs, next resolve
        // must carry the pair the bridge just issued.
        let backing = Arc::new(InMemoryStore::default());
        let store = cached_over(&backing);

        assert_eq!(
            migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "user-1", "key-1"),
            MigrationOutcome::Migrated
        );
        assert_eq!(
            resolve_hue_credentials(&store, "", "", "")
                .unwrap()
                .client_key,
            "key-1"
        );

        assert_eq!(
            migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "user-2", "key-2"),
            MigrationOutcome::Migrated
        );
        let resolved = resolve_hue_credentials(&store, "", "", "").unwrap();
        assert_eq!(resolved.username, "user-2");
        assert_eq!(resolved.client_key, "key-2");
    }

    #[test]
    fn cached_store_still_verifies_the_migration_read_back() {
        // Caching a write instead of evicting on it would make the read-back
        // in `migrate_hue_credentials_to_keychain` compare a value against
        // itself, and a lying backend would report a successful migration.
        struct LyingBacking;
        impl SecretStore for LyingBacking {
            fn set(&self, _slot: &str, _value: &str) -> Result<(), String> {
                Ok(())
            }
            fn get(&self, _slot: &str) -> Result<Option<String>, String> {
                Ok(Some("tampered".to_string()))
            }
            fn delete(&self, _slot: &str) -> Result<(), String> {
                Ok(())
            }
            fn backend(&self) -> CredentialBackend {
                CredentialBackend::Keychain
            }
        }

        let store = CachedStore::new(Box::new(LyingBacking));
        let outcome =
            migrate_hue_credentials_to_keychain(&store, "001788fffe000a01", "user-123", "deadbeef");
        assert_eq!(outcome, MigrationOutcome::Failed);
        assert_eq!(
            outcome.backend(&store),
            HueCredentialBackend::PlaintextLegacy
        );
    }

    #[test]
    fn cached_store_does_not_cache_a_backend_error() {
        let backing = Arc::new(InMemoryStore::default());
        backing.set(KEY_HUE_APP_KEY, "kc-user").unwrap();
        let store = cached_over(&backing);

        backing.fail_next_get();
        // A transient backend failure degrades to the plaintext fallback ...
        assert_eq!(
            resolve_hue_app_key(&store, "fb-user").unwrap().backend,
            CredentialBackend::PlaintextLegacy
        );
        // ... and must not pin the rest of the session to it.
        let resolved = resolve_hue_app_key(&store, "fb-user").unwrap();
        assert_eq!(resolved.username, "kc-user");
        assert_eq!(resolved.backend, CredentialBackend::Keychain);
    }

    #[test]
    fn default_store_hands_out_one_shared_handle_per_process() {
        // Two handles that do not share a cache share no invalidation either.
        assert!(Arc::ptr_eq(&default_store(), &default_store()));
    }
}
