//! Routes panics into the log file. The default hook writes to stderr, which a
//! released Windows GUI process does not have, so a panic there left no trace.

use std::any::Any;
use std::panic::PanicHookInfo;

/// Installs the hook, chained to the one already in place.
pub fn install() {
    chain(|line| log::error!("{line}"));
}

fn chain<F>(sink: F)
where
    F: Fn(&str) + Send + Sync + 'static,
{
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        sink(&describe(info));
        previous(info);
    }));
}

fn describe(info: &PanicHookInfo<'_>) -> String {
    let thread = std::thread::current();
    let location = info
        .location()
        .map(|location| location.to_string())
        .unwrap_or_else(|| "<unknown location>".to_string());
    format!(
        "[panic] thread '{}' panicked at {location}: {}",
        thread.name().unwrap_or("<unnamed>"),
        payload_message(info.payload())
    )
}

fn payload_message(payload: &(dyn Any + Send)) -> &str {
    if let Some(message) = payload.downcast_ref::<&str>() {
        message
    } else if let Some(message) = payload.downcast_ref::<String>() {
        message
    } else {
        "<non-string panic payload>"
    }
}
