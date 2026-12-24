//! The way of a frame out of the graphics card: averaged down on it, and only the small picture
//! copied to memory. Where the card cannot, the whole frame is copied and the processor does it.

use std::sync::Arc;
use std::time::Instant;

use windows::core::Result;
use windows::Win32::Graphics::Direct3D11::{
    ID3D11Device, ID3D11DeviceContext, ID3D11ShaderResourceView, ID3D11Texture2D,
    D3D11_BIND_RENDER_TARGET, D3D11_BIND_SHADER_RESOURCE, D3D11_BOX, D3D11_CPU_ACCESS_READ,
    D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ, D3D11_RESOURCE_MISC_GENERATE_MIPS,
    D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT, DXGI_FORMAT_R16G16B16A16_FLOAT, DXGI_FORMAT_R8G8B8A8_UNORM,
    DXGI_FORMAT_R8G8B8A8_UNORM_SRGB, DXGI_SAMPLE_DESC,
};

use super::super::reduce::{NativePicture, Reducer};
use super::super::start_order::Settled;
use super::super::{reasons, CapturedFrame};
use super::tone::{tone, WIDE_PIXEL};

/// The picture read back is the smallest halving of the screen whose longer edge has this many
/// pixels.
const SMALLEST_LONG_EDGE: u32 = 480;

/// And never more bytes than this, whatever the shape of the screen.
const MOST_COPIED: usize = 2_000_000;

/// The picture of a display in HDR: light as it is, 1.0 for 80 nits.
pub(super) const WIDE: DXGI_FORMAT = DXGI_FORMAT_R16G16B16A16_FLOAT;

fn pixel_bytes(format: DXGI_FORMAT) -> usize {
    if format == WIDE {
        WIDE_PIXEL
    } else {
        4
    }
}

fn bytes_of(width: u32, height: u32, format: DXGI_FORMAT) -> usize {
    width as usize * height as usize * pixel_bytes(format)
}

/// How often the screen is halved, 0 for one that is small as it is.
fn level_for(width: u32, height: u32, format: DXGI_FORMAT) -> u32 {
    let mut level = 0;
    while (width.max(height) >> (level + 1)) >= SMALLEST_LONG_EDGE
        || bytes_of(width >> level, height >> level, format) > MOST_COPIED
    {
        level += 1;
    }
    level
}

/// Every call of the shrink that a driver may refuse.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Call {
    MakeLevels,
    MakeView,
    Average,
    MakeStaging,
    Map,
}

/// The call a test lets fail.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Fault {
    #[cfg(test)]
    pub(super) at: Option<Call>,
    /// The device is gone, and every call with it.
    #[cfg(test)]
    pub(super) lost: bool,
}

impl Fault {
    fn hits(self, _call: Call) -> bool {
        #[cfg(test)]
        return self.lost || self.at == Some(_call);
        #[cfg(not(test))]
        false
    }

    fn pass(self, call: Call) -> Result<()> {
        if self.hits(call) {
            return Err(windows::Win32::Foundation::E_FAIL.into());
        }
        Ok(())
    }

    /// What of it meets a picture that is copied whole.
    fn without_the_shrink(self) -> Self {
        #[cfg(test)]
        return Self { at: None, ..self };
        #[cfg(not(test))]
        self
    }
}

/// The format with the same bytes that the card decodes to light, so that light is what it averages.
fn read_as_light(format: DXGI_FORMAT) -> DXGI_FORMAT {
    match format {
        DXGI_FORMAT_R8G8B8A8_UNORM => DXGI_FORMAT_R8G8B8A8_UNORM_SRGB,
        other => other,
    }
}

/// One level of a texture, or its first `width` by `height` pixels.
struct Source<'a> {
    texture: &'a ID3D11Texture2D,
    level: u32,
    width: u32,
    height: u32,
    format: DXGI_FORMAT,
}

/// A frame that stays on the card until it is read.
struct Kept {
    texture: ID3D11Texture2D,
    width: u32,
    height: u32,
    format: DXGI_FORMAT,
    /// `None` where the processor makes it small.
    levels: Option<Levels>,
}

/// The halvings of a texture and which of them is read.
struct Levels {
    view: ID3D11ShaderResourceView,
    read: u32,
}

impl Kept {
    fn fits(&self, desc: &D3D11_TEXTURE2D_DESC) -> bool {
        (self.width, self.height, self.format)
            == (desc.Width, desc.Height, read_as_light(desc.Format))
    }

