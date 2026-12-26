//! Which settings a Windows capture starts with, and what is tried next when
//! Windows refuses them. docs/architecture/capture-and-pipeline.md, "A
//! setting this Windows refuses is left out".

use std::sync::{Mutex, MutexGuard};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct StartSettings {
    /// Without the coloured frame Windows draws around a captured display.
    pub borderless: bool,
    /// At the rate the output plan asks for instead of the screen's own.
    pub paced: bool,
    /// Without the pointer in the picture, where it lights the edge it is parked at.
    pub pointerless: bool,
    /// In floating point, which keeps what is brighter than white: for a display in HDR.
    pub wide: bool,
}

impl StartSettings {
    fn within(self, left: Self) -> Self {
        Self {
            borderless: self.borderless && left.borderless,
            paced: self.paced && left.paced,
            pointerless: self.pointerless && left.pointerless,
            wide: self.wide && left.wide,
        }
    }

    /// Without what `refusal` names.
    fn without(self, refusal: Refusal) -> Self {
        match refusal {
            Refusal::Borderless => Self {
                borderless: false,
                ..self
            },
            Refusal::Pacing => Self {
                paced: false,
                ..self
            },
            Refusal::Pointer => Self {
                pointerless: false,
                ..self
            },
            Refusal::Wide => Self {
                wide: false,
                ..self
            },
            Refusal::Unnamed | Refusal::Final => self,
        }
    }
}

/// What a failed start says about the settings it was given.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Refusal {
    /// This Windows has no borderless capture.
    Borderless,
    /// This Windows cannot pace a capture.
    Pacing,
    /// This Windows cannot leave the pointer out.
    Pointer,
    /// This graphics card cannot make a floating-point picture small.
    Wide,
    /// Windows refused something and did not say what.
    Unnamed,
    /// No other settings would help: a refused display, a lost graphics device.
    Final,
}

/// Tried in this order, each without what is known to be refused. In 8 bits: floating point is asked
/// for once, ahead of them.
const IN_ORDER: [StartSettings; 5] = [
    StartSettings {
        borderless: true,
        paced: true,
        pointerless: true,
        wide: false,
    },
    StartSettings {
        borderless: false,
        paced: true,
        pointerless: true,
        wide: false,
    },
    StartSettings {
        borderless: true,
        paced: false,
        pointerless: true,
        wide: false,
    },
    StartSettings {
        borderless: false,
        paced: false,
        pointerless: true,
        wide: false,
    },
    // Last and once, as every Windows takes it: a start that nothing can save leaves its graphics
    // memory behind at every try, and no Windows is known to refuse the pointer's setting.
    StartSettings {
        borderless: false,
        paced: false,
        pointerless: false,
        wide: false,
    },
];

/// What the starts before this one found out. Every refusal without a name leaves the frame pool and
/// graphics device `windows-capture` made for it behind, so none is asked for again without need.
pub(super) struct Settled(Mutex<Known>);

#[derive(Clone, Copy, Debug)]
struct Known {
    /// The settings a start settled for after Windows refused better ones without saying which.
    settled: Option<StartSettings>,
    /// The last start was refused with all of them, so the settings are not what is wrong.
    none_worked: bool,
    /// Floating point was refused, or brought no picture that could be used.
    wide_refused: bool,
}

impl Known {
    const NOTHING: Self = Self {
        settled: None,
        none_worked: false,
        wide_refused: false,
    };
}

pub(super) static SETTLED: Settled = Settled::new();

impl Settled {
    pub(super) const fn new() -> Self {
        Self(Mutex::new(Known::NOTHING))
    }

