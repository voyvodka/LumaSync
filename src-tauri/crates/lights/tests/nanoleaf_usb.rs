use lights::driver::*;
use lights::drivers::nanoleaf_usb::NanoleafUsb;
use lights::lane::Picture;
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
