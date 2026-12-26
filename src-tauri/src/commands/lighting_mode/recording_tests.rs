//! The recording: what every output is sent, byte for byte, as it was before the lights were given a
//! core of their own. A change that says it changes nothing leaves every line as it is; one that
//! means to change something writes the recording again, and its lines are the change.
//! docs/architecture/testing-and-verification.md, "The recording of what the lights are sent".
//!
//! `timed` runs the worker's own loop on a clock of the script: when each packet is handed over, and
//! what is in it. `commands` goes through the app's commands, where only the order counts.

use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::time::Duration;

use crate::commands::hue::frame::{HueColorUpdate, HueMotion};
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};

mod commands;
mod page;
mod pictures;
mod timed;

use page::Page;

/// Fails with every page that differs, not with the first alone.
fn hold_to_the_recording(pages: impl IntoIterator<Item = Page>) {
    let differ: Vec<String> = pages
        .into_iter()
        .filter_map(|page| page.differs())
        .collect();
    assert!(
        differ.is_empty(),
        "what the lights are sent has changed\n{}\nWhere that is wanted, record it again: \
         cargo test --lib write_the_recording -- --ignored",
        differ.join("\n")
    );
}

/// `cargo test --lib write_the_recording -- --ignored`
#[test]
#[ignore = "writes the files the other tests here compare with"]
fn write_the_recording() {
    for page in timed::pages().chain(commands::pages()) {
        page.write();
    }
}

/// A WLED device: a socket on this computer that keeps what it is sent.
pub(super) struct Device {
    socket: UdpSocket,
    /// Sends the datagram that says that everything before it has been read.
    end: UdpSocket,
}

impl Device {
    pub(super) fn new() -> Self {
        let bind = || UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).expect("loopback socket");
        let socket = bind();
        socket
            .set_read_timeout(Some(Duration::from_secs(60)))
            .expect("timeout");
        Self {
            socket,
            end: bind(),
        }
    }

    fn address(&self) -> SocketAddr {
        self.socket.local_addr().expect("address")
    }

    pub(super) fn config(&self, protocol: WledProtocol, leds: u16) -> WledSinkConfig {
        WledSinkConfig {
            ip: Ipv4Addr::LOCALHOST,
            port: self.address().port(),
            led_count: leds,
            protocol,
        }
    }

    /// Every datagram sent before this call, and the socket each came from.
    pub(super) fn received(&self) -> Vec<(SocketAddr, Vec<u8>)> {
        let end = self.end.local_addr().expect("address");
        self.end.send_to(&[], self.address()).expect("the end");
        let mut datagrams = Vec::new();
        let mut datagram = [0; 2048];
        loop {
            let (length, from) = self.socket.recv_from(&mut datagram).expect("a datagram");
            if from == end {
                return datagrams;
            }
            datagrams.push((from, datagram[..length].to_vec()));
        }
    }
}

/// What Hue's sender is handed, as bytes, and the same in whole steps.
fn of_hue(target: &HueColorUpdate) -> (Vec<u8>, Vec<u8>) {
    let numbers = || {
        let colours = target.channel_colors.iter().flatten();
        colours.chain([&target.brightness])
    };
    let mut bytes: Vec<u8> = numbers()
        .flat_map(|number| number.to_bits().to_be_bytes())
        .collect();
    let glides = target.motion == HueMotion::Ease;
    bytes.push(glides.into());
    let mut light: Vec<u8> = numbers()
        .map(|number| (number * 255.0).round() as u8)
        .collect();
    light.push(glides.into());
    (bytes, light)
}
