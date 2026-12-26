//! What the tray says is wrong, and for how long. How each light is comes from the list of lights; decided
//! here is only which of it concerns the user now, since a menu nobody opens for an hour must not say what
//! was true an hour ago. No clock and no app: every call is told the time.
//! docs/architecture/ui-and-shell.md, "The line that says what is wrong".

use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant};

use crate::lights::wire::{LightBrand, LightReason, LightRow, LightState};

/// A drop that heals within this is not said.
pub(super) const SETTLES_IN: Duration = Duration::from_secs(10);
/// How long what is said of Hue and of a WLED device stands once nothing runs: from then on nobody asks
/// them, so it may be long over.
pub(super) const NOBODY_ASKS_AFTER: Duration = Duration::from_secs(10 * 60);

/// `TRAY_LIGHT_WORDS` in `src/shared/contracts/shell.ts`: the light's word in the windows
/// (`lightViewOf`), but for one that is not reached. That is "not connected" here, which stays true while
/// nobody asks it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Word {
    NotConnected,
    OpenFailed,
    Repair,
    NoLights,
    UsedElsewhere,
    NeedsUpdate,
    Stopped,
    StreamStopped,
}

impl Word {
    /// Its key in `TrayTexts::light_words`.
    pub(super) fn key(self) -> &'static str {
        match self {
            Self::NotConnected => "notConnected",
            Self::OpenFailed => "openFailed",
            Self::Repair => "repair",
            Self::NoLights => "noLights",
            Self::UsedElsewhere => "usedElsewhere",
            Self::NeedsUpdate => "needsUpdate",
            Self::Stopped => "stopped",
            Self::StreamStopped => "streamStopped",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Wrong {
    Says(Word),
    /// Nobody has said how many LEDs it has: a line of its own, which leads to LED Setup.
    Leds,
}

/// `None` for one that is well, is on its way, or is off: switched off, or let go of by the user.
pub(super) fn wrong_with(light: &LightRow) -> Option<Wrong> {
    if !light.on {
        return None;
    }
    let word = match light.state {
        LightState::Off | LightState::Ready | LightState::Opening | LightState::Lit => return None,
        LightState::Silent | LightState::Unplugged => Word::NotConnected,
        LightState::Taken => Word::UsedElsewhere,
        LightState::Blocked => match light.reason {
            // A layout that waits for a strip: nothing to light, and nothing that is wrong.
            Some(LightReason::NoDevice) => return None,
            // Nothing the user could do about it: the pages alone say so.
            Some(LightReason::NotOffered | LightReason::Unsupported) => return None,
            Some(LightReason::SetZoneCount) => return Some(Wrong::Leds),
            Some(LightReason::NoAnswer | LightReason::Unheard | LightReason::OtherDevice) => {
                Word::NotConnected
            }
            Some(
                LightReason::PortInUse
                | LightReason::PortRefused
                | LightReason::PermissionDenied
                | LightReason::Replug
                | LightReason::AllowLocalControl
                | LightReason::SetUniverse
                | LightReason::KeychainLocked,
            ) => Word::OpenFailed,
            Some(LightReason::NeedsPairing | LightReason::PressButton) => Word::Repair,
            Some(LightReason::NoLights) => Word::NoLights,
            Some(
                LightReason::Held | LightReason::OtherApp | LightReason::SwitchOffDynamicLighting,
            ) => Word::UsedElsewhere,
            Some(LightReason::NewerVersion | LightReason::UpdateFirmware) => Word::NeedsUpdate,
            Some(LightReason::Fault) if light.brand == Some(LightBrand::HUE) => Word::StreamStopped,
            Some(LightReason::Fault | LightReason::PowerCycle) | None => Word::Stopped,
        },
    };
    Some(Wrong::Says(word))
}

/// What the line says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum What {
    Light {
        id: String,
        word: Word,
    },
    /// `None` for the strip that is connected and not in the list yet.
    Leds(Option<String>),
    CaptureStopped,
    Several(usize),
    ScreenAwaited,
    NoLight,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Said {
    pub(super) what: What,
    /// Something went wrong: the dot and the tooltip go with it. Without, the line only says why the
    /// modes are grey, or that a screen is off.
    pub(super) fault: bool,
}

/// The screen Ambilight follows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Screen {
    #[default]
    There,
    /// It is not there, as when a TV is off, and its light waits for it in the dark.
    Awaited,
    /// Its picture stopped coming. `given_up`: nothing tries to get it back.
    Stopped { given_up: bool },
}

/// The newest answer to a choice, or the end of a launch nobody waited for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Answer {
    pub(super) id: u64,
    /// The user's, from a window or from here.
    pub(super) chosen: bool,
    pub(super) off: bool,
    /// All that was asked for runs.
    pub(super) whole: bool,
    /// What the capture had to do with it.
    pub(super) screen: Screen,
}

