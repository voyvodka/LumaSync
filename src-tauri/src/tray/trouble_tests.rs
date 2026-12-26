use serde_json::Value;

use super::*;
use crate::lights::wire::LightHardware;

pub(in crate::tray) fn light(id: &str, brand: LightBrand, state: LightState) -> LightRow {
    LightRow {
        id: id.into(),
        brand: Some(brand),
        name: None,
        device_name: None,
        address: Some("COM7".into()),
        on: true,
        enabled: true,
        state,
        reason: None,
        detail: None,
        layout: None,
        tape: None,
        hardware: LightHardware::default(),
        device_zones: None,
        after_off: None,
        firmware: None,
        device: None,
    }
}

fn strip(state: LightState) -> LightRow {
    light("strip", LightBrand::LUMASYNC, state)
}

fn hue(state: LightState) -> LightRow {
    light("hue", LightBrand::HUE, state)
}

const SECOND: Duration = Duration::from_secs(1);
const MINUTE: Duration = Duration::from_secs(60);

/// The watch with the clock in hand.
struct Tray {
    watch: Watch,
    now: Instant,
    lights: Vec<LightRow>,
    screen: Screen,
    from_screen: bool,
    run: Run,
    answers: u64,
    messages: usize,
}

impl Tray {
    fn with(lights: &[LightRow]) -> Self {
        let mut tray = Self {
            watch: Watch::default(),
            now: Instant::now(),
            lights: Vec::new(),
            screen: Screen::There,
            from_screen: true,
            run: Run {
                idle: true,
                ..Run::default()
            },
            answers: 0,
            messages: 0,
        };
        tray.lights_are(lights);
        tray
    }

    /// A user who chose Ambilight, with every light lit.
    fn running(lights: &[LightRow]) -> Self {
        let mut tray = Self::with(lights);
        tray.chooses(true, true);
        tray
    }

    fn ask<T>(&mut self, ask: impl FnOnce(&mut Watch, Instant, &Around) -> T) -> T {
        let around = Around {
            lights: Some(&self.lights),
            from_screen: self.from_screen,
            screen: self.screen,
            has_a_light: !self.lights.is_empty(),
            idle: self.run.idle,
        };
        ask(&mut self.watch, self.now, &around)
    }

    fn look(&mut self) {
        self.ask(|watch, now, around| watch.is_lit(now, around));
        if self.ask(|watch, now, around| watch.went_dark(now, around)) {
            self.messages += 1;
        }
    }

    fn lights_are(&mut self, lights: &[LightRow]) {
        self.lights = lights.to_vec();
        self.watch.listed(self.now, lights);
        self.look();
    }

    fn screen_is(&mut self, screen: Screen) {
        self.screen = screen;
        self.watch.screen_is(self.now, screen);
        self.look();
    }

    fn heard(&mut self, change: impl FnOnce(&mut Run)) {
        change(&mut self.run);
        self.watch.heard(self.now, &self.run);
        self.look();
    }

    /// `runs`: something runs afterwards, the mode from before or the new one.
    fn chooses(&mut self, runs: bool, whole: bool) {
        self.answers += 1;
        let answer = Answer {
            id: self.answers,
            chosen: true,
            off: false,
            whole,
            screen: Screen::There,
        };
        self.heard(|run| {
            run.runs = runs;
            run.answer = Some(answer);
        });
    }

    fn app_runs(&mut self) {
        self.heard(|run| (run.runs, run.for_an_app, run.held_for_an_app) = (true, true, true));
    }

    /// The end of a wait nobody asked for just now.
    fn fails_by_itself(&mut self) {
        self.answers += 1;
        let answer = Answer {
            id: self.answers,
            chosen: false,
            off: false,
            whole: false,
            screen: Screen::There,
        };
        self.heard(|run| run.answer = Some(answer));
    }

    fn turns_off(&mut self) {
        self.answers += 1;
        let answer = Answer {
            id: self.answers,
            chosen: true,
            off: true,
            whole: true,
            screen: Screen::There,
        };
        self.heard(|run| {
            run.runs = false;
            run.answer = Some(answer);
        });
    }

