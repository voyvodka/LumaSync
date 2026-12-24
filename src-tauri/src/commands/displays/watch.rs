//! Noticing that a display came, went or changed. The systems tell `away.rs` on Windows and macOS,
//! which listens to them already; X11 is listened to here.

use std::future::Future;
use std::time::Duration;

use tauri::{AppHandle, Manager, Runtime};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver};
use tokio::time::timeout;

use super::{look_again, DisplayState};

/// One plug is reported in several steps, and the list between two of them is half of one.
const SETTLES_IN: Duration = Duration::from_millis(500);

/// When a list that could not be read, or named no monitor, is read again; then only with the next
/// change.
const AGAIN_AFTER: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(5),
];

/// The same for one that lacks the chosen display, whether or not it was given up: a monitor that
/// joins can be listed before the system has read who it is, and no second report follows.
const FOR_THE_CHOSEN_AFTER: [Duration; 6] = [
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(4),
    Duration::from_secs(8),
    Duration::from_secs(15),
    Duration::from_secs(30),
];

/// While a mode is dark for the chosen display: not every return is reported, and nothing else would
/// ever light it again.
const WHILE_DARK_EVERY: Duration = Duration::from_secs(60);

/// Why the displays are looked at.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Heard {
    /// The system reported a change, or something that may be one.
    Change,
    /// The user is back. The list is likely the one from before, and that is no news.
    Return,
}

/// One look at the displays, for whoever carries it out.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Look {
    /// It follows a change the system reported.
    pub reported: bool,
    /// None follows it by itself where the list says nothing.
    pub last: bool,
}

/// What a look came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Seen {
    Whole,
    /// The list could not be read, or named no monitor.
    Partly,
    /// Whole, and the chosen display is not in it.
    WithoutTheChosen,
    /// The same, and a mode that runs is dark for it, with somebody there.
    Awaited,
}

impl Seen {
    /// The wait before the look after the one with number `looks`, with nothing heard of.
    fn again_after(self, looks: usize) -> Option<Duration> {
        match self {
            Self::Whole => None,
            Self::Partly => AGAIN_AFTER.get(looks).copied(),
            Self::WithoutTheChosen => FOR_THE_CHOSEN_AFTER.get(looks).copied(),
            Self::Awaited => FOR_THE_CHOSEN_AFTER
                .get(looks)
                .copied()
                .or(Some(WHILE_DARK_EVERY)),
        }
    }
}

/// Looks at the displays now and after every change from here on.
pub(crate) fn start<R: Runtime>(app: &AppHandle<R>) {
    let (report, changes) = unbounded_channel();
    if app.state::<DisplayState>().changes.set(report).is_err() {
        return;
    }
    let looking = app.clone();
    tauri::async_runtime::spawn(listen(changes, move |look| {
        let app = looking.clone();
        async move {
            tauri::async_runtime::spawn_blocking(move || look_again(&app, look))
                .await
                .unwrap_or(Seen::Partly)
        }
    }));
    #[cfg(target_os = "linux")]
    x11::listen(app);
}

/// Something about the displays changed, or may have. From any thread; never waits.
pub(crate) fn changed<R: Runtime>(app: &AppHandle<R>) {
    tell(app, Heard::Change);
}

/// The displays are worth a look, with no change reported. As `changed`.
pub(super) fn look<R: Runtime>(app: &AppHandle<R>) {
    tell(app, Heard::Return);
}

fn tell<R: Runtime>(app: &AppHandle<R>, heard: Heard) {
    if let Some(state) = app.try_state::<DisplayState>() {
        state.outdated();
        if let Some(changes) = state.changes.get() {
            let _ = changes.send(heard);
        }
    }
}

