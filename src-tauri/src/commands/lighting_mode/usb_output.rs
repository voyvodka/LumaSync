//! The "usb" channel: which sink carries the strip (serial or WLED), the
//! worker's handle on it, the Solid write, and the hold that keeps a Solid
//! colour lit.

use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use super::config::{LightingModeConfig, SolidColorPayload};
use super::painting::{lights_of, PartColour};
use super::strip_set::StripSpec;
use crate::commands::led_calibration::{LedCalibrationConfig, MAX_TOTAL_LEDS};
use crate::commands::led_output::correction::oklab::Oklab;
use crate::commands::led_output::{
    encode_lights, encode_packet_for_output, encode_uncounted, ColorCorrectionConfig, EncoderPlan,
    Late, LedColorOrder, LedOutputBridge, LedOutputError, NotSent, PacketLeds, PortPacket,
    PortReach, SerialSink, StripWire,
};
use crate::commands::led_sink::LedSink;
pub(super) use crate::commands::local_outputs::UsbOutputPlan;
use crate::commands::wled_sink::{CorrectedWledSink, WledSinkConfig};
#[cfg(test)]
use crate::models::strip_tape::StripTape;

/// Worker-side handle for the resolved `UsbOutputPlan` — dispatches to
/// whichever concrete sink is active. `SerialSink` keeps applying colour
/// correction + brightness inside its own `send_frame` (wire header owns
/// brightness); `CorrectedWledSink` does the equivalent host-side since
/// DDP/WARLS have no brightness field.
pub(super) enum ActiveUsbSink {
    Serial(SerialSink),
    Wled(CorrectedWledSink),
}

impl ActiveUsbSink {
    pub(super) fn start(&mut self) -> Result<(), String> {
        match self {
            Self::Serial(s) => s.start(),
            Self::Wled(s) => s.start(),
        }
    }

    pub(super) fn set_brightness(&mut self, brightness: f32) {
        match self {
            Self::Serial(s) => s.set_brightness(brightness),
            Self::Wled(s) => s.set_brightness(brightness),
        }
    }

    pub(super) fn follow_correction(&mut self, corrected: &EncoderPlan) {
        match self {
            Self::Serial(s) => s.follow(corrected),
            Self::Wled(s) => s.follow(corrected),
        }
    }

    /// WLED owns its colour order on the device, so only serial reorders.
    pub(super) fn set_color_order(&mut self, order: LedColorOrder) {
        match self {
            Self::Serial(s) => s.set_color_order(order),
            Self::Wled(_) => {}
        }
    }

    pub(super) fn send_light(&mut self, colours: &[Oklab], saturation: f32) -> Result<(), String> {
        match self {
            Self::Serial(s) => s.send_light(colours, saturation),
            Self::Wled(s) => s.send_light(colours, saturation),
        }
    }

    /// A picture as drawn, for tests that read exact bytes.
    #[cfg(test)]
    pub(super) fn send_frame(&mut self, colors: &[[u8; 3]]) -> Result<(), String> {
        match self {
            Self::Serial(s) => s.send_frame(colors),
            Self::Wled(s) => s.send_frame(colors),
        }
    }

    /// `StripOutput::last_byte_at`.
    pub(super) fn last_byte_at(&self) -> Option<Instant> {
        match self {
            Self::Serial(s) => s.last_byte_at(),
            Self::Wled(_) => None,
        }
    }

    pub(super) fn stop(&mut self) -> Result<(), String> {
        match self {
            Self::Serial(s) => s.stop(),
            Self::Wled(s) => s.stop(),
        }
    }
}

/// How many LEDs a serial strip without a layout is sent. Its board says no count, and one with fewer lets
/// the rest of the frame go by.
const UNCOUNTED_LEDS: u16 = 300;

