//! The lighting transaction's view of Hue, and the only way a stream starts,
//! restarts, pauses or stops while the app runs. A test swaps in a fake that publishes into a real
//! `HueOutputLive` and never reaches a bridge.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use tauri::{AppHandle, Manager, Runtime};

use super::LightingRuntimeState;
use crate::commands::hue::area_cache::HueReadFreshness;
use crate::commands::hue::commands::{
    let_go_of_hue_stream_on, restart_hue_stream_on, start_hue_stream_on, stop_hue_stream_on, GiveUp,
};
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::hue::state_store::{
    acquire_hue_runtime, HueOutputLive, HueRuntimeCommandResult, HueRuntimeState,
    HueRuntimeStateStore, HueRuntimeTriggerSource, StartHueStreamRequest,
};
use crate::commands::hue_onboarding::{
    check_hue_stream_readiness_with_freshness, ActiveStreamerView, ACTIVE_STREAMER_REASON,
};

pub(crate) type HueFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// What a readiness probe says about the area a boot restore was refused on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum HueAreaVerdict {
    Free,
    /// Held by another session, and held is the only thing wrong with it.
    Busy,
    /// The bridge did not answer. Polling does not clear it either, but the
    /// health monitor seeing the bridge answer does.
    Unreachable,
    /// Anything else waiting does not clear: re-pair, no channels.
    Other,
}

pub(crate) trait HueDriver: Send + Sync {
    /// `unwanted` is asked between the steps: once it says so, the start stops short of the next.
    fn start(
        &self,
        request: StartHueStreamRequest,
        unwanted: GiveUp,
    ) -> HueFuture<'_, HueRuntimeCommandResult>;
    /// Lets a live or reconnecting stream go and opens a fresh one, where
    /// `start` leaves it as it is.
    fn restart(
        &self,
        request: StartHueStreamRequest,
        unwanted: GiveUp,
    ) -> HueFuture<'_, HueRuntimeCommandResult>;
    /// `lights` is what the area's lights get once the stream is down.
    fn stop(
        &self,
        trigger: HueRuntimeTriggerSource,
        lights: HueLightsAfterStop,
    ) -> HueFuture<'_, HueRuntimeCommandResult>;
    /// Ends the stream for a change of its area's lights, and nothing else: what the lamps were stays
    /// owed to them, and a Solid colour is there for the stream that `start` opens next.
    fn let_go(&self) -> HueFuture<'_, HueRuntimeCommandResult>;
    fn probe_area(&self, request: StartHueStreamRequest) -> HueFuture<'_, HueAreaVerdict>;
    /// Streaming, starting, retrying, or `Failed` with lights still to put back.
    fn runtime_active(&self) -> bool;
    /// The slot a running ambilight worker follows.
    fn output_live(&self) -> Arc<HueOutputLive>;
    /// The area of the stream that is live or being brought back, when one is.
    fn stream_area_id(&self) -> Option<String>;
}

/// Managed only by tests; production resolves to `ProductionHueDriver`.
pub(crate) struct HueDriverHandle(pub(crate) Arc<dyn HueDriver>);

pub(crate) fn hue_driver_for<R: Runtime>(app: &AppHandle<R>) -> Arc<dyn HueDriver> {
    if let Some(handle) = app.try_state::<HueDriverHandle>() {
        return Arc::clone(&handle.0);
    }
    // The production driver talks to a bridge on the network.
    if cfg!(test) {
        panic!("a test reached the production Hue driver — manage a HueDriverHandle with a fake");
    }
    Arc::new(ProductionHueDriver::new(app))
}

/// The Hue output slot the running worker follows, from the same source the
/// transaction hands `apply_mode_change`.
pub(crate) fn hue_output_for<R: Runtime>(app: &AppHandle<R>) -> Option<Arc<HueOutputLive>> {
    if let Some(handle) = app.try_state::<HueDriverHandle>() {
        return Some(handle.0.output_live());
    }
    app.try_state::<HueRuntimeStateStore>()
        .map(|store| store.output_live())
}

/// A stream is up or being brought back, so a mode on Hue still drives it.
pub(crate) fn hue_is_carried<R: Runtime>(app: &AppHandle<R>) -> bool {
    if let Some(handle) = app.try_state::<HueDriverHandle>() {
        return handle.0.runtime_active();
    }
    app.try_state::<HueRuntimeStateStore>()
        .is_some_and(|store| runtime_is_active(&store))
}

fn runtime_is_active(store: &HueRuntimeStateStore) -> bool {
    let owner = acquire_hue_runtime(&store.runtime);
    owner.state != HueRuntimeState::Idle
        || owner.active_stream.is_some()
        || owner.light_restore.is_some()
}

pub(crate) struct ProductionHueDriver<R: Runtime> {
    app: AppHandle<R>,
}

