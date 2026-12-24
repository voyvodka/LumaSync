//! Which settings a Windows capture starts with, and what is tried next when
//! Windows refuses them. docs/architecture/capture-and-pipeline.md, "A
//! setting this Windows refuses is left out".

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct StartSettings {
    /// Without the coloured frame Windows draws around a captured display.
    pub borderless: bool,
    /// At the rate the output plan asks for instead of the screen's own.
    pub paced: bool,
}

/// What a failed start says about the settings it was given.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Refusal {
    /// This Windows has no borderless capture.
    Borderless,
    /// This Windows cannot pace a capture.
    Pacing,
    /// Windows refused something and did not say what.
    Unnamed,
    /// No other settings would help: a refused display, a lost graphics device.
    Final,
}

const IN_ORDER: [StartSettings; 3] = [
    StartSettings {
        borderless: true,
        paced: true,
    },
    StartSettings {
        borderless: false,
        paced: true,
    },
    StartSettings {
        borderless: true,
        paced: false,
    },
];

const PLAIN: StartSettings = StartSettings {
    borderless: false,
    paced: false,
};

/// Starts with the best settings Windows accepts. Nothing is remembered between
/// calls, so one refusal never leaves the next start with a frame it could do
/// without.
pub(super) fn start_in_order<T, E>(
    supported: StartSettings,
    refusal: impl Fn(&E) -> Refusal,
    mut start: impl FnMut(StartSettings) -> Result<T, E>,
) -> Result<(T, StartSettings), E> {
    let mut left = supported;
    for settings in IN_ORDER {
        if (settings.borderless && !left.borderless) || (settings.paced && !left.paced) {
            continue;
        }
        let error = match start(settings) {
            Ok(started) => return Ok((started, settings)),
            Err(error) => error,
        };
        match refusal(&error) {
            Refusal::Borderless => left.borderless = false,
            Refusal::Pacing => left.paced = false,
            Refusal::Unnamed => {}
            Refusal::Final => return Err(error),
        }
    }
    start(PLAIN).map(|started| (started, PLAIN))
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

    const ALL: StartSettings = StartSettings {
        borderless: true,
        paced: true,
    };
    const FRAMED: StartSettings = StartSettings {
        borderless: false,
        paced: true,
    };
    const UNPACED: StartSettings = StartSettings {
        borderless: true,
        paced: false,
    };

    /// A Windows that accepts some settings and answers the rest with `refuses`.
    struct Script {
        supported: StartSettings,
        refuses: fn(StartSettings) -> Option<Refusal>,
    }

    type Outcome = Result<StartSettings, Refusal>;

    impl Script {
        fn run(&self) -> (Outcome, Vec<StartSettings>) {
            let mut tried = Vec::new();
            let outcome = start_in_order(
                self.supported,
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
        let rows: [Row; 11] = [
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
                &[ALL, FRAMED, UNPACED, PLAIN],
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

    /// The graphics device is lost during one start and back for the next: the
    /// failure is reported as it is, and the frame is not left on the screen.
    #[test]
    fn a_device_lost_once_does_not_leave_the_frame_on() {
        let mut healthy = false;
        let mut tried = Vec::new();
        let mut open = || {
            start_in_order(
                ALL,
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