/// How many LEDs a strip without a layout is sent its one colour for.
pub(super) fn uncounted_leds(plan: &UsbOutputPlan) -> u16 {
    match plan {
        UsbOutputPlan::Serial(_) => UNCOUNTED_LEDS,
        UsbOutputPlan::Wled(config) => config.led_count.clamp(1, MAX_TOTAL_LEDS as u16),
    }
}

/// One strip a run drives, as it was set up when the run started: what an Off paints black with,
/// what a release blanks before it lets the port go, and what a retune compares to decide whether
/// the run can stay. Not the colour correction: every strip shares the one, and it moves while they
/// run.
#[derive(Clone, Debug)]
pub(super) struct ActiveStrip {
    /// Its row's, which it is painted under; `None` for a port no strip is saved for. No part of what a run is
    /// kept or restarted by: a painting is no other strip.
    pub(super) id: Option<String>,
    pub(super) plan: UsbOutputPlan,
    /// `None`: it takes one colour.
    pub(super) layout: Option<LedCalibrationConfig>,
    /// Every LED of its layout. Its frames go on in black to the end of the strip (`StripWire::tape`).
    pub(super) led_count: usize,
    pub(super) wire: StripWire,
    pub(super) color_order: LedColorOrder,
}

impl PartialEq for ActiveStrip {
    fn eq(&self, other: &Self) -> bool {
        let Self {
            id: _,
            plan,
            layout,
            led_count,
            wire,
            color_order,
        } = self;
        *plan == other.plan
            && *layout == other.layout
            && *led_count == other.led_count
            && *wire == other.wire
            && *color_order == other.color_order
    }
}

impl ActiveStrip {
    /// The strip a mode is for, with what the mode leaves out defaulted.
    pub(super) fn of_mode(plan: UsbOutputPlan, mode: &LightingModeConfig) -> Self {
        Self {
            id: mode.strip_id.clone(),
            layout: mode.led_calibration.clone(),
            led_count: usize::from(mode_led_count(mode, &plan)),
            plan,
            wire: mode.wire(),
            color_order: mode.color_order.unwrap_or_default(),
        }
    }

    /// The strip as the worker drives it beside the mode's: its own colour order, fixed for the run.
    pub(super) fn spec(&self, correction: ColorCorrectionConfig) -> StripSpec {
        StripSpec {
            plan: Some(self.plan.clone()),
            layout: self.layout.clone(),
            wire: self.wire,
            correction,
            color_order: Some(self.color_order),
        }
    }
}

/// How many LEDs a frame of `mode` has on `plan`: every one, not just LED #0 (historical bug: a 1-element
/// slice left 58/59 LEDs dark).
pub(super) fn mode_led_count(mode: &LightingModeConfig, plan: &UsbOutputPlan) -> u16 {
    match &mode.led_calibration {
        Some(layout) => layout.total_leds.max(1),
        None => uncounted_leds(plan),
    }
}

/// What a Solid colour is laid out over: a strip, under the id it is painted by.
#[derive(Clone, Debug)]
struct Laid {
    id: Option<String>,
    leds: usize,
    /// It has no layout.
    uncounted: bool,
}

/// What a strip has of a Solid colour.
enum Shown {
    /// One colour, as every strip nobody painted. With what it is to have of the brightness.
    One([u8; 3], f32),
    /// Each LED its own.
    Each(Vec<PartColour>),
}

impl Laid {
    fn shown(&self, payload: &SolidColorPayload) -> Shown {
        let of_all = Shown::One([payload.r, payload.g, payload.b], payload.brightness);
        let Some(id) = self.id.as_deref() else {
            return of_all;
        };
        if self.uncounted {
            return payload
                .whole(id)
                .map_or(of_all, |PartColour { rgb, share }| {
                    Shown::One(rgb, payload.brightness * f32::from(share) / 100.0)
                });
        }
        payload.colours(id, self.leds).map_or(of_all, Shown::Each)
    }