    /// Time alone, as the tray's own clock looks again.
    fn after(&mut self, wait: Duration) -> &mut Self {
        let until = self.now + wait;
        while let Some(at) = self
            .watch
            .looks_again_at(self.now)
            .filter(|at| *at <= until)
        {
            self.now = at;
            self.look();
        }
        self.now = until;
        self.look();
        self
    }

    fn line(&mut self) -> Option<What> {
        self.ask(|watch, now, around| watch.says(now, around))
            .map(|said| said.what)
    }

    /// The line is there, and is one that asks for the dot.
    fn dot(&mut self) -> bool {
        self.ask(|watch, now, around| watch.says(now, around))
            .is_some_and(|said| said.fault)
    }

    fn lit(&mut self) -> bool {
        self.ask(|watch, now, around| watch.is_lit(now, around))
    }
}

fn says(id: &str, word: Word) -> Option<What> {
    let id = id.into();
    Some(What::Light { id, word })
}

/// `trayWords.parity.json` holds it to `lightViewOf`, which every window goes by.
#[test]
fn a_light_has_the_word_the_windows_give_it_but_for_one_that_is_not_reached() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../src/features/tray/__tests__/fixtures/trayWords.parity.json"
    ))
    .unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let brand = LightBrand::named(case["brand"].as_str().unwrap()).unwrap();
        let mut states = [
            LightState::Off,
            LightState::Ready,
            LightState::Opening,
            LightState::Lit,
            LightState::Silent,
            LightState::Unplugged,
            LightState::Taken,
            LightState::Blocked,
        ]
        .into_iter();
        let named = |state: &LightState| serde_json::to_value(state).unwrap() == case["state"];
        let mut row = light("a", brand, states.find(named).expect("a state of the wire"));
        row.on = case["on"].as_bool().unwrap();
        row.reason = [
            LightReason::NoAnswer,
            LightReason::PortInUse,
            LightReason::PortRefused,
            LightReason::PermissionDenied,
            LightReason::Replug,
            LightReason::NoDevice,
            LightReason::SetZoneCount,
            LightReason::NeedsPairing,
            LightReason::NoLights,
            LightReason::Held,
            LightReason::OtherApp,
            LightReason::NewerVersion,
            LightReason::NotOffered,
            LightReason::Unheard,
            LightReason::PressButton,
            LightReason::AllowLocalControl,
            LightReason::UpdateFirmware,
            LightReason::PowerCycle,
            LightReason::SetUniverse,
            LightReason::SwitchOffDynamicLighting,
            LightReason::AllowInFirewall,
            LightReason::OtherDevice,
            LightReason::Unsupported,
            LightReason::KeychainLocked,
            LightReason::Fault,
        ]
        .into_iter()
        .find(|reason| serde_json::to_value(reason).unwrap() == case["reason"]);
        let word = match wrong_with(&row) {
            None => Value::Null,
            Some(Wrong::Leds) => "leds".into(),
            Some(Wrong::Says(word)) => word.key().into(),
        };
        assert_eq!(word, case["word"], "{case}");
    }
}

#[test]
fn a_drop_that_heals_within_ten_seconds_is_never_said() {
    let mut tray = Tray::running(&[strip(LightState::Lit), hue(LightState::Lit)]);
    tray.lights_are(&[strip(LightState::Lit), hue(LightState::Silent)]);
    assert_eq!(tray.after(9 * SECOND).line(), None);
    tray.lights_are(&[strip(LightState::Lit), hue(LightState::Lit)]);
    assert_eq!(tray.after(9 * SECOND).line(), None);

    // The ten seconds begin again with the next drop.
    tray.lights_are(&[strip(LightState::Lit), hue(LightState::Silent)]);
    assert_eq!(tray.after(9 * SECOND).line(), None);
    assert_eq!(tray.after(SECOND).line(), says("hue", Word::NotConnected));
    assert!(tray.dot() && tray.lit());

    // While the mode runs it stands for as long as it is so: the light is asked for.
    assert_eq!(
        tray.after(60 * MINUTE).line(),
        says("hue", Word::NotConnected)
    );
    tray.watch.page_opened("hue");
    assert_eq!(tray.line(), says("hue", Word::NotConnected));
    tray.lights_are(&[strip(LightState::Lit), hue(LightState::Lit)]);
    assert_eq!(tray.line(), None);
    assert_eq!(tray.messages, 0, "one of several lights");
}

