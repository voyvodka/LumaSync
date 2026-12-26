//! The frames our own strips are sent, kept in files the driver crate is held to
//! (`crates/lights/tests/today`). Here the files are held to the app's encoders, there the drivers to the
//! files, so neither side can change a byte alone. Nothing in them comes from a math function of the
//! system, so they are the same on every computer.
//!
//! `cargo test --lib write_the_drivers_frames -- --ignored` writes them.

use std::fmt::Write as _;
use std::path::PathBuf;
use std::sync::atomic::AtomicU8;

use super::correction::oklab::Oklab;
use super::encode::PacketEncoder;
use super::output_stage::{OutputStage, Rounding};
use super::wire::{deaf_for, frame_wire_bytes, link_pacing, SERIAL_BAUD_RATES};
use super::{
    ColorCorrectionConfig, EncoderPlan, FirmwareProfile, LedChipType, LedColorOrder, LedWhiteTone,
};
use crate::commands::wled_sink::{for_each_ddp_packet, for_each_realtime_packet};

const HEAD: &str = "\
# What the app's encoders send, written by `cargo test --lib write_the_drivers_frames -- --ignored`.
# `light` is each LED's red, green and blue as the bits of a float, `on` each LED's channels at full:
# 1 red, 2 green, 4 blue. `sent` is one packet. `pace`: baud, LEDs, bytes, and in nanoseconds how long
# until the next packet may start and how long the board shows this one.
";

/// Two groups of eight and one over.
const LEDS: usize = 17;

const ROUNDINGS: [(Rounding, &str); 3] = [
    (Rounding::Shared, "shared"),
    (Rounding::Alone, "alone"),
    (Rounding::Drawn, "drawn"),
];

fn plan() -> EncoderPlan {
    // Another gamma, a white point and the dark threshold are the ones that need the system's `powf`.
    EncoderPlan::new(&ColorCorrectionConfig {
        dark_threshold: 0.0,
        ..ColorCorrectionConfig::default()
    })
}

/// Dark steps, the same with noise, colours, the same a little darker, and black.
fn pictures() -> [Vec<Oklab>; 5] {
    let of = |light: fn(usize) -> [f32; 3]| {
        let light = (0..LEDS).map(|led| light(led).map(|v| v / 255.0));
        light.map(Oklab::of_light).collect()
    };
    [
        of(|led| [0.4, 0.3, 0.2].map(|v| v * led as f32)),
        of(|led| [0.4, 0.3, 0.2].map(|v| v * led as f32 + (led % 3) as f32 * 0.03)),
        of(|led| [37, 91, 53].map(|by| (led * by % 256) as f32)),
        of(|led| [37, 91, 53].map(|by| (led * by % 256) as f32 * 0.98)),
        of(|_| [0.0; 3]),
    ]
}

/// Which channels of each LED are full on; it repeats with neither a packet nor eight LEDs.
fn lit(leds: usize, frame: usize) -> Vec<usize> {
    (0..leds).map(|led| (led + led / 7 + frame) % 8).collect()
}

fn codes(lit: &[usize]) -> Vec<[u8; 3]> {
    let on = |lit: usize, channel: usize| if lit >> channel & 1 == 1 { 255 } else { 0 };
    lit.iter()
        .map(|&lit| std::array::from_fn(|channel| on(lit, channel)))
        .collect()
}

struct Page(String);

impl Page {
    fn new() -> Self {
        Self(HEAD.to_owned())
    }

    fn line(&mut self, word: &str, text: impl std::fmt::Display) {
        writeln!(self.0, "{word} {text}").expect("a string takes it");
    }

    fn light(&mut self, plan: &EncoderPlan, colours: &[Oklab]) {
        let light = colours.iter().flat_map(|&colour| plan.light(colour, 1.0));
        let bits: String = light.map(|v| format!("{:08x}", v.to_bits())).collect();
        self.line("light", bits);
    }

    fn on(&mut self, lit: &[usize]) {
        let digits: String = lit.iter().map(usize::to_string).collect();
        self.line("on", digits);
    }

    fn sent(&mut self, packet: &[u8]) {
        let bytes: String = packet.iter().map(|byte| format!("{byte:02x}")).collect();
        self.line("sent", bytes);
    }
}