    fn send_to(
        &self,
        sink: &mut CorrectedWledSink,
        payload: &SolidColorPayload,
    ) -> Result<(), String> {
        match self.shown(payload) {
            Shown::One(colour, brightness) => {
                sink.set_brightness(brightness);
                sink.send_frame(&vec![colour; self.leds])
            }
            Shown::Each(parts) => {
                sink.set_brightness(payload.brightness);
                sink.send_lights(|plan| lights_with(plan, &parts))
            }
        }
    }
}

fn lights_with(plan: &EncoderPlan, parts: &[PartColour]) -> Vec<[f32; 3]> {
    lights_of(parts, |rgb| plan.correct_precise(rgb.map(f32::from)))
}

/// A solid frame's destination on the "usb" channel and how that strip wants
/// it encoded — taken from the mode when it starts, so a colour retune can
/// repaint the strip without the runtime lock. The correction is the sender's to
/// give, since a retune moves it.
#[derive(Clone)]
pub(crate) struct SolidUsbOutput {
    bridge: LedOutputBridge,
    plan: UsbOutputPlan,
    wire: StripWire,
    color_order: LedColorOrder,
    laid: Laid,
    reach: PortReach,
    hold: Option<SolidHoldHandle>,
}

impl SolidUsbOutput {
    /// The running hold a retune must update, so the colour it resends is the new one.
    pub(super) fn with_hold(mut self, hold: Option<SolidHoldHandle>) -> Self {
        self.hold = hold;
        self
    }

    /// The output for a strip a run drove, from its own record rather than the mode's.
    pub(super) fn for_strip(bridge: &LedOutputBridge, strip: &ActiveStrip) -> Self {
        let reach = match &strip.plan {
            UsbOutputPlan::Serial(port) => bridge.reach(port),
            UsbOutputPlan::Wled(_) => PortReach::default(),
        };
        Self {
            bridge: bridge.clone(),
            plan: strip.plan.clone(),
            wire: strip.wire,
            color_order: strip.color_order,
            laid: Laid {
                id: strip.id.clone(),
                leds: strip.led_count,
                uncounted: strip.layout.is_none(),
            },
            reach,
            hold: None,
        }
    }

    /// `send_all` of black on this strip alone.
    #[cfg(test)]
    pub(super) fn blank(&self) -> Result<(), String> {
        let sent = blank_all(std::slice::from_ref(self)).pop();
        sent.unwrap_or(Ok(())).map_err(|failure| failure.reason)
    }

    /// The frame as a serial strip reads it, and how many LEDs it is for.
    fn packet(
        &self,
        payload: &SolidColorPayload,
        correction: &ColorCorrectionConfig,
    ) -> (Vec<u8>, PacketLeds) {
        let run = self.plan.run_of(self.laid.leds, self.wire.tape);
        let leds = self.reach.packet_for(run.length);
        let StripWire { profile, chip, .. } = self.wire;
        let plan = EncoderPlan::new(correction)
            .with_color_order(self.color_order)
            .with_white_tone(self.wire.white_tone);
        let (count, length) = (self.laid.leds, leds.sent);
        let packet = match self.laid.shown(payload) {
            Shown::One(colour, level) if self.laid.uncounted => {
                encode_uncounted(profile, chip, level, colour, count, &plan, length)
            }
            Shown::One(colour, level) => {
                encode_packet_for_output(profile, chip, level, &vec![colour; count], &plan, length)
            }
            Shown::Each(parts) => {
                let uneven = parts.iter().any(|part| part.share < 100);
                let lights = lights_with(&plan, &parts);
                let level = payload.brightness;
                encode_lights(profile, chip, level, (&lights, uneven), &plan, length)
            }
        };
        (packet, leds)
    }

    /// The sink of a WLED device, told whether it is one colour for all.
    fn wled_sink(
        &self,
        config: &WledSinkConfig,
        correction: &ColorCorrectionConfig,
    ) -> CorrectedWledSink {
        CorrectedWledSink::new(config.build(), correction.clone())
            .on_tape(self.wire.tape)
            .uncounted(self.laid.uncounted.then_some(self.laid.leds))
    }

