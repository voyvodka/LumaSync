use lights::driver::*;
use lights::drivers::nanoleaf_usb::NanoleafUsb;
use lights::lane::Picture;
use lights::life::{State, Want};
use lights::shape::Shape;
use lights::sim::*;

/// A strip or a dock: takes a message over several reports and answers each one.
struct Device {
    model: &'static [u8; 6],
    zones: Vec<[u8; 3]>,
    on: bool,
    level: u8,
    /// A message whose later reports are still to come.
    held: Vec<u8>,
    /// Somebody plays with its buttons: a notice goes ahead of every answer, in its own report or in the
    /// same one.
    buttons: Option<bool>,
    frames: Vec<Duration>,
    /// It flashed, or its supply gave in.
    flashed: bool,
    browned_out: bool,
    refuses: bool,
    /// So many frames from now on, and then it takes them again.
    refuses_frames: u32,
    /// When it was asked whether it is on.
    asked: Vec<Duration>,
}

impl Device {
    fn strip(count: usize) -> Self {
        Self::new(b"NL82K2", count)
    }

    fn dock() -> Self {
        Self::new(b"NL82K1", 64)
    }

    fn new(model: &'static [u8; 6], count: usize) -> Self {
        Self {
            model,
            zones: vec![[9; 3]; count],
            on: true,
            level: 128,
            held: vec![],
            buttons: None,
            frames: vec![],
            flashed: false,
            browned_out: false,
            refuses: false,
            refuses_frames: 0,
            asked: vec![],
        }
    }

    /// The error code and what follows it.
    fn answer(&mut self, now: Duration, kind: u8, value: &[u8]) -> Vec<u8> {
        if self.refuses && matches!(kind, 0x02 | 0x07 | 0x09) {
            return vec![1];
        }
        match (kind, value) {
            (0x02, _) if self.refuses_frames > 0 => {
                self.refuses_frames -= 1;
                vec![1]
            }
            (0x02, _) => {
                assert_eq!(value.len() % 3, 0);
                if !self.on || self.level == 0 || value.len() > 3 * self.zones.len() {
                    return vec![1];
                }
                self.frames.push(now);
                let mean = value.iter().map(|v| usize::from(*v)).sum::<usize>() / value.len();
                self.browned_out |= *self.model == *b"NL82K1" && mean > 110;
                self.flashed |= self.frames.windows(2).any(|two| two[1] - two[0] < ms(25));
                for (zone, grb) in self.zones.iter_mut().zip(value.chunks(3)) {
                    *zone = [grb[1], grb[0], grb[2]];
                }
                vec![0]
            }
            (0x03, []) => vec![0, self.zones.len() as u8],
            (0x06, []) => {
                self.asked.push(now);
                vec![0, u8::from(self.on)]
            }
            (0x07, [on @ (0 | 1)]) => {
                self.on = *on == 1;
                vec![0]
            }
            (0x08, []) => vec![0, self.level],
            (0x09, [level]) => {
                // Seen on one strip: asked for 0, read back 16.
                self.level = (*level).max(16);
                vec![0]
            }
            (0x0C, []) => [&[0], &self.model[..]].concat(),
            other => panic!("{other:02x?} is not known to be safe"),
        }
    }
}

fn padded(bytes: &[u8]) -> Vec<u8> {
    let mut report = bytes.to_vec();
    report.resize(64, 0);
    report
}

