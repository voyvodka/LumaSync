//! The picture of a frame Windows hands over, reduced.

use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use windows::Win32::Graphics::Direct3D11::{
    ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_CPU_ACCESS_READ,
    D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::Common::DXGI_SAMPLE_DESC;
use windows_capture::frame::Frame;

use super::reduce::{NativePicture, Reducer};
use super::slot::SessionWriter;
use super::CapturedFrame;

/// Takes the frames of one capture, on its thread, and publishes the small ones.
pub(super) struct FrameReducer {
    frames: SessionWriter,
    /// The gap asked for between two frames. Windows before 11 24H2 cannot keep it and brings one at
    /// every refresh.
    // Every frame is read back as it comes, so far.
    #[allow(dead_code)]
    interval: Duration,
    readback: Readback,
    reducer: Reducer,
}

impl FrameReducer {
    pub(super) fn new(frames: SessionWriter, interval: Duration) -> Self {
        Self {
            frames,
            interval,
            readback: Readback::default(),
            reducer: Reducer::default(),
        }
    }

    pub(super) fn take(&mut self, frame: &mut Frame) -> Result<(), &'static str> {
        let reduced = self.reduced(frame)?;
        self.frames.publish(reduced);
        Ok(())
    }

    fn reduced(&mut self, frame: &Frame) -> Result<Arc<CapturedFrame>, &'static str> {
        // Before the readback, which waits for the card and belongs to the frame's age.
        let captured_at = captured_at(frame.timestamp().map_or(0, |stamp| stamp.Duration));
        let reducer = &mut self.reducer;
        self.readback
            .read(
                frame.device(),
                frame.device_context(),
                frame.as_raw_texture(),
                frame.desc(),
                |picture| reducer.reduce(picture, captured_at),
            )
            .map_err(|_| "AMBILIGHT_CAPTURE_FRAME_BUFFER_FAILED")?
    }
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn QueryPerformanceCounter(count: *mut i64) -> i32;
    fn QueryPerformanceFrequency(frequency: *mut i64) -> i32;
}

/// The clock a frame is stamped with, in its unit of 100 ns.
fn system_relative_now() -> i64 {
    static FREQUENCY: OnceLock<i64> = OnceLock::new();
    // SAFETY: both fill the integer they are given, and cannot fail since Windows XP.
    let count = unsafe {
        let mut count = 0;
        QueryPerformanceCounter(&mut count);
        count
    };
    let frequency = *FREQUENCY.get_or_init(|| {
        let mut frequency = 0;
        // SAFETY: as above.
        unsafe { QueryPerformanceFrequency(&mut frequency) };
        frequency.max(1)
    });
    (i128::from(count) * 10_000_000 / i128::from(frequency)) as i64
}

/// When Windows composed the frame it stamped with `stamp` (`SystemRelativeTime`), on our clock.
fn captured_at(stamp: i64) -> Instant {
    let age = age_of(stamp, system_relative_now());
    let arrived = Instant::now();
    age.and_then(|age| arrived.checked_sub(age))
        .unwrap_or(arrived)
}

/// `None` for a stamp that is not in the past, or too far back to be this frame's.
fn age_of(stamp: i64, now: i64) -> Option<Duration> {
    let age = Duration::from_nanos(u64::try_from(now - stamp).ok()?.saturating_mul(100));
    (age < Duration::from_millis(500)).then_some(age)
}

/// The way of a texture out of the graphics card: copied to one the processor may read, which is
/// kept for the next frame. `Frame::buffer` makes a new one of the screen's size every time, and
/// packs padded rows into another buffer.
#[derive(Default)]
struct Readback {
    staging: Option<ID3D11Texture2D>,
    /// Bytes ordered from the card so far.
    #[cfg(test)]
    copied: usize,
    #[cfg(test)]
    created: usize,
}