    #[cfg(test)]
    pub(super) fn send(
        &self,
        payload: &SolidColorPayload,
        correction: &ColorCorrectionConfig,
    ) -> Result<(), String> {
        let sent = send_all(std::slice::from_ref(self), payload, correction).pop();
        sent.unwrap_or(Ok(())).map_err(|failure| failure.reason)
    }

    /// One datagram, which waits for nobody. WLED has no on-wire brightness field, so `CorrectedWledSink`
    /// scales it into the RGB values host-side.
    fn send_to_wled(
        &self,
        config: &WledSinkConfig,
        payload: &SolidColorPayload,
        correction: &ColorCorrectionConfig,
    ) -> Result<(), StripNotSent> {
        let mut sink = self.wled_sink(config, correction);
        let result = sink.start().and_then(|_| {
            // The hold's own frames go to the device's end, and a drag sends one for every step.
            if self.hold.is_some() {
                sink.goes_on(self.laid.leds);
            }
            self.laid.send_to(&mut sink, payload)
        });
        let _ = sink.stop();
        result.map_err(|reason| StripNotSent {
            reason,
            late: Late::No,
        })
    }
}

/// Why a strip did not take a picture.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct StripNotSent {
    pub(super) reason: String,
    pub(super) late: Late,
}

impl From<NotSent> for StripNotSent {
    fn from(failure: NotSent) -> Self {
        Self {
            reason: failure.error.as_reason(),
            late: failure.late,
        }
    }
}

/// One colour on every strip at once, for a start, a retune and an Off alike: a strip that is slow or hangs
/// holds back no other. Waits until each has it, and answers for each in the order given.
/// docs/architecture/device-output.md, "One send to several strips".
pub(super) fn send_all(
    outputs: &[SolidUsbOutput],
    payload: &SolidColorPayload,
    correction: &ColorCorrectionConfig,
) -> Vec<Result<(), StripNotSent>> {
    let packet_for = |at: usize, port: &str| {
        let (packet, leds) = outputs[at].packet(payload, correction);
        let port = port.to_string();
        (at, PortPacket { port, packet, leds })
    };
    let mut sent: Vec<Result<(), StripNotSent>> = Vec::with_capacity(outputs.len());
    let mut cables = Vec::new();
    for (at, output) in outputs.iter().enumerate() {
        // Published before the write: the hold sends under the same lock, so a resend can never land after
        // it carrying the old colour.
        if let Some(hold) = &output.hold {
            hold.publish(payload, correction);
        }
        sent.push(match &output.plan {
            UsbOutputPlan::Wled(config) => output.send_to_wled(config, payload, correction),
            UsbOutputPlan::Serial(port) => {
                output.bridge.set_speed(port, output.wire.baud);
                cables.push(packet_for(at, port));
                Ok(())
            }
        });
    }
    let Some(bridge) = cables.first().map(|(at, _)| &outputs[*at].bridge) else {
        return sent;
    };
    let answers = |cables: &[(usize, PortPacket)]| {
        let packets: Vec<PortPacket> = cables.iter().map(|(_, packet)| packet.clone()).collect();
        bridge.send_all_and_wait(&packets)
    };
    let mut again = Vec::new();
    for (cable, answer) in cables.iter().zip(answers(&cables)) {
        // A cached session can be dead after an unplug and replug: its write fails and the sender drops it,
        // so one more try opens the port afresh. Once, and only for this one-shot write: retrying the
        // worker's per-frame sends would turn an unplug into a loop of DTR resets. One that is only late
        // may still go out, and is not sent twice.
        if let Err(failure) = &answer {
            if !failure.is_late() && is_dead_session(&failure.error) {
                log::warn!(
                    "[solid] write on {} failed ({}); reopening once",
                    cable.1.port,
                    failure.error.as_reason()
                );
                // Encoded anew: one that went on past the strip can have failed for that alone.
                again.push(packet_for(cable.0, &cable.1.port));
            }
        }
        sent[cable.0] = answer.map_err(StripNotSent::from);
    }
    if !again.is_empty() {
        for (cable, answer) in again.iter().zip(answers(&again)) {
            sent[cable.0] = answer.map_err(StripNotSent::from);
        }
    }
    sent
}

