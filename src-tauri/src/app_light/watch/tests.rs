//! The rule at work on a desktop and lights the test makes up. Only the last tests run the thread.

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::atomic::AtomicBool;

use super::*;
use crate::app_light::key::AppKey;
use crate::app_light::saved::AppRule;
use crate::commands::lighting_mode::outputs::{ApplyOutputsOutcome, LightingOrigin};
use crate::commands::lighting_mode::LightingModeKind;
use crate::commands::status::CommandStatus;

const GAME: &str = r"D:\Games\Game\game.exe";
const PLAYER: &str = r"C:\Player\player.exe";

#[derive(Default)]
struct Room {
    /// First the one in front.
    windows: Vec<Seen>,
    front: Option<WindowId>,
    /// The handles of the minimised ones.
    aside: Vec<u64>,
    /// How often every window was listed.
    listings: usize,
}

#[derive(Clone, Default)]
struct FakeDesktop(Rc<RefCell<Room>>);

impl Desktop for FakeDesktop {
    fn listen(&mut self, _: Box<dyn Fn() + Send>) -> Result<(), String> {
        Ok(())
    }

    fn front(&mut self) -> Option<Seen> {
        let room = self.0.borrow();
        let front = room.front?;
        room.windows
            .iter()
            .find(|seen| seen.window == front)
            .cloned()
    }

    fn open_windows(&mut self) -> Vec<Seen> {
        let mut room = self.0.borrow_mut();
        room.listings += 1;
        room.windows.clone()
    }

    fn still_open(&mut self, window: WindowId) -> Option<Stands> {
        let room = self.0.borrow();
        let seen = room.windows.iter().find(|seen| seen.window == window)?;
        Some(if room.aside.contains(&window.handle) {
            Stands::Aside
        } else if seen.full_screen {
            Stands::FullScreen
        } else {
            Stands::Normal
        })
    }
}

impl FakeDesktop {
    fn open(&self, path: &str, handle: u64) {
        let window = WindowId { handle, process: 7 };
        let mut room = self.0.borrow_mut();
        room.windows.push(Seen {
            window,
            key: AppKey::file(path),
            full_screen: false,
        });
        room.front = Some(window);
    }

    /// Whatever is in front stays there.
    fn open_behind(&self, path: &str, handle: u64) {
        let front = self.0.borrow().front;
        self.open(path, handle);
        self.0.borrow_mut().front = front;
    }

    fn close(&self, handle: u64) {
        let mut room = self.0.borrow_mut();
        room.windows.retain(|seen| seen.window.handle != handle);
        room.front = room.windows.last().map(|seen| seen.window);
    }

    /// The next window comes to the front, and a minimised one covers no display.
    fn minimise(&self, handle: u64) {
        self.change(handle, |seen| seen.full_screen = false);
        let mut room = self.0.borrow_mut();
        room.aside.push(handle);
        room.front = room
            .windows
            .iter()
            .map(|seen| seen.window)
            .rfind(|window| !room.aside.contains(&window.handle));
    }

    fn bring_back(&self, handle: u64, full_screen: bool) {
        self.change(handle, |seen| seen.full_screen = full_screen);
        let mut room = self.0.borrow_mut();
        room.aside.retain(|aside| *aside != handle);
        room.front = Some(WindowId { handle, process: 7 });
    }

    fn change(&self, handle: u64, change: impl Fn(&mut Seen)) {
        let mut room = self.0.borrow_mut();
        room.windows
            .iter_mut()
            .filter(|seen| seen.window.handle == handle)
            .for_each(change);
    }
}

#[derive(Default)]
struct FakeLights {
    asked: Mutex<Vec<String>>,
    refuses: Mutex<bool>,
    why: Mutex<Option<LightingOutcome>>,
}

impl Lights for FakeLights {
    fn start(&self, light: &AppLight, turn: &Turn) -> Result<(), NotStarted> {
        let AppLight::Scene(id) = light else {
            panic!("only scenes in here");
        };
        if turn.is_overtaken() {
            self.asked.lock().unwrap().push(format!("late {id}"));
            return Err(NotStarted::default());
        }
        self.asked.lock().unwrap().push(id.clone());
        if *self.refuses.lock().unwrap() {
            Err(NotStarted(self.why.lock().unwrap().clone().map(Box::new)))
        } else {
            Ok(())
        }
    }