/// Looks once, after every change, and a few times more where a look came to less than it should.
/// Ends with the sender.
pub(super) async fn listen<L, F>(mut changes: UnboundedReceiver<Heard>, mut look: L)
where
    L: FnMut(Look) -> F,
    F: Future<Output = Seen>,
{
    let mut looks = 0;
    let mut reported = false;
    loop {
        let now = Look {
            reported: std::mem::take(&mut reported),
            last: looks >= AGAIN_AFTER.len(),
        };
        let again = look(now).await.again_after(looks);
        looks += 1;
        let heard = match again {
            Some(wait) => match timeout(wait, changes.recv()).await {
                Ok(heard) => heard,
                Err(_) => continue,
            },
            None => changes.recv().await,
        };
        let Some(heard) = heard else {
            return;
        };
        reported = heard == Heard::Change;
        while let Ok(more) = timeout(SETTLES_IN, changes.recv()).await {
            let Some(more) = more else {
                return;
            };
            reported |= more == Heard::Change;
        }
        looks = 0;
    }
}

#[cfg(target_os = "linux")]
mod x11 {
    use tauri::{AppHandle, Runtime};
    use xcb::randr;

    pub(super) fn listen<R: Runtime>(app: &AppHandle<R>) {
        let app = app.clone();
        let spawned = std::thread::Builder::new()
            .name("display-watch".into())
            .spawn(move || {
                if let Err(error) = each_change(|| super::changed(&app)) {
                    log::warn!("[displays] X11 tells of no more changes: {error}");
                }
            });
        if let Err(error) = spawned {
            log::warn!("[displays] could not start the watch thread: {error}");
        }
    }