#[test]
fn turning_the_lights_off_clears_the_line_and_a_strip_unplugged_then_raises_none() {
    let mut tray = Tray::running(&[strip(LightState::Lit), hue(LightState::Taken)]);
    assert_eq!(
        tray.after(10 * SECOND).line(),
        says("hue", Word::UsedElsewhere)
    );

    tray.turns_off();
    tray.lights_are(&[strip(LightState::Ready), hue(LightState::Taken)]);
    assert_eq!(tray.line(), None);
    tray.lights_are(&[strip(LightState::Unplugged), hue(LightState::Taken)]);
    assert_eq!(tray.after(MINUTE).line(), None);
    assert!(!tray.dot() && !tray.lit());
    assert_eq!(tray.messages, 0);
}

/// Nobody waits for it to heal, so it is not kept back.
#[test]
fn a_choice_that_failed_is_explained_at_once() {
    // Nothing runs afterwards.
    let mut tray = Tray::with(&[strip(LightState::Unplugged)]);
    assert_eq!(tray.after(MINUTE).line(), None, "nobody asked for it");
    tray.chooses(false, false);
    assert_eq!(tray.line(), says("strip", Word::NotConnected));
    assert!(tray.dot() && !tray.lit());

    // It runs without one of its lights.
    let mut tray = Tray::with(&[strip(LightState::Lit), hue(LightState::Silent)]);
    tray.chooses(true, false);
    assert_eq!(tray.line(), says("hue", Word::NotConnected));

    // What it lacked is in the list only a moment later.
    let mut tray = Tray::with(&[strip(LightState::Lit), hue(LightState::Opening)]);
    tray.chooses(true, false);
    assert_eq!(tray.line(), None);
    tray.after(SECOND / 4);
    tray.lights_are(&[strip(LightState::Lit), hue(LightState::Blocked)]);
    assert_eq!(tray.line(), says("hue", Word::Stopped));

    // A drop an hour later is a drop.
    tray.lights_are(&[strip(LightState::Lit), hue(LightState::Lit)]);
    tray.after(60 * MINUTE);
    tray.lights_are(&[strip(LightState::Unplugged), hue(LightState::Lit)]);
    assert_eq!(tray.after(9 * SECOND).line(), None);
}

/// Each way the line of a mode that is over goes by itself.
#[test]
fn with_nothing_running_the_line_goes_once_it_may_be_old() {
    let over = |gone: LightRow| {
        let mut tray = Tray::running(&[light(&gone.id, gone.brand.unwrap(), LightState::Lit)]);
        tray.after(MINUTE);
        tray.lights_are(std::slice::from_ref(&gone));
        tray.heard(|run| (run.runs, run.unplugged) = (false, true));
        assert_eq!(tray.after(9 * SECOND).line(), None);
        assert!(tray.after(SECOND).line().is_some() && tray.dot());
        tray
    };
    let wled = |state| light("wled", LightBrand::WLED, state);

    for gone in [hue(LightState::Silent), wled(LightState::Silent)] {
        let mut tray = over(gone);
        assert!(tray.after(9 * MINUTE).line().is_some());
        assert_eq!(tray.after(MINUTE).line(), None, "nobody has asked it since");
        assert!(!tray.dot());
    }
    // A strip's port is watched all the time.
    let mut tray = over(strip(LightState::Unplugged));
    assert!(tray.after(60 * MINUTE).line().is_some());
    // It is back: and what becomes of it now is nobody's trouble.
    tray.lights_are(&[strip(LightState::Ready)]);
    assert_eq!(tray.line(), None);
    tray.lights_are(&[strip(LightState::Unplugged)]);
    assert_eq!(tray.after(MINUTE).line(), None);

    let mut tray = over(strip(LightState::Unplugged));
    tray.watch.page_opened("strip");
    assert_eq!(tray.line(), None, "its page was opened");
    tray.chooses(false, false);
    assert!(tray.line().is_some(), "the next choice lacks it again");

    let mut tray = over(strip(LightState::Unplugged));
    tray.chooses(true, true);
    tray.lights_are(&[strip(LightState::Lit)]);
    assert_eq!(tray.line(), None, "the next choice runs");
}