    fn give_back(&self, turn: &Turn) {
        let answer = if turn.is_overtaken() {
            "late give back"
        } else {
            "give back"
        };
        self.asked.lock().unwrap().push(answer.to_string());
    }
}

fn rules(entries: &[(&str, &str)]) -> AppRules {
    AppRules {
        listed: entries
            .iter()
            .map(|(id, path)| AppRule {
                id: (*id).to_string(),
                key: AppKey::file(path).unwrap(),
                light: Some(AppLight::Scene((*id).to_string())),
            })
            .collect(),
        full_screen: None,
    }
}

struct Bench<'a> {
    watch: Watch<'a>,
    desktop: FakeDesktop,
    lights: Arc<FakeLights>,
    begin: Instant,
    now: Duration,
}

impl<'a> Bench<'a> {
    fn new(choices: &'a Arc<AtomicU64>, rules: AppRules) -> Self {
        let desktop = FakeDesktop::default();
        let lights = Arc::new(FakeLights::default());
        let mut bench = Self {
            watch: Watch::new(
                Box::new(desktop.clone()),
                Arc::clone(&lights) as Arc<dyn Lights>,
                choices,
                0,
            ),
            desktop,
            lights,
            begin: Instant::now(),
            now: Duration::ZERO,
        };
        bench.say(Said::Event(Event::Ready));
        bench.say(Said::Event(Event::Rules(rules)));
        bench
    }

    fn say(&mut self, said: Said) {
        self.watch.hear(self.begin + self.now, said);
    }

    /// Lets the time pass as the thread would, and says how often it woke.
    fn wait(&mut self, millis: u64) -> usize {
        let until = self.now + Duration::from_millis(millis);
        let mut woke = 0;
        while let Some(due) = self.watch.next() {
            let due = due - self.begin;
            if due > until {
                break;
            }
            assert!(due > self.now || woke == 0, "it wakes without end");
            self.now = due;
            self.watch.wake(self.begin + self.now);
            woke += 1;
        }
        self.now = until;
        woke
    }

    fn asked(&self) -> Vec<String> {
        std::mem::take(&mut *self.lights.asked.lock().unwrap())
    }
}

#[test]
fn from_the_app_in_front_to_the_light_and_back() {
    let choices = Arc::default();
    let mut bench = Bench::new(&choices, rules(&[("game", GAME)]));
    bench.desktop.open(GAME, 1);
    bench.say(Said::Front);
    bench.wait(1_999);
    assert!(bench.asked().is_empty());
    bench.wait(1);
    assert_eq!(bench.asked(), ["game"]);
    bench.wait(60_000);
    assert!(bench.asked().is_empty());
    // Nobody tells that a window closed.
    bench.desktop.close(1);
    bench.wait(2_000);
    assert_eq!(bench.asked(), ["give back"]);
    assert_eq!(bench.wait(3_600_000), 0, "nothing is left to look at");
}

/// Between the event and the end of the two seconds nothing was heard, and yet it is not in front.
#[test]
fn the_front_is_looked_at_again_before_a_light_starts() {
    let choices = Arc::default();
    let mut bench = Bench::new(&choices, rules(&[("game", GAME)]));
    bench.desktop.open(GAME, 1);
    bench.say(Said::Front);
    bench.wait(500);
    bench.desktop.0.borrow_mut().front = None;
    bench.wait(10_000);
    assert!(bench.asked().is_empty());
}

#[test]
fn an_app_that_names_itself_late_is_looked_at_a_second_time_and_no_more() {
    let choices = Arc::default();
    let mut bench = Bench::new(&choices, rules(&[("game", GAME)]));
    bench.desktop.open(GAME, 1);
    bench.desktop.change(1, |seen| seen.key = None);
    bench.say(Said::Front);
    assert_eq!(bench.wait(60_000), 1);
    bench.say(Said::Front);
    bench.wait(100);
    bench
        .desktop
        .change(1, |seen| seen.key = AppKey::file(GAME));
    bench.wait(5_000);
    assert_eq!(bench.asked(), ["game"]);
}