/// A lighting snapshot, as far as it matters here.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Run {
    pub(super) runs: bool,
    /// No transaction is under way: one shows the mode as off in between.
    pub(super) idle: bool,
    pub(super) answer: Option<Answer>,
    /// It ended because its strip was unplugged.
    pub(super) unplugged: bool,
    /// The launch gave up waiting for Hue.
    pub(super) launch_gave_up: bool,
    /// The user is away. The lights are off for that, unless the user keeps them on.
    pub(super) away: bool,
    /// What runs is the light of an app, or an app keeps the lights off.
    pub(super) for_an_app: bool,
    /// An app's light is held, whether or not it runs. One whose app has closed is let go of before it ends, so
    /// one that is held and dark ended by itself.
    pub(super) held_for_an_app: bool,
}

/// What stands beside the watch when it is asked.
pub(super) struct Around<'a> {
    /// `None` until the list was read.
    pub(super) lights: Option<&'a [LightRow]>,
    /// The running mode takes its light from the screen, and no test picture is over it.
    pub(super) from_screen: bool,
    pub(super) screen: Screen,
    /// The page knows of a light, one that is not saved yet included.
    pub(super) has_a_light: bool,
    pub(super) idle: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Standing {
    /// The user turned the lights off, or they never were on.
    #[default]
    Rest,
    Runs,
    /// By itself.
    Ended(Instant),
}

#[derive(Debug, Default)]
pub(super) struct Watch {
    standing: Standing,
    /// What ran last did so for an app.
    for_an_app: bool,
    away: bool,
    /// When the user was last back.
    back: Option<Instant>,
    answered: u64,
    gave_up: bool,
    unplugged: bool,
    /// The newest choice fell short.
    refused: Option<Instant>,
    /// The screen's part in that, or in the end of a launch.
    stopped_by: Screen,
    /// Since when each light has something wrong with it.
    since: BTreeMap<String, Instant>,
    screen_since: Option<Instant>,
    /// Since when the lights are out for the user's absence. Until something runs again or the user chooses.
    put_out: Option<Instant>,
    /// Lights whose page was opened while nothing ran.
    seen: BTreeSet<String>,
    lit: bool,
    /// Since the last light went out, but for the user's own Off.
    dark: Option<Instant>,
    /// That was told.
    told: bool,
}

impl Watch {
    pub(super) fn away_is(&mut self, now: Instant, away: bool) {
        if self.away && !away {
            self.back = Some(now);
        }
        self.away = away;
    }

    pub(super) fn heard(&mut self, now: Instant, run: &Run) {
        self.away_is(now, run.away);
        let news = run.answer.filter(|answer| answer.id > self.answered);
        if let Some(answer) = news {
            self.answered = answer.id;
            let put_out = self.put_out;
            self.begin_anew();
            self.standing = match (answer.chosen, answer.off, run.runs) {
                (true, false, true) => Standing::Runs,
                (true, ..) => Standing::Rest,
                (false, ..) => Standing::Ended(now),
            };
            if answer.chosen && !answer.off && !answer.whole {
                self.refused = Some(now);
            }
            if !answer.chosen {
                // The return could not start its strip.
                self.dark = put_out;
            }
            self.stopped_by = answer.screen;
        } else if run.idle && run.for_an_app && !run.runs {
            // As good as an Off of the user's, who asked for it.
            self.begin_anew();
            self.standing = Standing::Rest;
        } else if run.idle {
            match (self.standing, run.runs) {
                (Standing::Runs, true) => {}
                (_, true) => {
                    self.begin_anew();
                    self.standing = Standing::Runs;
                }
                (Standing::Runs, false) => {
                    let app_closed = self.for_an_app && !run.held_for_an_app;
                    let put_out = (run.away || app_closed) && !run.unplugged;
                    self.standing = if put_out {
                        self.begin_anew();
                        self.put_out = run.away.then_some(now);
                        Standing::Rest
                    } else {
                        Standing::Ended(now)
                    };
                }
                // Put out for the user's absence, and the strip did not come back after it.
                (Standing::Rest, false) if run.unplugged && !self.unplugged => {
                    self.standing = Standing::Ended(now);
                    self.dark = self.put_out;
                }
                (Standing::Rest | Standing::Ended(_), false) => {}
            }
        }
        if run.idle {
            self.unplugged = run.unplugged;
        }
        if run.launch_gave_up && !self.gave_up && !run.runs {
            self.refused = Some(now);
        }
        self.gave_up = run.launch_gave_up;
        // Within a turn the light that is on can be an app's no more, or not yet.
        if run.runs && run.idle {
            self.for_an_app = run.for_an_app;
        }
        if self.standing == Standing::Rest {
            self.dark = None;
        }
    }