impl Fake for Device {
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        assert_eq!((bytes.len(), bytes[0]), (65, 0), "64 bytes behind a zero");
        self.held.extend(&bytes[1..]);
        let whole = 3 + usize::from(u16::from_be_bytes([self.held[1], self.held[2]]));
        if self.held.len() < whole {
            return vec![];
        }
        let held = std::mem::take(&mut self.held);
        assert!(held.len() - whole < 64, "a report too many");
        assert!(held[whole..].iter().all(|byte| *byte == 0));
        let told = self.answer(now, held[0], &held[3..whole]);
        let mut answer = vec![0x80 | held[0], 0, told.len() as u8];
        answer.extend(told);
        let press = [0x85, 0, 4, 1, 0, 2, 1];
        match self.buttons {
            None => vec![padded(&answer)],
            Some(false) => vec![padded(&press), padded(&answer)],
            Some(true) => vec![padded(&[&press[..], &answer].concat())],
        }
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        if self.on {
            self.zones.clone()
        } else {
            vec![[0; 3]; self.zones.len()]
        }
    }
    fn memory(&self) -> String {
        format!("{} {}", self.on, self.level)
    }
    /// Its scenes are chosen with its button, and it does not say which one.
    fn user_sets(&mut self, which: u8) {
        match which {
            2 => self.on = false,
            which => {
                self.level = 60 + which;
                self.zones.fill([9; 3]);
            }
        }
    }
    /// Full brightness: whether an order about it switches the strip on is not known.
    fn keeps_ours(&self, _: u8, which: u8) -> bool {
        which == 2
    }
    fn refuse(&mut self) -> bool {
        self.refuses = true;
        true
    }
    fn restart(&mut self) {
        self.zones.fill([9; 3]);
        self.held.clear();
    }
    fn tells_a_person(&self, which: u8) -> bool {
        which == 2
    }
}

#[test]
fn it_conforms() {
    for count in [48, 64, 75] {
        conform::<NanoleafUsb, _>(|| Device::strip(count), &Setup::default());
    }
}

#[test]
fn it_conforms_while_somebody_plays_with_its_buttons() {
    for together in [false, true] {
        let fresh = || Device {
            buttons: Some(together),
            ..Device::strip(48)
        };
        conform::<NanoleafUsb, _>(fresh, &Setup::default());
    }
}

fn reports(message: &[u8]) -> Vec<Vec<u8>> {
    let report = |part: &[u8]| [&[0], &padded(part)[..]].concat();
    message.chunks(64).map(report).collect()
}

/// `02 00 C0` as two drivers for the dock test it, then green first as one of them does.
#[test]
fn the_docks_frame_is_the_published_one() {
    let mut light = vec![[0.0; 3]; 64];
    // 0x11, 0x22, 0x33 as light.
    light[0] = [0.005_605, 0.015_996, 0.033_105];
    let look = NanoleafUsb::look(&mut World::new(Device::dock()), &Setup::default()).unwrap();
    let mut lane = lights::lane::Lane::<NanoleafUsb>::new(look, 0, ms(0));
    lane.post(&Picture::drawn(&light), ms(0));
    let mut expected = vec![0x02, 0x00, 0xC0, 0x22, 0x11, 0x33];
    expected.resize(195, 0);
    assert_eq!(lane.step(ms(0)).0.packets(), reports(&expected));
}

#[test]
fn red_goes_out_as_worked_out_from_the_vendors_table() {
    for (count, high, low, last) in [
        (48, 0x00, 0x90, 19),
        (75, 0x00, 0xE1, 36),
        (100, 1, 0x2C, 47),
    ] {
        let red = vec![[255, 0, 0]; count];
        let strip = Device::strip(count);
        let sent = first_frame::<NanoleafUsb, _>(strip, &Setup::default(), &red, 1.0);
        let mut expected = vec![0x02, high, low];
        expected.extend([0, 255, 0].repeat(count));
        assert_eq!(expected.len() % 64, last);
        assert_eq!(sent, reports(&expected));
        assert_eq!(sent[0][..10], [0, 2, high, low, 0, 255, 0, 0, 255, 0]);
    }
}

/// 61 colour bytes fit the first report. A driver that put 60 there showed every colour behind them one
/// byte late.
#[test]
fn a_report_ends_inside_a_colour() {
    let mut light = vec![[0.000_304, 0.000_607, 0.000_911]; 21];
    light.push([0.005_182, 0.014_444, 0.029_557]);
    let look = NanoleafUsb::look(&mut World::new(Device::strip(22)), &Setup::default()).unwrap();
    let mut lane = lights::lane::Lane::<NanoleafUsb>::new(look, 0, ms(0));
    lane.post(&Picture::drawn(&light), ms(0));
    let sent = lane.step(ms(0)).0.packets();
    assert_eq!(sent[0][58..], [2, 1, 3, 2, 1, 3, 2]);
    assert_eq!(sent[1][..7], [0, 1, 3, 0x20, 0x10, 0x30, 0]);
}