/// A program that comes to the front before it shows its window.
#[test]
fn an_app_whose_window_shows_only_after_it_came_to_the_front_has_its_light() {
    let choices = Arc::default();
    let mut bench = Bench::new(&choices, rules(&[("game", GAME)]));
    let window = WindowId {
        handle: 1,
        process: 7,
    };
    bench.desktop.0.borrow_mut().front = Some(window);
    bench.say(Said::Front);
    bench.wait(100);
    bench.desktop.open(GAME, 1);
    bench.wait(5_000);
    assert_eq!(bench.asked(), ["game"]);
}

/// The list knows it by the id of its window, which it had not given yet.
#[test]
fn an_app_first_seen_by_its_file_is_known_by_its_id_later() {
    let choices = Arc::default();
    let mut listed = rules(&[("game", GAME)]);
    listed.listed[0].key = AppKey::app_id("Vendor.Game");
    let mut bench = Bench::new(&choices, listed);
    bench.desktop.open(GAME, 1);
    bench.say(Said::Front);
    bench.wait(100);
    bench
        .desktop
        .change(1, |seen| seen.key = Some(AppKey::app_id("Vendor.Game")));
    bench.wait(5_000);
    assert_eq!(bench.asked(), ["game"]);
}

/// One look sees it without a window, and before the next its new one is there.
#[test]
fn an_app_that_makes_its_window_anew_behind_another_keeps_its_light() {
    // The next look comes by itself, or another window comes to the front before it.
    for heard in [false, true] {
        let choices = Arc::default();
        let mut bench = Bench::new(&choices, rules(&[("game", GAME)]));
        bench.desktop.open(GAME, 1);
        bench.say(Said::Front);
        bench.wait(5_000);
        assert_eq!(bench.asked(), ["game"]);
        bench.desktop.open(PLAYER, 2);
        bench.say(Said::Front);
        bench.desktop.close(1);
        bench.wait(1_000);
        bench.desktop.open_behind(GAME, 3);
        if heard {
            bench.now += Duration::from_millis(1_100);
            bench.say(Said::Front);
        }
        bench.wait(10_000);
        assert!(bench.asked().is_empty(), "heard: {heard}");
        bench.desktop.close(3);
        bench.wait(3_000);
        assert_eq!(bench.asked(), ["give back"]);
    }
}

#[test]
fn an_app_that_makes_its_window_anew_behind_another_stays_quiet() {
    // Or the user leaves just then, and is back later.
    for leaves in [false, true] {
        let choices = Arc::new(AtomicU64::new(0));
        let mut bench = Bench::new(&choices, rules(&[("game", GAME)]));
        bench.desktop.open(GAME, 1);
        bench.say(Said::Front);
        bench.wait(5_000);
        choices.fetch_add(1, Ordering::SeqCst);
        bench.say(Said::HandChoice);
        assert_eq!(bench.asked(), ["game"]);
        bench.desktop.open(PLAYER, 2);
        bench.say(Said::Front);
        bench.desktop.close(1);
        bench.wait(1_000);
        bench.desktop.open_behind(GAME, 3);
        if leaves {
            bench.say(Said::Event(Event::Away));
            bench.wait(60_000);
            bench.say(Said::Event(Event::Back));
        }
        bench.wait(10_000);
        bench.desktop.0.borrow_mut().front = Some(WindowId {
            handle: 3,
            process: 7,
        });
        bench.say(Said::Front);
        bench.wait(10_000);
        assert!(bench.asked().is_empty(), "leaves: {leaves}");
    }
}

#[test]
fn an_app_is_open_as_long_as_any_window_of_it_is() {
    let choices = Arc::default();
    let mut bench = Bench::new(&choices, rules(&[("game", GAME)]));
    bench.desktop.open(GAME, 1);
    bench.say(Said::Front);
    bench.wait(5_000);
    assert_eq!(bench.asked(), ["game"]);
    assert_eq!(
        bench.desktop.0.borrow().listings,
        0,
        "one window is enough to know"
    );
    bench.desktop.open(GAME, 2);
    bench.desktop.close(1);
    // It is behind another app, so the front does not name it.
    bench.desktop.0.borrow_mut().front = None;
    bench.wait(10_000);
    assert!(bench.asked().is_empty());
    assert_eq!(bench.desktop.0.borrow().listings, 1);
    bench.desktop.close(2);
    bench.wait(10_000);
    assert_eq!(bench.asked(), ["give back"]);
}

