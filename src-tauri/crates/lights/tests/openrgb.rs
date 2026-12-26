use std::io::{Read, Write};
#[allow(clippy::disallowed_types)]
use std::net::{TcpListener, TcpStream};

use lights::driver::*;
use lights::drivers::openrgb::OpenRgb;
use lights::framing::Messages;
use lights::lane::Picture;
use lights::life::{State, Want};
use lights::shape::Shape;
use lights::sim::*;

const DIRECT: u32 = 0;
const WAVE: u32 = 1;

#[derive(Clone)]
struct Controller {
    name: &'static str,
    /// `device_type` of the protocol.
    kind: u32,
    serial: &'static str,
    location: &'static str,
    /// How its first mode is called, what is known of it, and whether it takes a colour per LED.
    direct: (&'static str, u32, u32),
    /// Which LED stands where, and in how many columns.
    matrix: (Vec<u32>, u32),
    mode: u32,
    colours: Vec<[u8; 3]>,
}

fn controller(name: &'static str, serial: &'static str, count: usize) -> Controller {
    Controller {
        name,
        kind: 5,
        serial,
        location: "HID: 3",
        direct: ("Direct", 1, 1),
        matrix: (vec![], 1),
        mode: WAVE,
        colours: vec![[9; 3]; count],
    }
}

/// The server, written from its public document: protocol 6, asked for 3.
struct Server {
    list: Vec<Controller>,
    /// Which controller `shows` and `memory` are about.
    seen: &'static str,
    greeted: bool,
    /// It takes the orders and does not carry them out.
    stuck: bool,
    /// Modes that came back otherwise than it had written them.
    bent: usize,
}

impl Server {
    fn new() -> Self {
        Self {
            list: vec![
                controller("Keyboard", "K1", 8),
                controller("Memory", "", 5),
                controller("Strip", "S9", 8),
            ],
            seen: "Strip",
            greeted: false,
            stuck: false,
            bent: 0,
        }
    }

