//! Every rule of the light of an app by its name, on a clock the test moves.

use std::time::{Duration, Instant};

use crate::app_light::desktop::{Seen, WindowId};
use crate::app_light::key::AppKey;
use crate::app_light::rule::{Answer, Event, Hold, Look, Machine, Subject};
use crate::app_light::saved::{AppLight, AppRule, AppRules};
use crate::commands::lighting_mode::LightingModeKind;

const GAME: &str = r"D:\Games\Game\game.exe";
const PLAYER: &str = r"C:\Player\player.exe";
const CHAT: &str = r"C:\Chat\chat.exe";

fn scene(id: &str) -> AppLight {
    AppLight::Scene(id.to_string())
}

fn window(path: &str, handle: u64) -> Seen {
    Seen {
        window: WindowId { handle, process: 7 },
        key: AppKey::file(path),
        full_screen: false,
    }
}

fn in_full_screen(path: &str, handle: u64) -> Seen {
    Seen {
        full_screen: true,
        ..window(path, handle)
    }
}

fn rule(id: &str, path: &str, light: &str) -> AppRule {
    AppRule {
        id: id.to_string(),
        key: AppKey::file(path).unwrap(),
        light: Some(scene(light)),
    }
}

fn listed(id: &str) -> Subject {
    Subject::Listed(id.to_string())
}

fn game_and_player() -> AppRules {
    AppRules {
        listed: vec![
            rule("game", GAME, "for the game"),
            rule("player", PLAYER, "for the player"),
        ],
        full_screen: None,
    }
}

fn with_full_screen_row() -> AppRules {
    AppRules {
        full_screen: Some(scene("for full screen")),
        ..game_and_player()
    }
}

/// The machine with a clock, and what it answered with the second of each answer.
struct Desk {
    machine: Machine,
    begin: Instant,
    now: Duration,
    answers: Vec<(f64, Answer)>,
    /// What a look finds.
    front: Option<Seen>,
    gone: Vec<Subject>,
}

impl Desk {
    fn new(rules: AppRules) -> Self {
        let mut desk = Self {
            machine: Machine::default(),
            begin: Instant::now(),
            now: Duration::ZERO,
            answers: Vec::new(),
            front: None,
            gone: Vec::new(),
        };
        desk.hear(Event::Rules(rules));
        desk.hear(Event::Ready);
        desk
    }

    fn at(&self) -> Instant {
        self.begin + self.now
    }

    fn pass_on(&mut self, event: Event) {
        let answer = self.machine.on(self.at(), event);
        if answer != Answer::Nothing {
            self.answers.push((self.now.as_secs_f64(), answer));
        }
    }

    /// With the look that `watch` takes after some of them.
    fn hear(&mut self, event: Event) -> &mut Self {
        let looks = matches!(event, Event::Rules(_) | Event::Back | Event::GoOn(_));
        if let Event::Front(seen) = &event {
            self.front.clone_from(seen);
            let subject = seen.as_ref().and_then(|seen| self.machine.subject_of(seen));
            self.gone.retain(|gone| Some(gone) != subject.as_ref());
        }
        self.pass_on(event);
        if looks {
            self.look();
        }
        self.nothing_is_due()
    }

    fn look(&mut self) -> &mut Self {
        if !self.machine.is_away() {
            let mut gone = self.machine.watched();
            gone.retain(|subject| self.gone.contains(subject));
            let front = self.front.clone();
            self.pass_on(Event::Look(Look { front, gone }));
        }
        self.nothing_is_due()
    }

    fn nothing_is_due(&mut self) -> &mut Self {
        assert!(
            self.machine.next().is_none_or(|due| due > self.at()),
            "a time that has passed is due again"
        );
        self
    }

    /// Lets the time pass, with a look whenever one is due.
    fn wait(&mut self, seconds: f64) -> &mut Self {
        let until = self.now + Duration::from_millis((seconds * 1000.0).round() as u64);
        while let Some(due) = self.machine.next() {
            let due = due - self.begin;
            if due > until {
                break;
            }
            self.now = due;
            self.look();
        }
        self.now = until;
        self
    }

    fn front(&mut self, seen: Seen) -> &mut Self {
        self.hear(Event::Front(Some(seen)))
    }