#[test]
fn several_are_one_line() {
    let mut tray = Tray::running(&[strip(LightState::Lit), hue(LightState::Lit)]);
    tray.lights_are(&[strip(LightState::Unplugged), hue(LightState::Silent)]);
    assert_eq!(tray.after(10 * SECOND).line(), Some(What::Several(2)));
    tray.lights_are(&[strip(LightState::Lit), hue(LightState::Silent)]);
    assert_eq!(tray.line(), says("hue", Word::NotConnected));
}

/// It is no fault: a TV is switched off every night.
#[test]
fn a_screen_that_is_off_is_waited_for_without_a_dot_or_a_message() {
    let mut tray = Tray::running(&[strip(LightState::Lit)]);
    tray.screen_is(Screen::Awaited);
    assert_eq!(tray.line(), Some(What::ScreenAwaited));
    assert!(!tray.dot() && !tray.lit());
    tray.after(60 * MINUTE);
    assert_eq!(tray.messages, 0);

    // With a light that is gone as well there is something to do, and still nothing to tell.
    tray.lights_are(&[strip(LightState::Lit), hue(LightState::Taken)]);
    assert_eq!(
        tray.after(10 * SECOND).line(),
        says("hue", Word::UsedElsewhere)
    );
    assert_eq!(tray.messages, 0);

    tray.screen_is(Screen::There);
    assert!(tray.lit());

    // Solid does not look at it.
    tray.from_screen = false;
    tray.screen_is(Screen::Awaited);
    assert!(tray.lit());
}

#[test]
fn a_picture_that_stopped_is_said_and_told_only_once_nothing_tries_for_it() {
    let mut tray = Tray::running(&[strip(LightState::Lit)]);
    tray.screen_is(Screen::Stopped { given_up: false });
    assert!(tray.after(9 * SECOND).line().is_none() && tray.lit());
    assert_eq!(tray.after(SECOND).line(), Some(What::CaptureStopped));
    assert!(tray.dot() && !tray.lit());
    tray.after(3 * MINUTE);
    assert_eq!(tray.messages, 0, "it is still tried");

    tray.screen_is(Screen::Stopped { given_up: true });
    assert_eq!(tray.messages, 1);
    tray.after(MINUTE);
    assert_eq!(tray.messages, 1);

    tray.screen_is(Screen::There);
    assert!(tray.line().is_none() && tray.lit());
}

/// The launch that never saw the screen ends by itself; a choice that needed it fails.
#[test]
fn a_start_the_screen_kept_from_the_lights_says_so() {
    for (stopped_by, line, dot) in [
        (
            Screen::Stopped { given_up: false },
            Some(What::CaptureStopped),
            true,
        ),
        (Screen::Awaited, Some(What::ScreenAwaited), false),
        (Screen::There, None, false),
    ] {
        for chosen in [true, false] {
            let mut tray = Tray::with(&[strip(LightState::Ready)]);
            let answer = Answer {
                id: 1,
                chosen,
                off: false,
                whole: false,
                screen: stopped_by,
            };
            tray.heard(|run| run.answer = Some(answer));
            assert_eq!(tray.line(), line, "{stopped_by:?} {chosen}");
            assert_eq!(tray.dot(), dot);
            tray.watch.lights_opened();
            assert_eq!(tray.line(), None);
        }
    }
}