/// Opens the ports of a run that are not open, beside each other and with one wait for all. For a worker,
/// whose first frame is written under the runtime lock: a driver that hangs there would keep every other
/// mode, and an Off, out. An answer for each strip, in the order given.
pub(super) fn open_all(
    bridge: &LedOutputBridge,
    strips: &[ActiveStrip],
) -> Vec<Result<(), StripNotSent>> {
    let (mut places, mut ports) = (Vec::new(), Vec::new());
    for (at, strip) in strips.iter().enumerate() {
        if let UsbOutputPlan::Serial(port) = &strip.plan {
            bridge.set_speed(port, strip.wire.baud);
            places.push(at);
            ports.push(port.as_str());
        }
    }
    let mut opened = vec![Ok(()); strips.len()];
    for (at, answer) in places.into_iter().zip(bridge.open_all(&ports)) {
        opened[at] = answer.map_err(StripNotSent::from);
    }
    opened
}

/// At full brightness rather than with a zero brightness byte: a firmware may treat brightness 0 as
/// "unchanged", never a black pixel as anything but off.
const BLACK: SolidColorPayload = SolidColorPayload {
    r: 0,
    g: 0,
    b: 0,
    brightness: 1.0,
    kelvin: None,
    painted: None,
};

/// Every LED of every strip black, encoded the way each reads a frame.
pub(super) fn blank_all(outputs: &[SolidUsbOutput]) -> Vec<Result<(), StripNotSent>> {
    // Black stays black whatever the correction.
    send_all(outputs, &BLACK, &ColorCorrectionConfig::default())
}

/// The port was open and what was written to it failed.
fn is_dead_session(error: &LedOutputError) -> bool {
    matches!(
        error.code,
        "LED_OUTPUT_WRITE_FAILED" | "LED_OUTPUT_FLUSH_FAILED"
    )
}

/// How often a held Solid frame goes out again. WLED leaves
/// realtime mode once no frame has arrived within its timeout — 2 s on DRGB
/// (`REALTIME_TIMEOUT_SEC`), the device's own setting on DDP — and returns to
/// its own effect, so a single frame kept a Solid colour for about 2 s.
/// 500 ms leaves room for lost datagrams on Wi-Fi. The original Adalight sketch
/// turns its strip off after 15 seconds, and a board that missed the last frame
/// of a drag shows it with the next.
pub(super) const SOLID_HOLD_INTERVAL: Duration = Duration::from_millis(500);

/// How long a hold leaves a port alone that it had to open. Every open resets the board, and one that hangs
/// takes frames for some seconds, into the buffer of its driver, before a write fails again.
const REOPEN_AGAIN: Duration = Duration::from_secs(60);

pub(super) fn may_open_again(opened_at: Option<Instant>, now: Instant) -> bool {
    opened_at.is_none_or(|at| now.saturating_duration_since(at) >= REOPEN_AGAIN)
}

struct HoldState {
    payload: SolidColorPayload,
    correction: ColorCorrectionConfig,
    stopped: bool,
    /// The thread is in an open, which can take as long as the driver likes. It sends nothing before it
    /// has looked at `stopped` again.
    opening: bool,
    #[cfg(test)]
    repeats: std::cell::Cell<usize>,
}

type HoldCell = Arc<(Mutex<HoldState>, Condvar)>;

/// The colour a running hold resends; a retune publishes to it.
#[derive(Clone)]
pub(crate) struct SolidHoldHandle(HoldCell);