#[test]
fn the_light_of_the_app_in_front_follows_the_one_that_closed() {
    let choices = Arc::default();
    let mut bench = Bench::new(&choices, rules(&[("game", GAME), ("player", PLAYER)]));
    bench.desktop.open(PLAYER, 2);
    bench.desktop.open(GAME, 1);
    bench.say(Said::Front);
    bench.wait(5_000);
    // The player comes to the front as the game goes, and the news of it is lost.
    bench.desktop.close(1);
    bench.wait(5_000);
    assert_eq!(bench.asked(), ["game", "player"]);
}

#[test]
fn a_choice_by_hand_makes_what_is_open_quiet() {
    let choices = Arc::new(AtomicU64::new(0));
    let mut bench = Bench::new(&choices, rules(&[("game", GAME), ("player", PLAYER)]));
    bench.desktop.open(PLAYER, 2);
    bench.desktop.open(GAME, 1);
    bench.say(Said::Front);
    bench.wait(5_000);
    choices.fetch_add(1, Ordering::SeqCst);
    bench.say(Said::HandChoice);
    bench.desktop.close(1);
    bench.say(Said::Front);
    bench.wait(10_000);
    assert_eq!(bench.asked(), ["game"], "the player was open then");
    bench.desktop.close(2);
    bench.wait(3_000);
    bench.desktop.open(PLAYER, 3);
    bench.say(Said::Front);
    bench.wait(3_000);
    assert_eq!(bench.asked(), ["player"]);
}

/// The choice is counted before the rule hears of it, so an answer that crosses it is told apart.
#[test]
fn an_answer_that_crosses_a_choice_by_hand_is_late() {
    let choices = Arc::new(AtomicU64::new(0));
    let mut bench = Bench::new(&choices, rules(&[("game", GAME)]));
    bench.desktop.open(GAME, 1);
    bench.say(Said::Front);
    bench.wait(1_000);
    choices.fetch_add(1, Ordering::SeqCst);
    bench.wait(1_000);
    assert_eq!(bench.asked(), ["late game"]);
    bench.say(Said::HandChoice);
    bench.wait(10_000);
    assert!(bench.asked().is_empty());
}

#[test]
fn a_light_that_does_not_start_is_not_asked_for_again_and_again() {
    let choices = Arc::default();
    let mut bench = Bench::new(&choices, rules(&[("game", GAME)]));
    *bench.lights.refuses.lock().unwrap() = true;
    bench.desktop.open(GAME, 1);
    bench.say(Said::Front);
    bench.wait(60_000);
    assert_eq!(bench.asked(), ["game"]);
}

/// Going into full screen changes no app in front, so only a look tells.
#[test]
fn full_screen_is_seen_without_a_change_of_app() {
    let choices = Arc::default();
    let full_screen = AppRules {
        full_screen: Some(AppLight::Scene("full".to_string())),
        ..AppRules::default()
    };
    let mut bench = Bench::new(&choices, full_screen);
    bench.desktop.open(PLAYER, 1);
    bench.say(Said::Front);
    bench.wait(10_000);
    assert!(bench.asked().is_empty());
    bench.desktop.change(1, |seen| seen.full_screen = true);
    bench.wait(4_000);
    assert_eq!(bench.asked(), ["full"]);
    bench.desktop.change(1, |seen| seen.full_screen = false);
    bench.wait(3_000);
    assert_eq!(bench.asked(), ["give back"]);
}

