//! The keys of the lights that need one. Each is in the system's keychain under a name of its own, and the light's
//! row has the name alone. A key that is no longer wanted goes when the thread that may still need it has ended:
//! until then its name is in `lights.oldKeys`. docs/architecture/contracts-and-state.md, "A light's key".

use std::sync::Arc;

use log::{info, warn};
use tauri::{AppHandle, Manager, Runtime};

use super::brand_rows;
use super::host::{Key, Secret};
use crate::commands::lighting_mode::later;
use crate::commands::secret_store::{default_store, SecretStore};
use crate::commands::shell_state::{update_from_rust, ShellStateStore};

/// Managed only by tests: a keychain that can refuse.
#[cfg(test)]
pub(super) struct KeysHandle(pub(super) Arc<dyn SecretStore>);

pub(super) fn store<R: Runtime>(app: &AppHandle<R>) -> Arc<dyn SecretStore> {
    #[cfg(test)]
    if let Some(handle) = app.try_state::<KeysHandle>() {
        return Arc::clone(&handle.0);
    }
    #[cfg(not(test))]
    let _ = app;
    default_store()
}

fn account(name: &str) -> String {
    format!("light:{name}")
}

/// Asked for by the light's own thread.
pub(super) fn key(store: Arc<dyn SecretStore>, name: String) -> Key {
    Key::kept(move || Ok(store.get(&account(&name))?.map(Secret)))
}

/// Keeps a new key under a new name, which is what comes back: one that is there may still be needed. Blocks for
/// as long as the keychain does.
pub(super) fn keep<R: Runtime>(app: &AppHandle<R>, secret: &Secret) -> Result<String, String> {
    let name = uuid::Uuid::new_v4().to_string();
    store(app).set(&account(&name), &secret.0)?;
    Ok(name)
}

/// One that no row ever named.
pub(super) fn take_back<R: Runtime>(app: &AppHandle<R>, name: &str) {
    if let Err(error) = store(app).delete(&account(name)) {
        warn!("[lights] a key that nothing uses is still in the keychain: {error}");
    }
}

/// Deletes those of `names` that no light has any more, on another thread. One the keychain keeps stays among the old
/// ones, for the next start.
pub(super) fn throw_away<R: Runtime>(app: &AppHandle<R>, names: Vec<String>) {
    let of = app.clone();
    later(app, async move {
        let thrown = tauri::async_runtime::spawn_blocking(move || throw_away_now(&of, &names));
        if let Err(error) = thrown.await {
            warn!("[lights] the old keys were left: {error}");
        }
    });
}

fn throw_away_now<R: Runtime>(app: &AppHandle<R>, names: &[String]) {
    let old = app
        .state::<ShellStateStore>()
        .with_state(|state| state.map(brand_rows::old_keys).unwrap_or_default());
    let store = store(app);
    let gone = names.iter().filter(|name| old.contains(name));
    let gone = gone.filter(|name| match store.delete(&account(name)) {
        Ok(()) => true,
        Err(error) => {
            warn!("[lights] an old key is still in the keychain: {error}");
            false
        }
    });
    let gone: Vec<&String> = gone.collect();
    if gone.is_empty() {
        return;
    }
    let written = update_from_rust(app, |state| brand_rows::forget_old_keys(state, &gone));
    match written {
        Ok(_) => info!("[lights] {} old keys are gone", gone.len()),
        // Their names stay, and deleting them once more does no harm.
        Err(error) => warn!("[lights] the names of old keys were kept: {error}"),
    }
}
