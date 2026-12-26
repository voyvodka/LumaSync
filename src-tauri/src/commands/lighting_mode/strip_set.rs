//! Which strips the "usb" channel drives: the connected local outputs in connect order, each
//! matched to the saved strip it is and carrying that strip's own setup. The mode is for one of
//! them (`payload_index`, `primary`); every mode also drives the strips `fan_out` lets beside
//! it.
//! docs/architecture/device-output.md ("Which strips are driven").

use std::net::Ipv4Addr;

use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

use super::config::SavedHardware;
use super::usb_output::UsbOutputPlan;
use crate::commands::led_calibration::LedCalibrationConfig;
use crate::commands::led_output::{
    ColorCorrectionConfig, FirmwareProfile, LedChipType, LedColorOrder, StripWire,
};
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::shell_state::{self, decode_strip, PersistedShellState};
use crate::models::led_strips::{LedStrip, StripTransport};

/// One strip as the ambilight worker drives it: the output it writes, and what it needs to sample
/// the screen and encode for that output.
#[derive(Clone, Debug)]
pub(super) struct StripSpec {
    /// `None` for a strip the worker samples and sends nowhere: a test pattern with no device
    /// connected, or a layout drawn beside Hue for the preview.
    pub plan: Option<UsbOutputPlan>,
    pub layout: Option<LedCalibrationConfig>,
    pub wire: StripWire,
    /// What it starts with; the worker follows the live one from there. A strip's own saved copy is
    /// not read yet (contracts/strips.ts).
    pub correction: ColorCorrectionConfig,
    /// A strip's own saved colour order, fixed for the run; `None` follows the live setting, as
    /// the strip the mode is for does.
    pub color_order: Option<LedColorOrder>,
}

/// A connected output and the saved strip it is. A port connected with no `ledStrips` row is
/// driven all the same, as it always was.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct DrivenStrip {
    pub output: UsbOutputPlan,
    pub strip_id: Option<String>,
    /// The saved strip's own setup; `None` for a port no saved strip names.
    pub saved: Option<SavedSetup>,
}

/// What a saved strip says about itself, decoded the way the primary strip's readers decode it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct SavedSetup {
    /// `None` when absent or in a shape this build cannot read.
    pub layout: Option<LedCalibrationConfig>,
    pub profile: FirmwareProfile,
    pub chip: LedChipType,
    pub color_order: LedColorOrder,
    pub hardware: SavedHardware,
}

impl DrivenStrip {
    /// It has a layout of its own that can drive LEDs.
    pub fn laid_out(&self) -> bool {
        self.saved
            .as_ref()
            .is_some_and(|setup| setup.usable_layout().is_some())
    }
}

impl SavedSetup {
    fn of(strip: &LedStrip) -> Self {
        let decoded = decode_strip(strip);
        Self {
            layout: decoded.layout,
            profile: decoded.firmware_profile.unwrap_or_default(),
            chip: decoded.chip_type.unwrap_or_default(),
            color_order: decoded.color_order.unwrap_or_default(),
            hardware: SavedHardware {
                serial_baud: decoded.serial_baud,
                white_tone: decoded.white_tone.unwrap_or_default(),
                tape: decoded.tape.light_part(),
            },
        }
    }

    pub fn wire(&self) -> StripWire {
        StripWire::of(self.profile, self.chip)
            .with_saved(self.hardware.serial_baud, self.hardware.white_tone)
            .on_tape(self.hardware.tape)
    }