    fn whole(&self) -> Source<'_> {
        Source {
            texture: &self.texture,
            level: 0,
            width: self.width,
            height: self.height,
            format: self.format,
        }
    }

    fn small(&self, levels: &Levels) -> Source<'_> {
        Source {
            level: levels.read,
            width: (self.width >> levels.read).max(1),
            height: (self.height >> levels.read).max(1),
            ..self.whole()
        }
    }
}

/// The frames of one capture on the device they come from.
pub(super) struct Card {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    /// The light of an ordinary white in a `WIDE` picture.
    pub(super) white: f32,
    /// Told when this card cannot use such a picture. The processor would have to be handed 66 MB a
    /// frame for it, so the next capture is in 8 bits instead.
    settled: &'static Settled,
    /// `false` once it failed: the rest of the capture is made small by the processor.
    shrinks: bool,
    kept: Option<Kept>,
    pub(super) readback: Readback,
    pub(super) reducer: Reducer,
    pub(super) fault: Fault,
    #[cfg(test)]
    pub(super) fallbacks: usize,
}

impl Card {
    pub(super) fn new(
        device: &ID3D11Device,
        context: &ID3D11DeviceContext,
        settled: &'static Settled,
    ) -> Self {
        Self {
            device: device.clone(),
            context: context.clone(),
            white: 1.0,
            settled,
            shrinks: true,
            kept: None,
            readback: Readback::default(),
            reducer: Reducer::default(),
            fault: Fault::default(),
            #[cfg(test)]
            fallbacks: 0,
        }
    }

    pub(super) fn context(&self) -> &ID3D11DeviceContext {
        &self.context
    }