    /// The app's last window is gone.
    fn close(&mut self, id: &str) -> &mut Self {
        self.lose(listed(id))
    }

    fn lose(&mut self, subject: Subject) -> &mut Self {
        let front = self.front.as_ref();
        if front.and_then(|seen| self.machine.subject_of(seen)) == Some(subject.clone()) {
            self.front = None;
        }
        self.gone.push(subject);
        self.look()
    }

    /// The app has a window again, wherever it is.
    fn open(&mut self, subject: &Subject) -> &mut Self {
        self.gone.retain(|gone| gone != subject);
        self.look()
    }

    fn choose_by_hand(&mut self, open: &[Seen]) -> &mut Self {
        self.hear(Event::HandChoice(open.to_vec()))
    }

    /// What was answered since the last look, with when.
    fn answered(&mut self) -> Vec<(f64, Answer)> {
        std::mem::take(&mut self.answers)
    }

    /// The game's light is on, from second 2.
    fn playing(rules: AppRules) -> Self {
        let mut desk = Self::new(rules);
        desk.front(window(GAME, 1)).wait(3.0);
        assert_eq!(desk.answered(), [(2.0, start("for the game"))]);
        desk
    }
}

fn start(light: &str) -> Answer {
    Answer::Start(scene(light))
}

const NOTHING: [(f64, Answer); 0] = [];

// --- It starts ---

#[test]
fn it_starts_once_the_app_was_in_front_for_two_seconds() {
    let mut desk = Desk::new(game_and_player());
    desk.front(window(GAME, 1)).wait(1.9);
    assert_eq!(desk.answered(), NOTHING);
    desk.wait(0.1);
    assert_eq!(desk.answered(), [(2.0, start("for the game"))]);
    desk.wait(60.0);
    assert_eq!(desk.answered(), NOTHING, "once");
}

#[test]
fn an_app_that_is_not_listed_starts_nothing() {
    let mut desk = Desk::new(game_and_player());
    desk.front(window(CHAT, 1))
        .front(in_full_screen(CHAT, 1))
        .wait(60.0);
    desk.hear(Event::Front(Some(Seen {
        key: None,
        ..window(CHAT, 2)
    })))
    .wait(60.0);
    assert_eq!(desk.answered(), NOTHING);
}

#[test]
fn passing_through_an_app_starts_nothing() {
    let mut desk = Desk::new(game_and_player());
    for _ in 0..5 {
        desk.front(window(GAME, 1)).wait(1.5);
        desk.front(window(CHAT, 2)).wait(1.5);
        desk.front(window(PLAYER, 3)).wait(1.5);
        // LumaSync itself, or the desktop.
        desk.hear(Event::Front(None)).wait(1.5);
    }
    assert_eq!(desk.answered(), NOTHING);
}

#[test]
fn a_splash_screen_and_the_window_after_it_are_one_app() {
    let mut desk = Desk::new(game_and_player());
    desk.front(window(GAME, 1)).wait(1.2);
    desk.front(window(GAME, 2)).wait(1.0);
    assert_eq!(desk.answered(), [(2.0, start("for the game"))]);
}

#[test]
fn an_app_closed_within_the_two_seconds_starts_nothing() {
    let mut desk = Desk::new(game_and_player());
    desk.front(window(GAME, 1)).wait(1.0);
    desk.close("game").wait(60.0);
    assert_eq!(desk.answered(), NOTHING);
}

#[test]
fn a_launcher_with_the_same_file_name_in_another_folder_is_not_the_game() {
    let mut desk = Desk::new(game_and_player());
    desk.front(window(r"D:\Games\Game\Launcher\game.exe", 1))
        .wait(60.0);
    assert_eq!(desk.answered(), NOTHING);
    desk.front(window(GAME, 2)).wait(2.0);
    assert_eq!(desk.answered(), [(62.0, start("for the game"))]);
}

#[test]
fn an_app_without_a_light_of_its_own_does_nothing() {
    let mut rules = with_full_screen_row();
    rules.listed[0].light = None;
    let mut desk = Desk::new(rules);
    desk.front(in_full_screen(GAME, 1)).wait(60.0);
    assert_eq!(desk.answered(), NOTHING, "nor the one of the other apps");
}