    fn lock(&self) -> MutexGuard<'_, Known> {
        self.0.lock().unwrap_or_else(|err| err.into_inner())
    }

    /// The next start asks for everything again.
    pub(super) fn forget(&self) {
        *self.lock() = Known::NOTHING;
    }

    /// The starts from here on are in 8 bits.
    pub(super) fn refuse_wide(&self) {
        self.lock().wide_refused = true;
    }

    /// HDR was switched since, so what was found out about it may be over.
    pub(super) fn allow_wide(&self) {
        self.lock().wide_refused = false;
    }

    fn within(&self, supported: StartSettings) -> StartSettings {
        self.lock()
            .settled
            .map_or(supported, |settled| supported.within(settled))
    }
}

/// Why a start does without a setting.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum LeftOut {
    /// This Windows does not have it.
    Unsupported,
    /// It has it and refused it, now or at an earlier start.
    Refused,
}

pub(super) fn left_out(supported: bool, used: bool) -> Option<LeftOut> {
    match (supported, used) {
        (_, true) => None,
        (true, false) => Some(LeftOut::Refused),
        (false, false) => Some(LeftOut::Unsupported),
    }
}

/// Starts with the best settings Windows accepts. A refusal is remembered only
/// once other settings have worked: a start that fails altogether says nothing
/// about its settings. After one of those an `unattended` start asks for the best
/// settings alone, in 8 bits.
///
/// Floating point is asked for with the best settings only. If Windows refuses that without a name,
/// it is what is given up first, so a display in HDR costs one start more than another at most.
pub(super) fn start_in_order<T, E>(
    settled: &Settled,
    supported: StartSettings,
    unattended: bool,
    refusal: impl Fn(&E) -> Refusal,
    mut start: impl FnMut(StartSettings) -> Result<T, E>,
) -> Result<(T, StartSettings), E> {
    let mut left = settled.within(supported);
    let once = unattended && settled.lock().none_worked;
    let mut wide_refused = false;
    if supported.wide && !once && !settled.lock().wide_refused {
        let mut wide = StartSettings { wide: true, ..left };
        while wide.wide {
            let error = match start(wide) {
                Ok(started) => {
                    settled.lock().none_worked = false;
                    return Ok((started, wide));
                }
                Err(error) => error,
            };
            let next = match refusal(&error) {
                Refusal::Final => return Err(error),
                named => wide.without(named),
            };
            wide_refused = next == wide || !next.wide;
            wide = StartSettings {
                wide: !wide_refused,
                ..next
            };
        }
        left = wide;
    }
    let mut tried: Vec<StartSettings> = Vec::new();
    let mut refused_unnamed = false;
    let mut last_error = None;
    let mut lines = IN_ORDER.into_iter().peekable();
    while let Some(line) = lines.peek() {
        let settings = line.within(left);
        // One that lacks a setting of its line is the same as a later line.
        if settings.borderless != line.borderless
            || settings.paced != line.paced
            || tried.contains(&settings)
        {
            lines.next();
            continue;
        }
        tried.push(settings);
        let error = match start(settings) {
            Ok(started) => {
                let mut known = settled.lock();
                known.none_worked = false;
                known.wide_refused |= wide_refused;
                if refused_unnamed {
                    known.settled = Some(settings);
                }
                return Ok((started, settings));
            }
            Err(error) => error,
        };
        match refusal(&error) {
            Refusal::Unnamed if once => return Err(error),
            Refusal::Unnamed => {
                refused_unnamed = true;
                lines.next();
            }
            Refusal::Final => return Err(error),
            named => left = left.without(named),
        }
        last_error = Some(error);
    }
    settled.lock().none_worked = true;
    Err(last_error.expect("the last line is always tried"))
}

/// `DXGI_ERROR_DEVICE_REMOVED`, `_DEVICE_HUNG`, `_DEVICE_RESET` and
/// `_DRIVER_INTERNAL_ERROR`. They come through the same error as a refused
/// setting, and say nothing about it.
pub(super) fn is_device_loss(hresult: i32) -> bool {
    matches!(
        hresult as u32,
        0x887A_0005 | 0x887A_0006 | 0x887A_0007 | 0x887A_0020
    )
}