/// Why every mode is grey: no fault, so no dot, and a light that waits for its LEDs is not off by itself.
#[test]
fn what_is_not_set_up_is_said_while_nothing_runs() {
    let mut tray = Tray::with(&[]);
    assert_eq!(tray.line(), Some(What::NoLight));
    assert!(!tray.dot());
    let nothing_read = Around {
        lights: None,
        from_screen: false,
        screen: Screen::There,
        has_a_light: false,
        idle: true,
    };
    assert_eq!(tray.watch.says(tray.now, &nothing_read), None);

    let no_leds = |mut row: LightRow| {
        row.reason = Some(LightReason::SetZoneCount);
        row
    };
    let strip_without = no_leds(strip(LightState::Blocked));
    tray.lights_are(&[strip_without.clone(), hue(LightState::Ready)]);
    let leds = Some(What::Leds("strip".into()));
    assert_eq!(tray.line(), leds);
    assert!(!tray.dot());
    tray.turns_off();
    assert_eq!(tray.line(), leds, "it still keeps the modes grey");
    tray.chooses(false, false);
    assert_eq!(tray.line(), leds);
    assert!(tray.dot(), "a press just failed for it");

    let mut off = strip_without;
    off.on = false;
    let mut tray = Tray::with(&[off]);
    assert_eq!(tray.line(), None);
}

/// It is left out of what runs, and nothing broke: the line says so, and the dot is for what did.
#[test]
fn a_strip_without_its_leds_beside_a_light_that_is_lit_is_no_fault() {
    let mut no_leds = strip(LightState::Blocked);
    no_leds.reason = Some(LightReason::SetZoneCount);
    let mut tray = Tray::running(&[no_leds.clone(), hue(LightState::Lit)]);
    assert_eq!(tray.after(9 * SECOND).line(), None);
    tray.after(SECOND);
    assert_eq!(tray.line(), Some(What::Leds("strip".into())));
    assert!(!tray.dot() && tray.lit());

    // Nor is it counted with what is one.
    tray.lights_are(&[no_leds.clone(), hue(LightState::Silent)]);
    assert_eq!(
        tray.after(10 * SECOND).line(),
        says("hue", Word::NotConnected)
    );
    assert!(tray.dot());

    // A picture that is still tried for is not told because of it.
    let mut tray = Tray::running(&[no_leds, hue(LightState::Lit)]);
    tray.after(MINUTE);
    tray.screen_is(Screen::Stopped { given_up: false });
    tray.after(MINUTE);
    assert_eq!(tray.line(), Some(What::CaptureStopped));
    assert_eq!(tray.messages, 0);
}

/// It is lit in one colour, or will be.
#[test]
fn a_strip_nobody_has_laid_out_is_no_trouble() {
    let hinted = |state| {
        let mut row = strip(state);
        row.reason = Some(LightReason::SetZoneCount);
        row
    };
    let mut tray = Tray::running(&[hinted(LightState::Lit)]);
    assert_eq!(tray.after(MINUTE).line(), None);
    assert!(!tray.dot() && tray.lit());
    assert_eq!(Tray::with(&[hinted(LightState::Ready)]).line(), None);
}

/// Connected and not saved yet: the page alone knows of it.
#[test]
fn a_new_strip_is_a_light_already() {
    let watch = Watch::default();
    let mut layout_alone = strip(LightState::Blocked);
    layout_alone.reason = Some(LightReason::NoDevice);
    layout_alone.layout = Some(serde_json::json!({}));
    let mut not_driven = light(
        "bars",
        LightBrand::named("govee").unwrap(),
        LightState::Blocked,
    );
    (not_driven.on, not_driven.reason) = (false, Some(LightReason::NotOffered));
    for (lights, has_a_light, line) in [
        (vec![], false, Some(What::NoLight)),
        (vec![], true, None),
        (vec![layout_alone.clone()], true, None),
        (vec![layout_alone], false, Some(What::NoLight)),
        (vec![not_driven], false, Some(What::NoLight)),
    ] {
        let around = Around {
            lights: Some(&lights),
            from_screen: false,
            screen: Screen::There,
            has_a_light,
            idle: true,
        };
        let said = watch.says(Instant::now(), &around);
        assert_eq!(said.map(|said| said.what), line);
    }
}

