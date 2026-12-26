//! The DTLS send loop: newest-frame-on-hand, the send floor, and telling a
//! write failure that is just the stop in progress apart from a real fault.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use super::super::frame::HueColorSender;
use super::dtls_loop::{dtls_write_failed_during_stop, DtlsSendLoop, HUE_SENDER_MIN_INTERVAL_MS};
use super::entertainment::DeactivateToken;
use super::test_support::bridge_channel;
struct RecordingSocket(Arc<Mutex<Vec<Vec<u8>>>>);

impl std::io::Write for RecordingSocket {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().push(buf.to_vec());
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// The loop must not send faster than the floor however fast frames come.
#[test]
fn the_dtls_loop_holds_the_send_floor() {
    let channels = vec![bridge_channel(0)];
    let metadata = HashMap::new();
    let counter = AtomicU32::new(0);
    let token = DeactivateToken::new();
    let written: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
    let (sender, rx) = HueColorSender::with_mailbox(1);
    let min_interval = Duration::from_millis(HUE_SENDER_MIN_INTERVAL_MS);
    let started = Instant::now();

    thread::scope(|scope| {
        let socket = Arc::clone(&written);
        let (channels, metadata, counter, token, rx) =
            (&channels, &metadata, &counter, &token, &rx);
        scope.spawn(move || {
            DtlsSendLoop {
                area_id: "area",
                channels,
                light_metadata: metadata,
                packet_counter: counter,
                deactivate_token: token,
                min_interval,
                keepalive: Duration::from_secs(60),
                pulse_length: Duration::from_secs(4),
            }
            .run(&mut RecordingSocket(socket), rx);
        });
        let mut tick = 0u8;
        // Until enough went out to tell, however long this machine takes over them.
        while counter.load(AtomicOrdering::Relaxed) < 8 {
            tick = tick.wrapping_add(1);
            sender.try_send(tick, 0, 0, 1.0);
            thread::sleep(Duration::from_millis(2));
        }
        drop(sender);
    });

    let sent = counter.load(AtomicOrdering::Relaxed) as u128;
    let ceiling = started.elapsed().as_millis() / min_interval.as_millis() + 1;
    assert!(sent <= ceiling, "{sent} frames in {:?}", started.elapsed());
}

/// A write failing under a live session is a fault and must stay ERROR.
#[test]
fn a_write_failure_on_a_live_session_is_not_a_stop() {
    let token = DeactivateToken::new();
    let (_tx, rx) = HueColorSender::with_mailbox(1);
    assert!(!dtls_write_failed_during_stop(&token, &rx));
}