// --- It ends ---

#[test]
fn another_app_in_front_ends_nothing() {
    let mut desk = Desk::playing(game_and_player());
    desk.front(window(CHAT, 2)).wait(600.0);
    desk.hear(Event::Front(None)).wait(600.0);
    // Minimised, the app still has a window.
    desk.look().wait(600.0);
    assert_eq!(desk.answered(), NOTHING);
}

#[test]
fn it_ends_when_the_app_closes_and_what_was_there_before_comes_back() {
    let mut desk = Desk::playing(game_and_player());
    desk.close("game").front(window(CHAT, 2)).wait(60.0);
    assert_eq!(desk.answered(), [(4.0, Answer::GiveBack)]);
}

#[test]
fn an_app_that_restarts_within_a_second_keeps_its_light() {
    let mut desk = Desk::playing(game_and_player());
    desk.close("game").wait(0.9);
    desk.open(&listed("game")).wait(60.0);
    // Its new window heard of as the one in front, before anybody looked.
    desk.close("game").wait(0.9);
    desk.front(window(GAME, 9)).wait(60.0);
    assert_eq!(desk.answered(), NOTHING);
}

#[test]
fn an_app_that_opens_again_later_starts_anew() {
    let mut desk = Desk::playing(game_and_player());
    desk.close("game").wait(1.5);
    desk.front(window(GAME, 9)).wait(2.0);
    assert_eq!(
        desk.answered(),
        [(4.0, Answer::GiveBack), (6.5, start("for the game"))]
    );
}

/// Its new window may be there by now, so only the next look can tell.
#[test]
fn what_is_heard_after_the_second_ends_nothing_by_itself() {
    let mut desk = Desk::playing(game_and_player());
    desk.close("game");
    let late = desk.at() + Duration::from_secs(5);
    for event in [
        Event::Front(Some(window(CHAT, 2))),
        Event::Front(None),
        Event::GoOn(Hold::OnScreen),
    ] {
        assert_eq!(desk.machine.on(late, event), Answer::Nothing);
    }
    let gone = vec![listed("game")];
    let look = Event::Look(Look { front: None, gone });
    assert_eq!(desk.machine.on(late, look), Answer::GiveBack);
}

// --- Two listed apps ---

#[test]
fn the_first_of_two_listed_apps_keeps_the_light() {
    let mut desk = Desk::playing(game_and_player());
    for _ in 0..5 {
        desk.front(window(PLAYER, 2)).wait(10.0);
        desk.front(window(GAME, 1)).wait(10.0);
    }
    assert_eq!(desk.answered(), NOTHING);
}

/// Without the light from before in between, which stays the one from before the first.
#[test]
fn the_light_of_the_app_in_front_follows_when_the_first_closes() {
    let mut desk = Desk::playing(game_and_player());
    desk.close("game").wait(0.8);
    desk.front(window(PLAYER, 2)).wait(10.0);
    assert_eq!(desk.answered(), [(4.0, start("for the player"))]);
    desk.close("player").wait(10.0);
    assert_eq!(desk.answered(), [(14.8, Answer::GiveBack)]);
}

#[test]
fn a_listed_app_that_is_open_behind_another_does_not_follow() {
    let mut desk = Desk::playing(game_and_player());
    desk.front(window(PLAYER, 2)).wait(1.0);
    desk.front(window(CHAT, 3)).close("game").wait(10.0);
    assert_eq!(desk.answered(), [(5.0, Answer::GiveBack)]);
    desk.front(window(PLAYER, 2)).wait(2.0);
    assert_eq!(desk.answered(), [(16.0, start("for the player"))]);
}

// --- A choice by hand ---

#[test]
fn a_choice_by_hand_stays_after_the_app_closes() {
    let mut desk = Desk::playing(game_and_player());
    desk.choose_by_hand(&[window(GAME, 1)]).wait(10.0);
    desk.close("game").wait(10.0);
    assert_eq!(desk.answered(), NOTHING);
}

