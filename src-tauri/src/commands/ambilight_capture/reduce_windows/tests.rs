use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE, D3D_DRIVER_TYPE_WARP};
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, D3D11_BIND_SHADER_RESOURCE, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
    D3D11_SDK_VERSION, D3D11_SUBRESOURCE_DATA, D3D11_USAGE_DEFAULT,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT, DXGI_FORMAT_R8G8B8A8_UNORM, DXGI_SAMPLE_DESC,
};

use super::super::reduce::{NativePicture, Reducer};
use super::super::slot::Seen;
use super::super::start_order::Settled;
use super::super::{
    detect_black_borders, reasons, CapturedFrame, LatestFrame, BLACK_BORDER_THRESHOLD,
};
use super::card::{Call, Fault};
use super::tone::half_of;
use super::*;

/// The usual screens, a portrait one, 8K, and sizes that do not halve evenly.
const SCREENS: [(u32, u32); 10] = [
    (1920, 1080),
    (2560, 1440),
    (3440, 1440),
    (5120, 1440),
    (3840, 2160),
    (1920, 1200),
    (1080, 1920),
    (7680, 4320),
    (1366, 768),
    (1901, 1201),
];

/// A graphics device without a screen. The tests take Windows' own one in software, so no card is
/// asked for anything.
struct Device {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
}

struct Texture {
    texture: ID3D11Texture2D,
    desc: D3D11_TEXTURE2D_DESC,
}

impl Device {
    fn software() -> Self {
        Self::of(D3D_DRIVER_TYPE_WARP)
    }