impl Readback {
    /// `texture`, of a four-byte format, as `read` finds it in memory.
    fn read<T>(
        &mut self,
        device: &ID3D11Device,
        context: &ID3D11DeviceContext,
        texture: &ID3D11Texture2D,
        desc: &D3D11_TEXTURE2D_DESC,
        read: impl FnOnce(&NativePicture) -> T,
    ) -> windows::core::Result<T> {
        let staging = match self.staging.take_if(|kept| matches(kept, desc)) {
            Some(kept) => kept,
            None => {
                #[cfg(test)]
                {
                    self.created += 1;
                }
                staging_for(device, desc)?
            }
        };
        #[cfg(test)]
        {
            self.copied += desc.Width as usize * desc.Height as usize * 4;
        }
        // SAFETY: both textures are of `device`, whose context this is, and of one size and format;
        // the staging one is not mapped, since `Mapped` unmaps it before it is kept.
        unsafe { context.CopyResource(&staging, texture) };
        let answer = {
            let mapped = Mapped::new(context, &staging)?;
            read(&mapped.picture(desc))
        };
        self.staging = Some(staging);
        Ok(answer)
    }
}

fn matches(staging: &ID3D11Texture2D, desc: &D3D11_TEXTURE2D_DESC) -> bool {
    let mut kept = D3D11_TEXTURE2D_DESC::default();
    // SAFETY: fills the struct it is given.
    unsafe { staging.GetDesc(&mut kept) };
    (kept.Width, kept.Height, kept.Format) == (desc.Width, desc.Height, desc.Format)
}

fn staging_for(
    device: &ID3D11Device,
    desc: &D3D11_TEXTURE2D_DESC,
) -> windows::core::Result<ID3D11Texture2D> {
    let desc = D3D11_TEXTURE2D_DESC {
        Width: desc.Width,
        Height: desc.Height,
        MipLevels: 1,
        ArraySize: 1,
        Format: desc.Format,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        Usage: D3D11_USAGE_STAGING,
        BindFlags: 0,
        CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
        MiscFlags: 0,
    };
    let mut texture = None;
    // SAFETY: `desc` is a valid staging texture without initial data.
    unsafe { device.CreateTexture2D(&desc, None, Some(&mut texture)) }?;
    texture.ok_or_else(windows::core::Error::empty)
}

/// A staging texture while the processor reads it. Mapping waits until the card has made the copy.
struct Mapped<'a> {
    context: &'a ID3D11DeviceContext,
    texture: &'a ID3D11Texture2D,
    memory: D3D11_MAPPED_SUBRESOURCE,
}

impl<'a> Mapped<'a> {
    fn new(
        context: &'a ID3D11DeviceContext,
        texture: &'a ID3D11Texture2D,
    ) -> windows::core::Result<Self> {
        let mut memory = D3D11_MAPPED_SUBRESOURCE::default();
        // SAFETY: a staging texture made for reading, with one subresource.
        unsafe { context.Map(texture, 0, D3D11_MAP_READ, 0, Some(&mut memory)) }?;
        Ok(Self {
            context,
            texture,
            memory,
        })
    }

    fn picture(&self, desc: &D3D11_TEXTURE2D_DESC) -> NativePicture<'_> {
        let pitch = self.memory.RowPitch as usize;
        let rows = (desc.Height as usize).saturating_sub(1);
        // The last row is only promised as far as its pixels go.
        let len = pitch * rows + desc.Width as usize * 4;
        NativePicture {
            // SAFETY: `Map` maps every row of the texture until `Unmap`, which waits for `self`.
            bytes: unsafe { std::slice::from_raw_parts(self.memory.pData.cast(), len) },
            width: desc.Width,
            height: desc.Height,
            pitch,
        }
    }
}

impl Drop for Mapped<'_> {
    fn drop(&mut self) {
        // SAFETY: mapped in `new`, on the same context.
        unsafe { self.context.Unmap(self.texture, 0) };
    }
}

#[cfg(test)]
mod tests {
    use windows::Win32::Foundation::HMODULE;
    use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_WARP;
    use windows::Win32::Graphics::Direct3D11::{
        D3D11CreateDevice, D3D11_BIND_SHADER_RESOURCE, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
        D3D11_SDK_VERSION, D3D11_SUBRESOURCE_DATA, D3D11_USAGE_DEFAULT,
    };
    use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_R8G8B8A8_UNORM;

