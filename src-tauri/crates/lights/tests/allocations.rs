//! WLED and the strips keep the app's guard: a steady frame allocates nothing on the light's thread.
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use lights::driver::*;
use lights::drivers::lumasync::LumaSync;
use lights::drivers::wled::Wled;
use lights::kit::Serial;
use lights::lane::Picture;
use lights::rounding::NEUTRAL;
use lights::sim::*;
use serde_json::{json, Value};

thread_local!(static COUNT: Cell<usize> = const { Cell::new(0) });

struct Counting;

// SAFETY: every call goes to the system's allocator as it came.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let _ = COUNT.try_with(|count| count.set(count.get() + 1));
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        unsafe { System.dealloc(pointer, layout) }
    }
}

#[global_allocator]
static COUNTING: Counting = Counting;

struct Quiet;

impl Fake for Quiet {
    fn hear(&mut self, _: Duration, _: &[u8]) -> Vec<Vec<u8>> {
        vec![]
    }
    fn request(&mut self, _: Duration, _: &Request) -> (u16, Value) {
        (200, json!({ "leds": { "count": 1000 }, "mac": "a" }))
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        vec![]
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

fn allocations<D: Driver>(zones: u16) -> usize {
    let setup = Setup {
        zones: Some(zones),
        white: Some(NEUTRAL),
        ..Setup::default()
    };
    let mut opened = open::<D, _>(&mut World::new(Quiet), &setup).unwrap();
    let pictures: Vec<Vec<[f32; 3]>> = (0..8)
        .map(|grey| vec![[grey as f32 / 8.0; 3]; usize::from(zones)])
        .collect();
    let mut now = secs(5);
    for (index, picture) in pictures.iter().cycle().take(24).enumerate() {
        if index == 8 {
            COUNT.with(|count| count.set(0));
        }
        now += ms(200);
        opened.lane.post(&Picture::drawn(picture), now);
        opened.lane.step(now);
    }
    COUNT.with(Cell::get)
}

#[test]
fn a_steady_frame_allocates_nothing() {
    assert_eq!(allocations::<Wled>(1000), 0);
    assert_eq!(allocations::<Serial<LumaSync>>(164), 0);
}