    fn of(kind: D3D_DRIVER_TYPE) -> Self {
        let (mut device, mut context) = (None, None);
        // SAFETY: every pointer is to a local that outlives the call.
        unsafe {
            D3D11CreateDevice(
                None,
                kind,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
        }
        .expect("a graphics device");
        Self {
            device: device.expect("device"),
            context: context.expect("context"),
        }
    }

    /// A frame as the capture hands one over.
    fn frame(&self, screen: (u32, u32), paint: impl Fn(u32, u32) -> [u8; 3]) -> Texture {
        self.texture(screen, &pixels(screen, paint))
    }

    fn texture(&self, screen: (u32, u32), pixels: &[[u8; 4]]) -> Texture {
        self.texture_of(screen, DXGI_FORMAT_R8G8B8A8_UNORM, pixels)
    }

    /// The same of a display in HDR, painted in light: 1.0 for 80 nits.
    fn wide_frame(
        &self,
        (width, height): (u32, u32),
        paint: impl Fn(u32, u32) -> [f32; 3],
    ) -> Texture {
        let pixels: Vec<[u16; 4]> = (0..height)
            .flat_map(|y| (0..width).map(move |x| (x, y)))
            .map(|(x, y)| {
                let [r, g, b] = paint(x, y).map(half_of);
                [r, g, b, half_of(1.0)]
            })
            .collect();
        self.texture_of((width, height), WIDE, &pixels)
    }

    fn texture_of<P>(
        &self,
        (width, height): (u32, u32),
        format: DXGI_FORMAT,
        pixels: &[P],
    ) -> Texture {
        let desc = D3D11_TEXTURE2D_DESC {
            Width: width,
            Height: height,
            MipLevels: 1,
            ArraySize: 1,
            Format: format,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
            CPUAccessFlags: 0,
            MiscFlags: 0,
        };
        let data = D3D11_SUBRESOURCE_DATA {
            pSysMem: pixels.as_ptr().cast(),
            SysMemPitch: width * size_of::<P>() as u32,
            SysMemSlicePitch: 0,
        };
        let mut texture = None;
        // SAFETY: `data` covers the whole texture and is read before the call returns.
        unsafe {
            self.device
                .CreateTexture2D(&desc, Some(&data), Some(&mut texture))
        }
        .expect("texture");
        Texture {
            texture: texture.expect("texture"),
            desc,
        }
    }

    fn card(&self) -> Card {
        self.card_told_to(Box::leak(Box::new(Settled::new())))
    }

    fn card_told_to(&self, settled: &'static Settled) -> Card {
        Card::new(&self.device, &self.context, settled)
    }

    fn take(&self, reducer: &mut FrameReducer, frame: &Texture, taken: Instant) {
        reducer
            .take_texture(
                &self.device,
                &self.context,
                &frame.texture,
                &frame.desc,
                taken,
            )
            .expect("the frame is taken");
    }
}

fn pixels((width, height): (u32, u32), paint: impl Fn(u32, u32) -> [u8; 3]) -> Vec<[u8; 4]> {
    (0..height)
        .flat_map(|y| (0..width).map(move |x| (x, y)))
        .map(|(x, y)| {
            let [r, g, b] = paint(x, y);
            [r, g, b, 255]
        })
        .collect()
}

fn read(card: &mut Card, frame: &Texture) -> Arc<CapturedFrame> {
    card.read(&frame.texture, &frame.desc, Instant::now())
        .expect("the card answers")
}

fn failing(at: Option<Call>) -> Fault {
    Fault { at, lost: false }
}

fn flat(shade: u8) -> impl Fn(u32, u32) -> [u8; 3] {
    move |_, _| [shade, 20, 200]
}

fn checkerboard(x: u32, y: u32) -> [u8; 3] {
    [((x + y) % 2) as u8 * 255; 3]
}

#[test]
fn at_most_two_megabytes_a_frame_leave_the_card() {
    let device = Device::software();
    let mut sizes = Vec::new();
    for screen in SCREENS {
        let mut card = device.card();
        let pixels = vec![[90, 20, 200, 255]; (screen.0 * screen.1) as usize];
        let frame = device.texture(screen, &pixels);
        for turn in 1..=2 {
            let small = read(&mut card, &frame);
            assert!(
                small.pixels_rgb.iter().all(|pixel| *pixel == [90, 20, 200]),
                "{screen:?}"
            );
            let copied = card.readback.copied / turn;
            assert!(copied <= 2_000_000, "{screen:?}: {copied} bytes");
            if turn == 1 {
                sizes.push((small.width, small.height));
            }
        }
        assert_eq!(
            (card.readback.created, card.fallbacks),
            (1, 0),
            "{screen:?}"
        );
    }
    assert_eq!(
        sizes,
        [
            (480, 270),
            (640, 360),
            (860, 360),
            (640, 180),
            (480, 270),
            (480, 300),
            (270, 480),
            (480, 270),
            (683, 384),
            (475, 300),
        ]
    );
}

#[test]
fn the_card_averages_light_and_not_codes() {
    let device = Device::software();
    for screen in [(1920, 1080), (2560, 1440), (1366, 768)] {
        let small = read(&mut device.card(), &device.frame(screen, checkerboard));
        for pixel in &small.pixels_rgb {
            assert!(
                pixel.iter().all(|code| (186..=188).contains(code)),
                "{screen:?}: {pixel:?}"
            );
        }
    }
}

/// The two ways differ in size and in which pixels they read, not in what the lights see.
#[test]
fn the_card_and_the_processor_make_the_same_picture() {
    let device = Device::software();
    for screen @ (width, height) in [(1920, 1080), (3440, 1440), (1901, 1201)] {
        let slope = |at: u32, of: u32| (at * 255 / of) as u8;
        let paint = |x, y| [slope(x, width), slope(y, height), 255 - slope(x, width)];
        let on_card = read(&mut device.card(), &device.frame(screen, paint));
        let in_memory = pixels(screen, paint);
        let by_processor = Reducer::default()
            .reduce(
                &NativePicture {
                    bytes: in_memory.as_flattened(),
                    width,
                    height,
                    pitch: width as usize * 4,
                    blue_first: false,
                },
                Instant::now(),
            )
            .expect("whole");
        let at = |frame: &CapturedFrame, x: u32, y: u32| {
            let (x, y) = (frame.width * x / 20, frame.height * y / 20);
            frame.pixels_rgb[(y * frame.width + x) as usize]
        };
        for (x, y) in (0..20).flat_map(|y| (0..20).map(move |x| (x, y))) {
            let (card, processor) = (at(&on_card, x, y), at(&by_processor, x, y));
            for (one, other) in card.iter().zip(processor) {
                assert!(
                    one.abs_diff(other) <= 2,
                    "{screen:?} at {x},{y}: {card:?} against {processor:?}"
                );
            }
        }
    }
}

/// Within a step of the detector, which is a share of the picture's height.
#[test]
fn the_bars_of_a_film_are_found_in_the_small_picture() {
    let device = Device::software();
    for (screen, bar) in [((1920, 1080), 138), ((2560, 1440), 184), ((3440, 1440), 0)] {
        let film = device.frame(screen, |x, y| {
            if (bar..screen.1 - bar).contains(&y) {
                [80 + (x % 120) as u8, 90 + (y % 100) as u8, 120]
            } else {
                [0, 0, 0]
            }
        });
        let small = read(&mut device.card(), &film);
        let found = detect_black_borders(&small, BLACK_BORDER_THRESHOLD).expect("a picture");
        let (rows, cols) = found.content_bounds(small.width as usize, small.height as usize);
        let drawn = (bar * small.height).div_ceil(screen.1) as usize;
        for depth in [rows.start, small.height as usize - rows.end] {
            assert!(
                (drawn.saturating_sub(1)..=drawn + 4).contains(&depth),
                "{screen:?}: {depth} rows for a bar of {drawn}"
            );
        }
        assert_eq!(cols, 0..small.width as usize);
    }
}

#[test]
fn a_call_the_driver_refuses_ends_the_shrink_once_and_loses_no_frame() {
    let device = Device::software();
    let half = |x: u32, _| {
        if x < 960 {
            [250, 40, 10]
        } else {
            [10, 40, 250]
        }
    };
    let frame = device.frame((1920, 1080), half);
    for call in [
        Call::MakeLevels,
        Call::MakeView,
        Call::Average,
        Call::MakeStaging,
        Call::Map,
    ] {
        let mut card = device.card();
        card.fault = failing(Some(call));
        for _ in 0..3 {
            let small = read(&mut card, &frame);
            assert_eq!((small.width, small.height), (640, 360), "{call:?}");
            assert_eq!(small.pixels_rgb[0], [250, 40, 10], "{call:?}");
            assert_eq!(small.pixels_rgb[639], [10, 40, 250], "{call:?}");
        }
        assert_eq!(card.fallbacks, 1, "{call:?}");
        // One that waits on the card is read there as well.
        card.keep(&frame.texture, &frame.desc).expect("kept");
        let small = card.read_kept(Instant::now()).expect("read");
        assert_eq!(small.pixels_rgb[639], [10, 40, 250], "{call:?}");
        assert_eq!(card.fallbacks, 1, "{call:?}");
    }
}

#[test]
fn a_driver_that_fails_while_it_runs_loses_no_frame() {
    let device = Device::software();
    let mut card = device.card();
    let frame = device.frame((1920, 1080), flat(33));
    assert_eq!(read(&mut card, &frame).width, 480);
    card.fault = failing(Some(Call::Map));
    let small = read(&mut card, &frame);
    assert_eq!((small.width, small.pixels_rgb[0]), (640, [33, 20, 200]));
    assert_eq!(card.fallbacks, 1);
}

/// A driver update takes the device from under a healthy card. That is no reason to call the card
/// unable, and the capture ends as one that is worth opening again.
#[test]
fn a_device_that_goes_is_reported_as_gone_and_not_as_a_card_that_cannot_shrink() {
    let device = Device::software();
    let lost = Fault {
        at: None,
        lost: true,
    };
    for screen in [(1920, 1080), (500, 300)] {
        let frame = device.frame(screen, flat(33));
        for frames_before in [0, 1] {
            let mut card = device.card();
            for _ in 0..frames_before {
                read(&mut card, &frame);
                card.keep(&frame.texture, &frame.desc).expect("kept");
            }
            card.fault = lost;
            if frames_before > 0 {
                assert_eq!(
                    card.read_kept(Instant::now()),
                    Err(reasons::DEVICE_LOST),
                    "{screen:?}, the frame that waits"
                );
            }
            assert_eq!(
                card.read(&frame.texture, &frame.desc, Instant::now()),
                Err(reasons::DEVICE_LOST),
                "{screen:?} after {frames_before}"
            );
            assert_eq!(card.fallbacks, 0, "{screen:?} after {frames_before}");
        }
    }
}

#[test]
fn frames_of_one_size_share_the_textures_they_go_through() {
    let device = Device::software();
    let mut card = device.card();
    for shade in 0..5 {
        let small = read(&mut card, &device.frame((1280, 720), flat(shade)));
        assert_eq!(small.pixels_rgb[0], [shade, 20, 200]);
    }
    assert_eq!(card.readback.created, 1);
    // The display changed its resolution, to one that is small as it is.
    let small = read(&mut card, &device.frame((500, 300), flat(9)));
    assert_eq!((small.width, small.height), (500, 300));
    assert_eq!(small.pixels_rgb[500 * 300 - 1], [9, 20, 200]);
    assert_eq!((card.readback.created, card.fallbacks), (2, 0));
}

const GAP: Duration = Duration::from_millis(33);

fn reducer(slot: &Arc<LatestFrame>) -> FrameReducer {
    let settled = Box::leak(Box::new(Settled::new()));
    FrameReducer::new(slot.begin_session(), GAP, None, settled)
}

fn reads(reducer: &FrameReducer) -> usize {
    reducer
        .shared
        .lock()
        .card
        .as_ref()
        .map_or(0, |card| card.readback.reads)
}

#[test]
fn frames_that_come_at_the_asked_pace_are_each_read_as_they_come() {
    let device = Device::software();
    let slot = LatestFrame::new();
    let mut reducer = reducer(&slot);
    let start = Instant::now();
    let mut taken = start;
    // At 60, 75 and 165 Hz, and with a stamp a little early.
    for (shade, gap) in [33_333, 40_000, 36_364, 32_000].into_iter().enumerate() {
        taken += Duration::from_micros(gap);
        device.take(
            &mut reducer,
            &device.frame((960, 540), flat(shade as u8)),
            taken,
        );
        let shown = slot.latest().expect("a frame");
        assert_eq!(
            (shown.pixels_rgb[0][0], shown.captured_at),
            (shade as u8, taken)
        );
        assert_eq!(reads(&reducer), shade + 1);
    }
    assert!(reducer.last_frame_reader.is_none(), "nobody waits for more");
}

/// Windows before 11 24H2 on a screen of 144 Hz, with every way a burst can end.
#[test]
fn the_last_frame_of_a_burst_always_arrives() {
    let device = Device::software();
    let frames: Vec<Texture> = (0..30)
        .map(|shade| device.frame((960, 540), flat(shade)))
        .collect();
    for fault in [None, Some(Call::MakeLevels), Some(Call::Map)] {
        for length in [1, 2, 5, 6, 7, 30] {
            let slot = LatestFrame::new();
            let mut reducer = reducer(&slot);
            let mut card = device.card();
            card.fault = failing(fault);
            reducer.shared.lock().card = Some(card);
            let start = Instant::now();
            let taken = |n: usize| start + Duration::from_nanos(6_944_444) * n as u32;
            for (n, frame) in frames[..length].iter().enumerate() {
                device.take(&mut reducer, frame, taken(n));
            }

            let last = (length - 1) as u8;
            let mut seen = Seen {
                seq: Some(0),
                pokes: slot.pokes(),
            };
            let shown = loop {
                assert!(
                    slot.wait_beyond(seen, Duration::from_secs(20)),
                    "{length} frames, {fault:?}: the last never came"
                );
                let shown = slot.latest().expect("a frame");
                if shown.pixels_rgb[0][0] == last {
                    break shown;
                }
                seen.seq = Some(shown.seq);
            };
            assert_eq!(shown.captured_at, taken(length - 1));
        }
    }
}

/// Stamps far ahead of the clock keep the thread from reading anything while the test counts.
#[test]
fn a_burst_is_copied_to_memory_once_in_each_gap() {
    let device = Device::software();
    let slot = LatestFrame::new();
    let mut reducer = reducer(&slot);
    let frame = device.frame((960, 540), flat(1));
    let start = Instant::now() + Duration::from_secs(3600);
    for n in 0..144 {
        device.take(
            &mut reducer,
            &frame,
            start + Duration::from_nanos(6_944_444) * n,
        );
    }
    // One in five: 34.7 ms, the first refresh a whole gap later.
    assert_eq!(reads(&reducer), 29);
}

#[test]
fn a_capture_that_ends_takes_its_thread_with_it() {
    let device = Device::software();
    let slot = LatestFrame::new();
    let mut reducer = reducer(&slot);
    let frame = device.frame((960, 540), flat(1));
    let start = Instant::now() + Duration::from_secs(3600);
    device.take(&mut reducer, &frame, start);
    device.take(&mut reducer, &frame, start + Duration::from_millis(7));
    let reader = reducer.last_frame_reader.take().expect("a frame waits");
    drop(reducer);
    reader.join().expect("it leaves by itself");
}

#[test]
fn a_frames_stamp_counts_while_it_can_be_this_frames() {
    let now = 7_000_000_000;
    let ms = Duration::from_millis;
    assert_eq!(age_of(now, now), Some(ms(0)));
    assert_eq!(age_of(now - 330_000, now), Some(ms(33)));
    assert_eq!(age_of(now + 1, now), None);
    assert_eq!(age_of(now - 5_000_000, now), None);
    assert_eq!(age_of(0, now), None);
}

#[test]
fn a_stamp_is_a_moment_of_our_own_clock() {
    // The stamp is cut to 100 ns.
    let before = Instant::now() - Duration::from_micros(1);
    let at = captured_at(system_relative_now());
    assert!((before..=Instant::now()).contains(&at));
    assert!(captured_at(system_relative_now() - 200_000) < at);
}

/// 200 nits, where the slider usually is.
const WHITE: f32 = 2.5;

fn light_of(code: u8) -> f32 {
    let code = f32::from(code) / 255.0;
    if code <= 0.04045 {
        code / 12.92
    } else {
        ((code + 0.055) / 1.055).powf(2.4)
    }
}

fn wide_card(device: &Device) -> Card {
    let mut card = device.card();
    card.white = WHITE;
    card
}

/// What HDR is captured for: a desktop drives the lights as it does without it.
#[test]
fn a_desktop_reads_the_same_in_hdr_and_out_of_it() {
    let device = Device::software();
    // One that is halved, one that is small as it is, and a portrait one.
    for screen @ (width, height) in [(1920, 1080), (900, 600), (1080, 1920)] {
        // Up to three quarters of the light of white.
        let slope = |at: u32, of: u32| (at * 225 / of) as u8;
        let paint = |x, y| [slope(x, width), slope(y, height), 224 - slope(x, width)];
        let as_ever = read(&mut device.card(), &device.frame(screen, paint));
        let wide = read(
            &mut wide_card(&device),
            &device.wide_frame(screen, |x, y| {
                paint(x, y).map(|code| light_of(code) * WHITE)
            }),
        );
        assert_eq!(
            (wide.width, wide.height),
            (as_ever.width, as_ever.height),
            "{screen:?}"
        );
        for (one, other) in wide.pixels_rgb.iter().zip(&as_ever.pixels_rgb) {
            for (one, other) in one.iter().zip(other) {
                assert!(one.abs_diff(*other) <= 2, "{screen:?}: {one} and {other}");
            }
        }
    }
}

/// The highlight is averaged as the light it is, and only then taken down to what a code can say.
#[test]
fn light_beyond_white_survives_the_card() {
    let device = Device::software();
    let frame = device.wide_frame((1920, 1080), |x, y| {
        if x < 960 {
            // One pixel in sixteen of 2000 nits.
            [if x % 4 == 0 && y % 4 == 0 { 25.0 } else { 0.0 }; 3]
        } else {
            [WHITE; 3]
        }
    });
    let small = read(&mut wide_card(&device), &frame);
    // 25 / 16 of the picture's unit is 0.625 of white.
    let expected = (1.055 * 0.625f32.powf(1.0 / 2.4) - 0.055) * 255.0;
    for channel in small.pixels_rgb[0] {
        assert!((f32::from(channel) - expected).abs() <= 1.0, "{channel}");
    }
    assert!((243..=245).contains(&small.pixels_rgb[479][0]));
}

#[test]
fn an_hdr_frame_stays_within_two_megabytes_too() {
    let device = Device::software();
    let mut sizes = Vec::new();
    for screen in SCREENS {
        // The card keeps the frame, so an 8K one costs a quarter of a gigabyte here.
        if screen.0 > 4000 {
            continue;
        }
        let mut card = wide_card(&device);
        let small = read(
            &mut card,
            &device.wide_frame(screen, |_, _| [0.5, 0.0, 1.0]),
        );
        assert!(card.readback.copied <= 2_000_000, "{screen:?}");
        sizes.push((small.width, small.height));
    }
    assert_eq!(
        sizes,
        [
            (480, 270),
            (640, 360),
            (430, 180),
            (480, 270),
            (480, 300),
            (270, 480),
            (341, 192),
            (475, 300),
        ]
    );
}

#[test]
fn a_card_that_cannot_use_an_hdr_frame_has_the_next_capture_in_8_bits() {
    let device = Device::software();
    let frame = device.wide_frame((1920, 1080), |_, _| [1.0; 3]);
    for call in [
        Call::MakeLevels,
        Call::MakeView,
        Call::Average,
        Call::MakeStaging,
        Call::Map,
    ] {
        let settled: &'static Settled = Box::leak(Box::new(Settled::new()));
        let mut card = device.card_told_to(settled);
        assert!(!settled.refuses_wide());
        card.fault = failing(Some(call));
        assert_eq!(
            card.read(&frame.texture, &frame.desc, Instant::now()),
            Err("AMBILIGHT_CAPTURE_FRAME_BUFFER_FAILED"),
            "{call:?}"
        );
        assert!(settled.refuses_wide(), "{call:?}");
        assert_eq!(card.fallbacks, 0, "{call:?}: 66 MB a frame are no way back");
    }

    let settled: &'static Settled = Box::leak(Box::new(Settled::new()));
    let mut card = device.card_told_to(settled);
    card.fault = Fault {
        at: None,
        lost: true,
    };
    assert_eq!(
        card.read(&frame.texture, &frame.desc, Instant::now()),
        Err(reasons::DEVICE_LOST)
    );
    assert!(!settled.refuses_wide(), "a lost device says nothing of it");
}

/// Found while the start can still be made in 8 bits, and before Windows makes anything for it.
#[test]
fn a_start_in_hdr_asks_the_card_before_the_first_frame() {
    let device = Device::software();
    let slot = LatestFrame::new();
    let prepared = |white, fault| {
        let settled: &'static Settled = Box::leak(Box::new(Settled::new()));
        let mut reducer = FrameReducer::new(slot.begin_session(), GAP, white, settled);
        // A size no card has a texture of.
        let size = if fault {
            (40_000, 40_000)
        } else {
            (1920, 1080)
        };
        let answer = reducer.prepare(&device.device, &device.context, size);
        let made = reducer.shared.lock().card.is_some();
        (answer, made, settled.refuses_wide())
    };
    assert_eq!(prepared(Some(WHITE), false), (Ok(()), true, false));
    assert_eq!(
        prepared(Some(WHITE), true),
        (Err("AMBILIGHT_CAPTURE_FRAME_BUFFER_FAILED"), true, true)
    );
    // Without HDR nothing is asked.
    assert_eq!(prepared(None, true), (Ok(()), false, false));
}

/// The slider for the brightness of ordinary content, on a screen that stands still.
#[test]
fn a_moved_white_reaches_the_lights_without_a_new_frame() {
    let device = Device::software();
    let slot = LatestFrame::new();
    let settled = Box::leak(Box::new(Settled::new()));
    let mut reducer = FrameReducer::new(slot.begin_session(), GAP, Some(5.0), settled);
    let handle = reducer.handle();
    // Before the first frame there is nothing to read again.
    handle.set_white(WHITE);
    assert!(!handle.showed_wide());
    let frame = device.wide_frame((1280, 720), |_, _| [WHITE / 2.0; 3]);
    device.take(&mut reducer, &frame, Instant::now());
    assert!(handle.showed_wide());
    let first = slot.latest().expect("a frame");
    assert_eq!(first.pixels_rgb[0], [188; 3]);

    handle.set_white(WHITE * 2.0);
    let seen = Seen {
        seq: Some(first.seq),
        pokes: slot.pokes(),
    };
    assert!(
        slot.wait_beyond(seen, Duration::from_secs(20)),
        "the picture was not read again"
    );
    let second = slot.latest().expect("a frame");
    assert_eq!(second.pixels_rgb[0], [137; 3]);
    assert!(second.captured_at > first.captured_at);
}

/// What a frame costs on this machine's graphics card, the two ways taken in turn. Release only:
/// `cargo test --release report_cost_of_a_frame -- --ignored --nocapture`.
#[test]
#[ignore = "a measurement on a real graphics card"]
fn report_cost_of_a_frame() {
    use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;

    let device = Device::of(D3D_DRIVER_TYPE_HARDWARE);
    for screen in &SCREENS[..5] {
        let frame = device.frame(*screen, |x, y| [x as u8, y as u8, 7]);
        let (mut on_card, mut whole) = (device.card(), device.card());
        whole.fault = failing(Some(Call::MakeLevels));
        let mut times = [Vec::new(), Vec::new()];
        for _ in 0..300 {
            for (card, times) in [&mut on_card, &mut whole].into_iter().zip(&mut times) {
                let started = Instant::now();
                read(card, &frame);
                times.push(started.elapsed());
            }
        }
        assert_eq!(on_card.fallbacks, 0);
        let [small, whole] = times.map(|mut times| {
            times.sort_unstable();
            (times[150], times[285])
        });
        println!("{screen:?}: median and 95th, on the card {small:.2?}, copied whole {whole:.2?}");

        // Half of it brighter than what the curve leaves alone.
        let frame = device.wide_frame(*screen, |x, _| [WHITE * 2.0 * x as f32 / 4000.0, 0.2, 0.1]);
        let mut wide = wide_card(&device);
        let mut times: Vec<_> = (0..300)
            .map(|_| {
                let started = Instant::now();
                read(&mut wide, &frame);
                started.elapsed()
            })
            .collect();
        times.sort_unstable();
        println!("  in HDR {:.2?}, {:.2?}", times[150], times[285]);
    }
}
