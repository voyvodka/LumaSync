//! The connected displays with their names and identities, as X11 tells them.

use xcb::{randr, x, Xid};

use super::identity::{DisplayIdentity, Edid};
use super::listing::{Described, Failure, Placed};
use crate::commands::ambilight_capture::target::NativeDisplay;

/// Why the monitors could not be told.
static UNTOLD: Failure<String> = Failure::new();

/// Joined by the output's name, which GTK reports as the monitor's model. A monitor made of two
/// outputs goes by another name and a Wayland session by others altogether: both stay unknown.
pub(super) fn describe(monitors: &[Placed<'_>]) -> Vec<Option<Described>> {
    let outputs = connected_outputs();
    let error = outputs.as_ref().err().map(ToString::to_string);
    if UNTOLD.is_news(error.clone()) {
        let error = error.unwrap_or_default();
        log::warn!("[displays] X11 did not say which monitors these are: {error}");
    }
    let outputs = outputs.unwrap_or_default();
    monitors
        .iter()
        .map(|monitor| {
            let (_, edid) = outputs.iter().find(|(name, _)| name == monitor.name)?;
            Some(Described {
                name: edid.as_ref().and_then(|edid| edid.name.clone()),
                built_in: is_built_in(monitor.name),
                identities: vec![DisplayIdentity {
                    key: monitor.name.to_string(),
                    model: edid.as_ref().map(|edid| edid.model.clone()),
                    unit: edid.as_ref().and_then(|edid| edid.unit.clone()),
                }],
                native: NativeDisplay::Output(monitor.name.to_string()),
            })
        })
        .collect()
}

fn is_built_in(output: &str) -> bool {
    ["eDP", "LVDS", "DSI"]
        .iter()
        .any(|kind| output.starts_with(kind))
}

fn connected_outputs() -> xcb::Result<Vec<(String, Option<Edid>)>> {
    let (server, screen) =
        xcb::Connection::connect_with_extensions(None, &[xcb::Extension::RandR], &[])?;
    let Some(root) = server
        .get_setup()
        .roots()
        .nth(usize::try_from(screen).unwrap_or_default())
        .map(|screen| screen.root())
    else {
        return Ok(Vec::new());
    };
    let edid = server
        .wait_for_reply(server.send_request(&x::InternAtom {
            only_if_exists: true,
            name: b"EDID",
        }))?
        .atom();
    // The current ones: `GetScreenResources` has the server ask every connector again, which stalls
    // the desktop for a moment.
    let resources = server
        .wait_for_reply(server.send_request(&randr::GetScreenResourcesCurrent { window: root }))?;
    let mut found = Vec::new();
    for &output in resources.outputs() {
        let info = server.wait_for_reply(server.send_request(&randr::GetOutputInfo {
            output,
            config_timestamp: resources.config_timestamp(),
        }))?;
        if info.connection() != randr::Connection::Connected || info.crtc().is_none() {
            continue;
        }
        let bytes = if edid.is_none() {
            None
        } else {
            let property =
                server.wait_for_reply(server.send_request(&randr::GetOutputProperty {
                    output,
                    property: edid,
                    r#type: x::ATOM_ANY,
                    long_offset: 0,
                    // In words of four bytes: the base block.
                    long_length: 32,
                    delete: false,
                    pending: false,
                }))?;
            (property.format() == 8).then(|| property.data::<u8>().to_vec())
        };
        found.push((
            String::from_utf8_lossy(info.name()).into_owned(),
            bytes.and_then(|bytes| Edid::parse(&bytes)),
        ));
    }
    Ok(found)
}
