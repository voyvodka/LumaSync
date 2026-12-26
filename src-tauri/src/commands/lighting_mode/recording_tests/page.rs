//! One page of the recording: its lines, how they are kept in a file, and how what is sent now is held
//! to it.
//!
//! A sent line ends with two numbers. The first is a checksum of every byte. The second is a sum that
//! gives each byte a weight by its place, so it moves a little when a byte is a step off, and far when
//! colours, places or lengths change.

use std::collections::BTreeMap;
use std::fmt::Display;
use std::hint::black_box;
use std::path::PathBuf;

/// How far the second number of a line may be off on a computer whose math functions round another
/// way than those of the one that recorded: four bytes a step off. `powf`, `cbrt` and their like come
/// from the system. With the last bit of half their results turned over, this number was off in one
/// packet of a hundred at 600 LEDs, by 7 at most.
const NEAR: u64 = 4 * 7;

const MATH: &str = "# math ";

/// One packet of a page.
struct Sent {
    at: f64,
    length: u64,
    weight: u64,
}

fn by_output(lines: &[String]) -> BTreeMap<&str, Vec<Sent>> {
    let mut outputs: BTreeMap<&str, Vec<Sent>> = BTreeMap::new();
    // Each part of a page has a clock of its own, which starts again.
    let mut part = 0.0;
    let mut last = 0.0;
    for line in lines.iter().filter(|line| !line.starts_with('#')) {
        let words: Vec<&str> = line.split(' ').collect();
        let [at, to, length, _, weight] = words[..] else {
            panic!("no packet: {line}");
        };
        let at: f64 = at.parse().expect("a time");
        if at < last {
            part += 1e6;
        }
        last = at;
        let weight = weight.parse().expect("a sum");
        let sent = Sent {
            at: part + at,
            length: length.parse().expect("a length"),
            weight,
        };
        outputs.entry(to).or_default().push(sent);
    }
    outputs
}

pub(super) struct Page {
    name: &'static str,
    lines: Vec<String>,
}

impl Page {
    pub(super) fn new(name: &'static str) -> Self {
        Self {
            name,
            lines: vec![format!("{MATH}{:08x}", math())],
        }
    }

    /// What happens to the lights from here on.
    pub(super) fn note(&mut self, text: impl Display) {
        self.lines.push(format!("# {text}"));
    }

    /// Something that is not a packet and belongs to the order of what is sent.
    pub(super) fn says(&mut self, text: impl Display) {
        self.lines.push(text.to_string());
    }

    pub(super) fn sent(&mut self, to: impl Display, bytes: &[u8]) {
        self.weighed(to, bytes, bytes);
    }

    /// `sent` for bytes that are floating point: `light` is the same in whole steps.
    pub(super) fn weighed(&mut self, to: impl Display, bytes: &[u8], light: &[u8]) {
        let (sum, weight) = (checksum(bytes), weight(light));
        self.lines
            .push(format!("{to} {} {sum:08x} {weight}", bytes.len()));
    }

    fn file(&self) -> PathBuf {
        let folder = "src/commands/lighting_mode/recording_tests/recorded";
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join(folder)
            .join(format!("{}.txt", self.name))
    }

    pub(super) fn write(&self) {
        std::fs::write(self.file(), self.lines.join("\n") + "\n").expect("the page is written");
    }

    /// What the cable is sent before what the rest is, within each step: a cable and a WLED device do not wait
    /// for each other, so which of the two is first says nothing.
    pub(super) fn cable_first(mut self) -> Self {
        let is_note = |line: &String| line.starts_with('#');
        for step in self.lines.split_mut(is_note) {
            step.sort_by_key(|line| !line.starts_with("COM"));
        }
        self
    }

    /// What one output of it is sent.
    pub(super) fn of(mut self, output: &str) -> Self {
        let is_its =
            |line: &String| line.starts_with('#') || line.split(' ').nth(1) == Some(output);
        self.lines.retain(is_its);
        self
    }