    /// `texture` made small, taken when the screen looked like it.
    pub(super) fn read(
        &mut self,
        texture: &ID3D11Texture2D,
        desc: &D3D11_TEXTURE2D_DESC,
        captured_at: Instant,
    ) -> std::result::Result<Arc<CapturedFrame>, &'static str> {
        // Kept also where nothing is averaged: the slider for its white can ask for it again.
        if desc.Format == WIDE {
            self.keep(texture, desc)?;
            return self.read_kept(captured_at);
        }
        if self.makes_levels(desc)? {
            self.copy_to_kept(texture);
            return self.read_kept(captured_at);
        }
        let source = Source {
            texture,
            level: 0,
            width: desc.Width,
            height: desc.Height,
            format: read_as_light(desc.Format),
        };
        self.reduced(&source, self.fault.without_the_shrink(), captured_at)?
    }

    /// Leaves `texture` on the card for `read_kept`.
    pub(super) fn keep(
        &mut self,
        texture: &ID3D11Texture2D,
        desc: &D3D11_TEXTURE2D_DESC,
    ) -> std::result::Result<(), &'static str> {
        self.make_room(desc)?;
        self.copy_to_kept(texture);
        Ok(())
    }

    /// The texture that frames like `desc` are kept in, tried where the card makes them small.
    pub(super) fn make_room(
        &mut self,
        desc: &D3D11_TEXTURE2D_DESC,
    ) -> std::result::Result<(), &'static str> {
        if !self.makes_levels(desc)? && !self.kept.as_ref().is_some_and(|kept| kept.fits(desc)) {
            self.kept = Some(Kept {
                texture: texture_for(&self.device, desc, 1)
                    .map_err(|_| self.failure(desc.Format))?,
                width: desc.Width,
                height: desc.Height,
                format: read_as_light(desc.Format),
                levels: None,
            });
        }
        Ok(())
    }

    pub(super) fn read_kept(
        &mut self,
        captured_at: Instant,
    ) -> std::result::Result<Arc<CapturedFrame>, &'static str> {
        let Some(mut kept) = self.kept.take() else {
            return Err("AMBILIGHT_CAPTURE_FRAME_BUFFER_FAILED");
        };
        if let Some(levels) = kept.levels.take() {
            // SAFETY: a view of a texture made for this, on the device of this context.
            unsafe { self.context.GenerateMips(&levels.view) };
            match self.reduced(&kept.small(&levels), self.fault, captured_at) {
                Ok(frame) => {
                    kept.levels = Some(levels);
                    self.kept = Some(kept);
                    return frame;
                }
                Err(_) => self.fall_back("the small picture could not be read", kept.format)?,
            }
        }
        let frame = self.reduced(&kept.whole(), self.fault.without_the_shrink(), captured_at);
        self.kept = Some(kept);
        frame?
    }

    /// The outer error is the card's, the inner one that of a picture that is not whole.
    #[allow(clippy::type_complexity)]
    fn reduced(
        &mut self,
        source: &Source,
        fault: Fault,
        captured_at: Instant,
    ) -> std::result::Result<std::result::Result<Arc<CapturedFrame>, &'static str>, &'static str>
    {
        let Self {
            device,
            context,
            readback,
            reducer,
            white,
            ..
        } = self;
        let (width, height) = (source.width, source.height);
        readback
            .read(device, context, source, fault, |rows| {
                if source.format == WIDE {
                    return Ok(reducer.filled((width, height), captured_at, |pixels| {
                        tone(rows, width, height, *white, pixels);
                    }));
                }
                let picture = NativePicture {
                    bytes: rows.bytes,
                    width,
                    height,
                    pitch: rows.pitch,
                    blue_first: false,
                };
                reducer.reduce(&picture, captured_at)
            })
            .map_err(|_| self.failure(source.format))
    }

    /// Why a call failed that every card answers.
    fn failure(&self, format: DXGI_FORMAT) -> &'static str {
        if self.is_lost() {
            return reasons::DEVICE_LOST;
        }
        if format == WIDE {
            self.settled.refuse_wide();
        }
        "AMBILIGHT_CAPTURE_FRAME_BUFFER_FAILED"
    }

    /// Whether the device is gone, after a driver update or a reset: every call fails then.
    fn is_lost(&self) -> bool {
        #[cfg(test)]
        if self.fault.lost {
            return true;
        }
        // SAFETY: a call without conditions, on a device that is alive.
        unsafe { self.device.GetDeviceRemovedReason() }.is_err()
    }

    fn copy_to_kept(&self, texture: &ID3D11Texture2D) {
        if let Some(kept) = &self.kept {
            // SAFETY: two textures of this device, of one size and of formats of one family.
            unsafe {
                self.context
                    .CopySubresourceRegion(&kept.texture, 0, 0, 0, 0, texture, 0, None);
            }
        }
    }

    /// Whether frames like `desc` are made small on the card, with the texture for it made and
    /// tried.
    fn makes_levels(
        &mut self,
        desc: &D3D11_TEXTURE2D_DESC,
    ) -> std::result::Result<bool, &'static str> {
        let read = level_for(desc.Width, desc.Height, desc.Format);
        let averages = [DXGI_FORMAT_R8G8B8A8_UNORM, WIDE].contains(&desc.Format);
        if !self.shrinks || read == 0 || !averages {
            return Ok(false);
        }
        if self.kept.as_ref().is_some_and(|kept| kept.fits(desc)) {
            return Ok(true);
        }
        self.kept = None;
        match self.levels_of(desc, read) {
            Ok(Some(kept)) => {
                log::debug!(
                    "[ambilight-capture/windows] made small on the card: src={}x{} → {}x{}",
                    desc.Width,
                    desc.Height,
                    desc.Width >> read,
                    desc.Height >> read,
                );
                self.kept = Some(kept);
                return Ok(true);
            }
            Ok(None) => self.fall_back("it does not average in light", desc.Format)?,
            Err(error) => self.fall_back(&error.to_string(), desc.Format)?,
        }
        Ok(false)
    }

    /// Fails where the device is gone, which says nothing about what its card can do, and for a
    /// `WIDE` picture, which only the card makes small.
    fn fall_back(
        &mut self,
        why: &str,
        format: DXGI_FORMAT,
    ) -> std::result::Result<(), &'static str> {
        if self.is_lost() {
            return Err(reasons::DEVICE_LOST);
        }
        if format == WIDE {
            log::warn!(
                "[ambilight-capture/windows] the graphics card cannot make an HDR picture small \
                 ({why}); captures are in 8 bits from here on"
            );
            return Err(self.failure(format));
        }
        self.shrinks = false;
        #[cfg(test)]
        {
            self.fallbacks += 1;
        }
        log::warn!(
            "[ambilight-capture/windows] the graphics card cannot make the picture small ({why}); \
             it is copied whole for the rest of this capture"
        );
        Ok(())
    }

    /// `None` if the card's average of a known picture is not the light of it.
    fn levels_of(&self, desc: &D3D11_TEXTURE2D_DESC, read: u32) -> Result<Option<Kept>> {
        self.fault.pass(Call::MakeLevels)?;
        let texture = texture_for(&self.device, desc, read + 1)?;
        self.fault.pass(Call::MakeView)?;
        let mut view = None;
        // SAFETY: the texture was made to be read by a shader; no description means all of it.
        unsafe {
            self.device
                .CreateShaderResourceView(&texture, None, Some(&mut view))
        }?;
        let levels = Levels {
            view: view.ok_or_else(windows::core::Error::empty)?,
            read,
        };
        let kept = Kept {
            texture,
            width: desc.Width,
            height: desc.Height,
            format: read_as_light(desc.Format),
            levels: None,
        };
        let averages = self.averages_light(&kept, &levels)?;
        Ok(averages.then_some(Kept {
            levels: Some(levels),
            ..kept
        }))
    }

    /// Averaging returns no error, so a checkerboard in the corner of the new texture tells: half
    /// the light of white is code 188, half its code 128, and nothing at all leaves what was there.
    fn averages_light(&self, kept: &Kept, levels: &Levels) -> Result<bool> {
        let edge = (4 << levels.read).min(kept.width).min(kept.height);
        let is_wide = kept.format == WIDE;
        // Red is the board, green and blue are flat. In HDR all three are out of an 8-bit picture's
        // range: 4.0 and nothing, 4.0, and -0.5.
        let board: Vec<u8> = (0..edge * edge)
            .flat_map(|at| {
                let lit = (at / edge + at % edge) % 2 == 1;
                if is_wide {
                    [if lit { 0x4400_u16 } else { 0 }, 0x4400, 0xb800, 0x3c00]
                        .map(u16::to_le_bytes)
                        .as_flattened()
                        .to_vec()
                } else {
                    vec![u8::from(lit) * 255, 255, 0, 255]
                }
            })
            .collect();
        let corner = D3D11_BOX {
            left: 0,
            top: 0,
            front: 0,
            right: edge,
            bottom: edge,
            back: 1,
        };
        // SAFETY: `board` covers the corner, which lies inside the texture, and is read before the
        // call returns.
        unsafe {
            self.context.UpdateSubresource(
                &kept.texture,
                0,
                Some(&corner),
                board.as_ptr().cast(),
                edge * pixel_bytes(kept.format) as u32,
                0,
            );
            if !self.fault.hits(Call::Average) {
                self.context.GenerateMips(&levels.view);
            }
        }
        // Without the last row and column, which may take in a bit of what lies beyond.
        let cells = (edge >> levels.read).saturating_sub(1).max(1);
        let small = Source {
            width: cells,
            height: cells,
            ..kept.small(levels)
        };
        Readback::default().read(
            &self.device,
            &self.context,
            &small,
            Fault::default(),
            |rows| {
                (0..cells as usize).all(|row| {
                    let row = &rows.bytes[row * rows.pitch..]
                        [..cells as usize * pixel_bytes(kept.format)];
                    if is_wide {
                        row.as_chunks::<WIDE_PIXEL>().0.iter().all(is_half_of_four)
                    } else {
                        row.as_chunks::<4>()
                            .0
                            .iter()
                            .all(|[r, g, b, _]| (180..=195).contains(r) && *g >= 253 && *b <= 2)
                    }
                })
            },
        )
    }
}

