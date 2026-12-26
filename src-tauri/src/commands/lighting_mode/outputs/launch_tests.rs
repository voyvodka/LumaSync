//! What a launch restore makes of a choice that is still on its way.

use super::super::LightingModeKind;
use super::{
    LightingIntent, LightingOrigin, OutputTarget, OutputTargets, OutputsState, Request, SaveTargets,
};

/// The choice has just gone on without Hue, and is not over yet.
#[test]
fn a_launch_that_carries_a_choice_on_asks_the_outputs_it_went_without() {
    let outputs = OutputsState::default();
    outputs.update_intent(|intent| {
        *intent = LightingIntent {
            known: true,
            kind: LightingModeKind::Solid,
            targets: OutputTargets::from([OutputTarget::Usb]),
            missing: OutputTargets::from([OutputTarget::Hue]),
            persist_mode: true,
            chosen_from: Some(LightingOrigin::Tray),
            ..LightingIntent::default()
        };
    });
    let launch = Request {
        mode: None,
        targets: None,
        lights: None,
        origin: LightingOrigin::Boot,
        scene: None,
        by_hand: true,
    };

    let arrival = outputs.record_arrival(
        &launch,
        LightingModeKind::Solid,
        None,
        SaveTargets::Changes,
        || None,
    );

    assert!(arrival.carries_choice);
    let intent = outputs.intent();
    assert_eq!(
        intent.targets,
        OutputTargets::from([OutputTarget::Usb, OutputTarget::Hue])
    );
    assert!(intent.missing.is_empty());
}
