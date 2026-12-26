//! What the app promises a script, as far as the simulator keeps it, and what a request gives away.
use lights::driver::*;
use lights::light::Rgb8;
use lights::shape::{Cell, CountFrom, Shape, MOST_ZONES};
use lights::sim::*;
use serde_json::json;

/// A made-up board: two reports to a frame, and it loses one that comes within 13 ms of the last.
struct Board;

impl Driver for Board {
    const CARD: Card = Card {
        brand: "board",
        seek: Seek::ByHand,
        wire: Wire::Hid { feature: true },
        answers: false,
        apart: ms(13),
    };
    type Light = Rgb8;
    type Session = ();

    fn look(_: &mut dyn Link, _: &Setup) -> Outcome<Look<()>> {
        Ok(Look::new(Shape::Point, CountFrom::Device, ()))
    }
    fn enter(link: &mut dyn Link, _: Option<&Before>, _: &mut ()) -> Outcome<()> {
        link.send(&[1, 0])?;
        link.send(&[2, 0])
    }
    fn frame(_: &mut (), frame: &Frame<Rgb8>, out: &mut Out) {
        out.push([1, frame.light[0].bytes()[0]]);
        out.push([2, frame.light[0].bytes()[0]]);
    }
}

#[derive(Default)]
struct Reports(Vec<Duration>);

impl Fake for Reports {
    fn hear(&mut self, now: Duration, _: &[u8]) -> Vec<Vec<u8>> {
        self.0.push(now);
        vec![]
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        vec![]
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

#[test]
fn two_writes_are_as_far_apart_as_the_card_says() {
    let mut world = World::new(Reports::default());
    let mut opened = open::<Board, _>(&mut world, &Setup::default()).unwrap();
    world.stream(&mut opened.lane, secs(2), |now| {
        Some(picture(1, now.as_millis() as usize / 8).0)
    });
    let at = &world.fake.0;
    assert!(at.len() > 30);
    let closest = at.windows(2).map(|pair| pair[1] - pair[0]).min();
    assert_eq!(closest, Some(ms(13)));
}

#[test]
fn a_script_that_waits_for_a_light_without_power_runs_out_of_time() {
    let mut world = World::new(Reports::default());
    world.dead = true;
    let from = world.now;
    let ended = world.script(|link| link.request(Request::get(80, "/")));
    assert_eq!(ended, Err(Trouble::TimedOut));
    assert_eq!(world.now - from, SCRIPT);

    // The same for a device that never stops talking.
    let mut world = World::new(Reports::default());
    let ended: Outcome<()> = world.script(|link| loop {
        link.arrives(vec![0]);
        link.hear(ms(100))?;
        link.pause(ms(50))?;
    });
    assert_eq!(ended, Err(Trouble::TimedOut));
}

#[test]
#[should_panic(expected = "a script that does not end")]
fn a_script_that_goes_on_after_its_end_is_caught() {
    let mut world = World::new(Reports::default());
    world.dead = true;
    let _: Outcome<()> = world.script(|link| loop {
        let _ = link.send(&[0]);
    });
}

#[test]
fn a_request_in_the_log_does_not_show_the_login() {
    let request = Request::send(Method::Post, 80, "/mode", json!({ "mode": "rt" }));
    let text = format!("{:?}", request.with("X-Auth-Token", "S3CRET"));
    assert!(text.contains("X-Auth-Token") && text.contains("/mode"));
    assert!(!text.contains("S3CRET"), "{text}");
}

#[test]
fn a_shape_no_light_can_have_is_refused() {
    let is_taken = |shape| Look::new(shape, CountFrom::Device, ()).checked().is_ok();
    let cell = |x: f32, size: f32| Shape::Surface {
        cells: vec![Cell { x, y: 0.0, size }],
    };
    assert!(is_taken(Shape::Point));
    assert!(is_taken(Shape::Chain {
        zones: MOST_ZONES as u16
    }));
    assert!(is_taken(cell(-3.0, 0.2)));
    for zones in [0, MOST_ZONES as u16 + 1, u16::MAX] {
        assert!(!is_taken(Shape::Chain { zones }));
    }
    assert!(!is_taken(Shape::Surface { cells: vec![] }));
    for (x, size) in [
        (f32::NAN, 0.2),
        (f32::INFINITY, 0.2),
        (1e9, 0.2),
        (0.0, 0.0),
        (0.0, f32::NAN),
        (0.0, 1e9),
    ] {
        assert!(!is_taken(cell(x, size)), "{x} {size}");
    }
}

/// Three questions, each to whom it says, and no more.
#[test]
fn a_light_is_asked_alone_twice_before_everybody_is() {
    struct Seen;
    impl Fake for Seen {
        fn sight(&self) -> Vec<u8> {
            vec![7]
        }
        fn hear(&mut self, _: Duration, _: &[u8]) -> Vec<Vec<u8>> {
            vec![]
        }
        fn shows(&self) -> Vec<[u8; 3]> {
            vec![]
        }
        fn tells_a_person(&self, _: u8) -> bool {
            false
        }
    }
    let mut world = World::new(Seen);
    assert_eq!(world.script(|link| link.seek()), Ok(vec![7]));
    assert_eq!(world.asked_everybody, 0);

    world.hears_groups_only = true;
    let from = world.now;
    assert_eq!(world.script(|link| link.seek()), Ok(vec![7]));
    assert_eq!(world.asked_everybody, 1);
    assert!(world.now >= from + 2 * SIGHT);

    world.dead = true;
    assert_eq!(world.script(|link| link.seek()), Err(Trouble::Silent));
    assert_eq!(world.asked_everybody, 2);
}