#[test]
fn an_app_open_at_a_choice_by_hand_is_quiet_until_it_is_closed_and_opened_again() {
    let mut desk = Desk::playing(game_and_player());
    desk.choose_by_hand(&[window(CHAT, 3), window(GAME, 1)])
        .front(window(CHAT, 3))
        .wait(10.0);
    // Leaving for another app and coming back does not wake it.
    desk.front(window(GAME, 1)).wait(10.0);
    assert_eq!(desk.answered(), NOTHING);
    desk.close("game").wait(1.0);
    desk.front(window(GAME, 5)).wait(2.0);
    assert_eq!(desk.answered(), [(26.0, start("for the game"))]);
}

#[test]
fn every_listed_app_open_at_a_choice_by_hand_is_quiet() {
    let mut desk = Desk::playing(game_and_player());
    desk.choose_by_hand(&[window(GAME, 1), window(PLAYER, 2)])
        .front(window(PLAYER, 2))
        .wait(10.0);
    assert_eq!(desk.answered(), NOTHING);
    // The game's end wakes the game alone.
    desk.close("game").wait(10.0);
    assert_eq!(desk.machine.watched(), [listed("player")]);
    assert_eq!(desk.answered(), NOTHING);
}

#[test]
fn a_choice_by_hand_before_any_app_makes_the_open_ones_quiet_and_no_other() {
    let mut desk = Desk::new(game_and_player());
    desk.choose_by_hand(&[window(PLAYER, 2)])
        .front(window(PLAYER, 2))
        .wait(10.0);
    assert_eq!(desk.answered(), NOTHING);
    desk.front(window(GAME, 1)).wait(10.0);
    assert_eq!(desk.answered(), [(12.0, start("for the game"))]);
}

/// Though its window is not in the list of the open ones yet.
#[test]
fn a_choice_by_hand_within_the_two_seconds_wins() {
    let mut desk = Desk::new(game_and_player());
    desk.front(window(GAME, 1)).wait(1.0);
    desk.choose_by_hand(&[]).wait(60.0);
    assert_eq!(desk.answered(), NOTHING);
}

/// The light was on its way to go back: the choice is what stays.
#[test]
fn a_choice_by_hand_while_the_app_is_closing_stays() {
    let mut desk = Desk::playing(game_and_player());
    desk.close("game").wait(0.5);
    desk.choose_by_hand(&[]).close("game").wait(10.0);
    assert_eq!(desk.answered(), NOTHING);
    desk.front(window(GAME, 4)).wait(2.0);
    assert_eq!(desk.answered(), [(15.5, start("for the game"))]);
}

#[test]
fn a_restart_within_a_second_does_not_wake_a_quiet_app() {
    let mut desk = Desk::playing(game_and_player());
    desk.choose_by_hand(&[window(GAME, 1)]).close("game");
    desk.wait(0.9).front(window(GAME, 2)).wait(60.0);
    assert_eq!(desk.answered(), NOTHING);
}

// --- Away and back ---

#[test]
fn nothing_starts_while_away_and_the_rule_looks_again_two_seconds_after_the_return() {
    let mut desk = Desk::new(game_and_player());
    desk.front(window(GAME, 1)).wait(1.0);
    desk.hear(Event::Away).wait(600.0);
    assert_eq!(desk.answered(), NOTHING);
    desk.hear(Event::Back).wait(10.0);
    assert_eq!(desk.answered(), [(603.0, start("for the game"))]);
}

/// The lock screen came to the front in the middle of the two seconds and went again.
#[test]
fn away_in_the_middle_of_the_two_seconds_counts_them_anew() {
    let mut desk = Desk::new(game_and_player());
    desk.front(window(GAME, 1)).wait(1.0);
    desk.hear(Event::Away).hear(Event::Front(None)).wait(10.0);
    desk.hear(Event::Back).wait(0.5);
    desk.front(window(GAME, 1)).wait(10.0);
    assert_eq!(desk.answered(), [(13.5, start("for the game"))]);
}

#[test]
fn a_light_that_is_on_outlasts_being_away() {
    let mut desk = Desk::playing(game_and_player());
    desk.hear(Event::Away)
        .hear(Event::Front(None))
        .wait(3600.0)
        .hear(Event::Back)
        .wait(60.0);
    assert_eq!(desk.answered(), NOTHING);
    assert_eq!(desk.machine.watched(), [listed("game")]);
}