    use super::*;

    /// Windows' own graphics device in software: no card and no screen is asked for anything.
    struct SoftwareCard {
        device: ID3D11Device,
        context: ID3D11DeviceContext,
    }

    impl SoftwareCard {
        fn new() -> Self {
            let (mut device, mut context) = (None, None);
            // SAFETY: every pointer is to a local that outlives the call.
            unsafe {
                D3D11CreateDevice(
                    None,
                    D3D_DRIVER_TYPE_WARP,
                    HMODULE::default(),
                    D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                    None,
                    D3D11_SDK_VERSION,
                    Some(&mut device),
                    None,
                    Some(&mut context),
                )
            }
            .expect("the software device");
            Self {
                device: device.expect("device"),
                context: context.expect("context"),
            }
        }

        /// A frame as the capture hands one over.
        fn frame(&self, width: u32, height: u32, blue: u8) -> Texture {
            let pixels = pixels(width, height, blue);
            let desc = D3D11_TEXTURE2D_DESC {
                Width: width,
                Height: height,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_R8G8B8A8_UNORM,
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
                SysMemPitch: width * 4,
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

        fn reduce(
            &self,
            readback: &mut Readback,
            reducer: &mut Reducer,
            frame: &Texture,
        ) -> Arc<CapturedFrame> {
            readback
                .read(
                    &self.device,
                    &self.context,
                    &frame.texture,
                    &frame.desc,
                    |picture| reducer.reduce(picture, Instant::now()),
                )
                .expect("the card answers")
                .expect("the picture is whole")
        }
    }

    /// Each pixel says where it is.
    fn pixels(width: u32, height: u32, blue: u8) -> Vec<u8> {
        let mut pixels = Vec::with_capacity(width as usize * height as usize * 4);
        for y in 0..height {
            for x in 0..width {
                pixels.extend_from_slice(&[x as u8, y as u8, blue, 255]);
            }
        }
        pixels
    }

    struct Texture {
        texture: ID3D11Texture2D,
        desc: D3D11_TEXTURE2D_DESC,
    }

    /// What one frame costs to bring out of the card, in bytes, by the size of the screen.
    const COPIED: [((u32, u32), usize); 5] = [
        ((1920, 1080), 8_294_400),
        ((2560, 1440), 14_745_600),
        ((3440, 1440), 19_814_400),
        ((5120, 1440), 29_491_200),
        ((3840, 2160), 33_177_600),
    ];

    #[test]
    fn a_frame_is_copied_once_and_comes_out_as_it_lies_in_the_card() {
        let card = SoftwareCard::new();
        for ((width, height), budget) in COPIED {
            let (mut readback, mut reducer) = (Readback::default(), Reducer::default());
            let small = card.reduce(&mut readback, &mut reducer, &card.frame(width, height, 7));
            assert!(
                readback.copied <= budget,
                "{width}x{height}: {} bytes",
                readback.copied
            );
            let in_memory = NativePicture {
                bytes: &pixels(width, height, 7),
                width,
                height,
                pitch: width as usize * 4,
            };
            let expected = Reducer::default()
                .reduce(&in_memory, Instant::now())
                .expect("whole");
            assert!(small.pixels_rgb == expected.pixels_rgb, "{width}x{height}");
        }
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

    #[test]
    fn frames_of_one_size_share_the_texture_they_are_read_through() {
        let card = SoftwareCard::new();
        let (mut readback, mut reducer) = (Readback::default(), Reducer::default());
        for blue in 0..5 {
            let small = card.reduce(&mut readback, &mut reducer, &card.frame(640, 360, blue));
            assert_eq!(small.pixels_rgb[0], [0, 0, blue]);
        }
        assert_eq!(readback.created, 1);
        // The display changed its resolution.
        let small = card.reduce(&mut readback, &mut reducer, &card.frame(500, 300, 9));
        assert_eq!((small.width, small.height), (500, 300));
        assert_eq!(small.pixels_rgb[500 * 300 - 1], [243, 43, 9]);
        assert_eq!(readback.created, 2);
    }
}
