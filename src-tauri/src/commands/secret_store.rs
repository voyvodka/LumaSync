//! Where secrets are kept: the system's own keychain, and what stands in for it. Hue's pair and the keys of
//! other lights go through the one handle of [`default_store`].
//!
//! - **macOS**: Keychain Services via `Security.framework` (`apple-native`)
//! - **Windows**: Credential Manager (`windows-native`)
//! - **Linux**: Secret Service / libsecret over D-Bus (`linux-native`)
//!
//! The service is the running build's identifier, so a build with one of its own, as the load
//! measurement's, never reads or overwrites the installed app's entries.

use log::{debug, info, warn};
use std::collections::HashMap;
#[cfg(any(debug_assertions, test))]
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use crate::commands::hue::credential_store::status;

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

/// Abstract credential store. Tested against `KeychainStore`, `NoopStore`,
/// and the in-memory test double under `tests::InMemoryStore`.
///
/// `slot` is the keychain account name — one of the fixed `KEY_HUE_*` labels, or
/// `light:` with a random id — and is safe to log. `value` is the secret and never is.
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
/// - **Writes evict their own entry, they never populate.** `migrate_hue_credentials_to_keychain`
///   proves its own write by reading back, and a cache primed from the value
///   we just wrote would make that verification vacuous.
/// - **Errors are never cached**, so one flaky D-Bus call cannot pin the rest
///   of the session to the plaintext fallback.
/// - **A read that races a write is discarded** rather than cached — see
///   `generations`. A stale key surviving a re-pair is worse than the reads
///   this cache removes.
///
/// The cost is that a credential edited outside the app (Keychain Access,
/// `secret-tool`) is not observed until restart. Everything in LumaSync that
/// writes one goes through this store.
pub struct CachedStore {
    inner: Box<dyn SecretStore>,
    cache: Mutex<CacheState>,
}

#[derive(Default)]
struct CacheState {
    /// Bumped for its slot by every write there. A read that began before the write landed sees
    /// the mismatch and drops its result instead of caching it.
    generations: HashMap<String, u64>,
    entries: HashMap<String, Option<String>>,
}

impl CacheState {
    fn generation(&self, slot: &str) -> u64 {
        self.generations.get(slot).copied().unwrap_or_default()
    }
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

    /// The others stay: one that cannot be written says nothing of them, and the keychain may be locked by the time
    /// they are read again. A read of one of them that is under way goes on, and is kept.
    fn evict(&self, slot: &str) {
        let mut state = self.lock();
        let generation = state.generation(slot).wrapping_add(1);
        state.generations.insert(slot.to_string(), generation);
        state.entries.remove(slot);
    }
}

impl SecretStore for CachedStore {
    fn set(&self, slot: &str, value: &str) -> Result<(), String> {
        // Evict on failure too: a rejected write may still have landed.
        let result = self.inner.set(slot, value);
        self.evict(slot);
        result
    }

    fn get(&self, slot: &str) -> Result<Option<String>, String> {
        let generation = {
            let state = self.lock();
            if let Some(cached) = state.entries.get(slot) {
                return Ok(cached.clone());
            }
            state.generation(slot)
        };

        let value = self.inner.get(slot)?;

        let mut state = self.lock();
        if state.generation(slot) == generation {
            state.entries.insert(slot.to_string(), value.clone());
        }
        Ok(value)
    }

    fn delete(&self, slot: &str) -> Result<(), String> {
        let result = self.inner.delete(slot);
        self.evict(slot);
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
    Box::new(crate::commands::hue::credential_store::tests::InMemoryStore::default())
}
