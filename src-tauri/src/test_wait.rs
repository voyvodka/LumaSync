//! How a test waits: for the thing itself, and for as long as the machine needs. What ends a wait that
//! never comes true is a number of looks, not a time: a machine that stands still looks no more often.
//! docs/architecture/testing-and-verification.md, "How a Rust test waits".

use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

const LOOKS: usize = 5_000;
const BETWEEN_LOOKS: Duration = Duration::from_millis(3);
/// The first ones come closer together: most of what is waited for is a turn of another thread away.
const SOON: usize = 40;
const BETWEEN_THE_FIRST: Duration = Duration::from_micros(300);

/// For a bound that must not be what ends a wait. It only ends a test whose code has come to wait it out.
pub(crate) const FAR_OFF: Duration = Duration::from_secs(60);

#[track_caller]
pub(crate) fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    for look in 0..LOOKS {
        if done() {
            return;
        }
        std::thread::sleep(if look < SOON {
            BETWEEN_THE_FIRST
        } else {
            BETWEEN_LOOKS
        });
    }
    panic!("never came true: {what}");
}

/// `wait_until` on a runtime whose other tasks have to go on.
pub(crate) async fn eventually(what: &str, mut done: impl FnMut() -> bool) {
    for _ in 0..LOOKS {
        if done() {
            return;
        }
        tokio::time::sleep(BETWEEN_LOOKS).await;
    }
    panic!("never came true: {what}");
}

/// `eventually` on a paused clock, which goes on by `step` a look.
pub(crate) async fn eventually_by(step: Duration, what: &str, mut done: impl FnMut() -> bool) {
    for _ in 0..LOOKS {
        if done() {
            return;
        }
        tokio::time::sleep(step).await;
        // For what runs on a thread the paused clock knows nothing of.
        std::thread::sleep(Duration::from_millis(1));
    }
    panic!("never came true: {what}");
}

/// Holds a fake up until the test opens it: "it did not wait for that" is then an order, not a time.
#[derive(Clone, Default)]
pub(crate) struct Gate(Arc<(Mutex<Door>, Condvar)>);

#[derive(Default)]
struct Door {
    open: bool,
    came: usize,
}

impl Gate {
    pub(crate) fn open(&self) {
        let (door, moved) = &*self.0;
        door.lock().unwrap().open = true;
        moved.notify_all();
    }

    /// Waits until it is open. Goes on by itself in the end, so that code which waits for what stands
    /// here fails its test and does not hold up the run.
    pub(crate) fn pass(&self) {
        let (door, moved) = &*self.0;
        let mut held = door.lock().unwrap();
        held.came += 1;
        let _ = moved.wait_timeout_while(held, FAR_OFF / 2, |door| !door.open);
    }

    pub(crate) fn has_opened(&self) -> bool {
        self.0 .0.lock().unwrap().open
    }

    /// How many have come to it so far.
    pub(crate) fn came(&self) -> usize {
        self.0 .0.lock().unwrap().came
    }

    /// Somebody stands at it.
    pub(crate) fn wait_for_one(&self) {
        wait_until("nobody came to the gate", || self.came() > 0);
    }
}