/// Whether a small pixel of the board in HDR is 2.0, 4.0 and -0.5, each within a few of its 1024
/// steps.
fn is_half_of_four(pixel: &[u8; WIDE_PIXEL]) -> bool {
    [0x4000_u16, 0x4400, 0xb800]
        .into_iter()
        .zip(pixel.as_chunks::<2>().0)
        .all(|(expected, bytes)| u16::from_le_bytes(*bytes).abs_diff(expected) <= 32)
}

/// A texture on the card with `levels` halvings, the first among them.
fn texture_for(
    device: &ID3D11Device,
    desc: &D3D11_TEXTURE2D_DESC,
    levels: u32,
) -> Result<ID3D11Texture2D> {
    let averaged = levels > 1;
    let desc = D3D11_TEXTURE2D_DESC {
        Width: desc.Width,
        Height: desc.Height,
        MipLevels: levels,
        ArraySize: 1,
        Format: read_as_light(desc.Format),
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        Usage: D3D11_USAGE_DEFAULT,
        BindFlags: if averaged {
            (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32
        } else {
            D3D11_BIND_SHADER_RESOURCE.0 as u32
        },
        CPUAccessFlags: 0,
        MiscFlags: if averaged {
            D3D11_RESOURCE_MISC_GENERATE_MIPS.0 as u32
        } else {
            0
        },
    };
    made(device, &desc)
}

fn made(device: &ID3D11Device, desc: &D3D11_TEXTURE2D_DESC) -> Result<ID3D11Texture2D> {
    let mut texture = None;
    // SAFETY: `desc` is a whole description, and there is no initial data.
    unsafe { device.CreateTexture2D(desc, None, Some(&mut texture)) }?;
    texture.ok_or_else(windows::core::Error::empty)
}

/// Copies to a texture the processor may read, which is kept for the next frame. `Frame::buffer`
/// makes a new one of the screen's size every time, and packs padded rows into another buffer.
#[derive(Default)]
pub(super) struct Readback {
    staging: Option<ID3D11Texture2D>,
    /// Bytes ordered from the card so far.
    #[cfg(test)]
    pub(super) copied: usize,
    #[cfg(test)]
    pub(super) created: usize,
    #[cfg(test)]
    pub(super) reads: usize,
}

/// A picture in memory, each row `pitch` bytes after the one before.
pub(super) struct Rows<'a> {
    pub(super) bytes: &'a [u8],
    pub(super) pitch: usize,
}

