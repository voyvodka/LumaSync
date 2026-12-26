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

pub use crate::commands::secret_store::*;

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
    use std::path::PathBuf;
    use std::sync::Arc;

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
}
