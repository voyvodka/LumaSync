//! The copied room-map background images: the size-limited copy behind
//! `copy_background_image`, and the startup prune of copies no layer uses.

use std::collections::HashSet;
use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use log::warn;

use crate::commands::shell_state::PersistedShellState;

/// Where copied background images live, under the app data dir. The
/// `fs:allow-read-file` capability is scoped to exactly this directory.
pub(crate) const BACKGROUND_DIR: &str = "room-map-backgrounds";

/// The largest background image accepted. The canvas decodes the whole file
/// into the webview, and a floor plan or a phone photo is a few MB. Mirrors
/// `ROOM_MAP_BACKGROUND_MAX_MB` in `src/shared/contracts/roomMap.ts`.
pub(crate) const MAX_BACKGROUND_IMAGE_BYTES: u64 = 20 * 1024 * 1024;

/// A copy younger than this is never pruned: a dev and a release build share
/// the app data dir, and the other one may be mid-import.
const PRUNE_GRACE: Duration = Duration::from_secs(60 * 60);

fn too_large(bytes: u64) -> String {
    format!(
        "ROOM_MAP_BACKGROUND_TOO_LARGE: {bytes} bytes exceeds the {MAX_BACKGROUND_IMAGE_BYTES} byte limit"
    )
}

/// Copies `src` into `bg_dir` under a random UUID name and returns the new
/// path. The size is checked twice — from the metadata before any I/O, and
/// again while copying, because the file can grow in between.
pub(crate) fn copy_background_into(src: &Path, bg_dir: &Path) -> Result<PathBuf, String> {
    let size = std::fs::metadata(src)
        .map_err(|e| format!("Failed to read background image: {}", e))?
        .len();
    if size > MAX_BACKGROUND_IMAGE_BYTES {
        return Err(too_large(size));
    }

    std::fs::create_dir_all(bg_dir)
        .map_err(|e| format!("Failed to create background dir: {}", e))?;

    // SECURITY: Use a random UUID for the destination filename to prevent
    // path traversal bypasses and accidental overwriting of other background files.
    let mut filename = uuid::Uuid::new_v4().to_string();
    if let Some(ext) = src.extension() {
        if let Some(ext_str) = ext.to_str() {
            filename.push('.');
            filename.push_str(ext_str);
        }
    }

    let dest = bg_dir.join(filename);
    let copied = std::fs::File::open(src)
        .and_then(|file| {
            let mut out = std::fs::File::create(&dest)?;
            std::io::copy(&mut file.take(MAX_BACKGROUND_IMAGE_BYTES + 1), &mut out)
        })
        .map_err(|e| {
            remove_partial(&dest);
            format!("Failed to copy background image: {}", e)
        })?;
    if copied > MAX_BACKGROUND_IMAGE_BYTES {
        remove_partial(&dest);
        return Err(too_large(copied));
    }
    Ok(dest)
}

fn remove_partial(dest: &Path) {
    match std::fs::remove_file(dest) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => warn!("[room-map] could not remove the partial copy {dest:?}: {error}"),
    }
}

/// Copies in `bg_dir` that no layer of the persisted room map names, older
/// than `grace`. `None` unless the store carries a `roomMap.imageLayers`
/// array: an empty or reshaped store must never read as "nothing is
/// referenced", which would delete every background.
fn unreferenced_backgrounds(
    bg_dir: &Path,
    state: Option<&PersistedShellState>,
    now: SystemTime,
    grace: Duration,
) -> Option<Vec<PathBuf>> {
    // Compared by file name: the stored path is absolute and would stop
    // matching if the app data dir ever moved.
    let referenced: HashSet<OsString> = state?
        .room_map_image_paths()?
        .iter()
        .filter_map(|path| Path::new(path).file_name().map(OsString::from))
        .collect();

    let entries = std::fs::read_dir(bg_dir).ok()?;
    Some(
        entries
            .filter_map(Result::ok)
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
            .filter(|entry| !referenced.contains(&entry.file_name()))
            .filter(|entry| {
                entry
                    .metadata()
                    .and_then(|meta| meta.modified())
                    .ok()
                    .and_then(|modified| now.duration_since(modified).ok())
                    .is_some_and(|age| age >= grace)
            })
            .map(|entry| entry.path())
            .collect(),
    )
}