impl SolidHoldHandle {
    pub(super) fn publish(&self, payload: &SolidColorPayload, correction: &ColorCorrectionConfig) {
        let (lock, _) = &*self.0;
        let mut held = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        held.payload = payload.clone();
        held.correction = correction.clone();
    }
}

/// What came of a turn to send again.
enum Resent {
    Sent,
    /// No port is open for it, and none is opened.
    NotOpen,
    /// The port is to be opened, and it is sent then.
    AfterOpening,
}

/// Keeps a Solid colour lit by resending it before the strip gives up on it.
/// Dropping it stops and joins the thread, so no resend lands
/// after what the next mode writes — Off's black frame above all, which a late
/// resend would light again (an off WLED device still shows realtime frames).
pub(crate) struct SolidHold {
    plan: UsbOutputPlan,
    cell: HoldCell,
    thread: Option<JoinHandle<()>>,
}

impl SolidHold {
    /// Holds what `output` just sent.
    pub(super) fn start(
        output: &SolidUsbOutput,
        corrections: ColorCorrectionConfig,
        payload: &SolidColorPayload,
    ) -> Result<Self, String> {
        Self::start_at(output, corrections, payload, SOLID_HOLD_INTERVAL)
    }

    /// Keeps black what `output` was just painted.
    pub(super) fn dark(output: &SolidUsbOutput) -> Result<Self, String> {
        Self::start(output, ColorCorrectionConfig::default(), &BLACK)
    }

    pub(super) fn start_at(
        output: &SolidUsbOutput,
        corrections: ColorCorrectionConfig,
        payload: &SolidColorPayload,
        interval: Duration,
    ) -> Result<Self, String> {
        let output_plan = &output.plan;
        match output_plan {
            UsbOutputPlan::Wled(cfg) => {
                let sink = output.wled_sink(cfg, &corrections);
                let laid = output.laid.clone();
                Self::start_on(cfg, sink, corrections, laid, payload, interval)
            }
            UsbOutputPlan::Serial(port_name) => {
                let (output, port_name) = (output.clone(), port_name.clone());
                let (bridge, port) = (output.bridge.clone(), port_name.clone());
                let mut opened_at = None;
                let mut opened = false;
                let resend = move |held: &HoldState| {
                    let (packet, leds) = output.packet(&held.payload, &held.correction);
                    if std::mem::take(&mut opened) {
                        let sent = output.bridge.send_packet_to_port(&port_name, &packet, leds);
                        return sent
                            .map(|()| Resent::Sent)
                            .map_err(|error| error.as_reason());
                    }
                    match output.bridge.repeat_packet(&port_name, &packet, leds) {
                        Ok(true) => Ok(Resent::Sent),
                        Ok(false) => Ok(Resent::NotOpen),
                        // An unplugged port is refused by the sender.
                        Err(error)
                            if is_dead_session(&error)
                                && may_open_again(opened_at, Instant::now()) =>
                        {
                            opened_at = Some(Instant::now());
                            opened = true;
                            log::warn!(
                                "[solid-hold] write on {port_name} failed ({}); reopening once",
                                error.as_reason()
                            );
                            Ok(Resent::AfterOpening)
                        }
                        Err(error) => Err(error.as_reason()),
                    }
                };
                let open = move || {
                    // The send after it says why it is not open.
                    let _ = bridge.open(&port);
                };
                Self::repeating(
                    output_plan.clone(),
                    corrections,
                    payload,
                    interval,
                    resend,
                    open,
                )
            }
        }
    }

    #[cfg(test)]
    pub(super) fn start_every(
        cfg: &WledSinkConfig,
        corrections: ColorCorrectionConfig,
        (leds, tape): (usize, StripTape),
        payload: &SolidColorPayload,
        interval: Duration,
    ) -> Result<Self, String> {
        let sink = CorrectedWledSink::new(cfg.build(), corrections.clone()).on_tape(tape);
        let laid = Laid {
            id: None,
            leds,
            uncounted: false,
        };
        Self::start_on(cfg, sink, corrections, laid, payload, interval)
    }

