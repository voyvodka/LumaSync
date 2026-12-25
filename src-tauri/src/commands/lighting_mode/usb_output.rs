//! The "usb" channel: which sink carries the strip (serial or WLED), the
//! worker's handle on it, the Solid write, and the hold that keeps a Solid
//! colour lit.

use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use super::config::{LightingModeConfig, SolidColorPayload};
use super::strip_set::StripSpec;
use crate::commands::led_calibration::LedCalibrationConfig;
use crate::commands::led_output::correction::oklab::Oklab;
use crate::commands::led_output::{
    encode_packet_for_output, ColorCorrectionConfig, EncoderPlan, LedColorOrder, LedOutputBridge,
    LedOutputError, SerialSink, StripWire,
};
use crate::commands::led_sink::LedSink;
pub(super) use crate::commands::local_outputs::UsbOutputPlan;
use crate::commands::wled_sink::{CorrectedWledSink, WledSinkConfig};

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

/// One strip a run drives, as it was set up when the run started: what an Off paints black with,
/// what a release blanks before it lets the port go, and what a retune compares to decide whether
/// the run can stay. Not the colour correction: every strip shares the one, and it moves while they
/// run.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct ActiveStrip {
    pub(super) plan: UsbOutputPlan,
    pub(super) layout: Option<LedCalibrationConfig>,
    /// Every LED, so a black frame reaches the end of the strip.
    pub(super) led_count: usize,
    pub(super) wire: StripWire,
    pub(super) color_order: LedColorOrder,
}