    fn usable_layout(&self) -> Option<&LedCalibrationConfig> {
        self.layout.as_ref().filter(|layout| layout.drives_leds())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum LeftOutReason {
    /// Its port or device is not connected, or it names none.
    NotConnected,
    /// An earlier strip in the saved order already takes the same port or device.
    DuplicateTransport,
    /// Connected and switched off: neither the mode's strip nor one beside it.
    Disabled,
    /// Connected beside the mode's strip with no layout of its own, or one this build cannot read.
    NoLayout,
    /// Its layout reads but cannot drive LEDs: one or none, or one `validate` refuses.
    InvalidLayout,
    /// Another kind of output than the mode's strip: one run drives serial or WLED, not both.
    OtherTransport,
}

/// What one run drives beside the strip the mode is for, and what it leaves out and why.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct FanOut {
    /// Index into `driven` of the strip the mode's own layout, test pattern and scene are for.
    pub payload: Option<usize>,
    /// Indices of the other strips driven beside it, in connect order.
    pub others: Vec<usize>,
    pub left_out: Vec<LeftOutStrip>,
    /// Connected ports no saved strip names, other than the payload's: not driven, and with no
    /// strip id to record them by.
    pub unsaved: Vec<usize>,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct LeftOutStrip {
    pub strip_id: String,
    pub reason: LeftOutReason,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct StripSet {
    /// Earliest connected first.
    pub driven: Vec<DrivenStrip>,
    pub left_out: Vec<LeftOutStrip>,
    /// The first saved strip that is on, whether or not it is connected.
    pub primary_saved: Option<String>,
    /// That one has a layout of its own that can drive LEDs.
    pub primary_laid_out: bool,
    /// A test asked for these strips by id (`only`).
    pub named: bool,
}

impl StripSet {
    /// The set as if these outputs, which would not start, were not connected.
    pub fn without(mut self, failed: &[UsbOutputPlan]) -> Self {
        self.driven.retain(|strip| !failed.contains(&strip.output));
        self
    }

    /// The strips named by `ids` alone, in that order: the first that is there and on is the one a test is
    /// sized for, and the others run beside it.
    pub fn only(mut self, ids: &[String]) -> Self {
        let place = |strip: &DrivenStrip| {
            let id = strip.strip_id.as_ref()?;
            ids.iter().position(|named| named == id)
        };
        self.driven.retain(|strip| place(strip).is_some());
        self.driven.sort_by_key(place);
        Self {
            primary_saved: None,
            named: true,
            ..self
        }
    }

    /// Every strip is sent `order`, whatever it has saved.
    pub fn pin_color_order(&mut self, order: LedColorOrder) {
        for setup in self.driven.iter_mut().flat_map(|strip| &mut strip.saved) {
            setup.color_order = order;
        }
    }

    /// What the "usb" channel drives: the output of the strip the mode is for (`payload_index`).
    pub fn primary(&self) -> Option<&UsbOutputPlan> {
        self.payload_index().map(|index| &self.driven[index].output)
    }

    /// Which driven strip the mode is for: the saved primary (`primary_strip`, the first enabled
    /// one) when it is connected, else the earliest connected — so a setup whose primary is
    /// unplugged still lights the strip that is there, as it always has. Not a saved strip that is
    /// still to be laid out, where the primary is not: the mode would write it at the primary's
    /// length. `None` with nothing driven.
    pub fn payload_index(&self) -> Option<usize> {
        let place = |which: &dyn Fn(&DrivenStrip) -> bool| self.driven.iter().position(which);
        let Some(primary) = self.primary_saved.as_deref() else {
            return place(&|_| true);
        };
        place(&|strip| strip.strip_id.as_deref() == Some(primary)).or_else(|| {
            place(&|strip| !self.primary_laid_out || strip.saved.is_none() || strip.laid_out())
        })
    }

    /// What the strip the mode is for has saved that no request carries.
    pub fn payload_hardware(&self) -> SavedHardware {
        self.payload_index()
            .and_then(|index| self.driven[index].saved.as_ref())
            .map(|setup| setup.hardware)
            .unwrap_or_default()
    }

    /// The setup of the strip that takes the mode while the saved primary is away, and of one that was
    /// named. `None` for the primary itself, whose setup every reader with no strip named already gets.
    pub fn stand_in(&self) -> Option<&SavedSetup> {
        let strip = &self.driven[self.payload_index()?];
        let setup = strip.saved.as_ref();
        setup.filter(|_| self.named || strip.strip_id != self.primary_saved)
    }

    /// Who is driven beside the payload strip. The payload keeps every rule it has today — its
    /// layout comes from the mode — and each other strip must be saved,
    /// laid out with more than one LED and the same kind of output as the payload's, checked in
    /// that order.
    pub fn fan_out(&self) -> FanOut {
        let Some(payload) = self.payload_index() else {
            return FanOut::default();
        };
        let payload_is_serial = matches!(self.driven[payload].output, UsbOutputPlan::Serial(_));
        let mut fan = FanOut {
            payload: Some(payload),
            ..FanOut::default()
        };
        for (index, strip) in self.driven.iter().enumerate() {
            if index == payload {
                continue;
            }
            let (Some(id), Some(setup)) = (&strip.strip_id, &strip.saved) else {
                fan.unsaved.push(index);
                continue;
            };
            let reason = if setup.layout.is_none() {
                Some(LeftOutReason::NoLayout)
            } else if setup.usable_layout().is_none() {
                Some(LeftOutReason::InvalidLayout)
            } else if matches!(strip.output, UsbOutputPlan::Serial(_)) != payload_is_serial {
                Some(LeftOutReason::OtherTransport)
            } else {
                None
            };
            match reason {
                Some(reason) => fan.left_out.push(LeftOutStrip {
                    strip_id: id.clone(),
                    reason,
                }),
                None => fan.others.push(index),
            }
        }
        fan
    }

    /// One line for the log: each driven output with its strip, then each strip left out and why.
    pub fn summary(&self) -> String {
        let driven: Vec<String> = self
            .driven
            .iter()
            .map(|strip| {
                let output = match &strip.output {
                    UsbOutputPlan::Serial(port) => format!("serial:{port}"),
                    UsbOutputPlan::Wled(config) => format!("wled:{}", config.ip),
                };
                format!(
                    "{output}->{}",
                    strip.strip_id.as_deref().unwrap_or("unsaved")
                )
            })
            .collect();
        let left_out: Vec<String> = self
            .left_out
            .iter()
            .map(|strip| format!("{}:{:?}", strip.strip_id, strip.reason))
            .collect();
        // What the fan-out would drive, logged ahead of it so a report shows the plan it will take.
        let fan = self.fan_out();
        let fan_left: Vec<String> = fan
            .left_out
            .iter()
            .map(|strip| format!("{}:{:?}", strip.strip_id, strip.reason))
            .collect();
        format!(
            "driven=[{}] left_out=[{}] fan_out=payload:{:?} others:{:?} unsaved:{:?} beside=[{}]",
            driven.join(", "),
            left_out.join(", "),
            fan.payload,
            fan.others,
            fan.unsaved,
            fan_left.join(", ")
        )
    }
}

/// The strips a mode apply plans with: the registry's connected outputs matched to the saved
/// strips. Refuses on a poisoned registry rather than plan from facts a panicking writer may have
/// left half-written.
pub(crate) fn strips_from(
    registry: &LocalOutputRegistry,
    saved: Option<&PersistedShellState>,
) -> Result<StripSet, String> {
    Ok(strips_among(registry.connected_outputs_checked()?, saved))
}

pub(super) fn strips_among(
    connected: Vec<UsbOutputPlan>,
    saved: Option<&PersistedShellState>,
) -> StripSet {
    let chosen = saved.is_none_or(PersistedShellState::strips_chosen);
    let strips = saved.map(PersistedShellState::strips_with_unknown_kinds);
    let strips: Vec<LedStrip> = strips
        .into_iter()
        .flatten()
        .map(|saved| LedStrip {
            // No strip of a later build is lit here, so the mode is for none of them.
            enabled: saved.strip.enabled && chosen && saved.unknown_kind.is_none(),
            ..saved.strip
        })
        .collect();
    resolve_strips(&strips, connected)
}

/// `strip_to_drive` as if these outputs, which would not start, were not connected.
pub(super) fn strip_to_drive_without<R: Runtime>(
    app: &AppHandle<R>,
    failed: &[UsbOutputPlan],
) -> Option<UsbOutputPlan> {
    let connected = app.state::<LocalOutputRegistry>().connected_outputs();
    if connected.is_empty() {
        return None;
    }
    let strips = strips_among(connected, shell_state::persisted(app).as_ref()).without(failed);
    strips.primary().cloned()
}

/// The output the "usb" channel would drive now: that of a strip that is connected and on. Every question
/// whether there is a strip to light asks this, and none the registry, which also holds a strip that is off.
pub(crate) fn strip_to_drive<R: Runtime>(app: &AppHandle<R>) -> Option<UsbOutputPlan> {
    strip_to_drive_without(app, &[])
}

fn wled_ip(sink: &Value) -> Option<Ipv4Addr> {
    sink.get("ip")?.as_str()?.parse().ok()
}

fn same_transport(transport: &StripTransport, output: &UsbOutputPlan) -> bool {
    match (transport, output) {
        (StripTransport::Serial { port_name }, UsbOutputPlan::Serial(port)) => port_name == port,
        // By address alone, as binding the same device again keeps its place (`wled_bound`),
        // whatever port or LED count the saved sink carries.
        (StripTransport::Wled { sink }, UsbOutputPlan::Wled(config)) => {
            wled_ip(sink) == Some(config.ip)
        }
        _ => false,
    }
}

/// `connected` in connect order (`LocalOutputRegistry::connected_outputs`), `saved` in the order
/// the file holds them. Every connected output is driven but that of a strip that is off; a saved strip
/// that matches none is left out. Whether a strip has a layout decides only `fan_out`.
pub(crate) fn resolve_strips(saved: &[LedStrip], connected: Vec<UsbOutputPlan>) -> StripSet {
    let mut matched: Vec<Option<&LedStrip>> = vec![None; connected.len()];
    let mut switched_off = vec![false; connected.len()];
    let mut left_out = Vec::new();
    for strip in saved {
        let at = strip.transport.as_ref().and_then(|transport| {
            connected
                .iter()
                .position(|output| same_transport(transport, output))
        });
        let reason = match at {
            None => LeftOutReason::NotConnected,
            Some(index) if !strip.enabled => {
                switched_off[index] = true;
                LeftOutReason::Disabled
            }
            Some(index) if matched[index].is_some() => LeftOutReason::DuplicateTransport,
            Some(index) => {
                matched[index] = Some(strip);
                continue;
            }
        };
        left_out.push(LeftOutStrip {
            strip_id: strip.id.clone(),
            reason,
        });
    }
    let driven = connected
        .into_iter()
        .zip(matched)
        .zip(switched_off)
        .filter(|((_, strip), off)| strip.is_some() || !off)
        .map(|((output, strip), _)| DrivenStrip {
            output,
            strip_id: strip.map(|strip| strip.id.clone()),
            saved: strip.map(SavedSetup::of),
        })
        .collect();
    // `primary_strip`'s rule, but no strip that is off: those are not driven.
    let primary = saved.iter().find(|strip| strip.enabled);
    StripSet {
        driven,
        left_out,
        primary_saved: primary.map(|strip| strip.id.clone()),
        primary_laid_out: primary
            .is_some_and(|strip| SavedSetup::of(strip).usable_layout().is_some()),
        named: false,
    }
}