#[test]
fn a_room_that_goes_dark_by_itself_is_told_once() {
    let strip_alone = &[strip(LightState::Lit)];
    let mut tray = Tray::running(strip_alone);
    tray.lights_are(&[strip(LightState::Unplugged)]);
    tray.heard(|run| (run.runs, run.unplugged) = (false, true));
    tray.after(9 * SECOND);
    assert_eq!(tray.messages, 0);
    tray.after(SECOND);
    assert_eq!(tray.messages, 1);
    tray.after(60 * MINUTE);
    assert_eq!(tray.messages, 1);

    // The next time it is news again.
    tray.chooses(true, true);
    tray.lights_are(strip_alone);
    tray.after(MINUTE);
    tray.lights_are(&[strip(LightState::Unplugged)]);
    tray.after(MINUTE);
    assert_eq!(tray.messages, 2);
}

/// Hue alone: its mode runs on without a stream.
#[test]
fn the_last_of_several_that_goes_is_told() {
    let mut tray = Tray::running(&[strip(LightState::Lit), hue(LightState::Lit)]);
    tray.lights_are(&[strip(LightState::Unplugged), hue(LightState::Lit)]);
    tray.after(MINUTE);
    assert_eq!(tray.messages, 0);
    tray.lights_are(&[strip(LightState::Unplugged), hue(LightState::Silent)]);
    tray.after(10 * SECOND);
    assert_eq!(tray.messages, 1);

    let mut tray = Tray::running(&[hue(LightState::Lit)]);
    tray.lights_are(&[hue(LightState::Silent)]);
    tray.after(9 * SECOND);
    tray.lights_are(&[hue(LightState::Lit)]);
    tray.after(MINUTE);
    assert_eq!(tray.messages, 0, "it came back");
}

/// Every end of a light that somebody or something meant, with another light in trouble all the while.
#[test]
fn an_end_that_was_meant_is_no_news() {
    type End = fn(&mut Tray);
    let ends: [(&str, End); 5] = [
        ("off", |tray| tray.turns_off()),
        ("away", |tray| {
            tray.heard(|run| (run.runs, run.away) = (false, true));
        }),
        ("the app closed", |tray| {
            tray.app_runs();
            // The turn that ends it has let go of it, and it is still on.
            tray.heard(|run| (run.idle, run.held_for_an_app) = (false, false));
            tray.heard(|run| (run.idle, run.runs, run.for_an_app) = (true, false, false));
        }),
        ("an app keeps them off", |tray| {
            tray.heard(|run| run.held_for_an_app = true);
            tray.heard(|run| (run.runs, run.for_an_app) = (false, true));
        }),
        ("a choice that failed", |tray| tray.chooses(false, false)),
    ];
    for (name, end) in ends {
        let mut tray = Tray::running(&[strip(LightState::Lit), hue(LightState::Taken)]);
        tray.after(MINUTE);
        // The turn publishes the mode as off before it is over.
        tray.heard(|run| run.idle = false);
        tray.lights_are(&[strip(LightState::Ready), hue(LightState::Taken)]);
        tray.run.idle = true;
        end(&mut tray);
        tray.after(MINUTE);
        assert_eq!(tray.messages, 0, "{name}");
        let failed = name == "a choice that failed";
        assert_eq!(tray.line().is_some(), failed, "{name}");
    }
}