/// Many games minimise themselves when they lose the front, and one of another app then is no end.
#[test]
fn a_full_screen_window_that_is_minimised_keeps_its_light() {
    let full_screen = || AppRules {
        full_screen: Some(AppLight::Scene("full".to_string())),
        ..AppRules::default()
    };
    for ends_by_closing in [true, false] {
        let choices = Arc::default();
        let mut bench = Bench::new(&choices, full_screen());
        bench.desktop.open(PLAYER, 1);
        bench.desktop.open(GAME, 2);
        bench.desktop.change(2, |seen| seen.full_screen = true);
        bench.say(Said::Front);
        bench.wait(3_000);
        assert_eq!(bench.asked(), ["full"]);
        bench.desktop.minimise(2);
        bench.say(Said::Front);
        bench.wait(60_000);
        assert!(bench.asked().is_empty());
        if ends_by_closing {
            bench.desktop.close(2);
        } else {
            bench.desktop.bring_back(2, false);
            bench.say(Said::Front);
        }
        bench.wait(3_000);
        assert_eq!(bench.asked(), ["give back"], "closed: {ends_by_closing}");
    }
}

/// The user looks for another light in LumaSync's window, and the game minimises itself for it.
#[test]
fn a_choice_by_hand_over_a_minimised_full_screen_window_stays() {
    let choices = Arc::new(AtomicU64::new(0));
    let full_screen = AppRules {
        full_screen: Some(AppLight::Scene("full".to_string())),
        ..AppRules::default()
    };
    let mut bench = Bench::new(&choices, full_screen);
    bench.desktop.open(GAME, 1);
    bench.desktop.change(1, |seen| seen.full_screen = true);
    bench.say(Said::Front);
    bench.wait(3_000);
    bench.desktop.minimise(1);
    bench.say(Said::Front);
    choices.fetch_add(1, Ordering::SeqCst);
    bench.say(Said::HandChoice);
    bench.wait(10_000);
    bench.desktop.bring_back(1, true);
    bench.say(Said::Front);
    bench.wait(10_000);
    assert_eq!(bench.asked(), ["full"]);
}

#[test]
fn with_a_list_and_nothing_on_only_the_app_in_front_is_heard() {
    let choices = Arc::default();
    let mut bench = Bench::new(&choices, rules(&[("game", GAME)]));
    bench.desktop.open(PLAYER, 1);
    bench.say(Said::Front);
    assert_eq!(
        bench.wait(3_600_000),
        1,
        "one more look for each time a window comes to the front"
    );
}

#[test]
fn nothing_is_looked_at_while_the_user_is_away() {
    let choices = Arc::default();
    let mut bench = Bench::new(&choices, rules(&[("game", GAME)]));
    bench.desktop.open(GAME, 1);
    bench.say(Said::Front);
    bench.wait(5_000);
    bench.say(Said::Event(Event::Away));
    // The lock screen comes to the front.
    bench.desktop.0.borrow_mut().front = None;
    bench.say(Said::Front);
    assert_eq!(bench.wait(3_600_000), 0);
    bench.desktop.close(1);
    bench.say(Said::Event(Event::Back));
    bench.wait(2_000);
    assert_eq!(bench.asked(), ["game", "give back"]);
}

// --- The thread ---