    /// Fails unless `other` is what the same outputs are sent on the same script by a loop that wakes more
    /// often: each as many packets, at its own beat, and at the same moment the same light.
    pub(super) fn is_kept_by(&self, other: &Self) {
        let (own, other) = (by_output(&self.lines), by_output(&other.lines));
        assert_eq!(own.len(), other.len(), "the outputs");
        for (to, own) in own {
            let other = &other[to];
            let counts = own.len().abs_diff(other.len());
            assert!(
                counts <= 1,
                "{to}: {} packets, {} beside",
                own.len(),
                other.len()
            );
            let shortest = |sent: &[Sent]| {
                let gaps = sent.windows(2).map(|pair| pair[1].at - pair[0].at);
                gaps.fold(f64::MAX, f64::min)
            };
            let (gap, beside) = (shortest(&own), shortest(other));
            assert!(beside >= gap - 2.0, "{to}: {beside} ms apart, {gap} before");
            let mut same = 0;
            let pairs = own.iter().zip(other);
            for (sent, beside) in pairs.filter(|(sent, beside)| sent.at == beside.at) {
                same += 1;
                let off = sent.weight.abs_diff(beside.weight);
                // Half a step a byte, whose weight is 4 in the middle: a glide begins when its picture is
                // read, and a late wake puts that off by up to 1 ms.
                assert!(
                    off <= 2 * sent.length,
                    "{to} at {} ms: off by {off}",
                    sent.at
                );
            }
            assert!(
                same * 2 > own.len(),
                "{to}: {same} of {} compared",
                own.len()
            );
            let last = |sent: &[Sent]| sent.last().map(|sent| sent.weight);
            assert_eq!(last(&own), last(other), "{to}: what it rests on");
        }
    }

    /// What differs from the recording, `None` where nothing does. The page as it is now is then left
    /// beside the build, to be compared line by line.
    pub(super) fn differs(&self) -> Option<String> {
        let recorded = std::fs::read_to_string(self.file())
            .unwrap_or_else(|error| panic!("{} has no recording: {error}", self.name));
        let difference = difference(&recorded, &self.lines.join("\n"))?;
        let folder = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/recording");
        let now = folder.join(format!("{}.txt", self.name));
        std::fs::create_dir_all(&folder).expect("a folder beside the build");
        std::fs::write(&now, self.lines.join("\n") + "\n").expect("the page is written");
        Some(format!(
            "{}: {difference}\n  all of it: git diff --no-index \"{}\" \"{}\"",
            self.name,
            self.file().display(),
            now.display()
        ))
    }
}

/// Said of the first line that differs, with the last note before it.
fn difference(recorded: &str, now: &str) -> Option<String> {
    let (mut recorded, mut now) = (recorded.lines(), now.lines());
    let same_math = recorded.next() == now.next();
    let (recorded, now): (Vec<&str>, Vec<&str>) = (recorded.collect(), now.collect());
    let is_same = |one: &str, other: &str| one == other || (!same_math && is_near(one, other));
    let longest = recorded.len().max(now.len());
    let differs = |at: &usize| match (recorded.get(*at), now.get(*at)) {
        (Some(one), Some(other)) => !is_same(one, other),
        _ => true,
    };
    let first = (0..longest).find(differs)?;
    let during = recorded[..first.min(recorded.len())]
        .iter()
        .rfind(|line| line.starts_with('#'))
        .unwrap_or(&"# the start");
    let line = |lines: &[&str]| lines.get(first).copied().unwrap_or("nothing").to_string();
    Some(format!(
        "{} of {} lines differ, {} now. The first is line {}, in \"{}\"\n  recorded: {}\n  now:      {}",
        (0..longest).filter(differs).count(),
        recorded.len(),
        now.len(),
        first + 2,
        during.trim_start_matches("# "),
        line(&recorded),
        line(&now),
    ))
}

/// The same packet but for its checksum, with light that is as good as the same.
fn is_near(recorded: &str, now: &str) -> bool {
    fn parts(line: &str) -> Option<(&str, u64)> {
        let (rest, weight) = line.rsplit_once(' ')?;
        let (what, _) = rest.rsplit_once(' ')?;
        Some((what, weight.parse().ok()?))
    }
    match (parts(recorded), parts(now)) {
        (Some((what, weight)), Some((is, weighs))) => {
            !recorded.starts_with('#') && what == is && weight.abs_diff(weighs) <= NEAR
        }
        _ => false,
    }
}

/// FNV-1a.
fn checksum(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0x811c_9dc5, |sum, byte| {
        (sum ^ u32::from(*byte)).wrapping_mul(0x0100_0193)
    })
}