    fn each_change(changed: impl Fn()) -> xcb::Result<()> {
        let (server, _) =
            xcb::Connection::connect_with_extensions(None, &[xcb::Extension::RandR], &[])?;
        for screen in server.get_setup().roots() {
            server.send_and_check_request(&randr::SelectInput {
                window: screen.root(),
                enable: randr::NotifyMask::SCREEN_CHANGE
                    | randr::NotifyMask::CRTC_CHANGE
                    | randr::NotifyMask::OUTPUT_CHANGE,
            })?;
        }
        loop {
            match server.wait_for_event() {
                Ok(xcb::Event::RandR(_)) => changed(),
                Ok(_) | Err(xcb::Error::Protocol(_)) => {}
                Err(error) => return Err(error),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use tokio::sync::mpsc::UnboundedSender;
    use tokio::time::{sleep, Instant};

    use super::*;

    /// A listener on the paused clock, and when it looked, in milliseconds from its start.
    fn listening(
        seen: impl Fn(usize) -> Seen,
    ) -> (
        UnboundedSender<Heard>,
        Arc<Mutex<Vec<u64>>>,
        impl Future<Output = ()>,
    ) {
        let (report, changes) = unbounded_channel();
        let looks: Arc<Mutex<Vec<u64>>> = Arc::default();
        let looked = Arc::clone(&looks);
        let begin = Instant::now();
        let listener = listen(changes, move |_| {
            let mut looks = looked.lock().unwrap();
            looks.push(begin.elapsed().as_millis() as u64);
            std::future::ready(seen(looks.len()))
        });
        (report, looks, listener)
    }

    #[tokio::test(start_paused = true)]
    async fn a_burst_of_changes_is_one_look_after_the_last_of_them() {
        let (report, looks, listener) = listening(|_| Seen::Whole);
        let user = async move {
            sleep(Duration::from_secs(10)).await;
            for _ in 0..10 {
                report.send(Heard::Change).unwrap();
                sleep(Duration::from_millis(100)).await;
            }
            sleep(Duration::from_secs(60)).await;
        };
        tokio::join!(listener, user);
        // The start, then half a second after the tenth change.
        assert_eq!(*looks.lock().unwrap(), [0, 11_400]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_list_that_is_not_whole_is_read_again_three_times() {
        let (report, looks, listener) = listening(|_| Seen::Partly);
        let user = async move {
            sleep(Duration::from_secs(600)).await;
            report.send(Heard::Change).unwrap();
            sleep(Duration::from_secs(600)).await;
        };
        tokio::join!(listener, user);
        assert_eq!(
            *looks.lock().unwrap(),
            [0, 1_000, 3_000, 8_000, 600_500, 601_500, 603_500, 608_500]
        );
    }

    /// The looks in between find out what a report left open; none of them is news of its own.
    #[tokio::test(start_paused = true)]
    async fn only_the_look_after_a_report_is_told_of_one() {
        let (report, changes) = unbounded_channel();
        let mut told = Vec::new();
        let listener = listen(changes, |look| {
            told.push(look.reported);
            std::future::ready(Seen::Partly)
        });
        let user = async move {
            sleep(Duration::from_secs(60)).await;
            report.send(Heard::Change).unwrap();
            sleep(Duration::from_secs(60)).await;
        };
        tokio::join!(listener, user);
        let first = [false; 4];
        assert_eq!(told, [&first[..], &[true, false, false, false]].concat());
    }

    #[tokio::test(start_paused = true)]
    async fn a_return_is_no_report_unless_one_comes_with_it() {
        let (report, changes) = unbounded_channel();
        let mut told = Vec::new();
        let listener = listen(changes, |look| {
            told.push(look.reported);
            std::future::ready(Seen::Whole)
        });
        let user = async move {
            for heard in [&[Heard::Return][..], &[Heard::Return, Heard::Change]] {
                sleep(Duration::from_secs(60)).await;
                for &heard in heard {
                    report.send(heard).unwrap();
                }
            }
            sleep(Duration::from_secs(60)).await;
        };
        tokio::join!(listener, user);
        assert_eq!(told, [false, false, true]);
    }

    /// A minute of looking at growing gaps, then only a change.
    #[tokio::test(start_paused = true)]
    async fn a_list_without_the_chosen_display_is_read_again_for_a_minute() {
        let (report, looks, listener) = listening(|_| Seen::WithoutTheChosen);
        let user = async move {
            sleep(Duration::from_secs(600)).await;
            drop(report);
        };
        tokio::join!(listener, user);
        assert_eq!(
            *looks.lock().unwrap(),
            [0, 1_000, 3_000, 7_000, 15_000, 30_000, 60_000]
        );
    }

    /// Dark for a display whose return nobody reports: the last look repeats once a minute, and ends with
    /// the wait.
    #[tokio::test(start_paused = true)]
    async fn a_display_a_running_mode_waits_for_is_looked_for_once_a_minute() {
        let (report, looks, listener) = listening(|look| {
            if look < 10 {
                Seen::Awaited
            } else {
                Seen::WithoutTheChosen
            }
        });
        let user = async move {
            sleep(Duration::from_secs(3600)).await;
            drop(report);
        };
        tokio::join!(listener, user);
        assert_eq!(
            *looks.lock().unwrap(),
            [0, 1_000, 3_000, 7_000, 15_000, 30_000, 60_000, 120_000, 180_000, 240_000]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn the_look_that_nothing_follows_is_told_so() {
        let (report, changes) = unbounded_channel();
        let mut last = Vec::new();
        let listener = listen(changes, |look| {
            last.push(look.last);
            std::future::ready(Seen::Partly)
        });
        let user = async move {
            sleep(Duration::from_secs(60)).await;
            report.send(Heard::Change).unwrap();
            sleep(Duration::from_secs(60)).await;
        };
        tokio::join!(listener, user);
        let once = [false, false, false, true];
        assert_eq!(last, [once, once].concat());
    }

    #[tokio::test(start_paused = true)]
    async fn a_whole_list_ends_the_reading_again() {
        let (report, looks, listener) =
            listening(|look| if look > 2 { Seen::Whole } else { Seen::Partly });
        let user = async move {
            sleep(Duration::from_secs(600)).await;
            drop(report);
        };
        tokio::join!(listener, user);
        assert_eq!(*looks.lock().unwrap(), [0, 1_000, 3_000]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_change_does_not_wait_for_the_next_reading() {
        let (report, looks, listener) =
            listening(|look| if look > 3 { Seen::Whole } else { Seen::Partly });
        let user = async move {
            // Between the readings one and three seconds in, and settled before the second.
            sleep(Duration::from_millis(1_200)).await;
            report.send(Heard::Change).unwrap();
            sleep(Duration::from_secs(60)).await;
        };
        tokio::join!(listener, user);
        assert_eq!(*looks.lock().unwrap(), [0, 1_000, 1_700, 2_700]);
    }
}