#[test]
fn an_app_that_closed_while_away_gives_its_light_back_after_the_return() {
    let mut desk = Desk::playing(game_and_player());
    desk.hear(Event::Away).close("game").wait(600.0);
    assert_eq!(desk.answered(), NOTHING, "the lights are out");
    desk.hear(Event::Back).close("game").wait(10.0);
    assert_eq!(desk.answered(), [(605.0, Answer::GiveBack)]);
}

#[test]
fn leaving_again_before_the_rule_looked_starts_nothing() {
    let mut desk = Desk::new(game_and_player());
    desk.front(window(GAME, 1)).hear(Event::Away).wait(10.0);
    desk.hear(Event::Back).wait(1.0);
    desk.hear(Event::Away).wait(10.0);
    assert_eq!(desk.answered(), NOTHING);
    desk.hear(Event::Back).wait(2.0);
    assert_eq!(desk.answered(), [(23.0, start("for the game"))]);
}

// --- Hold and go on ---

#[test]
fn nothing_starts_during_a_test_or_an_edit() {
    let mut desk = Desk::new(game_and_player());
    desk.hear(Event::Hold(Hold::LedTest))
        .hear(Event::Hold(Hold::SceneEdit))
        .front(window(GAME, 1))
        .wait(10.0);
    desk.hear(Event::GoOn(Hold::LedTest)).wait(10.0);
    assert_eq!(desk.answered(), NOTHING, "one of the two still goes on");
    desk.hear(Event::GoOn(Hold::SceneEdit));
    assert_eq!(desk.answered(), [(20.0, start("for the game"))]);
}

#[test]
fn nothing_ends_during_a_test_or_an_edit() {
    let mut desk = Desk::playing(game_and_player());
    desk.hear(Event::Hold(Hold::LedSetup))
        .close("game")
        .wait(10.0);
    assert_eq!(desk.answered(), NOTHING);
    desk.hear(Event::GoOn(Hold::LedSetup));
    assert_eq!(desk.answered(), [(13.0, Answer::GiveBack)]);
}

#[test]
fn an_app_that_came_back_during_a_hold_keeps_its_light() {
    let mut desk = Desk::playing(game_and_player());
    desk.hear(Event::Hold(Hold::OnScreen))
        .close("game")
        .wait(10.0);
    desk.open(&listed("game"))
        .hear(Event::GoOn(Hold::OnScreen))
        .wait(10.0);
    assert_eq!(desk.answered(), NOTHING);
}

#[test]
fn a_choice_by_hand_during_a_hold_counts() {
    let mut desk = Desk::playing(game_and_player());
    desk.hear(Event::Hold(Hold::OnScreen))
        .choose_by_hand(&[window(GAME, 1)])
        .hear(Event::GoOn(Hold::OnScreen))
        .wait(10.0);
    desk.close("game").wait(10.0);
    assert_eq!(desk.answered(), NOTHING);
}

// --- The list changes ---

#[test]
fn another_light_in_the_list_starts_at_once_while_the_old_one_is_on() {
    let mut desk = Desk::playing(game_and_player());
    let mut rules = game_and_player();
    rules.listed[0].light = Some(AppLight::Kind(LightingModeKind::Off));
    desk.hear(Event::Front(None))
        .hear(Event::Rules(rules))
        .wait(10.0);
    assert_eq!(
        desk.answered(),
        [(3.0, Answer::Start(AppLight::Kind(LightingModeKind::Off)))]
    );
    desk.close("game").wait(10.0);
    assert_eq!(desk.answered(), [(14.0, Answer::GiveBack)], "once for both");
}

#[test]
fn taking_the_app_out_of_the_list_ends_its_light_at_once() {
    let mut desk = Desk::playing(game_and_player());
    let mut rules = game_and_player();
    rules.listed.remove(0);
    desk.hear(Event::Rules(rules));
    assert_eq!(desk.answered(), [(3.0, Answer::GiveBack)]);
    assert!(!desk.machine.is_idle(), "the player is still listed");
    desk.hear(Event::Rules(AppRules::default()));
    assert!(desk.machine.is_idle());
}