impl Readback {
    /// `source` as `read` finds it in memory.
    fn read<T>(
        &mut self,
        device: &ID3D11Device,
        context: &ID3D11DeviceContext,
        source: &Source,
        fault: Fault,
        read: impl FnOnce(&Rows) -> T,
    ) -> Result<T> {
        fault.pass(Call::MakeStaging)?;
        let staging = match self.staging.take_if(|kept| matches(kept, source)) {
            Some(kept) => kept,
            None => {
                #[cfg(test)]
                {
                    self.created += 1;
                }
                staging_for(device, source)?
            }
        };
        #[cfg(test)]
        {
            self.copied += bytes_of(source.width, source.height, source.format);
            self.reads += 1;
        }
        let part = D3D11_BOX {
            left: 0,
            top: 0,
            front: 0,
            right: source.width,
            bottom: source.height,
            back: 1,
        };
        // SAFETY: both textures are of `device`, whose context this is, and of one format; the part
        // lies in both, and the staging one is not mapped, since `Mapped` unmaps it before it is kept.
        unsafe {
            context.CopySubresourceRegion(
                &staging,
                0,
                0,
                0,
                0,
                source.texture,
                source.level,
                Some(&part),
            );
        }
        fault.pass(Call::Map)?;
        let answer = {
            let mapped = Mapped::new(context, &staging)?;
            read(&mapped.rows(source))
        };
        self.staging = Some(staging);
        Ok(answer)
    }
}

fn matches(staging: &ID3D11Texture2D, source: &Source) -> bool {
    let mut kept = D3D11_TEXTURE2D_DESC::default();
    // SAFETY: fills the struct it is given.
    unsafe { staging.GetDesc(&mut kept) };
    (kept.Width, kept.Height, kept.Format) == (source.width, source.height, source.format)
}

fn staging_for(device: &ID3D11Device, source: &Source) -> Result<ID3D11Texture2D> {
    made(
        device,
        &D3D11_TEXTURE2D_DESC {
            Width: source.width,
            Height: source.height,
            MipLevels: 1,
            ArraySize: 1,
            Format: source.format,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Usage: D3D11_USAGE_STAGING,
            BindFlags: 0,
            CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
            MiscFlags: 0,
        },
    )
}

/// A staging texture while the processor reads it. Mapping waits until the card has made the copy.
struct Mapped<'a> {
    context: &'a ID3D11DeviceContext,
    texture: &'a ID3D11Texture2D,
    memory: D3D11_MAPPED_SUBRESOURCE,
}

impl<'a> Mapped<'a> {
    fn new(context: &'a ID3D11DeviceContext, texture: &'a ID3D11Texture2D) -> Result<Self> {
        let mut memory = D3D11_MAPPED_SUBRESOURCE::default();
        // SAFETY: a staging texture made for reading, with one subresource.
        unsafe { context.Map(texture, 0, D3D11_MAP_READ, 0, Some(&mut memory)) }?;
        Ok(Self {
            context,
            texture,
            memory,
        })
    }

    fn rows(&self, source: &Source) -> Rows<'_> {
        let pitch = self.memory.RowPitch as usize;
        let rows = (source.height as usize).saturating_sub(1);
        // The last row is only promised as far as its pixels go.
        let len = pitch * rows + source.width as usize * pixel_bytes(source.format);
        Rows {
            // SAFETY: `Map` maps every row of the texture until `Unmap`, which waits for `self`.
            bytes: unsafe { std::slice::from_raw_parts(self.memory.pData.cast(), len) },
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