/// Deletes copied backgrounds that no image layer references any more — a
/// removed layer leaves its copy behind. Runs once at startup, never on
/// import: the editor's undo can bring a deleted layer back within a session.
/// `state` comes from `shell_state::persisted`, the file's only reader.
/// See docs/architecture/room-map.md.
pub(crate) fn prune_unreferenced_backgrounds(
    app_data_dir: &Path,
    state: Option<&PersistedShellState>,
) {
    let bg_dir = app_data_dir.join(BACKGROUND_DIR);
    if !bg_dir.is_dir() {
        return;
    }
    let Some(orphans) = unreferenced_backgrounds(&bg_dir, state, SystemTime::now(), PRUNE_GRACE)
    else {
        warn!("[room-map] background prune skipped: the persisted room map has no imageLayers");
        return;
    };
    let mut removed = 0usize;
    for path in &orphans {
        match std::fs::remove_file(path) {
            Ok(()) => removed += 1,
            Err(error) => {
                warn!("[room-map] could not remove orphaned background {path:?}: {error}")
            }
        }
    }
    if removed > 0 {
        log::info!("[room-map] removed {removed} orphaned background image(s)");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!(
                "lumasync-bg-test-{}",
                uuid::Uuid::new_v4().simple()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn file_of(dir: &Path, name: &str, len: u64) -> PathBuf {
        let path = dir.join(name);
        std::fs::File::create(&path).unwrap().set_len(len).unwrap();
        path
    }

    #[test]
    fn an_image_past_the_limit_is_refused_with_a_code_and_leaves_nothing() {
        let scratch = Scratch::new();
        let src = file_of(&scratch.0, "huge.png", MAX_BACKGROUND_IMAGE_BYTES + 1);
        let bg_dir = scratch.0.join(BACKGROUND_DIR);

        let error = copy_background_into(&src, &bg_dir).unwrap_err();

        assert!(
            error.starts_with("ROOM_MAP_BACKGROUND_TOO_LARGE: "),
            "got: {error}"
        );
        let left = std::fs::read_dir(&bg_dir).map_or(0, |entries| entries.count());
        assert_eq!(left, 0, "a refused import must not leave a copy behind");
    }

    fn state_with(paths: &[&str]) -> String {
        let layers: Vec<serde_json::Value> = paths
            .iter()
            .map(|path| serde_json::json!({ "id": "x", "path": path }))
            .collect();
        serde_json::json!({ "shell-state": { "roomMap": { "imageLayers": layers } } }).to_string()
    }

    fn parsed(raw: &str) -> Option<PersistedShellState> {
        PersistedShellState::from_file_json(raw)
    }

    fn later() -> SystemTime {
        SystemTime::now() + PRUNE_GRACE + Duration::from_secs(60)
    }

    #[test]
    fn only_unreferenced_copies_past_the_grace_are_pruned() {
        let scratch = Scratch::new();
        let kept = file_of(&scratch.0, "kept.png", 1);
        let legacy = file_of(&scratch.0, "legacy.jpg", 1);
        let orphan = file_of(&scratch.0, "orphan.png", 1);
        std::fs::create_dir(scratch.0.join("nested")).unwrap();
        let mut state: serde_json::Value = serde_json::from_str(&state_with(&[
            "/some/other/app-data/room-map-backgrounds/kept.png",
        ]))
        .unwrap();
        state["shell-state"]["roomMap"]["backgroundImagePath"] =
            serde_json::Value::from(legacy.to_string_lossy().into_owned());
        let state = parsed(&state.to_string());

        let orphans =
            unreferenced_backgrounds(&scratch.0, state.as_ref(), later(), PRUNE_GRACE).unwrap();

        assert_eq!(orphans, vec![orphan]);
        assert!(kept.exists());
    }

    /// The file as the room's writer leaves it (`roomCopies.test.ts` holds it to that).
    #[test]
    fn the_copies_as_they_are_written_name_their_images() {
        let state: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../src/features/room-map/model/__tests__/fixtures/roomCopies.parity.json"
        ))
        .unwrap();
        let raw = serde_json::json!({ "shell-state": state }).to_string();

        let paths = parsed(&raw).unwrap().room_map_image_paths().unwrap();

        let names: Vec<_> = paths
            .iter()
            .filter_map(|path| Path::new(path).file_name()?.to_str())
            .collect();
        assert_eq!(names, ["changed.png", "removed.png", "before.png"]);
    }

    #[test]
    fn unreadable_room_layouts_prune_nothing() {
        let scratch = Scratch::new();
        file_of(&scratch.0, "a.png", 1);
        for layouts in [
            serde_json::json!("not a record"),
            serde_json::json!({ "activeId": "a", "rooms": "not a list" }),
            serde_json::json!({ "activeId": "a", "rooms": [{ "id": "b", "config": { "imageLayers": 3 } }] }),
        ] {
            let raw = serde_json::json!({ "shell-state": {
                "roomMap": { "imageLayers": [] },
                "roomLayouts": layouts,
            } })
            .to_string();
            let state = parsed(&raw);
            assert_eq!(
                unreferenced_backgrounds(&scratch.0, state.as_ref(), later(), PRUNE_GRACE),
                None,
                "{raw}"
            );
        }
    }
}