#[test]
fn it_says_which_one_it_is_and_how_long() {
    for (device, model, zones) in [
        (Device::strip(48), "NL82K2", 48),
        (Device::dock(), "NL82K1", 64),
        (Device::strip(255), "NL82K2", 255),
    ] {
        let look = NanoleafUsb::look(&mut World::new(device), &Setup::default()).unwrap();
        assert_eq!(look.met.unwrap().model.as_deref(), Some(model));
        assert_eq!(look.shape, Shape::Chain { zones });
    }
    let none = NanoleafUsb::look(&mut World::new(Device::strip(0)), &Setup::default());
    assert_eq!(none.err(), Some(Trouble::Garbled("length")));
}

/// White, stripes and noise: the mean of what is sent stays where the dock is known to live, and it gets
/// no more than 40 frames a second.
#[test]
fn the_dock_never_draws_more_than_it_can() {
    let mut world = World::new(Device::dock());
    let mut opened = open::<NanoleafUsb, _>(&mut world, &Setup::default()).unwrap();
    let mut luck = 1_u32;
    world.stream(&mut opened.lane, secs(20), |now| {
        let every = now.as_millis() as usize / 500 + 1;
        Some(
            (0..64)
                .map(|zone| {
                    luck = luck.wrapping_mul(69_069).wrapping_add(1);
                    let noise = (luck >> 16) as f32 / 65_535.0;
                    match every % 3 {
                        0 => [1.0; 3],
                        1 if zone % every == 0 => [1.0; 3],
                        1 => [0.0; 3],
                        _ => [noise, 1.0 - noise, noise],
                    }
                })
                .collect(),
        )
    });
    assert!(!world.fake.browned_out);
    assert!(!world.fake.flashed);
    let white = world.fake.zones.iter().flatten().max().copied();
    assert!(white > Some(100), "and is not darker than it has to be");

    world.fake.frames.clear();
    world.stream(&mut opened.lane, secs(5), |now| {
        Some(picture(64, now.as_millis() as usize / 8).0)
    });
    assert!(!world.fake.flashed);
    let frames = world.fake.frames.len();
    assert!((180..=200).contains(&frames), "{frames} in 5 s");
}

/// A layout may be longer than the dock or shorter: what counts is what the dock itself gets.
#[test]
fn the_dock_is_safe_under_a_layout_of_any_length() {
    for zones in [32, 64, 100, 416] {
        let setup = Setup {
            zones: Some(zones),
            ..Setup::default()
        };
        let mut world = World::new(Device::dock());
        let mut opened = open::<NanoleafUsb, _>(&mut world, &setup).unwrap();
        let mut light = vec![[0.0; 3]; usize::from(zones)];
        light.iter_mut().take(64).for_each(|zone| *zone = [1.0; 3]);
        world.stream(&mut opened.lane, secs(1), |_| Some(light.clone()));
        assert!(!world.fake.browned_out, "{zones} zones");
        let white = world.fake.zones[0][0];
        assert!(white > 100, "{zones} zones, and dimmed to {white}");
    }
}

/// Two frames under way at once have cost answers, so the next one waits, but not for ever.
#[test]
fn a_frame_waits_for_the_answer_to_the_last() {
    for (delay, most, least) in [(60, 17, 14), (900, 5, 3)] {
        let mut world = World::new(Device::strip(75));
        let mut opened = open::<NanoleafUsb, _>(&mut world, &Setup::default()).unwrap();
        world.delay = ms(delay);
        world.fake.frames.clear();
        world.stream(&mut opened.lane, secs(4), |now| {
            Some(picture(75, now.as_millis() as usize / 8).0)
        });
        let frames = world.fake.frames.len();
        assert!(
            (4 * least..=4 * most).contains(&frames),
            "{frames} in 4 s, answers after {delay} ms"
        );
    }
}