fn strip_page(
    profile: FirmwareProfile,
    whites: &[(Option<LedWhiteTone>, &str)],
    counts: &[usize],
    bauds: &[u32],
) -> String {
    let mut page = Page::new();
    let orders = [LedColorOrder::Rgb, LedColorOrder::Grb, LedColorOrder::Gbr];
    let turns = orders.into_iter().zip([1.0f32, 0.5, 0.1]).cycle();
    let mut turns = turns.map(|(order, level)| {
        let [r, g, b] = order.source_slots();
        (order, level, format!("order={r}{g}{b} level={level}"))
    });
    let encoder = |white: Option<LedWhiteTone>, order| {
        let chip = white.map_or(LedChipType::Ws2812bGrb, |_| LedChipType::Sk6812Rgbw);
        let plan = plan()
            .with_color_order(order)
            .with_white_tone(white.unwrap_or_default());
        PacketEncoder::new(profile, chip, plan)
    };
    for (white, tone) in whites {
        for (rounding, name) in ROUNDINGS {
            let (order, level, says) = turns.next().expect("it goes round");
            page.line("strip", format!("rounding={name} white={tone} {says}"));
            let mut encoder = encoder(*white, order);
            encoder.stage.set_rounding(rounding);
            for colours in pictures() {
                page.light(encoder.stage.plan(), &colours);
                page.sent(encoder.light(&colours, 1.0, level, 0));
            }
        }
    }
    for &leds in counts {
        let (order, _, _) = turns.next().expect("it goes round");
        let [r, g, b] = order.source_slots();
        page.line(
            "strip",
            format!("rounding=drawn white= order={r}{g}{b} level=1"),
        );
        let lit = lit(leds, 0);
        page.on(&lit);
        page.sent(encoder(None, order).drawn(&codes(&lit), 1.0, 0));
    }
    for &baud in bauds {
        for leds in [1u16, 60, 164, 1000] {
            let bytes = frame_wire_bytes(leds, 3);
            let (pace, shows) = (link_pacing(bytes, baud), deaf_for(bytes, baud));
            let nanos = format!("{} {}", pace.as_nanos(), shows.as_nanos());
            page.line("pace", format!("{baud} {leds} {bytes} {nanos}"));
        }
    }
    page.0
}

fn wled_page() -> String {
    let mut page = Page::new();
    for (format, is_ddp) in [("ddp", true), ("drgb", false)] {
        let sequence = AtomicU8::new(1);
        let mut packet = Vec::new();
        let mut packets = |colours: &[[u8; 3]]| {
            let mut sent = Vec::new();
            let mut keep = |_: usize, _: usize, bytes: &[u8]| {
                sent.push(bytes.to_vec());
                Ok(())
            };
            if is_ddp {
                for_each_ddp_packet(colours, colours.len(), &sequence, &mut packet, &mut keep)
            } else {
                for_each_realtime_packet(colours, &mut packet, &mut keep)
            }
            .expect("nothing refuses it");
            sent
        };
        let mut run = |page: &mut Page, says: String, frames: Vec<(String, Vec<[u8; 3]>)>| {
            page.line("strip", format!("format={format} {says}"));
            // A new light starts its count at one.
            sequence.store(1, std::sync::atomic::Ordering::Relaxed);
            for (light, colours) in frames {
                page.0.push_str(&light);
                for packet in packets(&colours) {
                    page.sent(&packet);
                }
            }
        };
        for (rounding, name) in ROUNDINGS {
            for level in [1.0f32, 0.3] {
                let mut stage = OutputStage::new(plan(), rounding, false);
                let frames = pictures().map(|colours| {
                    let mut light = Page(String::new());
                    light.light(stage.plan(), &colours);
                    let bytes = stage.render(&colours, 1.0, level);
                    (
                        light.0,
                        bytes.iter().map(|&[r, g, b, _]| [r, g, b]).collect(),
                    )
                });
                let says = format!("rounding={name} level={level}");
                run(&mut page, says, frames.to_vec());
            }
        }
        // The number of a packet goes round; and a frame of one, two and three of them.
        let round = if is_ddp { 6 } else { 1 };
        for (leds, frames) in [
            (1, 33),
            (480, 1),
            (481, 1),
            (490, 1),
            (491, 1),
            (979, round),
        ] {
            let frames = (0..frames).map(|frame| {
                let mut light = Page(String::new());
                let lit = lit(leds, frame);
                light.on(&lit);
                (light.0, codes(&lit))
            });
            run(&mut page, "rounding=drawn level=1".into(), frames.collect());
        }
    }
    page.0
}

fn pages() -> [(PathBuf, String); 3] {
    use LedWhiteTone::{Cool, Neutral, Warm};
    // The light of each tone at full, as the driver is given it.
    let whites = [
        (None, ""),
        (Some(Neutral), "1,1,1"),
        (Some(Warm), "1,0.477,0.154"),
        (Some(Cool), "0.766,0.802,1"),
    ];
    let v1 = FirmwareProfile::LumaSyncV1;
    let file = |name: &str| {
        let folder = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("crates/lights/tests/today");
        folder.join(name)
    };
    [
        (
            file("lumasync.txt"),
            strip_page(v1, &whites, &[1, 60, 300], &[115_200]),
        ),
        (
            file("adalight.txt"),
            strip_page(
                FirmwareProfile::Adalight,
                &whites[..1],
                &[1, 256, 257],
                &SERIAL_BAUD_RATES,
            ),
        ),
        (file("wled.txt"), wled_page()),
    ]
}

#[test]
fn the_drivers_are_held_to_what_the_app_sends() {
    for (path, page) in pages() {
        let kept = std::fs::read_to_string(&path).expect("it is in the repository");
        for (at, (kept, now)) in kept.lines().zip(page.lines()).enumerate() {
            assert_eq!(kept, now, "{}, line {}", path.display(), at + 1);
        }
        assert_eq!(
            kept.lines().count(),
            page.lines().count(),
            "{}",
            path.display()
        );
    }
}

#[test]
#[ignore = "writes the files the driver crate is held to"]
fn write_the_drivers_frames() {
    for (path, page) in pages() {
        std::fs::write(path, page).expect("written");
    }
}
