//! Whether a captured display is in HDR, how bright its ordinary white is, and when either changed.
//! docs/architecture/capture-source.md, "A display in HDR is captured in floating point".

use std::sync::mpsc::{channel, Receiver, TryRecvError};
use std::sync::Arc;
use std::thread;

use windows::core::Interface;
use windows::Win32::Graphics::Dxgi::Common::DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020;
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1, IDXGIOutput6};

use crate::commands::displays::list_windows::WhiteLevel;

/// What the system said about one display.
trait Answer: Send {
    /// `false` once anything about the displays has changed since. Costs next to nothing.
    fn is_current(&self) -> bool;

    /// `None` where the system did not say.
    fn in_hdr(&self) -> Option<bool>;

    /// The light of an ordinary white in units of 80 nits, as it is now. Asks nothing of a display
    /// that is not in HDR.
    fn white(&self) -> Option<f32>;
}

type Ask = Arc<dyn Fn() -> Box<dyn Answer> + Send + Sync>;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Change {
    /// The slider for the brightness of ordinary content was moved.
    White(f32),
    /// HDR was switched on or off.
    Mode,
}

/// The state a capture was opened for, compared with what it is now.
pub(super) struct HdrWatch {
    ask: Ask,
    answer: Box<dyn Answer>,
    white: Option<f32>,
    asking: Option<Receiver<Box<dyn Answer>>>,
}

impl HdrWatch {
    pub(super) fn of(monitor: isize) -> Self {
        Self::by(Arc::new(move || Box::new(SystemAnswer::about(monitor))))
    }

    fn by(ask: Ask) -> Self {
        let answer = ask();
        Self {
            white: answer.white(),
            ask,
            answer,
            asking: None,
        }
    }

    /// The light of an ordinary white, for a display in HDR.
    pub(super) fn white(&self) -> Option<f32> {
        self.white
    }

    /// Once a second, on the worker's thread. The system is asked anew on another one: in the middle
    /// of a change of the displays it can take its time.
    pub(super) fn look(&mut self) -> Option<Change> {
        match self.asking.as_ref().map(Receiver::try_recv) {
            Some(Ok(answer)) => {
                self.answer = answer;
                self.asking = None;
            }
            Some(Err(TryRecvError::Empty)) => return None,
            Some(Err(TryRecvError::Disconnected)) => self.asking = None,
            None => {}
        }
        if !self.answer.is_current() {
            let (say, asking) = channel();
            let ask = Arc::clone(&self.ask);
            let asked = thread::Builder::new()
                .name("hdr-look".into())
                .spawn(move || {
                    let _ = say.send(ask());
                });
            self.asking = asked.is_ok().then_some(asking);
            return None;
        }
        match (self.white, self.answer.in_hdr()?, self.answer.white()) {
            (Some(_), false, _) | (None, true, Some(_)) => Some(Change::Mode),
            (Some(was), true, Some(is)) if was != is => {
                self.white = Some(is);
                Some(Change::White(is))
            }
            _ => None,
        }
    }
}

struct SystemAnswer {
    /// Says itself when it is out of date. `None` where there is none, and then nothing is asked again.
    factory: Option<IDXGIFactory1>,
    in_hdr: Option<bool>,
    white: Option<WhiteLevel>,
}

impl SystemAnswer {
    fn about(monitor: isize) -> Self {
        // SAFETY: a call without conditions.
        let factory: Option<IDXGIFactory1> = unsafe { CreateDXGIFactory1() }
            .inspect_err(|error| {
                log::warn!("[ambilight-capture/windows] nobody says what is in HDR: {error}");
            })
            .ok();
        let in_hdr = factory.as_ref().and_then(|it| in_hdr(it, monitor));
        Self {
            white: (in_hdr == Some(true))
                .then(|| WhiteLevel::of(monitor))
                .flatten(),
            factory,
            in_hdr,
        }
    }
}

