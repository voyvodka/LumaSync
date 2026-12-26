//! Lights that are switched on and off: what a choice of lights writes, the strips it has connected, and
//! the ones it lets go of. A light that is off is written by nothing and holds no port.
//! docs/architecture/lighting-transaction.md, "A light is switched by its id".

use tokio::sync::oneshot;

use super::super::runtime::later;
use super::*;
use crate::commands::device_connection::{connect_port, SerialPortAccess};
use crate::commands::local_outputs;
use crate::commands::local_reconnect::{retry_wled, wled_asker};
use crate::commands::shell_state::ShellStateStore;
use crate::lights::switch::{choose_outputs, is_on, switch_lights, LightChoice, Switched};
use crate::lights::{address, offers, Device};

/// How long a mode with nothing else to run on waits for the strips it was given: the two seconds a board
/// settles for, the question for its firmware, and some. A driver that hangs in the open holds it no longer.
const SWITCH_ON_WAIT: Duration = Duration::from_secs(5);

/// What a choice says about the lights it names. Whether they are on is read back from what is saved, so
/// of two choices at once both get their way, whichever is recorded last.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct NamedLights {
    pub(super) strips: bool,
    pub(super) a_strip_on: bool,
    pub(super) hue: Option<bool>,
}

impl NamedLights {
    /// `saved` are the strips there are. A light of a brand is none of them, and moves no output.
    pub(super) fn of(choice: &LightChoice, saved: &[LedStrip]) -> Self {
        let is_a_strip = |id: &str| saved.iter().any(|strip| strip.id == id);
        let strips = || choice.iter().filter(|(id, _)| is_a_strip(id));
        Self {
            strips: strips().next().is_some(),
            a_strip_on: strips().any(|(_, on)| *on),
            hue: choice.get(HUE_LIGHT_ID).copied(),
        }
    }
}

pub(super) enum NotSwitched {
    /// No light has this id.
    Unknown(String),
    NotSaved(String),
}

/// Writes `choice`, all of it or nothing.
pub(super) async fn switch_saved<R: Runtime>(
    app: &AppHandle<R>,
    choice: LightChoice,
) -> Result<Switched, NotSwitched> {
    let written = blocking(app, move |app| {
        let offered = offers(app);
        let mut switched = Ok(Switched::default());
        let saved = shell_state::update_from_rust(app, |state| {
            switched = switch_lights(state, &choice, &offered);
            switched.is_ok()
        });
        Ok(match (switched, saved) {
            (Err(id), _) => Err(NotSwitched::Unknown(id)),
            (_, Err(error)) => Err(NotSwitched::NotSaved(error)),
            (Ok(switched), Ok(_)) => Ok(switched),
        })
    });
    written
        .await
        .unwrap_or_else(|error| Err(NotSwitched::NotSaved(error)))
}

/// Writes the outputs a window chose, and says which strips came on or went off with them.
pub(super) async fn save_outputs<R: Runtime>(
    app: &AppHandle<R>,
    targets: &OutputTargets,
) -> Switched {
    let targets = target_strings(targets);
    let written = blocking(app, move |app| {
        let mut switched = Switched::default();
        shell_state::update_from_rust(app, |state| {
            switched = choose_outputs(state, &targets);
            true
        })?;
        Ok(switched)
    });
    written.await.unwrap_or_else(|error| {
        warn!("[outputs] could not save lastOutputTargets: {error}");
        Switched::default()
    })
}

/// What is saved now has `device` on.
fn is_on_now<R: Runtime>(app: &AppHandle<R>, device: &Device) -> bool {
    app.state::<ShellStateStore>()
        .with_state(|state| state.is_some_and(|state| is_on(state, device)))
}

fn is_there<R: Runtime>(app: &AppHandle<R>, device: &Device) -> bool {
    let registry = app.state::<LocalOutputRegistry>();
    match device {
        Device::Serial(port) => registry.connected_serial_ports().contains(port),
        Device::Wled { ip, .. } => registry
            .wled_config()
            .is_some_and(|bound| Some(bound.ip) == address(ip)),
        Device::None | Device::Unknown(_) => true,
    }
}

/// `port` was opened, and may be written from here on: the turn that lights it comes before the connect is
/// told of (`output_connected`).
pub(crate) fn port_is_back<R: Runtime>(app: &AppHandle<R>, port: &str) {
    if let Some(state) = app.try_state::<LightingRuntimeState>() {
        state.serial_port_back(port);
    }
}

/// One try. Whoever is there by the end is told to the lights by its own connect (`output_connected`).
async fn connect<R: Runtime>(app: AppHandle<R>, device: Device) {
    if is_there(&app, &device) {
        return;
    }
    match &device {
        // A test app without ports to open has none to manage.
        Device::Serial(port) if app.try_state::<SerialPortAccess>().is_some() => {
            connect_port(&app, port, ConnectedBy::Retry).await;
        }
        // The first that is on, which the choice made this one.
        Device::Wled { .. } => retry_wled(&app, wled_asker(&app)).await,
        _ => {}
    }
}

