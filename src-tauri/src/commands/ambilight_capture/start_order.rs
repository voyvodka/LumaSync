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
    #[cfg(test)]
    pub(super) const ALL: Self = IN_ORDER[0];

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

    #[cfg(test)]
    pub(super) fn refuses_wide(&self) -> bool {
        self.lock().wide_refused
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

/// A capture start on a Windows that refuses borderless capture.
#[cfg(test)]
pub(crate) fn start_with_a_refusal() {
    let _ = start_in_order(
        &SETTLED,
        IN_ORDER[0],
        false,
        |()| Refusal::Unnamed,
        |settings| if settings.borderless { Err(()) } else { Ok(()) },
    );
}

#[cfg(test)]
pub(crate) fn refused_settings_are_known() -> bool {
    SETTLED.lock().settled.is_some()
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

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: StartSettings = StartSettings::ALL;
    const FRAMED: StartSettings = StartSettings {
        borderless: false,
        ..ALL
    };
    const UNPACED: StartSettings = StartSettings {
        paced: false,
        ..ALL
    };
    const PLAIN: StartSettings = StartSettings {
        borderless: false,
        paced: false,
        ..ALL
    };
    const BARE: StartSettings = StartSettings {
        pointerless: false,
        ..PLAIN
    };
    const POINTED: StartSettings = StartSettings {
        pointerless: false,
        ..ALL
    };
    const WIDE: StartSettings = StartSettings { wide: true, ..ALL };

    /// A Windows that accepts some settings and answers the rest with `refuses`.
    struct Script {
        supported: StartSettings,
        refuses: fn(StartSettings) -> Option<Refusal>,
    }

    type Outcome = Result<StartSettings, Refusal>;

    impl Script {
        fn run(&self) -> (Outcome, Vec<StartSettings>) {
            self.run_after(&Settled::new())
        }

        fn run_after(&self, settled: &Settled) -> (Outcome, Vec<StartSettings>) {
            self.run_for(settled, false)
        }

        fn run_for(&self, settled: &Settled, unattended: bool) -> (Outcome, Vec<StartSettings>) {
            let mut tried = Vec::new();
            let outcome = start_in_order(
                settled,
                self.supported,
                unattended,
                |refusal: &Refusal| *refusal,
                |settings| {
                    tried.push(settings);
                    (self.refuses)(settings).map_or(Ok(()), Err)
                },
            );
            (outcome.map(|((), settings)| settings), tried)
        }
    }

    #[test]
    fn what_windows_refuses_decides_what_is_tried_next() {
        type Row = (
            &'static str,
            StartSettings,
            fn(StartSettings) -> Option<Refusal>,
            Outcome,
            &'static [StartSettings],
        );
        let rows: [Row; 15] = [
            ("nothing refused", ALL, |_| None, Ok(ALL), &[ALL]),
            (
                "no pacing before Windows 11 24H2",
                UNPACED,
                |s| s.paced.then_some(Refusal::Pacing),
                Ok(UNPACED),
                &[UNPACED],
            ),
            (
                "pacing missing although the system said otherwise",
                ALL,
                |s| s.paced.then_some(Refusal::Pacing),
                Ok(UNPACED),
                &[ALL, UNPACED],
            ),
            (
                "no borderless capture on Windows 10",
                PLAIN,
                |s| (s.borderless || s.paced).then_some(Refusal::Unnamed),
                Ok(PLAIN),
                &[PLAIN],
            ),
            (
                "borderless missing although the system said otherwise",
                ALL,
                |s| s.borderless.then_some(Refusal::Borderless),
                Ok(FRAMED),
                &[ALL, FRAMED],
            ),
            (
                "borderless refused with an unknown error keeps the pacing",
                ALL,
                |s| s.borderless.then_some(Refusal::Unnamed),
                Ok(FRAMED),
                &[ALL, FRAMED],
            ),
            (
                "borderless refused where there is no pacing",
                UNPACED,
                |s| s.borderless.then_some(Refusal::Unnamed),
                Ok(PLAIN),
                &[UNPACED, PLAIN],
            ),
            (
                "pacing refused with an unknown error does not cost the frame",
                ALL,
                |s| s.paced.then_some(Refusal::Unnamed),
                Ok(UNPACED),
                &[ALL, FRAMED, UNPACED],
            ),
            (
                "both refused with an unknown error",
                ALL,
                |s| (s.borderless || s.paced).then_some(Refusal::Unnamed),
                Ok(PLAIN),
                &[ALL, FRAMED, UNPACED, PLAIN],
            ),
            (
                "every start refused ends with the refusal",
                ALL,
                |_| Some(Refusal::Unnamed),
                Err(Refusal::Unnamed),
                &[ALL, FRAMED, UNPACED, PLAIN, BARE],
            ),
            (
                "an old Windows 10 without any of the settings",
                BARE,
                |s| (s != BARE).then_some(Refusal::Unnamed),
                Ok(BARE),
                &[BARE],
            ),
            (
                "a Windows that keeps the pointer in the picture",
                POINTED,
                |s| s.pointerless.then_some(Refusal::Pointer),
                Ok(POINTED),
                &[POINTED],
            ),
            (
                "the pointer's setting missing although the system said otherwise",
                ALL,
                |s| s.pointerless.then_some(Refusal::Pointer),
                Ok(POINTED),
                &[ALL, POINTED],
            ),
            (
                "the pointer's setting refused with an unknown error",
                ALL,
                |s| s.pointerless.then_some(Refusal::Unnamed),
                Ok(BARE),
                &[ALL, FRAMED, UNPACED, PLAIN, BARE],
            ),
            (
                "a refused display is asked for once",
                ALL,
                |_| Some(Refusal::Final),
                Err(Refusal::Final),
                &[ALL],
            ),
        ];
        for (name, supported, refuses, outcome, tried) in rows {
            let script = Script { supported, refuses };
            assert_eq!(script.run(), (outcome, tried.to_vec()), "{name}");
        }
    }

    #[test]
    fn a_display_in_hdr_is_asked_for_in_floating_point_once_and_then_as_any_other() {
        type Row = (
            &'static str,
            StartSettings,
            fn(StartSettings) -> Option<Refusal>,
            Outcome,
            &'static [StartSettings],
            // Tried by the next start.
            &'static [StartSettings],
        );
        const PLAIN_WIDE: StartSettings = StartSettings {
            wide: true,
            ..PLAIN
        };
        const FRAMED_WIDE: StartSettings = StartSettings {
            wide: true,
            ..FRAMED
        };
        let rows: [Row; 8] = [
            (
                "nothing refused",
                WIDE,
                |_| None,
                Ok(WIDE),
                &[WIDE],
                &[WIDE],
            ),
            (
                "Windows 10 lacks the other settings and not this one",
                PLAIN_WIDE,
                |_| None,
                Ok(PLAIN_WIDE),
                &[PLAIN_WIDE],
                &[PLAIN_WIDE],
            ),
            (
                "the card cannot make it small",
                WIDE,
                |s| s.wide.then_some(Refusal::Wide),
                Ok(ALL),
                &[WIDE, ALL],
                &[ALL],
            ),
            (
                "refused without a name",
                WIDE,
                |s| s.wide.then_some(Refusal::Unnamed),
                Ok(ALL),
                &[WIDE, ALL],
                &[ALL],
            ),
            (
                "another setting refused by its name costs that one alone",
                WIDE,
                |s| s.borderless.then_some(Refusal::Borderless),
                Ok(FRAMED_WIDE),
                &[WIDE, FRAMED_WIDE],
                &[WIDE, FRAMED_WIDE],
            ),
            (
                "another setting refused without its name",
                WIDE,
                |s| s.borderless.then_some(Refusal::Unnamed),
                Ok(FRAMED),
                &[WIDE, ALL, FRAMED],
                &[FRAMED],
            ),
            (
                "every start refused says nothing about it",
                WIDE,
                |_| Some(Refusal::Unnamed),
                Err(Refusal::Unnamed),
                &[WIDE, ALL, FRAMED, UNPACED, PLAIN, BARE],
                &[WIDE, ALL, FRAMED, UNPACED, PLAIN, BARE],
            ),
            (
                "a refused display is asked for once",
                WIDE,
                |_| Some(Refusal::Final),
                Err(Refusal::Final),
                &[WIDE],
                &[WIDE],
            ),
        ];
        for (name, supported, refuses, outcome, tried, tried_next) in rows {
            let script = Script { supported, refuses };
            let settled = Settled::new();
            assert_eq!(
                script.run_after(&settled),
                (outcome, tried.to_vec()),
                "{name}"
            );
            assert_eq!(
                script.run_after(&settled),
                (outcome, tried_next.to_vec()),
                "{name}, the next start"
            );
            settled.forget();
            assert_eq!(script.run_after(&settled).1, tried, "{name}, forgotten");
        }
    }

    #[test]
    fn a_picture_that_could_not_be_used_leaves_the_next_starts_in_8_bits() {
        let healthy = Script {
            supported: WIDE,
            refuses: |_| None,
        };
        let settled = Settled::new();
        settled.refuse_wide();
        assert!(settled.refuses_wide());
        assert_eq!(healthy.run_after(&settled), (Ok(ALL), vec![ALL]));
        settled.forget();
        assert_eq!(healthy.run_after(&settled), (Ok(WIDE), vec![WIDE]));
        settled.refuse_wide();
        settled.allow_wide();
        assert_eq!(healthy.run_after(&settled), (Ok(WIDE), vec![WIDE]));
    }

    /// The graphics device is lost during one start and back for the next: the
    /// failure is reported as it is, and the frame is not left on the screen.
    #[test]
    fn a_device_lost_once_does_not_leave_the_frame_on() {
        let settled = Settled::new();
        let mut healthy = false;
        let mut tried = Vec::new();
        let mut open = || {
            start_in_order(
                &settled,
                ALL,
                false,
                |hresult: &i32| {
                    if is_device_loss(*hresult) {
                        Refusal::Final
                    } else {
                        Refusal::Unnamed
                    }
                },
                |settings| {
                    tried.push(settings);
                    if std::mem::replace(&mut healthy, true) {
                        Ok(())
                    } else {
                        Err(0x887A_0005_u32 as i32)
                    }
                },
            )
        };
        assert_eq!(open(), Err(0x887A_0005_u32 as i32));
        assert_eq!(open(), Ok(((), ALL)));
        assert_eq!(tried, [ALL, ALL]);
    }

    #[test]
    fn a_refusal_is_asked_for_once_until_it_is_forgotten() {
        let settled = Settled::new();
        let framed_only = Script {
            supported: ALL,
            refuses: |s| s.borderless.then_some(Refusal::Unnamed),
        };
        assert_eq!(
            framed_only.run_after(&settled),
            (Ok(FRAMED), vec![ALL, FRAMED])
        );
        assert_eq!(framed_only.run_after(&settled), (Ok(FRAMED), vec![FRAMED]));

        // What the first start settled for is refused too: it goes on from there.
        let nothing = Script {
            supported: ALL,
            refuses: |s| (s.borderless || s.paced).then_some(Refusal::Unnamed),
        };
        assert_eq!(
            nothing.run_after(&settled),
            (Ok(PLAIN), vec![FRAMED, PLAIN])
        );
        assert_eq!(nothing.run_after(&settled), (Ok(PLAIN), vec![PLAIN]));

        let healthy = Script {
            supported: ALL,
            refuses: |_| None,
        };
        assert_eq!(healthy.run_after(&settled), (Ok(PLAIN), vec![PLAIN]));
        settled.forget();
        assert_eq!(healthy.run_after(&settled), (Ok(ALL), vec![ALL]));
    }

    /// A start that failed whatever it was given, and one that lost its device on
    /// the way, leave the next one to ask for everything.
    #[test]
    fn a_start_that_never_worked_is_not_remembered() {
        for refuses in [
            (|_| Some(Refusal::Unnamed)) as fn(StartSettings) -> Option<Refusal>,
            |s| {
                Some(if s.borderless {
                    Refusal::Unnamed
                } else {
                    Refusal::Final
                })
            },
        ] {
            let settled = Settled::new();
            let failing = Script {
                supported: ALL,
                refuses,
            };
            assert!(failing.run_after(&settled).0.is_err());
            let healthy = Script {
                supported: ALL,
                refuses: |_| None,
            };
            assert_eq!(healthy.run_after(&settled), (Ok(ALL), vec![ALL]));
        }
    }

    #[test]
    fn once_every_setting_was_refused_a_start_nobody_asked_for_tries_one() {
        let refusing = Script {
            supported: ALL,
            refuses: |_| Some(Refusal::Unnamed),
        };
        let settled = Settled::new();
        let every = vec![ALL, FRAMED, UNPACED, PLAIN, BARE];
        let refused = |tried: &[StartSettings]| (Err(Refusal::Unnamed), tried.to_vec());
        assert_eq!(refusing.run_for(&settled, true), refused(&every));
        for _ in 0..3 {
            assert_eq!(refusing.run_for(&settled, true), refused(&[ALL]));
        }
        assert_eq!(refusing.run_for(&settled, false), refused(&every));

        // A refusal that names its setting leaves nothing behind.
        let unpaced = Script {
            supported: ALL,
            refuses: |s| s.paced.then_some(Refusal::Pacing),
        };
        assert_eq!(
            unpaced.run_for(&settled, true),
            (Ok(UNPACED), vec![ALL, UNPACED])
        );
        assert_eq!(refusing.run_for(&settled, true), refused(&every));

        settled.forget();
        assert_eq!(refusing.run_for(&settled, true), refused(&every));

        let in_hdr = Script {
            supported: WIDE,
            ..refusing
        };
        assert_eq!(in_hdr.run_for(&settled, true), refused(&[ALL]));
    }

    #[test]
    fn a_setting_left_out_was_refused_only_where_windows_has_it() {
        assert_eq!(left_out(true, true), None);
        assert_eq!(left_out(true, false), Some(LeftOut::Refused));
        assert_eq!(left_out(false, false), Some(LeftOut::Unsupported));
    }

    #[test]
    fn only_a_lost_device_reads_as_one() {
        for lost in [0x887A_0005_u32, 0x887A_0006, 0x887A_0007, 0x887A_0020] {
            assert!(is_device_loss(lost as i32), "{lost:#x}");
        }
        // E_ACCESSDENIED, E_INVALIDARG, E_NOINTERFACE, DXGI_ERROR_ACCESS_LOST.
        for other in [0x8007_0005_u32, 0x8007_0057, 0x8000_4002, 0x887A_0026] {
            assert!(!is_device_loss(other as i32), "{other:#x}");
        }
    }
}