    fn begin_anew(&mut self) {
        self.refused = None;
        self.stopped_by = Screen::There;
        self.seen.clear();
        self.put_out = None;
        self.dark = None;
        self.told = false;
    }

    pub(super) fn listed(&mut self, now: Instant, lights: &[LightRow]) {
        let wrong = lights.iter().filter(|light| wrong_with(light).is_some());
        self.since = wrong
            .map(|light| {
                let since = self.since.get(&light.id).copied().unwrap_or(now);
                (light.id.clone(), since)
            })
            .collect();
    }

    pub(super) fn screen_is(&mut self, now: Instant, screen: Screen) {
        self.screen_since = match screen {
            Screen::There => None,
            _ => self.screen_since.or(Some(now)),
        };
    }

    /// The user is on that light's page, which says more. While a mode runs the line stands: it is asked
    /// for, and still true.
    pub(super) fn page_opened(&mut self, id: &str) {
        if self.standing != Standing::Runs {
            self.seen.insert(id.to_string());
        }
    }

    /// The line that leads to Lights was pressed: what the choice or the launch lacked is seen.
    pub(super) fn lights_opened(&mut self) {
        if self.standing != Standing::Runs {
            self.stopped_by = Screen::There;
        }
    }

    /// Since when nothing runs that should. `None` while something does, and at rest.
    fn nothing_runs_since(&self) -> Option<Instant> {
        match self.standing {
            Standing::Runs => None,
            Standing::Ended(at) => Some(at),
            Standing::Rest => self.refused,
        }
    }

    /// A choice that failed is explained at once: nobody waits for that to heal.
    fn is_settled(&self, now: Instant, since: Instant) -> bool {
        let explains = self.refused.is_some_and(|at| since <= at + SETTLES_IN);
        explains || now >= since + SETTLES_IN
    }

    fn concerns(&self, now: Instant, light: &LightRow) -> bool {
        let Some(since) = self.since.get(&light.id).copied() else {
            return false;
        };
        if self.standing == Standing::Runs {
            return self.is_settled(now, since);
        }
        let Some(ended) = self.nothing_runs_since() else {
            return false;
        };
        let unasked = matches!(light.brand, Some(LightBrand::HUE | LightBrand::WLED));
        // One that went later did so with the lights off, which is nobody's trouble.
        since <= ended + SETTLES_IN
            && !self.seen.contains(&light.id)
            && !(unasked && now >= ended + NOBODY_ASKS_AFTER)
            && self.is_settled(now, since)
    }

    fn faults(&self, now: Instant, around: &Around) -> Vec<What> {
        let lights = around.lights.unwrap_or_default().iter();
        let mut faults: Vec<What> = lights
            .filter(|light| self.concerns(now, light))
            .filter_map(|light| {
                let id = light.id.clone();
                Some(match wrong_with(light)? {
                    Wrong::Says(word) => What::Light { id, word },
                    // Nothing broke, unless a press has just failed for it.
                    Wrong::Leds if self.standing != Standing::Rest => return None,
                    Wrong::Leds => What::Leds(Some(id)),
                })
            })
            .collect();
        if matches!(self.screen(now, around), Screen::Stopped { .. }) {
            faults.push(What::CaptureStopped);
        }
        faults
    }

    /// What the screen keeps from the lights now, once it is more than a moment.
    fn screen(&self, now: Instant, around: &Around) -> Screen {
        if self.standing != Standing::Runs {
            let said = self.nothing_runs_since().is_some();
            return if said { self.stopped_by } else { Screen::There };
        }
        match (around.screen, self.screen_since) {
            // The list of displays waits its own ten seconds before it says so.
            (Screen::Awaited, _) if around.from_screen => Screen::Awaited,
            (stopped, Some(since)) if around.from_screen && self.is_settled(now, since) => stopped,
            _ => Screen::There,
        }
    }