#[test]
fn a_scene_that_is_deleted_ends_the_light_that_plays_it() {
    let mut desk = Desk::playing(game_and_player());
    let mut rules = game_and_player();
    rules.listed[0].light = None;
    desk.hear(Event::Rules(rules)).wait(10.0);
    assert_eq!(desk.answered(), [(3.0, Answer::GiveBack)]);
}

#[test]
fn an_emptied_list_waits_with_the_giving_back_until_the_hold_is_over() {
    let mut desk = Desk::playing(game_and_player());
    desk.hear(Event::Hold(Hold::LedTest))
        .hear(Event::Rules(AppRules::default()))
        .wait(10.0);
    assert!(!desk.machine.is_idle());
    desk.hear(Event::GoOn(Hold::LedTest));
    assert_eq!(desk.answered(), [(13.0, Answer::GiveBack)]);
    assert!(desk.machine.is_idle());
}

#[test]
fn an_emptied_list_while_away_gives_back_after_the_return() {
    let mut desk = Desk::playing(game_and_player());
    desk.hear(Event::Away)
        .hear(Event::Rules(AppRules::default()))
        .wait(10.0);
    desk.hear(Event::Back).wait(10.0);
    assert_eq!(desk.answered(), [(15.0, Answer::GiveBack)]);
}

#[test]
fn an_edit_of_another_entry_changes_nothing() {
    let mut desk = Desk::playing(game_and_player());
    let mut rules = game_and_player();
    rules.listed.remove(1);
    rules.listed.insert(0, rule("chat", CHAT, "for the chat"));
    desk.hear(Event::Rules(rules)).wait(10.0);
    assert_eq!(desk.answered(), NOTHING);
}

#[test]
fn an_edit_within_the_two_seconds_does_not_count_them_anew() {
    let mut desk = Desk::new(game_and_player());
    desk.front(window(GAME, 1)).wait(1.0);
    let mut rules = game_and_player();
    rules.listed.remove(1);
    desk.hear(Event::Rules(rules)).wait(10.0);
    assert_eq!(desk.answered(), [(2.0, start("for the game"))]);
}

/// Taken out and added again it is a new entry, and the user has just said that it has a light.
#[test]
fn a_quiet_app_that_is_added_again_is_not_quiet() {
    let mut desk = Desk::playing(game_and_player());
    desk.choose_by_hand(&[window(GAME, 1)]);
    let mut rules = game_and_player();
    rules.listed[0].id = "game again".to_string();
    desk.hear(Event::Front(None)).hear(Event::Rules(rules));
    desk.front(window(GAME, 1)).wait(2.0);
    assert_eq!(desk.answered(), [(5.0, start("for the game"))]);
}

// --- A light that does not start, or ends by itself ---

#[test]
fn a_light_that_did_not_start_is_asked_for_again_when_the_app_comes_to_the_front_anew() {
    let mut desk = Desk::new(game_and_player());
    desk.front(window(GAME, 1))
        .wait(2.0)
        .hear(Event::NotStarted);
    desk.wait(60.0);
    assert_eq!(desk.answered(), [(2.0, start("for the game"))]);
    // Nothing was kept, so nothing is given back.
    desk.close("game").wait(10.0);
    assert_eq!(desk.answered(), NOTHING);
    desk.front(window(CHAT, 2)).front(window(GAME, 1)).wait(2.0);
    assert_eq!(desk.answered(), [(74.0, start("for the game"))]);
}

#[test]
fn a_changed_light_that_did_not_start_leaves_the_old_one_until_the_app_closes() {
    let mut desk = Desk::playing(game_and_player());
    let mut rules = game_and_player();
    rules.listed[0].light = Some(scene("another"));
    desk.hear(Event::Rules(rules)).hear(Event::NotStarted);
    desk.wait(10.0);
    assert_eq!(desk.answered(), [(3.0, start("another"))]);
    desk.close("game").wait(10.0);
    assert_eq!(desk.answered(), [(14.0, Answer::GiveBack)]);
}

#[test]
fn a_following_light_that_did_not_start_gives_back_what_was_before_the_first() {
    let mut desk = Desk::playing(game_and_player());
    desk.front(window(PLAYER, 2)).close("game").wait(1.0);
    assert_eq!(desk.answered(), [(4.0, start("for the player"))]);
    desk.hear(Event::NotStarted).wait(10.0);
    assert_eq!(desk.answered(), [(4.0, Answer::GiveBack)]);
}