/// DXGI and not the display configuration's "advanced color": that is also on for an SDR display whose
/// colours Windows manages, where 1.0 is the display's own white and 8 bits lose nothing.
fn in_hdr(factory: &IDXGIFactory1, monitor: isize) -> Option<bool> {
    // SAFETY: every index past the last is answered with an error, which ends its loop.
    unsafe {
        for adapter in (0..).map_while(|index| factory.EnumAdapters1(index).ok()) {
            for output in (0..).map_while(|index| adapter.EnumOutputs(index).ok()) {
                // Older builds of Windows 10 lack it, and have no answer then.
                let Ok(output) = output.cast::<IDXGIOutput6>() else {
                    continue;
                };
                let Ok(says) = output.GetDesc1() else {
                    continue;
                };
                if says.Monitor.0 as isize == monitor {
                    return Some(says.ColorSpace == DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020);
                }
            }
        }
    }
    None
}

impl Answer for SystemAnswer {
    fn is_current(&self) -> bool {
        // SAFETY: a plain question to an object that is alive.
        self.factory
            .as_ref()
            .is_none_or(|factory| unsafe { factory.IsCurrent() }.as_bool())
    }

    fn in_hdr(&self) -> Option<bool> {
        self.in_hdr
    }

    fn white(&self) -> Option<f32> {
        self.white.as_ref().and_then(WhiteLevel::read)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;
    use std::time::Instant;

    use super::*;
    use crate::test_wait::FAR_OFF;

    #[derive(Clone, Copy)]
    struct Display {
        in_hdr: Option<bool>,
        white: Option<f32>,
    }

    const SDR: Display = Display {
        in_hdr: Some(false),
        white: None,
    };

    const fn hdr(white: f32) -> Display {
        Display {
            in_hdr: Some(true),
            white: Some(white),
        }
    }

    /// A display the test switches, and how often it was asked about.
    struct Desk {
        display: Mutex<Display>,
        changes: AtomicUsize,
        asked: AtomicUsize,
        whites_asked: AtomicUsize,
    }

    struct Said {
        desk: Arc<Desk>,
        at: usize,
        in_hdr: Option<bool>,
    }

    impl Answer for Said {
        fn is_current(&self) -> bool {
            self.at == self.desk.changes.load(Ordering::SeqCst)
        }

        fn in_hdr(&self) -> Option<bool> {
            self.in_hdr
        }

        fn white(&self) -> Option<f32> {
            if self.in_hdr != Some(true) {
                return None;
            }
            self.desk.whites_asked.fetch_add(1, Ordering::SeqCst);
            self.desk.display.lock().unwrap().white
        }
    }

    impl Desk {
        fn with(display: Display) -> Arc<Self> {
            Arc::new(Self {
                display: Mutex::new(display),
                changes: AtomicUsize::new(0),
                asked: AtomicUsize::new(0),
                whites_asked: AtomicUsize::new(0),
            })
        }

        fn watch(self: &Arc<Self>) -> HdrWatch {
            let desk = Arc::clone(self);
            HdrWatch::by(Arc::new(move || {
                desk.asked.fetch_add(1, Ordering::SeqCst);
                Box::new(Said {
                    at: desk.changes.load(Ordering::SeqCst),
                    in_hdr: desk.display.lock().unwrap().in_hdr,
                    desk: Arc::clone(&desk),
                })
            }))
        }

        fn switch(&self, display: Display) {
            *self.display.lock().unwrap() = display;
            self.changes.fetch_add(1, Ordering::SeqCst);
        }
    }

    /// The looks until the system has been asked again, and what the last of them found.
    fn after_a_change(watch: &mut HdrWatch) -> Option<Change> {
        assert_eq!(watch.look(), None, "the answer is out of date");
        let since = Instant::now();
        loop {
            let found = watch.look();
            if watch.asking.is_none() {
                return found;
            }
            assert!(since.elapsed() < FAR_OFF, "never answered");
            thread::yield_now();
        }
    }

    #[test]
    fn hdr_switched_on_or_off_asks_for_another_capture() {
        for (was, is) in [(SDR, hdr(2.5)), (hdr(2.5), SDR)] {
            let desk = Desk::with(was);
            let mut watch = desk.watch();
            assert_eq!(watch.look(), None);
            desk.switch(is);
            assert_eq!(after_a_change(&mut watch), Some(Change::Mode));
            // Until it is replaced, and the one after it is content.
            assert_eq!(watch.look(), Some(Change::Mode));
            assert_eq!(desk.watch().look(), None);
        }
    }
}