/// Without the last byte, which is a checksum of its own on a LumaSync strip.
fn weight(light: &[u8]) -> u64 {
    let (_, light) = light.split_last().unwrap_or((&0, &[]));
    let weigh = |(place, byte): (usize, &u8)| (place as u64 % 7 + 1) * u64::from(*byte);
    light.iter().enumerate().map(weigh).sum()
}

/// Two computers with the same number round every light the same way.
fn math() -> u32 {
    let mut bits = Vec::new();
    for step in 0..4096_u16 {
        let x = black_box((f32::from(step) + 0.5) / 4096.0);
        let angle = x * std::f32::consts::TAU;
        for y in [
            x.powf(2.2),
            x.powf(1.0 / 2.2),
            x.powf(2.4),
            x.powf(1.0 / 2.4),
            x.powf(3.0 * x),
            x.cbrt(),
            (-4.0 * x).exp(),
            x.exp2(),
            x.ln(),
            angle.sin(),
            angle.cos(),
            x.atan2(1.0 - x),
            x.hypot(1.0 - x),
        ] {
            bits.extend_from_slice(&y.to_bits().to_be_bytes());
        }
    }
    checksum(&bits)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page_of(math: &str, frames: &[&[u8]]) -> String {
        let mut page = Page::new("a page");
        page.lines = vec![format!("{MATH}{math}")];
        page.note("a still picture");
        for (at, frame) in frames.iter().enumerate() {
            page.sent(format!("{at}.000 usb"), frame);
        }
        page.lines.join("\n")
    }

    const FRAME: [u8; 9] = [10, 200, 30, 10, 200, 30, 10, 200, 30];

    #[test]
    fn a_byte_that_moved_is_found_and_said_with_what_the_lights_did() {
        let mut moved = FRAME;
        moved[4] += 1;
        let recorded = page_of("same", &[&FRAME, &FRAME, &FRAME]);
        assert_eq!(difference(&recorded, &recorded), None);

        let said = difference(&recorded, &page_of("same", &[&FRAME, &moved, &FRAME])).unwrap();

        assert!(said.starts_with("1 of 4 lines differ, 4 now."), "{said}");
        assert!(said.contains("line 4, in \"a still picture\""), "{said}");
    }

    #[test]
    fn a_packet_too_many_or_too_few_is_a_difference_on_every_computer() {
        for math in ["same", "another"] {
            let recorded = page_of("same", &[&FRAME, &FRAME]);
            for frames in [&[&FRAME[..]][..], &[&FRAME, &FRAME, &FRAME]] {
                assert!(difference(&recorded, &page_of(math, frames)).is_some());
            }
        }
    }

    #[test]
    fn which_of_a_cable_and_a_device_is_first_says_nothing_and_the_order_of_each_does() {
        let off = |lines: &[&str]| {
            let mut page = Page::new("a page");
            page.note("off");
            lines.iter().for_each(|line| page.says(line));
            page.note("on");
            page.says("wled 9 2 2");
            page.cable_first().lines
        };
        let recorded = off(&["COM-TEST 9 1 1", "wled 9 0 0", "wled:off"]);
        assert_eq!(off(&["wled 9 0 0", "wled:off", "COM-TEST 9 1 1"]), recorded);
        assert_ne!(off(&["COM-TEST 9 1 1", "wled:off", "wled 9 0 0"]), recorded);
    }

    /// The other system's math moves a light by a step here and there, and nothing else.
    #[test]
    fn a_computer_that_rounds_another_way_is_held_to_the_light_and_not_to_its_last_step() {
        let recorded = page_of("same", &[&FRAME]);
        let on_another = |frame: &[u8]| difference(&recorded, &page_of("another", &[frame]));
        let mut a_step = FRAME;
        a_step[4] += 1;
        assert_eq!(on_another(&a_step), None);

        let mut swapped = FRAME;
        swapped
            .as_chunks_mut::<3>()
            .0
            .iter_mut()
            .for_each(|led| led.swap(0, 1));
        assert!(on_another(&swapped).is_some(), "red and green swapped");
        assert!(on_another(&FRAME[..6]).is_some(), "an LED too few");
        assert!(on_another(&[0; 9]).is_some(), "dark");
    }
}