/// Refused because the user had just left: the return is another chance.
#[test]
fn a_start_that_met_the_lock_is_asked_for_after_the_return() {
    let mut desk = Desk::new(game_and_player());
    desk.front(window(GAME, 1)).wait(2.0);
    desk.hear(Event::NotStarted).hear(Event::Away).wait(10.0);
    desk.hear(Event::Back).wait(10.0);
    assert_eq!(
        desk.answered(),
        [(2.0, start("for the game")), (14.0, start("for the game"))]
    );
}

#[test]
fn a_light_that_ended_by_itself_does_not_come_back_and_gives_nothing_back() {
    let mut desk = Desk::playing(game_and_player());
    desk.hear(Event::LightEnded).wait(10.0);
    desk.front(window(CHAT, 2))
        .front(window(GAME, 1))
        .wait(10.0);
    desk.close("game").wait(10.0);
    assert_eq!(desk.answered(), NOTHING);
    desk.front(window(GAME, 1)).wait(2.0);
    assert_eq!(desk.answered(), [(35.0, start("for the game"))]);
}

#[test]
fn a_light_of_the_user_that_ends_by_itself_is_none_of_the_rules_business() {
    let mut desk = Desk::new(game_and_player());
    desk.front(window(GAME, 1))
        .hear(Event::LightEnded)
        .wait(2.0);
    assert_eq!(desk.answered(), [(2.0, start("for the game"))]);
}

// --- Start and quit ---

#[test]
fn the_launch_puts_its_own_light_on_first() {
    let mut machine = Machine::default();
    let begin = Instant::now();
    let after = |seconds| begin + Duration::from_secs(seconds);
    let events = [
        (0, Event::Rules(game_and_player())),
        (0, Event::Front(Some(window(GAME, 1)))),
        (
            30,
            Event::Look(Look {
                front: Some(window(GAME, 1)),
                gone: Vec::new(),
            }),
        ),
    ];
    for (at, event) in events {
        assert_eq!(machine.on(after(at), event), Answer::Nothing);
    }
    assert_eq!(machine.next(), None, "nothing is due before the launch is");
    assert_eq!(
        machine.on(after(30), Event::Ready),
        start("for the game"),
        "the game was in front all along"
    );
}

#[test]
fn quitting_answers_nothing_any_more() {
    let mut desk = Desk::playing(game_and_player());
    desk.hear(Event::Quit).close("game").wait(10.0);
    desk.front(window(PLAYER, 2)).wait(10.0);
    desk.hear(Event::Rules(AppRules::default()));
    assert_eq!(desk.answered(), NOTHING);
    assert!(desk.machine.is_idle());
    assert!(desk.machine.watched().is_empty());
}

// --- Other apps in full screen ---

fn full(handle: u64) -> Subject {
    Subject::FullScreen(WindowId { handle, process: 7 })
}

#[test]
fn another_app_in_full_screen_has_its_light_until_it_leaves_full_screen() {
    let mut desk = Desk::new(with_full_screen_row());
    desk.front(window(CHAT, 1)).wait(10.0);
    // The same window goes into full screen, without a change of the app in front.
    desk.front(in_full_screen(CHAT, 1)).wait(10.0);
    assert_eq!(desk.answered(), [(12.0, start("for full screen"))]);
    // Another app in front of it, or beside it on the second display.
    desk.front(window(GAME, 2)).wait(10.0);
    assert_eq!(desk.answered(), NOTHING);
    desk.front(window(CHAT, 1)).lose(full(1));
    desk.wait(10.0);
    assert_eq!(desk.answered(), [(31.0, Answer::GiveBack)]);
}

#[test]
fn a_listed_app_in_full_screen_has_its_own_light_and_ends_with_its_window() {
    let mut desk = Desk::new(with_full_screen_row());
    desk.front(in_full_screen(GAME, 1)).wait(3.0);
    assert_eq!(desk.answered(), [(2.0, start("for the game"))]);
    desk.front(window(GAME, 1)).wait(10.0);
    assert_eq!(
        desk.answered(),
        NOTHING,
        "leaving full screen is not closing"
    );
}