/// Connects the strips that came on and are not there. Resolves once each has answered; `None` where all
/// of them are there.
pub(super) fn connect_missing<R: Runtime>(
    app: &AppHandle<R>,
    on: Vec<Device>,
) -> Option<oneshot::Receiver<()>> {
    let missing: Vec<Device> = on.into_iter().filter(|one| !is_there(app, one)).collect();
    if missing.is_empty() {
        return None;
    }
    info!("[outputs] switched on, and to be connected: {missing:?}");
    let (answered, answer) = oneshot::channel();
    let of = app.clone();
    later(app, async move {
        let mut tries = tokio::task::JoinSet::new();
        for device in missing {
            tries.spawn(connect(of.clone(), device));
        }
        while tries.join_next().await.is_some() {}
        // Nobody may be waiting any more.
        let _ = answered.send(());
    });
    Some(answer)
}

/// A light that is on is there now, for a mode to run on while a strip that was switched on is still opening.
pub(crate) fn has_something_to_light<R: Runtime>(app: &AppHandle<R>) -> bool {
    let outputs = &app.state::<LightingRuntimeState>().outputs;
    let on_hue = outputs.intent().targets.contains(&OutputTarget::Hue)
        && hue_driver_for(app).output_live().current().is_some();
    on_hue || usb_available(app) || outputs.driven.any_on()
}

/// For a turn whose mode has nothing else to run on. Not past a newer request, an Off say, which plans with
/// what is there.
pub(super) async fn wait_for_strips<R: Runtime>(
    app: &AppHandle<R>,
    ticket: u64,
    mut answer: oneshot::Receiver<()>,
) {
    let outputs = &app.state::<LightingRuntimeState>().outputs;
    let over = tokio::time::sleep(SWITCH_ON_WAIT);
    tokio::pin!(over);
    loop {
        let arrival = outputs.arrived.notified();
        tokio::pin!(arrival);
        // Registered before the ticket is read, so a request between the two wakes it.
        arrival.as_mut().enable();
        if outputs.is_superseded(ticket) {
            return;
        }
        tokio::select! {
            _ = &mut answer => return,
            () = &mut over => {
                warn!("[outputs] #{ticket} a strip that was switched on is not there yet");
                return;
            }
            () = arrival => {}
        }
    }
}

/// Strips that are off and still to be let go of.
#[derive(Default)]
pub(super) struct Leaving {
    ports: Vec<String>,
    /// Out of the registry already: it holds one device, and the next one is asked for before the mode has
    /// moved.
    wled: Option<WledSinkConfig>,
}

impl Leaving {
    pub(super) fn is_empty(&self) -> bool {
        self.ports.is_empty() && self.wled.is_none()
    }
}

/// Takes note of the strips in `off`. A mode that writes to one goes on until its turn; no plan has the
/// strip from here on, since the file says that it is off.
pub(super) fn leave<R: Runtime>(app: &AppHandle<R>, off: Vec<Device>) -> Leaving {
    let registry = app.state::<LocalOutputRegistry>();
    let mut leaving = Leaving::default();
    for device in off {
        match device {
            Device::Serial(port) => leaving.ports.push(port),
            Device::Wled { ip, .. } => {
                let Some(ip) = address(&ip) else { continue };
                let bound = registry.wled_config().filter(|config| config.ip == ip);
                // A launch still asking the device must not bind it after.
                let dropped = registry.wled_restore_dropped(&ip.to_string());
                if let Some(snapshot) = registry.wled_forgotten(ip).or(dropped) {
                    local_outputs::announce(app, snapshot);
                }
                leaving.wled = leaving.wled.or(bound);
            }
            Device::None | Device::Unknown(_) => {}
        }
    }
    leaving
}

/// After the turn that planned without them: dark, and their ports free. One that was switched on again
/// meanwhile stays.
pub(super) async fn let_go_of<R: Runtime>(app: &AppHandle<R>, leaving: Leaving) {
    for port in leaving.ports {
        let device = Device::Serial(port.clone());
        if is_on_now(app, &device) {
            continue;
        }
        let answer = local_outputs::disconnect_serial_with(app, &port).await;
        info!("[outputs] {port} is off: {answer:?}");
        if is_on_now(app, &device) {
            // Pressed on again while the port was still being closed, which its connect ran into.
            connect(app.clone(), device).await;
        }
    }
    if let Some(config) = leaving.wled {
        let left = UsbOutputPlan::Wled(config);
        let bound = app.state::<LocalOutputRegistry>().wled_config();
        if bound.is_some_and(|bound| bound.ip == config.ip) {
            return;
        }
        if let Err(error) = local_outputs::let_go(app, &left).await {
            warn!(
                "[outputs] WLED {} is off and still written to: {error}",
                config.ip
            );
        }
    }
}