    pub(super) fn says(&self, now: Instant, around: &Around) -> Option<Said> {
        let mut faults = self.faults(now, around);
        let fault = |what| Some(Said { what, fault: true });
        match faults.len() {
            0 => {}
            1 => return faults.pop().and_then(fault),
            several => return fault(What::Several(several)),
        }
        if self.screen(now, around) == Screen::Awaited {
            return Some(Said {
                what: What::ScreenAwaited,
                fault: false,
            });
        }
        let what = self.not_set_up(now, around)?;
        Some(Said { what, fault: false })
    }

    /// Why every mode is grey while nothing runs, or why what runs leaves a light out.
    fn not_set_up(&self, now: Instant, around: &Around) -> Option<What> {
        let lights = around.lights?;
        let needs_leds = |light: &&LightRow| wrong_with(light) == Some(Wrong::Leds);
        if self.standing == Standing::Runs {
            let mut left_out = lights.iter().filter(needs_leds);
            let light = left_out.find(|light| self.concerns(now, light))?;
            return Some(What::Leds(Some(light.id.clone())));
        }
        if !around.idle {
            return None;
        }
        // One this build does not drive takes no light either.
        let could_be_lit = |light: &LightRow| {
            use LightReason::{NewerVersion, NoDevice, NotOffered};
            !matches!(light.reason, Some(NoDevice | NewerVersion | NotOffered))
        };
        if !lights.iter().any(could_be_lit) {
            // One that was connected takes over the layout that waits for it.
            let laid_out = lights.iter().any(|light| light.layout.is_some());
            return match around.has_a_light {
                false => Some(What::NoLight),
                true => (!laid_out).then_some(What::Leds(None)),
            };
        }
        let light = lights.iter().find(needs_leds)?;
        Some(What::Leds(Some(light.id.clone())))
    }

    /// Whether any light gets light, by the list and by what the screen gives. Worked out before `says` is
    /// asked whether the room went dark.
    pub(super) fn is_lit(&mut self, now: Instant, around: &Around) -> bool {
        let mut lights = around.lights.unwrap_or_default().iter();
        let sent = lights.any(|light| light.state == LightState::Lit);
        let screen = self.screen(now, around);
        let lit = sent && screen == Screen::There;
        if lit {
            self.dark = None;
            self.told = false;
        } else if self.lit && self.standing != Standing::Rest {
            let since = self.screen_since.filter(|_| sent);
            self.dark = Some(since.unwrap_or(now));
        }
        self.lit = lit;
        lit
    }

    /// The room went dark by itself and nothing came back: once for each time. Not for a screen that is
    /// off, one of several lights, or a choice that failed, which has a message of its own. What went in the
    /// user's absence is told after it, once the return has had its time to bring it back, and what was put
    /// out for it once the wait for its strip is over.
    pub(super) fn went_dark(&mut self, now: Instant, around: &Around) -> bool {
        let Some(since) = self.dark.filter(|_| !self.told && around.idle) else {
            return false;
        };
        let by_a_choice = self.refused.is_some_and(|at| since <= at + SETTLES_IN);
        let waits = self.screen(now, around) == Screen::Awaited;
        let seen_since = self.back.map_or(since, |back| back.max(since));
        if self.away || now < seen_since + SETTLES_IN || by_a_choice || waits {
            return false;
        }
        let of_a_light = |what: &What| !matches!(what, What::CaptureStopped);
        let given_up = around.screen == Screen::Stopped { given_up: true };
        let gone = self
            .faults(now, around)
            .iter()
            .any(|what| of_a_light(what) || given_up);
        self.told |= gone;
        gone
    }

    /// When time alone may change what is said.
    pub(super) fn looks_again_at(&self, now: Instant) -> Option<Instant> {
        let settles = self.since.values().copied().chain(self.screen_since);
        let settles = settles.chain(self.dark).chain(self.back);
        let settles = settles.map(|since| since + SETTLES_IN);
        let lapses = self.nothing_runs_since().map(|at| at + NOBODY_ASKS_AFTER);
        settles.chain(lapses).filter(|at| *at > now).min()
    }
}

#[cfg(test)]
#[path = "trouble_tests.rs"]
pub(in crate::tray) mod tests;