impl ActiveStrip {
    /// The strip a mode is for, with what the mode leaves out defaulted.
    pub(super) fn of_mode(plan: UsbOutputPlan, mode: &LightingModeConfig) -> Self {
        Self {
            plan,
            layout: mode.led_calibration.clone(),
            led_count: mode_led_count(mode),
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

/// Must paint EVERY LED, not just LED #0 (historical bug: a 1-element slice left 58/59 LEDs dark).
/// Falls back to a 1-LED frame when no calibration is on record yet.
fn mode_led_count(mode: &LightingModeConfig) -> usize {
    mode.led_calibration
        .as_ref()
        .map(|cal| cal.total_leds as usize)
        .filter(|n| *n > 0)
        .unwrap_or(1)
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
    pub(super) led_count: usize,
    hold: Option<SolidHoldHandle>,
}

impl SolidUsbOutput {
    /// The running hold a retune must update, so the colour it resends is the new one.
    pub(super) fn with_hold(mut self, hold: Option<SolidHoldHandle>) -> Self {
        self.hold = hold;
        self
    }

    pub(super) fn for_mode(
        bridge: &LedOutputBridge,
        plan: UsbOutputPlan,
        mode: &LightingModeConfig,
    ) -> Self {
        Self::for_strip(bridge, &ActiveStrip::of_mode(plan, mode))
    }

    /// The output for a strip a run drove, from its own record rather than the mode's.
    pub(super) fn for_strip(bridge: &LedOutputBridge, strip: &ActiveStrip) -> Self {
        Self {
            bridge: bridge.clone(),
            plan: strip.plan.clone(),
            wire: strip.wire,
            color_order: strip.color_order,
            led_count: strip.led_count,
            hold: None,
        }
    }

    /// Every LED black, encoded the way this strip reads a frame. Black at full
    /// brightness rather than a zero brightness byte: a firmware may treat
    /// brightness 0 as "unchanged", never a black pixel as anything but off.
    pub(super) fn blank(&self) -> Result<(), String> {
        let black = SolidColorPayload {
            r: 0,
            g: 0,
            b: 0,
            brightness: 1.0,
            kelvin: None,
        };
        // Black stays black whatever the correction.
        self.send(&black, &ColorCorrectionConfig::default())
    }

    fn frame(&self, payload: &SolidColorPayload) -> Vec<[u8; 3]> {
        vec![[payload.r, payload.g, payload.b]; self.led_count]
    }

    /// The frame as a serial strip reads it.
    fn packet(&self, payload: &SolidColorPayload, correction: &ColorCorrectionConfig) -> Vec<u8> {
        encode_packet_for_output(
            self.wire.profile,
            self.wire.chip,
            payload.brightness,
            &self.frame(payload),
            &EncoderPlan::new(correction)
                .with_color_order(self.color_order)
                .with_white_tone(self.wire.white_tone),
        )
    }

    pub(super) fn send(
        &self,
        payload: &SolidColorPayload,
        correction: &ColorCorrectionConfig,
    ) -> Result<(), String> {
        // Published before this write: the hold sends under the same lock, so a
        // resend can never land after it carrying the old colour.
        if let Some(hold) = &self.hold {
            hold.publish(payload, correction);
        }
        // WLED has no on-wire brightness field, so `CorrectedWledSink`
        // scales it into the RGB values host-side; the serial path
        // keeps encoding brightness into the packet header as before.
        match &self.plan {
            UsbOutputPlan::Serial(port_name) => {
                self.bridge.set_speed(port_name, self.wire.baud);
                let packet = self.packet(payload, correction);
                // A cached session can be dead after an unplug and replug: its write fails and the
                // sender drops it, so one more try opens the port afresh. Once, and only for this
                // one-shot write — retrying the worker's per-frame sends would turn an unplug
                // into a loop of DTR resets.
                match self.bridge.send_packet_to_port_and_wait(port_name, &packet) {
                    Err(error) if is_dead_session(&error) => {
                        log::warn!(
                            "[solid] write on {port_name} failed ({}); reopening once",
                            error.as_reason()
                        );
                        self.bridge.send_packet_to_port_and_wait(port_name, &packet)
                    }
                    other => other,
                }
                .map_err(|error| error.as_reason())
            }
            UsbOutputPlan::Wled(cfg) => {
                let mut sink = CorrectedWledSink::new(cfg.build(), correction.clone());
                sink.set_brightness(payload.brightness);
                let result = sink
                    .start()
                    .and_then(|_| sink.send_frame(&self.frame(payload)));
                let _ = sink.stop();
                result
            }
        }
    }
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

/// Keeps a Solid colour lit by resending it before the strip gives up on it.
/// Dropping it stops and joins the thread, so no resend lands
/// after what the next mode writes — Off's black frame above all, which a late
/// resend would light again (an off WLED device still shows realtime frames).
pub(crate) struct SolidHold {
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

    pub(super) fn start_at(
        output: &SolidUsbOutput,
        corrections: ColorCorrectionConfig,
        payload: &SolidColorPayload,
        interval: Duration,
    ) -> Result<Self, String> {
        match &output.plan {
            UsbOutputPlan::Wled(cfg) => {
                Self::start_every(cfg, corrections, output.led_count, payload, interval)
            }
            UsbOutputPlan::Serial(port_name) => {
                let (output, port_name) = (output.clone(), port_name.clone());
                let mut opened_at = None;
                Self::repeating(corrections, payload, interval, move |held| {
                    let packet = output.packet(&held.payload, &held.correction);
                    match output.bridge.repeat_packet(&port_name, &packet) {
                        // An unplugged port is refused by the sender.
                        Err(error)
                            if is_dead_session(&error)
                                && may_open_again(opened_at, Instant::now()) =>
                        {
                            opened_at = Some(Instant::now());
                            log::warn!(
                                "[solid-hold] write on {port_name} failed ({}); reopening once",
                                error.as_reason()
                            );
                            let sent = output.bridge.send_packet_to_port(&port_name, &packet);
                            sent.map(|()| true).map_err(|error| error.as_reason())
                        }
                        other => other.map_err(|error| error.as_reason()),
                    }
                })
            }
        }
    }

    pub(super) fn start_every(
        cfg: &WledSinkConfig,
        corrections: ColorCorrectionConfig,
        led_count: usize,
        payload: &SolidColorPayload,
        interval: Duration,
    ) -> Result<Self, String> {
        let mut sink = CorrectedWledSink::new(cfg.build(), corrections.clone());
        sink.start()?;
        let mut frame = vec![[0u8; 3]; led_count];
        let mut corrected = corrections.clone();
        Self::repeating(corrections, payload, interval, move |held| {
            let colour = &held.payload;
            frame.fill([colour.r, colour.g, colour.b]);
            sink.set_brightness(colour.brightness);
            if held.correction != corrected {
                corrected.clone_from(&held.correction);
                sink.follow(&EncoderPlan::new(&corrected));
            }
            sink.send_frame(&frame).map(|()| true)
        })
    }

    /// `resend` says whether anything was sent. It runs under the lock a retune publishes under, so it
    /// must not wait for the strip; only an open after a failure does, which the retune would wait for too.
    fn repeating(
        correction: ColorCorrectionConfig,
        payload: &SolidColorPayload,
        interval: Duration,
        mut resend: impl FnMut(&HoldState) -> Result<bool, String> + Send + 'static,
    ) -> Result<Self, String> {
        let cell: HoldCell = Arc::new((
            Mutex::new(HoldState {
                payload: payload.clone(),
                correction,
                stopped: false,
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
                    let (guard, _) = wake
                        .wait_timeout_while(guard, interval, |state| !state.stopped)
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    if guard.stopped {
                        break;
                    }
                    #[cfg(test)]
                    guard.repeats.set(guard.repeats.get() + 1);
                    match resend(&guard) {
                        Ok(true) if failing => {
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
        lock.lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .stopped = true;
        wake.notify_all();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