/// `let_go_of` for a choice another one overtook: that one's turn moves the mode, and goes first.
pub(super) fn let_go_later<R: Runtime>(app: &AppHandle<R>, leaving: Leaving) {
    let of = app.clone();
    later(app, async move {
        let outputs = &of.state::<LightingRuntimeState>().outputs;
        loop {
            let changed = outputs.lights_changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            if outputs.last_turn.load(Ordering::SeqCst)
                >= outputs.latest_ticket.load(Ordering::SeqCst)
            {
                break;
            }
            changed.await;
        }
        let_go_of(&of, leaving).await;
    });
}

/// What runs writes a strip that is off by now.
pub(super) fn lights_one_that_is_off<R: Runtime>(app: &AppHandle<R>) -> Result<bool, String> {
    let written: Vec<UsbOutputPlan> = {
        let state = app.state::<LightingRuntimeState>();
        let owner = state.lock_owner_recovered();
        owner.strips.running().map(|one| one.plan.clone()).collect()
    };
    let of_strips = strips_among(written.clone(), shell_state::persisted(app).as_ref());
    Ok(of_strips.driven.len() < written.len())
}

/// Something else than a transaction switched the last strip off: a light that was forgotten, say. The
/// session's `usb` goes with it, and with no light left the lights are saved as off: where a mode `ran` until
/// then, or every light is off now.
pub(crate) async fn follow_saved_strips<R: Runtime>(app: &AppHandle<R>, ran: bool) {
    let Some(state) = app.try_state::<LightingRuntimeState>() else {
        return;
    };
    // Every mode is saved inside a turn, so none that comes up meanwhile is written over.
    let _turn = state.take_turn().await;
    let saved = shell_state::persisted(app);
    if saved
        .as_ref()
        .is_none_or(|saved| !saved.strips_on().is_empty())
    {
        return;
    }
    let intent = {
        let mut intent = locked(&state.outputs.intent);
        let has_strips = intent.targets.contains(&OutputTarget::Usb)
            || intent.missing.contains(&OutputTarget::Usb);
        if !intent.known || !has_strips {
            return;
        }
        intent.give_up(OutputTarget::Usb);
        intent.clone()
    };
    state
        .snapshot
        .publish(app, |snapshot| snapshot.select(&intent));
    if !state.outputs.has_no_light(&intent) {
        return;
    }
    state
        .outputs
        .cancel_boot_sink_wait("the last light was forgotten");
    // A mode that is still to run has a turn of its own to answer.
    let nothing_to_run = intent.kind == LightingModeKind::Off;
    let ended =
        nothing_to_run && (ran || state.outputs.is_every_light_off(&intent, saved.as_ref()));
    if ended && !state.outputs.ends_with_its_return() && !state.is_closing() {
        persist_lights_out(app);
    }
}

/// A window saved the strips, one that came on among them: a mode that runs without `usb` takes it. The
/// connect came first, and found the strip still off.
pub(crate) fn note_strips_saved<R: Runtime>(app: &AppHandle<R>) {
    if app.try_state::<LightingRuntimeState>().is_none() {
        return;
    }
    let of = app.clone();
    // Not under the lock of the settings, where this is called.
    later(app, async move { join_local_sink(&of) });
}

/// The outputs of the lights that are on, as they are saved; `None` where none ever were. Strips that are
/// all off are no output, whatever the list of outputs says.
pub(super) fn saved_targets(saved: &PersistedShellState) -> Option<OutputTargets> {
    let names = saved.last_output_targets()?;
    let mut targets: OutputTargets = names
        .iter()
        .filter_map(|name| {
            let target = OutputTarget::parse(name);
            if target.is_none() {
                warn!("[outputs] saved output target {name:?} is unknown; ignored");
            }
            target
        })
        .collect();
    if all_strips_are_off(saved) {
        targets.remove(&OutputTarget::Usb);
    }
    Some(targets)
}

/// There are strips, and none is on. Without one `usb` stands for the strip that is still to come.
pub(super) fn all_strips_are_off(saved: &PersistedShellState) -> bool {
    saved.strips_on().is_empty() && saved.strips().iter().any(LedStrip::has_device)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::models::led_strips::strips_from_stored;

    #[test]
    fn a_choice_of_a_brand_light_says_nothing_of_the_strips() {
        let strips = strips_from_stored(&json!([{ "id": "desk" }]));
        for (choice, named) in [
            (json!({ "bars": true }), (false, false, None)),
            (json!({ "bars": true, "desk": false }), (true, false, None)),
            (json!({ "bars": false, "desk": true }), (true, true, None)),
            (
                json!({ "bars": true, "hue": false }),
                (false, false, Some(false)),
            ),
        ] {
            let lights: LightChoice = serde_json::from_value(choice.clone()).unwrap();
            let of = NamedLights::of(&lights, &strips);
            assert_eq!((of.strips, of.a_strip_on, of.hue), named, "{choice}");
        }
    }
}
