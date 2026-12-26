//! What has to outlive the app: which lights still show something of ours, what each of them was before,
//! and which parts of a device are held. `lights-before.json`, beside the settings.
//! docs/architecture/light-host.md, "The journal".

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};

use lights::driver::{Before, Held};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::commands::shell_state::replace_file;

pub(crate) const JOURNAL_FILE: &str = "lights-before.json";
const VERSION: u32 = 1;
/// Two readings of when the computer started are the same start this close to each other: the clock is
/// set right while it runs.
const SAME_START: u64 = 120;

/// A light that is owed its end.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Owed {
    pub(super) brand: String,
    /// The device's own name, so that nothing is put back on another one at its address.
    pub(super) identity: Option<String>,
    /// What it was before us. `None`: it has no state of its own.
    pub(super) before: Option<Value>,
    /// It is dark for a pause.
    pub(super) darkened: bool,
    /// The last word was Off, and it has not heard that yet. No journal of an earlier build says so.
    #[serde(default)]
    pub(super) ends_dark: bool,
    /// When the app last knew it to be its own, in seconds of the wall clock.
    pub(super) at: u64,
}

impl Owed {
    pub(super) fn before(&self) -> Option<Before> {
        self.before.clone().map(Before)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct HeldPart {
    part: u16,
    before: Option<Value>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct File {
    version: u32,
    /// By the light's id.
    owed: BTreeMap<String, Owed>,
    /// By the device. A board that lost its power knows nothing of us any more.
    held: BTreeMap<String, Vec<HeldPart>>,
    started_at: Option<u64>,
}

#[derive(Default)]
struct Kept {
    file: File,
    /// The file is there and could not be read so far: another program had it. It is not written over
    /// before that.
    unread: bool,
    /// A later build wrote it. It is that one's, and this run keeps what it needs to know to itself.
    is_newer: bool,
}

impl File {
    /// What an earlier run left. Of a light or a device both know, that is what it was before us.
    fn takes_up(&mut self, left: Self, started_at: Option<u64>) {
        let same = match (left.started_at, started_at) {
            (Some(then), Some(now)) => then.abs_diff(now) <= SAME_START,
            _ => false,
        };
        self.owed.extend(left.owed);
        if same {
            self.held.extend(left.held);
        }
    }
}

pub(crate) struct Journal {
    /// `None`: kept for as long as the app runs.
    path: Option<PathBuf>,
    started_at: Option<u64>,
    kept: Mutex<Kept>,
}

impl Journal {
    pub(crate) fn at(path: PathBuf) -> Self {
        Self::started(path, started_at())
    }

    /// `started_at`: when the computer started.
    fn started(path: PathBuf, started_at: Option<u64>) -> Self {
        let file = File {
            version: VERSION,
            started_at,
            ..File::default()
        };
        let journal = Self {
            path: Some(path),
            started_at,
            kept: Mutex::new(Kept {
                file,
                unread: true,
                is_newer: false,
            }),
        };
        drop(journal.lock());
        journal
    }

    #[cfg(test)]
    pub(super) fn in_memory() -> Self {
        Self {
            path: None,
            started_at: None,
            kept: Mutex::default(),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Kept> {
        let mut kept = self.kept.lock().unwrap_or_else(PoisonError::into_inner);
        if let (true, false, Some(path)) = (kept.unread, kept.is_newer, &self.path) {
            match read(path) {
                Ok(file) => {
                    kept.unread = false;
                    kept.file.takes_up(file, self.started_at);
                }
                Err(NotRead::Now) => {}
                Err(NotRead::Newer) => kept.is_newer = true,
            }
        }
        kept
    }

    /// On disk when this returns. A light is lit all the same where the disk refuses: it is then lost
    /// only by a crash.
    fn change(&self, change: impl FnOnce(&mut File)) {
        let mut kept = self.lock();
        let before = kept.file.clone();
        change(&mut kept.file);
        if kept.file == before || kept.unread {
            return;
        }
        let Some(path) = &self.path else {
            return;
        };
        let written = serde_json::to_vec_pretty(&kept.file)
            .map_err(std::io::Error::other)
            .and_then(|bytes| replace_file(path, &bytes));
        if let Err(error) = written {
            log::warn!("[lights] {} was not written: {error}", path.display());
        }
    }

    pub(super) fn owed(&self, id: &str) -> Option<Owed> {
        self.lock().file.owed.get(id).cloned()
    }

    pub(super) fn owes(&self, id: &str, owed: &Owed) {
        self.change(|file| {
            file.owed.insert(id.to_string(), owed.clone());
        });
    }

    pub(super) fn settled(&self, id: &str) {
        self.change(|file| {
            file.owed.remove(id);
        });
    }

    /// Lights that are not in the list any more are owed nothing.
    pub(crate) fn keeps_only(&self, ids: &[&str]) {
        self.change(|file| file.owed.retain(|id, _| ids.contains(&id.as_str())));
    }

    /// The parts of `device` an earlier run took. None of them is lit now.
    pub(super) fn held(&self, device: &str) -> Vec<Held> {
        let kept = self.lock();
        let parts = kept.file.held.get(device).into_iter().flatten();
        parts
            .map(|held| Held {
                part: held.part,
                lit: false,
                before: held.before.clone().map(Before),
            })
            .collect()
    }

    pub(super) fn holds(&self, device: &str, held: &[Held]) {
        let parts: Vec<_> = held
            .iter()
            .map(|held| HeldPart {
                part: held.part,
                before: held.before.as_ref().map(|before| before.0.clone()),
            })
            .collect();
        self.change(|file| {
            if parts.is_empty() {
                file.held.remove(device);
            } else {
                file.held.insert(device.to_string(), parts);
            }
        });
    }
}

enum NotRead {
    /// It is there, and another program has it.
    Now,
    Newer,
}

/// Without a backup: that would be one write older, and could put an old picture on a light that was
/// given back since. A file that makes no sense is set aside and counts as empty.
fn read(path: &std::path::Path) -> Result<File, NotRead> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(File::default()),
        Err(error) => {
            log::warn!("[lights] {} was not read: {error}", path.display());
            return Err(NotRead::Now);
        }
    };
    // Whatever else is in it by then.
    #[derive(Deserialize)]
    struct Written {
        version: u32,
    }
    if let Ok(Written { version }) = serde_json::from_slice(&bytes) {
        if version > VERSION {
            log::warn!(
                "[lights] {} is of a later build: version {version}",
                path.display()
            );
            return Err(NotRead::Newer);
        }
    }
    Ok(match serde_json::from_slice::<File>(&bytes) {
        Ok(file) if file.version == VERSION => file,
        other => {
            let why = other.map_or_else(
                |error| error.to_string(),
                |file| format!("version {}", file.version),
            );
            log::warn!("[lights] {} is set aside: {why}", path.display());
            let _ = std::fs::rename(path, path.with_extension("json.unread"));
            File::default()
        }
    })
}

/// When the computer started, in seconds of the wall clock. `None` where it cannot be told.
fn started_at() -> Option<u64> {
    #[cfg(target_os = "windows")]
    {
        use std::time::{SystemTime, UNIX_EPOCH};
        // SAFETY: reads a counter.
        let runs_for = unsafe { windows_sys::Win32::System::SystemInformation::GetTickCount64() };
        let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
        now.as_secs().checked_sub(runs_for / 1000)
    }
    #[cfg(target_os = "linux")]
    {
        let stat = std::fs::read_to_string("/proc/stat").ok()?;
        let line = stat.lines().find_map(|line| line.strip_prefix("btime "))?;
        line.trim().parse().ok()
    }
    #[cfg(target_os = "macos")]
    {
        use std::ffi::{c_char, c_int, c_void};
        extern "C" {
            fn sysctlbyname(
                name: *const c_char,
                old: *mut c_void,
                old_len: *mut usize,
                new: *mut c_void,
                new_len: usize,
            ) -> c_int;
        }
        // `struct timeval`: seconds in eight bytes, then what is left of one.
        let mut started = [0_i64; 2];
        let mut len = size_of_val(&started);
        // SAFETY: the name ends in a zero, `started` holds `len` bytes, and nothing is set.
        let refused = unsafe {
            sysctlbyname(
                c"kern.boottime".as_ptr(),
                started.as_mut_ptr().cast(),
                &mut len,
                std::ptr::null_mut(),
                0,
            )
        };
        (refused == 0)
            .then(|| u64::try_from(started[0]).ok())
            .flatten()
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        None
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    struct Folder(PathBuf);

    impl Folder {
        fn new() -> Self {
            let name = format!("lumasync-journal-{}", uuid::Uuid::new_v4());
            let folder = std::env::temp_dir().join(name);
            std::fs::create_dir_all(&folder).expect("a folder");
            Self(folder)
        }

        fn file(&self) -> PathBuf {
            self.0.join(JOURNAL_FILE)
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn lamp() -> Owed {
        Owed {
            brand: "govee".to_string(),
            identity: Some("aa".to_string()),
            before: Some(json!({ "on": true })),
            darkened: false,
            ends_dark: true,
            at: 7,
        }
    }

    #[test]
    fn a_journal_of_an_earlier_build_owes_a_light_what_it_was() {
        let folder = Folder::new();
        let owed =
            r#"{"brand":"govee","identity":"aa","before":{"on":true},"darkened":false,"at":7}"#;
        let file =
            format!(r#"{{"version":1,"owed":{{"lamp":{owed}}},"held":{{}},"startedAt":null}}"#);
        std::fs::write(folder.file(), file).unwrap();
        let expected = Owed {
            ends_dark: false,
            ..lamp()
        };
        assert_eq!(Journal::at(folder.file()).owed("lamp"), Some(expected));
    }

    #[test]
    fn what_a_light_was_is_there_after_a_crash_and_gone_once_it_is_settled() {
        let folder = Folder::new();
        Journal::at(folder.file()).owes("lamp", &lamp());
        let next = Journal::at(folder.file());
        assert_eq!(next.owed("lamp"), Some(lamp()));
        next.settled("lamp");
        assert_eq!(Journal::at(folder.file()).owed("lamp"), None);
    }

    #[test]
    fn a_light_that_left_the_list_is_owed_nothing() {
        let journal = Journal::in_memory();
        journal.owes("lamp", &lamp());
        journal.owes("bulb", &lamp());
        journal.keeps_only(&["bulb"]);
        assert_eq!(journal.owed("lamp"), None);
        assert!(journal.owed("bulb").is_some());
    }

    #[test]
    fn what_cannot_be_read_is_set_aside_and_counts_as_empty() {
        for bytes in [
            &b"{"[..],
            br#"{"version":0,"owed":{},"held":{},"startedAt":null}"#,
        ] {
            let folder = Folder::new();
            std::fs::write(folder.file(), bytes).unwrap();
            let journal = Journal::at(folder.file());
            assert_eq!(journal.owed("lamp"), None);
            let aside = folder.file().with_extension("json.unread");
            assert_eq!(std::fs::read(aside).unwrap(), bytes);
            journal.owes("lamp", &lamp());
            assert!(Journal::at(folder.file()).owed("lamp").is_some());
        }
    }

    /// The user went back to this build for a while.
    #[test]
    fn a_journal_of_a_later_build_is_left_to_it() {
        let folder = Folder::new();
        let later = br#"{"version":2,"owed":[{"light":"lamp"}]}"#;
        std::fs::write(folder.file(), later).unwrap();
        for _ in 0..2 {
            let journal = Journal::at(folder.file());
            assert_eq!(journal.owed("lamp"), None);
            // Of this run it knows all the same.
            journal.owes("bulb", &lamp());
            journal.keeps_only(&["bulb"]);
            assert_eq!(journal.owed("bulb"), Some(lamp()));
            assert_eq!(std::fs::read(folder.file()).unwrap(), later);
            assert!(!folder.file().with_extension("json.unread").exists());
        }
    }

    #[test]
    fn a_file_that_cannot_be_read_for_a_moment_is_not_written_over() {
        let folder = Folder::new();
        let aside = folder.0.join("aside");
        Journal::at(folder.file()).owes("lamp", &lamp());
        std::fs::rename(folder.file(), &aside).unwrap();
        // Read as a file it fails, and not because nothing is there.
        std::fs::create_dir(folder.file()).unwrap();
        let journal = Journal::at(folder.file());
        assert_eq!(journal.owed("lamp"), None);
        journal.owes("bulb", &lamp());

        std::fs::remove_dir(folder.file()).unwrap();
        std::fs::rename(&aside, folder.file()).unwrap();
        journal.owes("strip", &lamp());
        let next = Journal::at(folder.file());
        for light in ["lamp", "bulb", "strip"] {
            assert_eq!(next.owed(light), Some(lamp()), "{light}");
        }
    }

    #[test]
    fn the_held_parts_of_a_board_last_until_the_computer_starts_again() {
        let folder = Folder::new();
        let started = |at| Journal::started(folder.file(), at);
        let held = [Held {
            part: 1,
            lit: true,
            before: Some(Before(json!(3))),
        }];
        started(Some(1_000)).holds("board", &held);
        let same = started(Some(1_030)).held("board");
        assert_eq!(same.len(), 1);
        assert!(!same[0].lit, "nobody lights it yet");
        assert_eq!(same[0].before, held[0].before);
        assert!(started(Some(9_000)).held("board").is_empty());
        started(Some(1_000)).holds("board", &held);
        assert!(started(None).held("board").is_empty(), "nobody can say");
    }

    #[test]
    fn the_computer_says_when_it_started() {
        let started = started_at().expect("this system says it");
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        assert!(started > 0 && started <= now);
        assert!(started_at().unwrap().abs_diff(started) <= 1);
    }
}
