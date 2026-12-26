//! WLED switch-off — a user's Off on a WLED "usb" channel.

use super::*;

pub(crate) type WledPowerOff =
    dyn Fn(std::net::Ipv4Addr) -> Result<(), WledPowerOffError> + Send + Sync;

/// Managed only by tests; production switches the device off over HTTP.
pub(crate) struct WledPowerOffHandle(pub(crate) Arc<WledPowerOff>);

pub(super) fn wled_power_off_for<R: Runtime>(app: &AppHandle<R>) -> Arc<WledPowerOff> {
    if let Some(handle) = app.try_state::<WledPowerOffHandle>() {
        return Arc::clone(&handle.0);
    }
    // The production switch-off talks to a device on the network.
    if cfg!(test) {
        panic!("a test reached the production WLED switch-off — manage a WledPowerOffHandle");
    }
    Arc::new(power_off_wled)
}

/// A WLED device that a mode left: painted black, and to be switched off as well.
pub(crate) enum LeftWled {
    StillOn(std::net::Ipv4Addr),
    /// Asked already, beside cables whose black frame can take most of what a sleep waits for the lights.
    GoingOff(std::thread::JoinHandle<()>),
}

impl LeftWled {
    pub(crate) fn asked_now<R: Runtime>(app: &AppHandle<R>, ip: std::net::Ipv4Addr) -> Self {
        let of = app.clone();
        let asking = std::thread::Builder::new()
            .name("wled-off".into())
            .spawn(move || power_off_left_wled_blocking(&of, ip));
        asking.map_or(Self::StillOn(ip), Self::GoingOff)
    }

    pub(crate) async fn switch_off<R: Runtime>(self, app: &AppHandle<R>) {
        match self {
            Self::StillOn(ip) => power_off_left_wled(app, ip).await,
            Self::GoingOff(asked) => {
                let _ = blocking(app, move |_| Ok(asked.join().is_ok())).await;
            }
        }
    }

    /// `switch_off` for a caller already off the async runtime.
    pub(crate) fn switch_off_blocking<R: Runtime>(self, app: &AppHandle<R>) {
        match self {
            Self::StillOn(ip) => power_off_left_wled_blocking(app, ip),
            Self::GoingOff(asked) => {
                let _ = asked.join();
            }
        }
    }
}

/// Switches off a WLED device the "usb" channel stopped driving: a black frame alone lasts only
/// until the device leaves realtime mode and goes back to its own effect.
pub(crate) async fn power_off_left_wled<R: Runtime>(app: &AppHandle<R>, ip: std::net::Ipv4Addr) {
    let power_off = wled_power_off_for(app);
    let result = blocking(app, move |_| Ok(power_off(ip))).await;
    log_wled_power_off(ip, result);
}

/// `power_off_left_wled` for a caller already off the async runtime.
fn power_off_left_wled_blocking<R: Runtime>(app: &AppHandle<R>, ip: std::net::Ipv4Addr) {
    log_wled_power_off(ip, Ok(wled_power_off_for(app)(ip)));
}

pub(super) fn log_wled_power_off(
    ip: std::net::Ipv4Addr,
    result: Result<Result<(), WledPowerOffError>, String>,
) {
    match result {
        Ok(Ok(())) => info!("[lighting-off] WLED {ip} switched off"),
        Ok(Err(error)) => warn!("[lighting-off] WLED {ip} not switched off: {error:?}"),
        Err(error) => warn!("[lighting-off] WLED {ip} switch-off did not run: {error}"),
    }
}