    fn seen(&self) -> &Controller {
        self.list.iter().find(|c| c.name == self.seen).unwrap()
    }
}

/// Two rows of five, the last key of the first one two places wide.
const N: u32 = u32::MAX;
static PLACES: [u32; 10] = [0, 1, 2, 3, 3, N, 4, 5, 6, 7];

fn text(out: &mut Vec<u8>, text: &str) {
    out.extend((text.len() as u16 + 1).to_le_bytes());
    out.extend(text.as_bytes());
    out.push(0);
}

fn mode(out: &mut Vec<u8>, controller: &Controller, index: u32) {
    let (name, flags, colour_mode) = [controller.direct, ("Wave", 101, 0)][index as usize];
    text(out, name);
    // Value, flags, six limits, speed, brightness and direction, all told apart by their number.
    for field in 0..11 {
        let value = if field == 1 {
            flags
        } else {
            index * 100 + field
        };
        out.extend(value.to_le_bytes());
    }
    out.extend(colour_mode.to_le_bytes());
    out.extend((index as u16).to_le_bytes());
    out.extend([1, 2, 3, 0].repeat(index as usize));
}

fn describe(controller: &Controller) -> Vec<u8> {
    let mut out = controller.kind.to_le_bytes().to_vec();
    for field in [
        controller.name,
        "Vendor",
        "About",
        "1.0",
        controller.serial,
        controller.location,
    ] {
        text(&mut out, field);
    }
    out.extend(2_u16.to_le_bytes());
    out.extend(controller.mode.to_le_bytes());
    mode(&mut out, controller, DIRECT);
    mode(&mut out, controller, WAVE);
    out.extend(1_u16.to_le_bytes());
    text(&mut out, "Zone");
    out.extend([0; 16]);
    let (places, columns) = &controller.matrix;
    if places.is_empty() {
        out.extend(0_u16.to_le_bytes());
    } else {
        out.extend((8 + 4 * places.len() as u16).to_le_bytes());
        let rows = places.len() as u32 / columns;
        for value in [rows, *columns].iter().chain(places) {
            out.extend(value.to_le_bytes());
        }
    }
    let count = (controller.colours.len() as u16).to_le_bytes();
    out.extend(count);
    for _ in &controller.colours {
        text(&mut out, "LED");
        out.extend([0; 4]);
    }
    out.extend(count);
    for [r, g, b] in &controller.colours {
        out.extend([*r, *g, *b, 0]);
    }
    let mut sized = (out.len() as u32 + 4).to_le_bytes().to_vec();
    sized.extend(out);
    sized
}

fn message(device: u32, id: u32, payload: &[u8]) -> Vec<u8> {
    let mut out = b"ORGB".to_vec();
    for value in [device, id, payload.len() as u32] {
        out.extend(value.to_le_bytes());
    }
    out.extend(payload);
    out
}

impl Fake for Server {
    fn hear(&mut self, _: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        assert_eq!(&bytes[..4], b"ORGB");
        let word = |at: usize| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap());
        let (device, id, payload) = (word(4), word(8), &bytes[16..]);
        assert_eq!(word(12) as usize, payload.len());
        let count = self.list.len() as u32;
        let known = self.list.get_mut(device as usize);
        match (id, known) {
            (40, _) => {
                self.greeted = true;
                vec![message(0, 40, &6_u32.to_le_bytes())]
            }
            (50, _) => {
                assert_eq!(payload.last(), Some(&0));
                vec![]
            }
            (0, _) => vec![message(0, 0, &count.to_le_bytes())],
            (1, Some(controller)) => {
                assert!(self.greeted, "the version comes first");
                assert_eq!(payload, 3_u32.to_le_bytes());
                vec![message(device, 1, &describe(controller))]
            }
            (1050 | 1101, _) if self.stuck => vec![],
            (1101, Some(controller)) => {
                assert_eq!(word(16) as usize, payload.len());
                let mut expected = vec![];
                mode(&mut expected, controller, word(20));
                // It would run whatever it is sent.
                if payload[8..] == expected {
                    controller.mode = word(20);
                } else {
                    self.bent += 1;
                }
                vec![]
            }
            (1050, Some(controller)) => {
                assert_eq!(word(16) as usize, payload.len());
                let colours = payload[6..].chunks(4);
                assert_eq!(payload[4..6], (colours.len() as u16).to_le_bytes());
                // The document wants every LED.
                if controller.mode == DIRECT && colours.len() == controller.colours.len() {
                    controller.colours = colours.map(|c| [c[0], c[1], c[2]]).collect();
                }
                vec![]
            }
            // For a controller that is no longer there.
            _ => vec![],
        }
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        let seen = self.seen();
        if seen.mode == DIRECT {
            seen.colours.clone()
        } else {
            vec![[9; 3]; seen.colours.len()]
        }
    }
    fn memory(&self) -> String {
        let seen = self.seen();
        let colours = (seen.mode == DIRECT).then_some(&seen.colours);
        format!("{} {colours:?}", seen.mode)
    }
    fn user_sets(&mut self, which: u8) {
        let index = self.list.iter().position(|c| c.name == self.seen).unwrap();
        self.list[index].mode = if which == 1 { WAVE } else { DIRECT };
        self.list[index].colours = vec![[which + 1; 3]; 8];
    }
    fn restart(&mut self) {
        let index = self.list.iter().position(|c| c.name == self.seen).unwrap();
        self.list[index].mode = WAVE;
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

fn strip() -> Setup {
    Setup {
        part: 2,
        identity: Some("strip|s9".into()),
        ..Setup::default()
    }
}

#[test]
fn it_conforms() {
    conform::<OpenRgb, _>(Server::new, &strip());
    let by_place = Setup {
        part: 2,
        ..Setup::default()
    };
    conform::<OpenRgb, _>(Server::new, &by_place);
    let keyboard = || {
        let mut server = Server::new();
        server.list[0].matrix = (PLACES.to_vec(), 5);
        server.seen = "Keyboard";
        server
    };
    conform::<OpenRgb, _>(keyboard, &Setup::default());
}

#[test]
fn each_controller_is_a_light_with_a_name_of_its_own() {
    let mut server = Server::new();
    // Its second is memory, and its third something nobody has a drawing for.
    (server.list[1].kind, server.list[2].kind) = (1, 4);
    let parts = OpenRgb::parts(&mut World::new(server), &Setup::default()).unwrap();
    let kinds: Vec<_> = parts.iter().map(|part| part.kind).collect();
    assert_eq!(
        kinds,
        [Some(PartKind::Keyboard), Some(PartKind::Memory), None]
    );
    let names: Vec<_> = parts
        .iter()
        .map(|part| (part.part, part.identity.as_deref().unwrap()))
        .collect();
    let expected = [(0, "keyboard|k1"), (1, "memory|hid: 3"), (2, "strip|s9")];
    assert_eq!(names, expected);
}

/// Computed from the document, for two LEDs.
#[test]
fn a_frame_is_the_documented_layout() {
    let mut server = Server::new();
    server.list[0].colours.truncate(2);
    let colours = [[255, 0, 0], [0, 0, 255]];
    let sent = first_frame::<OpenRgb, _>(server, &Setup::default(), &colours, 1.0);
    let expected = [
        0x4F, 0x52, 0x47, 0x42, 0, 0, 0, 0, 0x1A, 4, 0, 0, 14, 0, 0, 0, 14, 0, 0, 0, 2, 0, 255, 0,
        0, 0, 0, 0, 255, 0,
    ];
    // Behind it, who stands there.
    let question = [
        0x4F, 0x52, 0x47, 0x42, 0, 0, 0, 0, 1, 0, 0, 0, 4, 0, 0, 0, 3, 0, 0, 0,
    ];
    assert_eq!(sent, [&expected[..], &question]);
}

/// The server moves our controller one place up and says so. No frame may reach the one that has
/// taken its place.
#[test]
fn a_changed_list_never_lights_another_controller() {
    let red = [[1.0, 0.0, 0.0]; 8];
    let mut host = Host::<OpenRgb, _>::new(Server::new(), &strip());
    host.wants(Want::Lit);
    // Between two repeats of the still picture, so that the next one may leave at once.
    host.run(ms(3500), Some(&red));
    assert_eq!(host.world.fake.shows(), [[255, 0, 0]; 8]);

    host.world.fake.list.push(controller("Mouse", "M1", 8));
    host.world.fake.list[3].mode = DIRECT;
    host.world.fake.list.swap(2, 3);
    host.world.arrives(message(0, 100, &[]));
    host.run(secs(3), Some(&[[0.0, 1.0, 0.0]; 8]));
    assert_eq!(host.world.fake.shows(), [[0, 255, 0]; 8], "found again");
    let mouse = &host.world.fake.list[2];
    assert_eq!((mouse.name, mouse.colours[0]), ("Mouse", [9; 3]));

    // A list that changed elsewhere costs nothing.
    let entered = host.entered;
    host.world.fake.list.push(controller("Fan", "F1", 8));
    host.world.arrives(message(0, 100, &[]));
    host.run(secs(3), Some(&red));
    assert_eq!((host.entered, host.life.state()), (entered, State::Lit));
    assert_eq!(host.world.fake.shows(), [[255, 0, 0]; 8]);
}

/// Keyboard, Memory, Strip becomes Mouse, Keyboard, Memory, Strip.
fn shift(server: &mut Server) {
    let mut mouse = controller("Mouse", "M1", 8);
    mouse.mode = DIRECT;
    server.list.insert(0, mouse);
}

fn lit() -> Host<OpenRgb, Server> {
    let mut host = Host::new(Server::new(), &strip());
    host.wants(Want::Lit);
    host.run(secs(3), Some(&[[1.0, 0.0, 0.0]; 8]));
    assert_eq!(host.world.fake.shows(), [[255, 0, 0]; 8]);
    host
}

/// "List changed" is thrown away with everything that arrived before a script.
#[test]
fn a_list_that_changed_before_the_first_picture_lights_no_other_controller() {
    let mut host = Host::<OpenRgb, _>::new(Server::new(), &strip());
    host.wants(Want::Lit);
    host.run(secs(3), None);
    shift(&mut host.world.fake);
    host.world.arrives(message(0, 100, &[]));
    host.run(secs(5), Some(&[[1.0, 0.0, 0.0]; 8]));
    assert_eq!(host.world.fake.shows(), [[255, 0, 0]; 8]);
    assert_eq!(host.world.fake.list[2].mode, WAVE, "Memory was not touched");
}

#[test]
fn a_change_nobody_announced_is_found_by_asking() {
    let mut host = lit();
    shift(&mut host.world.fake);
    host.run(secs(12), Some(&[[0.0, 1.0, 0.0]; 8]));
    assert_eq!(host.world.fake.shows(), [[0, 255, 0]; 8]);
}

#[test]
fn an_off_is_dark_while_the_list_is_in_doubt() {
    let mut host = lit();
    shift(&mut host.world.fake);
    host.world.arrives(message(0, 100, &[]));
    host.run(ms(1), Some(&[[1.0, 0.0, 0.0]; 8]));
    host.wants(Want::Left(End::Dark));
    host.run(secs(5), None);
    assert_eq!(host.world.fake.shows(), [[0; 3]; 8]);
    assert!(!host.life.owes());
}

#[test]
fn an_off_is_dark_after_the_controller_was_away() {
    let mut host = lit();
    let strip = host.world.fake.list.pop().unwrap();
    host.world.fake.seen = "Memory";
    host.world.arrives(message(0, 100, &[]));
    host.run(ms(500), Some(&[[1.0, 0.0, 0.0]; 8]));
    host.wants(Want::Left(End::Dark));
    host.run(secs(2), None);
    assert!(host.life.owes(), "nothing was sent to it");
    host.world.fake.list.push(strip);
    host.world.fake.seen = "Strip";
    host.run(secs(10), None);
    assert_eq!(host.world.fake.shows(), [[0; 3]; 8]);
}

#[test]
fn a_shorter_layout_leaves_the_rest_dark() {
    let setup = Setup {
        zones: Some(5),
        ..strip()
    };
    let mut host = Host::<OpenRgb, _>::new(Server::new(), &setup);
    host.wants(Want::Lit);
    host.run(secs(2), Some(&[[1.0; 3]; 5]));
    assert_eq!(host.world.fake.shows()[..5], [[255; 3]; 5]);
    assert_eq!(host.world.fake.shows()[5..], [[0; 3]; 3]);
}

/// The mode it runs in is what the controller itself says about who has it.
#[test]
fn a_mode_chosen_in_openrgb_is_a_person() {
    let mut server = Server::new();
    server.user_sets(0);
    let mut host = Host::<OpenRgb, _>::new(server, &strip());
    host.wants(Want::Lit);
    host.run(secs(3), Some(&[[1.0; 3]; 8]));
    host.world.fake.user_sets(1);
    host.run(secs(12), Some(&[[1.0; 3]; 8]));
    assert_eq!(host.life.state(), State::Taken);
    assert_eq!(host.world.fake.seen().mode, WAVE);
}

#[test]
fn a_controller_that_is_not_there_is_waited_for() {
    let mut server = Server::new();
    let late = server.list.pop().unwrap();
    server.seen = "Memory";
    let mut host = Host::<OpenRgb, _>::new(server, &strip());
    host.wants(Want::Lit);
    host.run(secs(5), Some(&[[1.0; 3]; 8]));
    assert_eq!(host.life.state(), State::Opening);
    host.world.fake.list.push(late);
    host.run(secs(15), Some(&[[1.0; 3]; 8]));
    assert_eq!(host.life.state(), State::Lit);
}

/// Rows down, columns to the right, 19 mm from key to key. The third key is told twice.
#[test]
fn a_keyboard_is_a_surface() {
    let mut server = Server::new();
    server.list[0].matrix = (PLACES.to_vec(), 5);
    let look = OpenRgb::look(&mut World::new(server), &Setup::default()).unwrap();
    let Shape::Surface { cells } = look.shape else {
        panic!("{:?}", look.shape);
    };
    let places: Vec<_> = cells
        .iter()
        .map(|cell| ((cell.x * 1000.0).round(), (cell.y * 1000.0).round()))
        .collect();
    let above = [(-38.0, 10.0), (-19.0, 10.0), (0.0, 10.0), (19.0, 10.0)];
    let below = [(-19.0, -10.0), (0.0, -10.0), (19.0, -10.0), (38.0, -10.0)];
    assert_eq!(places, [above, below].concat());
}

/// A count and a place are the server's word.
#[test]
fn a_matrix_that_makes_no_sense_is_a_chain() {
    for places in [vec![7], vec![90, 91, 92], vec![N; 6], vec![1; 6]] {
        let mut server = Server::new();
        server.list[0].matrix = (places, 1);
        let look = OpenRgb::look(&mut World::new(server), &Setup::default()).unwrap();
        assert_eq!(look.shape, Shape::Chain { zones: 8 });
    }
}

/// A mode the device saves by itself would write its flash with every picture, and one with a single
/// colour for all LEDs shows none of them.
#[test]
fn a_controller_without_a_safe_mode_per_led_is_not_offered() {
    for direct in [("Direct", 1 | 1 << 9, 1), ("Static", 1, 2)] {
        let mut server = Server::new();
        server.list[2].direct = direct;
        let mut world = World::new(server);
        let parts = OpenRgb::parts(&mut world, &Setup::default()).unwrap();
        assert_eq!(parts.len(), 2, "{direct:?}");
        let look = OpenRgb::look(&mut world, &strip());
        assert_eq!(look.err(), Some(Trouble::Unsupported), "{direct:?}");
    }
}

/// It says it runs a mode it does not have. The others are still there, and so are their places.
#[test]
fn a_controller_that_makes_no_sense_costs_nobody_else() {
    let mut server = Server::new();
    server.list[0].mode = 9;
    let mut world = World::new(server);
    let parts = OpenRgb::parts(&mut world, &Setup::default()).unwrap();
    let places: Vec<_> = parts.iter().map(|part| part.part).collect();
    assert_eq!(places, [1, 2]);
    assert!(OpenRgb::look(&mut world, &strip()).is_ok());
}

/// Two of a kind without a serial number, in one place as far as the server says.
#[test]
fn twins_are_two_lights() {
    let mut server = Server::new();
    server.list.insert(2, server.list[1].clone());
    server.list[2].colours = vec![[8; 3]; 6];
    let mut world = World::new(server);
    let parts = OpenRgb::parts(&mut world, &Setup::default()).unwrap();
    let twin = parts[2].identity.clone();
    assert_eq!(twin.as_deref(), Some("memory|hid: 3#2"));
    let setup = Setup {
        part: 2,
        identity: twin,
        ..Setup::default()
    };
    let mut host = Host::<OpenRgb, _>::new(world.fake, &setup);
    host.wants(Want::Lit);
    host.run(secs(12), Some(&[[1.0, 0.0, 0.0]; 6]));
    assert_eq!(host.life.state(), State::Lit);
    assert_eq!(host.world.fake.list[2].colours, [[255, 0, 0]; 6]);
    assert_eq!(host.world.fake.list[1].colours, [[9; 3]; 5]);
}

/// Without a serial number a controller is known by its place, and Windows' name of that is longer than what the app
/// keeps of an identity.
#[test]
fn a_controller_on_a_long_path_is_known_by_it_wherever_it_stands_in_the_list() {
    const LEFT: &str = r"HID: \\?\HID#VID_1532&PID_0241&MI_02#8&2f6a2b5&0&0000#{4d1e55b2-f16f-11cf-88cb-001111000030}";
    const RIGHT: &str = r"HID: \\?\HID#VID_1532&PID_0241&MI_02#8&3a7b1c6&0&0000#{4d1e55b2-f16f-11cf-88cb-001111000030}";
    let at = |location| Controller {
        location,
        ..controller("Razer Goliathus Extended", "", 4)
    };
    let names = |list| {
        let mut server = Server::new();
        server.list = list;
        let parts = OpenRgb::parts(&mut World::new(server), &Setup::default()).unwrap();
        let names = parts.into_iter().map(|part| part.identity.unwrap());
        names.collect::<Vec<_>>()
    };
    let named = names(vec![at(LEFT), at(RIGHT), at(RIGHT)]);
    assert!(named.iter().all(|name| name.len() <= 64), "{named:?}");
    assert!(named[0] != named[1] && named[2] == format!("{}#2", named[1]));
    assert_eq!(
        names(vec![at(RIGHT), at(LEFT)]),
        [named[1].clone(), named[0].clone()]
    );

    // Another controller came in front of it.
    let mut server = Server::new();
    server.list = vec![at(LEFT), at(RIGHT)];
    let setup = Setup {
        part: 0,
        identity: Some(named[1].clone()),
        ..Setup::default()
    };
    let mut host = Host::<OpenRgb, _>::new(server, &setup);
    host.wants(Want::Lit);
    host.run(secs(12), Some(&[[1.0, 0.0, 0.0]; 4]));
    assert_eq!(host.life.state(), State::Lit);
    assert_eq!(host.world.fake.list[1].colours, [[255, 0, 0]; 4]);
    assert_eq!(host.world.fake.list[0].colours, [[9; 3]; 4]);
}

/// The number of controllers is answered while the queue of one stands still.
#[test]
fn an_end_the_server_has_not_carried_out_is_still_owed() {
    let mut host = lit();
    host.world.fake.stuck = true;
    host.wants(Want::Left(End::PutBack));
    host.run(secs(5), None);
    assert!(host.life.owes());
    host.world.fake.stuck = false;
    host.run(secs(10), None);
    assert!(!host.life.owes());
    let server = &host.world.fake;
    assert_eq!((server.seen().mode, server.bent), (WAVE, 0));
}

/// The server as it handles a memory module: a frame waits until the one before has been written, which
/// takes a tenth of a second, and questions wait behind it.
#[test]
fn a_slow_controller_is_sent_no_more_than_it_shows() {
    let mut world = World::new(Server::new());
    let mut look = OpenRgb::look(&mut world, &strip()).unwrap();
    OpenRgb::enter(&mut world, None, &mut look.session).unwrap();
    let mut lane = lights::lane::Lane::<OpenRgb>::new(look, 0, ms(0));
    let mut queue = std::collections::VecDeque::new();
    let (mut written_at, mut asked, mut longest) = (ms(0), 0, 0);
    for now in (0..10_000).map(ms) {
        if now.as_millis() % 33 == 0 {
            let light = picture(8, now.as_millis() as usize / 33).0;
            lane.post(&Picture::drawn(&light), now);
        }
        for packet in lane.step(now).0.packets() {
            asked += usize::from(packet[8..10] == 1050_u16.to_le_bytes());
            queue.push_back(packet.clone());
        }
        longest = longest.max(queue.len());
        while let Some(packet) = queue.front() {
            let is_frame = packet[8..10] == 1050_u16.to_le_bytes();
            if is_frame && now < written_at {
                break;
            }
            if is_frame {
                written_at = now + ms(100);
            }
            for answer in world.fake.hear(now, packet) {
                lane.heard(&Heard::Message(&answer), now);
            }
            queue.pop_front();
        }
    }
    assert!(longest <= 6, "{longest} messages waited");
    assert!((90..=105).contains(&asked), "{asked} frames in ten seconds");
}

/// A real connection on this machine, in pieces of any size.
#[allow(clippy::disallowed_types)]
struct Tcp {
    stream: TcpStream,
    messages: Messages,
    number: u8,
}

impl Link for Tcp {
    fn send(&mut self, bytes: &[u8]) -> Outcome<()> {
        self.stream.write_all(bytes).map_err(|_| Trouble::Gone)
    }
    /// The server here always answers, so how long the driver gives it says nothing: a busy machine takes
    /// longer than a device may.
    fn hear(&mut self, _: Duration) -> Outcome<Vec<u8>> {
        loop {
            if let Some(message) = self.messages.cut()? {
                return Ok(message);
            }
            let mut part = [0; 7];
            match self.stream.read(&mut part) {
                Ok(0) => return Err(Trouble::Gone),
                Ok(len) => self.messages.feed(&part[..len]),
                Err(_) => return Err(Trouble::Silent),
            }
        }
    }
    fn request(&mut self, _: Request) -> Outcome<(u16, serde_json::Value)> {
        Err(Trouble::Unsupported)
    }
    fn pause(&mut self, _: Duration) -> Outcome<()> {
        Ok(())
    }
    fn fresh(&mut self) -> u8 {
        self.number += 1;
        self.number
    }
}

#[test]
#[allow(clippy::disallowed_types, clippy::disallowed_methods)]
fn it_works_over_a_real_connection() {
    let Wire::Tcp { framing, .. } = OpenRgb::CARD.wire else {
        panic!("{:?}", OpenRgb::CARD.wire);
    };
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let (mut server, mut messages) = (Server::new(), Messages::new(framing));
        let mut part = [0; 5];
        while let Ok(len @ 1..) = stream.read(&mut part) {
            messages.feed(&part[..len]);
            while let Some(message) = messages.cut().unwrap() {
                for answer in server.hear(ms(0), &message) {
                    for piece in answer.chunks(11) {
                        stream.write_all(piece).unwrap();
                    }
                }
            }
        }
        server
    });
    let stream = TcpStream::connect(address).unwrap();
    stream.set_read_timeout(Some(ms(30_000))).unwrap();
    let mut link = Tcp {
        stream,
        messages: Messages::new(framing),
        number: 0,
    };
    let mut look = OpenRgb::look(&mut link, &strip()).unwrap();
    let before = look.before.clone();
    OpenRgb::enter(&mut link, None, &mut look.session).unwrap();
    let mut lane = lights::lane::Lane::<OpenRgb>::new(look, 0, ms(0));
    lane.post(&Picture::drawn(&[[1.0, 0.0, 0.0]; 8]), ms(0));
    for packet in lane.step(ms(0)).0.packets() {
        link.send(packet).unwrap();
    }
    let seen = OpenRgb::look(&mut link, &strip()).unwrap().before;
    assert_ne!(seen, before, "it shows our picture");
    OpenRgb::leave(&mut link, before.as_ref(), None, End::PutBack).unwrap();
    // Asked once more, so that the server has read the last order before it is closed.
    let restored = OpenRgb::look(&mut link, &strip()).unwrap();
    assert_eq!(restored.before.unwrap().0["mode"], WAVE);
    drop(link);
    assert_eq!(server.join().unwrap().seen().mode, WAVE);
}