impl<R: Runtime> ProductionHueDriver<R> {
    pub(crate) fn new(app: &AppHandle<R>) -> Self {
        Self { app: app.clone() }
    }

    /// The quit, or whoever the turn that asked was overtaken by.
    fn or_closing(&self, unwanted: GiveUp) -> GiveUp {
        let app = self.app.clone();
        Arc::new(move || app.state::<LightingRuntimeState>().is_closing() || unwanted())
    }
}

impl<R: Runtime> HueDriver for ProductionHueDriver<R> {
    fn start(
        &self,
        request: StartHueStreamRequest,
        unwanted: GiveUp,
    ) -> HueFuture<'_, HueRuntimeCommandResult> {
        Box::pin(async move {
            let store = self.app.state::<HueRuntimeStateStore>();
            start_hue_stream_on(store.inner(), request, &self.or_closing(unwanted)).await
        })
    }

    fn restart(
        &self,
        request: StartHueStreamRequest,
        unwanted: GiveUp,
    ) -> HueFuture<'_, HueRuntimeCommandResult> {
        Box::pin(async move {
            let store = self.app.state::<HueRuntimeStateStore>();
            restart_hue_stream_on(store.inner(), request, &self.or_closing(unwanted)).await
        })
    }

    fn stop(
        &self,
        trigger: HueRuntimeTriggerSource,
        lights: HueLightsAfterStop,
    ) -> HueFuture<'_, HueRuntimeCommandResult> {
        Box::pin(async move {
            let store = self.app.state::<HueRuntimeStateStore>();
            stop_hue_stream_on(store.inner(), trigger, lights).await
        })
    }

    fn let_go(&self) -> HueFuture<'_, HueRuntimeCommandResult> {
        Box::pin(async move {
            let store = self.app.state::<HueRuntimeStateStore>();
            let_go_of_hue_stream_on(store.inner(), HueRuntimeTriggerSource::DeviceSurface).await
        })
    }

    fn probe_area(&self, request: StartHueStreamRequest) -> HueFuture<'_, HueAreaVerdict> {
        Box::pin(async move {
            let readiness = check_hue_stream_readiness_with_freshness(
                request.bridge_ip,
                request.username,
                request.area_id,
                HueReadFreshness::Cached,
                ActiveStreamerView::Foreign,
            )
            .await;
            area_verdict(
                &readiness.status.code,
                readiness.readiness.ready,
                &readiness.readiness.reasons,
            )
        })
    }

    fn runtime_active(&self) -> bool {
        runtime_is_active(&self.app.state::<HueRuntimeStateStore>())
    }

    fn output_live(&self) -> Arc<HueOutputLive> {
        self.app.state::<HueRuntimeStateStore>().output_live()
    }

    fn stream_area_id(&self) -> Option<String> {
        self.app.state::<HueRuntimeStateStore>().stream_area()
    }
}

/// `readHueAreaVerdict` in `bootHueRetry.ts`: busy only when the
/// active streamer is the *only* thing blocking the area, since one that also
/// has no channels would still refuse once the streamer lets go.
pub(crate) fn area_verdict(code: &str, ready: bool, reasons: &[String]) -> HueAreaVerdict {
    if code == "HUE_STREAM_READY" && ready {
        return HueAreaVerdict::Free;
    }
    if code == "HUE_STREAM_NOT_READY" && reasons.len() == 1 && reasons[0] == ACTIVE_STREAMER_REASON
    {
        return HueAreaVerdict::Busy;
    }
    // `HUE_STATUS.STREAM_READINESS_FAILED`: the bridge did not answer.
    if code == "HUE_STREAM_READINESS_FAILED" {
        return HueAreaVerdict::Unreachable;
    }
    HueAreaVerdict::Other
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn busy_means_the_streamer_is_the_only_blocker() {
        let streamer = vec![ACTIVE_STREAMER_REASON.to_string()];
        assert_eq!(
            area_verdict("HUE_STREAM_READY", true, &[]),
            HueAreaVerdict::Free
        );
        assert_eq!(
            area_verdict("HUE_STREAM_NOT_READY", false, &streamer),
            HueAreaVerdict::Busy
        );
        let also_empty = vec![
            ACTIVE_STREAMER_REASON.to_string(),
            "no channels".to_string(),
        ];
        assert_eq!(
            area_verdict("HUE_STREAM_NOT_READY", false, &also_empty),
            HueAreaVerdict::Other
        );
        assert_eq!(
            area_verdict("HUE_STREAM_READINESS_FAILED", false, &streamer),
            HueAreaVerdict::Unreachable
        );
        assert_eq!(
            area_verdict("AUTH_INVALID_RE_PAIR_REQUIRED", false, &[]),
            HueAreaVerdict::Other
        );
    }
}