    fn start_on(
        cfg: &WledSinkConfig,
        mut sink: CorrectedWledSink,
        corrections: ColorCorrectionConfig,
        laid: Laid,
        payload: &SolidColorPayload,
        interval: Duration,
    ) -> Result<Self, String> {
        sink.start()?;
        let mut corrected = corrections.clone();
        let resend = move |held: &HoldState| {
            if held.correction != corrected {
                corrected.clone_from(&held.correction);
                sink.follow(&EncoderPlan::new(&corrected));
            }
            laid.send_to(&mut sink, &held.payload)
                .map(|()| Resent::Sent)
        };
        let plan = UsbOutputPlan::Wled(*cfg);
        Self::repeating(plan, corrections, payload, interval, resend, || {})
    }

    pub(super) fn is_on(&self, plan: &UsbOutputPlan) -> bool {
        self.plan.is_same_output(plan)
    }

    /// `resend` runs under the lock a retune publishes under, so it must not wait for the strip. `open` may,
    /// and runs without it.
    fn repeating(
        plan: UsbOutputPlan,
        correction: ColorCorrectionConfig,
        payload: &SolidColorPayload,
        interval: Duration,
        mut resend: impl FnMut(&HoldState) -> Result<Resent, String> + Send + 'static,
        open: impl Fn() + Send + 'static,
    ) -> Result<Self, String> {
        let cell: HoldCell = Arc::new((
            Mutex::new(HoldState {
                payload: payload.clone(),
                correction,
                stopped: false,
                opening: false,
                #[cfg(test)]
                repeats: Default::default(),
            }),
            Condvar::new(),
        ));
        let thread_cell = Arc::clone(&cell);
        let thread = std::thread::Builder::new()
            .name("solid-hold".into())
            .spawn(move || {
                let (lock, wake) = &*thread_cell;
                let mut failing = false;
                loop {
                    let guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                    let (mut guard, _) = wake
                        .wait_timeout_while(guard, interval, |state| !state.stopped)
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    if guard.stopped {
                        break;
                    }
                    #[cfg(test)]
                    guard.repeats.set(guard.repeats.get() + 1);
                    let mut resent = resend(&guard);
                    if matches!(resent, Ok(Resent::AfterOpening)) {
                        guard.opening = true;
                        drop(guard);
                        open();
                        guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                        guard.opening = false;
                        if guard.stopped {
                            break;
                        }
                        resent = resend(&guard);
                    }
                    match resent {
                        Ok(Resent::Sent) if failing => {
                            failing = false;
                            log::info!("[solid-hold] resending again");
                        }
                        Err(reason) if !failing => {
                            failing = true;
                            log::warn!("[solid-hold] resend failed — {reason}");
                        }
                        _ => {}
                    }
                }
            })
            .map_err(|error| format!("solid hold thread did not start: {error}"))?;
        Ok(Self {
            plan,
            cell,
            thread: Some(thread),
        })
    }

    /// How many times it was time to send again.
    #[cfg(test)]
    pub(super) fn repeats(&self) -> usize {
        self.cell.0.lock().unwrap().repeats.get()
    }

    pub(super) fn handle(&self) -> SolidHoldHandle {
        SolidHoldHandle(Arc::clone(&self.cell))
    }
}

impl Drop for SolidHold {
    fn drop(&mut self) {
        let (lock, wake) = &*self.cell;
        let opening = {
            let mut held = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            held.stopped = true;
            held.opening
        };
        wake.notify_all();
        // An open that hangs would hold the next mode, and nothing is sent after it.
        if let Some(thread) = self.thread.take().filter(|_| !opening) {
            let _ = thread.join();
        }
    }
}