/// With its strip, or on Hue alone with a Hue that did not come back: as sudden as any.
#[test]
fn an_apps_light_that_ends_by_itself_is_told() {
    for gone in [strip(LightState::Unplugged), hue(LightState::Silent)] {
        let unplugged = gone.state == LightState::Unplugged;
        let mut tray = Tray::running(&[light(&gone.id, gone.brand.unwrap(), LightState::Lit)]);
        tray.app_runs();
        tray.after(MINUTE);
        tray.lights_are(std::slice::from_ref(&gone));
        tray.heard(|run| (run.runs, run.for_an_app, run.unplugged) = (false, false, unplugged));
        // Then it is let go of.
        tray.heard(|run| run.held_for_an_app = false);
        tray.after(9 * SECOND);
        assert_eq!(tray.messages, 0, "{}", gone.id);
        tray.after(SECOND);
        assert_eq!(tray.messages, 1, "{}", gone.id);
        assert!(tray.dot());
    }
}

/// What went before the app puts the lights out is nobody's news once it has.
#[test]
fn an_app_that_keeps_the_lights_off_clears_the_line() {
    let mut tray = Tray::running(&[strip(LightState::Lit)]);
    tray.lights_are(&[strip(LightState::Unplugged)]);
    tray.heard(|run| (run.runs, run.unplugged) = (false, true));
    tray.after(5 * SECOND);
    tray.heard(|run| (run.for_an_app, run.held_for_an_app) = (true, true));
    tray.after(MINUTE);
    assert_eq!((tray.line(), tray.messages), (None, 0));
}

/// The lights stay on for a lock where the user has it so: whoever comes back to a dark room is told then, and not before.
#[test]
fn what_goes_dark_in_a_users_absence_is_told_once_they_are_back() {
    type Loss = fn(&mut Tray);
    let losses: [(&str, LightRow, Loss); 2] = [
        (
            "Hue alone, whose mode runs on",
            hue(LightState::Lit),
            |tray| {
                tray.lights_are(&[hue(LightState::Silent)]);
            },
        ),
        ("the strip was unplugged", strip(LightState::Lit), |tray| {
            tray.lights_are(&[strip(LightState::Unplugged)]);
            tray.heard(|run| (run.runs, run.unplugged) = (false, true));
        }),
    ];
    for (name, light, loses) in losses {
        let gone_while_away = || {
            let mut tray = Tray::running(std::slice::from_ref(&light));
            tray.heard(|run| run.away = true);
            tray.after(MINUTE);
            loses(&mut tray);
            tray.after(60 * MINUTE);
            assert_eq!(tray.messages, 0, "{name}: nobody is there");
            assert!(tray.line().is_some() && tray.dot(), "{name}");
            tray.heard(|run| run.away = false);
            let again = tray.watch.looks_again_at(tray.now);
            assert_eq!(again, Some(tray.now + SETTLES_IN), "{name}");
            tray
        };

        let mut tray = gone_while_away();
        tray.after(9 * SECOND);
        assert_eq!(tray.messages, 0, "{name}: it may come back with the user");
        tray.after(SECOND);
        assert_eq!(tray.messages, 1, "{name}");
        tray.after(60 * MINUTE);
        assert_eq!(tray.messages, 1, "{name}: once");

        let mut tray = gone_while_away();
        tray.heard(|run| (run.runs, run.unplugged) = (true, false));
        tray.lights_are(std::slice::from_ref(&light));
        tray.after(MINUTE);
        assert_eq!(tray.messages, 0, "{name}: it did come back");
    }
}