/// Tells the test when it begins to listen, and when it is dropped.
struct Telling(Sender<&'static str>);

impl Desktop for Telling {
    fn listen(&mut self, _: Box<dyn Fn() + Send>) -> Result<(), String> {
        self.0.send("listens").unwrap();
        Ok(())
    }

    fn front(&mut self) -> Option<Seen> {
        None
    }

    fn open_windows(&mut self) -> Vec<Seen> {
        Vec::new()
    }

    fn still_open(&mut self, _: WindowId) -> Option<Stands> {
        None
    }
}

impl Drop for Telling {
    fn drop(&mut self) {
        let _ = self.0.send("gone");
    }
}

#[test]
fn an_empty_list_has_no_thread_and_listens_to_nothing() {
    let (tell, told) = mpsc::channel();
    let tell = Mutex::new(tell);
    let apps = AppLights::new(
        Arc::new(FakeLights::default()),
        Box::new(move || Box::new(Telling(tell.lock().unwrap().clone()))),
        Box::new(|_| {}),
    );
    let next = || told.recv_timeout(Duration::from_secs(30)).unwrap();

    apps.ready();
    apps.away();
    apps.back();
    apps.hand_choice();
    apps.set_rules(AppRules::default());
    assert!(!apps.is_running());
    assert!(told.try_recv().is_err(), "nothing was made to listen");

    for _ in 0..3 {
        apps.set_rules(rules(&[("game", GAME)]));
        assert!(apps.is_running());
        assert_eq!(next(), "listens");
        apps.set_rules(AppRules::default());
        assert_eq!(next(), "gone");
        assert!(!apps.is_running());
    }

    apps.set_rules(rules(&[("game", GAME)]));
    assert_eq!(next(), "listens");
    apps.quit();
    assert_eq!(next(), "gone");
    apps.set_rules(rules(&[("game", GAME)]));
    assert!(!apps.is_running(), "nothing begins after the quit");
}

/// A desktop with the game in front, that breaks when it is told to.
struct Breaking {
    broken: Arc<AtomicBool>,
}

impl Breaking {
    const GAME: WindowId = WindowId {
        handle: 1,
        process: 7,
    };
}

impl Desktop for Breaking {
    fn listen(&mut self, _: Box<dyn Fn() + Send>) -> Result<(), String> {
        Ok(())
    }

    fn front(&mut self) -> Option<Seen> {
        assert!(!self.broken.swap(false, Ordering::SeqCst), "it broke");
        self.open_windows().pop()
    }

    fn open_windows(&mut self) -> Vec<Seen> {
        vec![Seen {
            window: Self::GAME,
            key: AppKey::file(GAME),
            full_screen: false,
        }]
    }

    fn still_open(&mut self, window: WindowId) -> Option<Stands> {
        (window == Self::GAME).then_some(Stands::Normal)
    }
}

fn until(what: &str, mut holds: impl FnMut() -> bool) {
    let begin = Instant::now();
    while !holds() {
        assert!(begin.elapsed() < Duration::from_secs(30), "never: {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// With the thread goes what it knew: that a light is on, and what for.
#[test]
fn a_thread_that_broke_off_begins_again_with_the_list_and_gives_the_light_back() {
    let broken = Arc::new(AtomicBool::new(false));
    let lights = Arc::new(FakeLights::default());
    let asked = |what: &str| {
        until(what, || !lights.asked.lock().unwrap().is_empty());
        assert_eq!(std::mem::take(&mut *lights.asked.lock().unwrap()), [what]);
    };
    let apps = AppLights::new(
        Arc::clone(&lights) as Arc<dyn Lights>,
        Box::new({
            let broken = Arc::clone(&broken);
            move || {
                Box::new(Breaking {
                    broken: Arc::clone(&broken),
                })
            }
        }),
        Box::new(|_| {}),
    );
    let breaks = || {
        broken.store(true, Ordering::SeqCst);
        until("the thread is gone", || !apps.is_running());
    };
    apps.ready();
    apps.set_rules(rules(&[("game", GAME)]));
    asked("game");
    breaks();
    apps.set_rules(AppRules::default());
    asked("give back");
    until("the thread is gone", || !apps.is_running());

    apps.set_rules(rules(&[("game", GAME)]));
    asked("game");
    breaks();
    // The user's own choice since then is what stays.
    apps.hand_choice();
    apps.set_rules(rules(&[("player", PLAYER)]));
    assert!(apps.is_running());
    apps.set_rules(AppRules::default());
    until("the thread is gone", || !apps.is_running());
    assert!(lights.asked.lock().unwrap().is_empty());
}

/// Windows the test opens and closes under a rule on its own thread.
#[derive(Clone, Default)]
struct Shelf(Arc<Mutex<Vec<Seen>>>);

impl Shelf {
    fn put(&self, handle: u64, path: &str, full_screen: bool) {
        self.0.lock().unwrap().push(Seen {
            window: WindowId { handle, process: 7 },
            key: AppKey::file(path),
            full_screen,
        });
    }
}

impl Desktop for Shelf {
    fn listen(&mut self, _: Box<dyn Fn() + Send>) -> Result<(), String> {
        Ok(())
    }

    fn front(&mut self) -> Option<Seen> {
        self.0.lock().unwrap().last().cloned()
    }

    fn open_windows(&mut self) -> Vec<Seen> {
        self.0.lock().unwrap().clone()
    }

    fn still_open(&mut self, window: WindowId) -> Option<Stands> {
        let shelf = self.0.lock().unwrap();
        let seen = shelf.iter().find(|seen| seen.window == window)?;
        Some(if seen.full_screen {
            Stands::FullScreen
        } else {
            Stands::Normal
        })
    }
}

fn no_strip() -> LightingOutcome {
    LightingOutcome {
        request_id: 0,
        origin: LightingOrigin::Boot,
        kind: LightingModeKind::Solid,
        status: CommandStatus::new("OUTPUTS_REFUSED", "", None),
        outcome: ApplyOutputsOutcome::default(),
    }
}

#[test]
fn the_list_is_told_whose_light_is_on_and_whose_did_not_start() {
    let shelf = Shelf::default();
    let lights = Arc::new(FakeLights::default());
    let told = Arc::new(Mutex::new(Vec::<AppLightsSnapshot>::new()));
    let apps = AppLights::new(
        Arc::clone(&lights) as Arc<dyn Lights>,
        Box::new({
            let shelf = shelf.clone();
            move || Box::new(shelf.clone())
        }),
        Box::new({
            let told = Arc::clone(&told);
            move |shown| told.lock().unwrap().push(shown)
        }),
    );
    let on = |row: Option<&str>| {
        until("the light in the list", || {
            apps.shown().on.as_deref() == row
        });
    };
    let mut list = rules(&[("game", GAME), ("player", PLAYER)]);
    list.full_screen = Some(AppLight::Scene("film".into()));
    apps.ready();
    apps.set_rules(list.clone());
    assert_eq!(apps.shown().on, None);

    shelf.put(1, GAME, false);
    on(Some("game"));
    shelf.0.lock().unwrap().clear();
    on(None);
    shelf.put(2, r"C:\Other\other.exe", true);
    on(Some(FULL_SCREEN_ROW));
    shelf.0.lock().unwrap().clear();
    on(None);

    *lights.refuses.lock().unwrap() = true;
    *lights.why.lock().unwrap() = Some(no_strip());
    shelf.put(3, PLAYER, false);
    until("why it did not start", || apps.shown().refused.is_some());
    let shown = apps.shown();
    assert_eq!(shown.on, None);
    let refused = shown.refused.expect("a reason");
    assert_eq!(refused.row, "player");
    assert_eq!(refused.why.status.code, "OUTPUTS_REFUSED");

    // Any other list, and the reason is an old one.
    list.listed.pop();
    apps.set_rules(list.clone());
    assert!(apps.shown().refused.is_none());
    let revision = apps.shown().revision;
    apps.set_rules(list);
    assert_eq!(apps.shown().revision, revision, "the same list is no news");

    let told = told.lock().unwrap();
    let revisions: Vec<u64> = told.iter().map(|shown| shown.revision).collect();
    assert_eq!(revisions, (1..=revision).collect::<Vec<_>>());
    let last = told.last().expect("something was told");
    assert!(last.on.is_none() && last.refused.is_none());
    drop(told);
    apps.quit();
}

/// The fixture `appLight.test.ts` reads as well. Why it was refused is a lighting outcome, held to its
/// contract elsewhere.
#[test]
fn what_the_list_says_is_sent_as_the_contract_names_it() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../src/shared/contracts/__tests__/fixtures/appRules.json"
    ))
    .expect("the fixture parses");
    let shown = AppLightsSnapshot {
        revision: 7,
        on: Some("1".into()),
        refused: Some(RefusedAppLight {
            row: FULL_SCREEN_ROW.into(),
            why: Box::new(no_strip()),
        }),
    };
    let mut sent = serde_json::to_value(&shown).unwrap();
    assert_eq!(sent["refused"]["why"]["status"]["code"], "OUTPUTS_REFUSED");
    sent["refused"]["why"] = "a LightingOutcome".into();
    assert_eq!(sent, fixture["appLights"]);
    let nothing = serde_json::to_value(AppLightsSnapshot::default()).unwrap();
    assert!(nothing["on"].is_null() && nothing["refused"].is_null());
}