/// A question under way beside a frame is a second message too. It is still asked while the picture moves.
#[test]
fn no_question_goes_out_while_a_frame_waits_for_its_answer() {
    let mut world = World::new(Device::strip(48));
    let mut opened = open::<NanoleafUsb, _>(&mut world, &Setup::default()).unwrap();
    world.stream(&mut opened.lane, secs(120), |now| {
        Some(picture(48, now.as_millis() as usize / 8).0)
    });
    let Device { frames, asked, .. } = &world.fake;
    let beside = |asked: &&Duration| {
        let before = |frame: &&Duration| **frame <= **asked && **asked < **frame + world.delay;
        frames.iter().any(|frame| before(&frame))
    };
    assert_eq!(asked.iter().filter(beside).count(), 0);
    assert!(asked.len() > 10, "{} in two minutes", asked.len());
}

/// Any order keeps the device from going back to its own scene, a question too.
#[test]
fn a_still_picture_keeps_it_ours() {
    let mut world = World::new(Device::strip(48));
    let mut opened = open::<NanoleafUsb, _>(&mut world, &Setup::default()).unwrap();
    world.stream(&mut opened.lane, secs(5), |_| Some(vec![[1.0; 3]; 48]));
    world.sent.clear();
    world.stream(&mut opened.lane, secs(20), |_| None);
    let longest = world.sent.windows(2).map(|two| two[1].0 - two[0].0).max();
    assert!(longest < Some(ms(1100)), "{longest:?}");
}

/// It is on, says so, and takes no frame: that is not lit.
#[test]
fn a_strip_that_refuses_frames_is_not_called_lit() {
    let light = vec![[1.0; 3]; 48];
    let mut host = Host::<NanoleafUsb, _>::new(Device::strip(48), &Setup::default());
    host.wants(Want::Lit);
    host.run(secs(5), Some(&light));
    assert_eq!(host.life.state(), State::Lit);
    host.world.fake.refuses = true;
    host.run(secs(5), Some(&light));
    assert_eq!(host.life.state(), State::Taken);
}

/// Only a second word decides, and "I am on" is none.
#[test]
fn one_refused_frame_is_not_the_end() {
    for (still, times) in [(true, 1), (false, 1), (true, 5), (false, 5)] {
        let mut host = Host::<NanoleafUsb, _>::new(Device::strip(48), &Setup::default());
        host.wants(Want::Lit);
        host.run(secs(5), Some(&[[1.0; 3]; 48]));
        for time in 0..times {
            host.world.fake.refuses_frames = 1;
            for beat in 0..25 {
                let light = picture(48, if still { time } else { beat }).0;
                host.run(ms(40), Some(&light));
            }
            assert_eq!(host.world.fake.refuses_frames, 0, "it was refused");
            assert_eq!(host.life.state(), State::Lit, "still: {still}, {time}");
        }
        assert_eq!(host.entered, 1);
    }
}

/// Its power button works again once the app is gone.
#[test]
fn a_strip_switched_off_after_a_crash_stays_off() {
    let mut host = Host::<NanoleafUsb, _>::new(Device::strip(48), &Setup::default());
    host.wants(Want::Lit);
    host.run(secs(5), Some(&[[1.0; 3]; 48]));
    host.crash(secs(60));
    host.world.fake.on = false;
    host.run(secs(5), None);
    assert!(!host.life.owes());
    assert_eq!(host.world.fake.memory(), "false 128");
}

/// Reports with lengths that promise more than there is, or nothing.
#[test]
fn a_report_that_lies_about_its_length_is_noise() {
    let look = NanoleafUsb::look(&mut World::new(Device::strip(48)), &Setup::default()).unwrap();
    let mut session = look.session;
    for report in [
        &[0x82, 0xFF, 0xFF, 0][..],
        &[0x82, 0, 0],
        &[0x82, 0, 2, 0, 0],
        &[0x86, 0, 1, 0],
        &[0x86, 0, 2, 1, 1],
        &[0x86, 0, 2, 0, 7],
        &[0x85, 0, 0],
        &[0x82, 0],
        &[],
        &[0; 64],
    ] {
        let news = NanoleafUsb::heard(&mut session, &Heard::Message(report));
        assert_eq!(news, News::Noise, "{report:02x?}");
    }
    let taken = Heard::Message(&[0x82, 0, 1, 0]);
    assert!(matches!(
        NanoleafUsb::heard(&mut session, &taken),
        News::Acked(_)
    ));
}
