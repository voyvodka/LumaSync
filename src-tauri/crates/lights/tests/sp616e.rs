use lights::driver::*;
use lights::drivers::sp616e::Sp616e;
use lights::kit::Serial;
use lights::sim::*;

/// The careful reading of what little is known: `FF` ends a frame wherever it stands.
struct Strip {
    shown: Vec<[u8; 3]>,
    held: Vec<u8>,
}

impl Strip {
    fn new(count: usize) -> Self {
        Self {
            shown: vec![[9; 3]; count],
            held: vec![],
        }
    }
}

impl Fake for Strip {
    fn hear(&mut self, _: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        for byte in bytes {
            if *byte < 0xFF {
                self.held.push(*byte);
                continue;
            }
            for (shown, rgb) in self.shown.iter_mut().zip(self.held.as_chunks::<3>().0) {
                // The most it can be told is its most.
                *shown = [rgb[0], rgb[1], rgb[2]].map(|v| if v == 0xFE { 0xFF } else { v });
            }
            self.held.clear();
        }
        vec![]
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        self.shown.clone()
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

fn setup(count: u16) -> Setup {
    Setup {
        zones: Some(count),
        ..Setup::default()
    }
}

fn first(count: u16, colours: &[[u8; 3]]) -> Vec<u8> {
    let strip = Strip::new(count.into());
    first_frame::<Serial<Sp616e>, _>(strip, &setup(count), colours, 1.0).remove(0)
}

#[test]
fn it_conforms() {
    conform::<Serial<Sp616e>, _>(|| Strip::new(5), &setup(5));
}

/// From the tests of Backbloom.
#[test]
fn a_frame_is_the_published_one() {
    let sent = first(2, &[[1, 2, 3], [4, 5, 6]]);
    assert_eq!(sent, [1, 2, 3, 4, 5, 6, 0xFF]);
}

#[test]
fn no_colour_ends_the_frame() {
    let sent = first(3, &[[255, 0, 0], [0, 255, 0], [0, 0, 255]]);
    assert_eq!(sent, [0xFE, 0, 0, 0, 0xFE, 0, 0, 0, 0xFE, 0xFF]);
}

/// The strip was plugged in, or a frame was cut: what is left over lasts for one frame.
#[test]
fn half_a_frame_spoils_only_the_next() {
    let mut strip = Strip::new(4);
    strip.held = vec![1, 2, 3, 4, 5];
    let mut world = World::new(strip);
    let mut opened = open::<Serial<Sp616e>, _>(&mut world, &setup(4)).unwrap();
    let (light, bytes) = picture(4, 1);
    world.stream(&mut opened.lane, ms(50), |_| Some(light.clone()));
    assert_eq!(world.fake.shown, bytes);
}
