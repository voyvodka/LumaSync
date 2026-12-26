use lights::driver::*;
use lights::drivers::openrgb::OpenRgb;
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
