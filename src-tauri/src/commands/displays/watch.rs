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

/// Looks at the displays now and after every change from here on.
pub(crate) fn start<R: Runtime>(app: &AppHandle<R>) {
    let (report, changes) = unbounded_channel();
    if app.state::<DisplayState>().changes.set(report).is_err() {
        return;
    }
    let looking = app.clone();
    tauri::async_runtime::spawn(listen(changes, move || {
        let app = looking.clone();
        async move {
            tauri::async_runtime::spawn_blocking(move || look_again(&app))
                .await
                .unwrap_or(false)
        }
    }));
    #[cfg(target_os = "linux")]
    x11::listen(app);
}

/// Something about the displays changed, or may have. From any thread; never waits.
pub(crate) fn changed<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<DisplayState>() {
        state.outdated();
        if let Some(changes) = state.changes.get() {
            let _ = changes.send(());
        }
    }
}

/// `look` answers whether the list was whole. Ends with the sender.
async fn listen<L, F>(mut changes: UnboundedReceiver<()>, mut look: L)
where
    L: FnMut() -> F,
    F: Future<Output = bool>,
{
    let mut again = AGAIN_AFTER.iter();
    loop {
        let whole = look().await;
        let heard = match again.next().filter(|_| !whole) {
            Some(&wait) => match timeout(wait, changes.recv()).await {
                Ok(heard) => heard,
                Err(_) => continue,
            },
            None => changes.recv().await,
        };
        if heard.is_none() {
            return;
        }
        while let Ok(more) = timeout(SETTLES_IN, changes.recv()).await {
            if more.is_none() {
                return;
            }
        }
        again = AGAIN_AFTER.iter();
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
        whole: impl Fn(usize) -> bool,
    ) -> (
        UnboundedSender<()>,
        Arc<Mutex<Vec<u64>>>,
        impl Future<Output = ()>,
    ) {
        let (report, changes) = unbounded_channel();
        let looks: Arc<Mutex<Vec<u64>>> = Arc::default();
        let seen = Arc::clone(&looks);
        let begin = Instant::now();
        let listener = listen(changes, move || {
            let mut looks = seen.lock().unwrap();
            looks.push(begin.elapsed().as_millis() as u64);
            std::future::ready(whole(looks.len()))
        });
        (report, looks, listener)
    }

    #[tokio::test(start_paused = true)]
    async fn a_burst_of_changes_is_one_look_after_the_last_of_them() {
        let (report, looks, listener) = listening(|_| true);
        let user = async move {
            sleep(Duration::from_secs(10)).await;
            for _ in 0..10 {
                report.send(()).unwrap();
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
        let (report, looks, listener) = listening(|_| false);
        let user = async move {
            sleep(Duration::from_secs(600)).await;
            report.send(()).unwrap();
            sleep(Duration::from_secs(600)).await;
        };
        tokio::join!(listener, user);
        assert_eq!(
            *looks.lock().unwrap(),
            [0, 1_000, 3_000, 8_000, 600_500, 601_500, 603_500, 608_500]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_whole_list_ends_the_reading_again() {
        let (report, looks, listener) = listening(|look| look > 2);
        let user = async move {
            sleep(Duration::from_secs(600)).await;
            drop(report);
        };
        tokio::join!(listener, user);
        assert_eq!(*looks.lock().unwrap(), [0, 1_000, 3_000]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_change_does_not_wait_for_the_next_reading() {
        let (report, looks, listener) = listening(|look| look > 3);
        let user = async move {
            // Between the readings one and three seconds in, and settled before the second.
            sleep(Duration::from_millis(1_200)).await;
            report.send(()).unwrap();
            sleep(Duration::from_secs(60)).await;
        };
        tokio::join!(listener, user);
        assert_eq!(*looks.lock().unwrap(), [0, 1_000, 1_700, 2_700]);
    }
}