/// The lights went out for the lock, and the wait for the strip after it was in vain: it is not there, or it
/// is and does not start.
#[test]
fn a_strip_that_does_not_come_back_after_a_return_is_told_once_the_wait_is_over() {
    type End = fn(&mut Tray);
    let gives_up: [(LightState, Word, End); 2] = [
        (LightState::Unplugged, Word::NotConnected, |tray| {
            tray.heard(|run| run.unplugged = true);
        }),
        (LightState::Blocked, Word::Stopped, |tray| {
            tray.fails_by_itself();
        }),
    ];
    for (state, word, end) in gives_up {
        let locked = || {
            let mut tray = Tray::running(&[strip(LightState::Lit)]);
            tray.heard(|run| (run.runs, run.away) = (false, true));
            tray.lights_are(&[strip(state)]);
            tray.after(60 * MINUTE);
            assert_eq!(tray.messages, 0, "{state:?}: the lock put them out");
            tray
        };
        let mut tray = locked();
        tray.heard(|run| run.away = false);
        assert_eq!(tray.after(MINUTE).line(), None, "it is still waited for");
        assert_eq!(tray.messages, 0);

        end(&mut tray);
        assert_eq!(tray.line(), says("strip", word));
        assert!(tray.dot() && !tray.lit());
        assert_eq!(tray.messages, 1, "{state:?}");
        tray.heard(|_| {});
        tray.after(60 * MINUTE);
        assert_eq!(tray.messages, 1, "{state:?}: once");
        // Every later publish repeats it, over an Off of the user's too.
        tray.turns_off();
        tray.heard(|_| {});
        assert_eq!(tray.after(MINUTE).line(), None);
        assert_eq!(tray.messages, 1);

        // Gone again by the time the wait is over.
        let mut tray = locked();
        end(&mut tray);
        tray.after(60 * MINUTE);
        assert_eq!(tray.messages, 0, "{state:?}: nobody is there");
        tray.heard(|run| run.away = false);
        assert_eq!(tray.after(9 * SECOND).messages, 0);
        assert_eq!(tray.after(SECOND).messages, 1);

        // It came back while it was waited for, and the lights were turned off by hand later.
        let mut tray = locked();
        tray.heard(|run| (run.away, run.runs) = (false, true));
        tray.lights_are(&[strip(LightState::Lit)]);
        tray.turns_off();
        tray.lights_are(&[strip(state)]);
        end(&mut tray);
        tray.after(MINUTE);
        assert_eq!(tray.messages, 0, "{state:?}: they were off already");
    }
}

/// An Off shows the mode as off before its answer is there.
#[test]
fn a_mode_that_is_off_before_the_answer_to_the_off_raises_nothing() {
    let mut tray = Tray::running(&[strip(LightState::Lit), hue(LightState::Silent)]);
    tray.heard(|run| run.runs = false);
    tray.lights_are(&[strip(LightState::Ready), hue(LightState::Silent)]);
    tray.after(5 * SECOND);
    tray.turns_off();
    assert_eq!(tray.after(MINUTE).line(), None);
    assert_eq!(tray.messages, 0);
}

#[test]
fn the_launch_that_gave_hue_up_says_so_until_the_next_choice() {
    let mut tray = Tray::with(&[hue(LightState::Silent)]);
    tray.heard(|run| run.launch_gave_up = true);
    assert_eq!(tray.line(), says("hue", Word::NotConnected));
    assert_eq!(tray.after(10 * MINUTE).line(), None);
    tray.heard(|run| run.launch_gave_up = true);
    assert_eq!(tray.line(), None, "each publish repeats it");
}

#[test]
fn a_light_the_user_let_go_of_or_switched_off_is_nobodys_trouble() {
    let mut off = strip(LightState::Unplugged);
    off.on = false;
    for mut row in [strip(LightState::Off), off] {
        row.id = "other".into();
        let mut tray = Tray::running(&[hue(LightState::Lit), row]);
        assert_eq!(tray.after(MINUTE).line(), None);
    }
}

#[test]
fn it_looks_again_exactly_when_time_alone_changes_the_line() {
    let mut tray = Tray::running(&[hue(LightState::Lit)]);
    assert_eq!(tray.watch.looks_again_at(tray.now), None);
    let began = tray.now;
    tray.lights_are(&[hue(LightState::Silent)]);
    assert_eq!(tray.watch.looks_again_at(began), Some(began + SETTLES_IN));
    tray.heard(|run| run.runs = false);
    tray.now = began + SETTLES_IN;
    assert_eq!(
        tray.watch.looks_again_at(tray.now),
        Some(began + NOBODY_ASKS_AFTER)
    );
    tray.now = began + NOBODY_ASKS_AFTER;
    assert_eq!(tray.watch.looks_again_at(tray.now), None);
}