#[test]
fn a_choice_by_hand_makes_a_full_screen_window_quiet_until_it_leaves_full_screen() {
    let mut desk = Desk::new(with_full_screen_row());
    desk.front(in_full_screen(CHAT, 1)).wait(3.0);
    assert_eq!(desk.answered().len(), 1);
    desk.choose_by_hand(&[in_full_screen(CHAT, 1)]).wait(10.0);
    desk.front(window(CHAT, 1)).lose(full(1));
    desk.wait(1.0).front(in_full_screen(CHAT, 1)).wait(2.0);
    assert_eq!(desk.answered(), [(16.0, start("for full screen"))]);
}

#[test]
fn switching_the_full_screen_row_off_ends_its_light() {
    let mut desk = Desk::new(with_full_screen_row());
    desk.front(in_full_screen(CHAT, 1)).wait(3.0);
    desk.hear(Event::Rules(game_and_player())).wait(10.0);
    assert_eq!(
        desk.answered(),
        [(2.0, start("for full screen")), (3.0, Answer::GiveBack)]
    );
}

#[test]
fn the_row_is_off_until_the_user_gives_it_a_light() {
    let desk = Desk::new(game_and_player());
    assert!(!desk.machine.watches_full_screen());
    assert!(Desk::new(with_full_screen_row())
        .machine
        .watches_full_screen());
}

// --- Whatever the order ---

/// Twenty thousand events in an order of no sense: the lights are given back once for every light that
/// was started over the user's, never while nothing is decided, and no time is due twice (`hear`).
#[test]
fn in_any_order_a_light_is_given_back_only_where_one_was_started() {
    let mut dice = 0x2545_f491_u32;
    let mut roll = |sides: u32| {
        dice ^= dice << 13;
        dice ^= dice >> 17;
        dice ^= dice << 5;
        dice % sides
    };
    let lists = [
        game_and_player(),
        with_full_screen_row(),
        AppRules::default(),
    ];
    let mut desk = Desk::new(game_and_player());
    let (mut borrowed, mut away, mut held) = (false, false, false);
    let (mut started, mut given_back) = (0, 0);
    for _ in 0..20_000 {
        let seen = match roll(5) {
            0 => window(GAME, 1),
            1 => window(PLAYER, 2),
            2 => in_full_screen(CHAT, 3),
            3 => window(CHAT, 3),
            _ => in_full_screen(GAME, 1),
        };
        let subject = [listed("game"), listed("player"), full(3)][roll(3) as usize].clone();
        let event = match roll(24) {
            0..=6 => Some(Event::Front(Some(seen))),
            7 => Some(Event::Front(None)),
            8..=10 => {
                desk.open(&subject);
                None
            }
            11..=14 => {
                desk.lose(subject);
                None
            }
            15 => Some(Event::HandChoice(vec![seen])),
            16 => Some(Event::Away),
            17 | 18 => Some(Event::Back),
            19 => Some(Event::Hold(Hold::OnScreen)),
            20 | 21 => Some(Event::GoOn(Hold::OnScreen)),
            22 => Some(Event::Rules(lists[roll(3) as usize].clone())),
            _ => Some(Event::LightEnded),
        };
        match event {
            Some(Event::Away) => away = true,
            Some(Event::Back) => away = false,
            Some(Event::Hold(_)) => held = true,
            Some(Event::GoOn(_)) => held = false,
            Some(Event::HandChoice(_)) => borrowed = false,
            // Only a light of an app is the rule's to lose.
            Some(Event::LightEnded) if desk.machine.is_holding() => borrowed = false,
            _ => {}
        }
        if let Some(event) = event {
            desk.hear(event);
        }
        desk.wait(f64::from(roll(30)) / 10.0);
        for (_, answer) in desk.answered() {
            assert!(!away && !held, "{answer:?} while nothing is decided");
            match answer {
                Answer::Start(_) => {
                    borrowed = true;
                    started += 1;
                }
                Answer::GiveBack => {
                    assert!(borrowed, "nothing was started");
                    borrowed = false;
                    given_back += 1;
                }
                Answer::Nothing => {}
            }
        }
    }
    assert!(started > 100 && given_back > 100, "{started} {given_back}");
}
