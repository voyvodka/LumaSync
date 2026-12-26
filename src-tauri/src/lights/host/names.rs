//! Lights that are found another way than by a datagram of ours: by the names they give over mDNS, and a
//! program on this computer by its port. What is found is told to a slot, as an answer to a question is.
//! docs/architecture/light-host.md, "The search".

use std::collections::BTreeSet;
use std::net::{Ipv4Addr, SocketAddrV4, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use lights::driver::{Outcome, Trouble};

use super::slot::Slot;
use crate::network::mdns::MdnsRegistry;

/// How long a look at what has come takes. A search that ended lets go of its browser this much later.
const LOOK: Duration = Duration::from_millis(250);
/// A program that listens on this computer answers at once. Windows asks a port nobody has for two seconds.
const HERE: Duration = Duration::from_millis(500);
/// Records remembered as told. More come only from somebody who makes them up.
const MOST_TOLD: usize = 1024;

/// The search goes on until this is dropped.
struct Until(Arc<AtomicBool>);

impl Drop for Until {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

fn runs(looks: impl FnOnce(&AtomicBool) + Send + 'static) -> Outcome<Box<dyn Send>> {
    let over = Arc::<AtomicBool>::default();
    let ends = Arc::clone(&over);
    std::thread::Builder::new()
        .name("lumasync-lights-names".into())
        .spawn(move || looks(&ends))
        .map_err(|error| {
            log::warn!("[lights] no thread for a search: {error}");
            Trouble::Silent
        })?;
    Ok(Box::new(Until(over)))
}

/// Tells every record of `service` once, from each address it names.
pub(super) fn browses(
    registry: &'static MdnsRegistry,
    service: &str,
    slot: &Arc<Slot>,
) -> Outcome<Box<dyn Send>> {
    let listening = registry.listen(service).map_err(|error| {
        log::warn!("[lights] {service} is not looked for: {error}");
        Trouble::Silent
    })?;
    let slot = Arc::clone(slot);
    runs(move |over| {
        let mut told = BTreeSet::new();
        while !over.load(Ordering::Acquire) {
            let records = listening.records(LOOK);
            if over.load(Ordering::Acquire) {
                return;
            }
            for record in records {
                for ip in record.addresses {
                    if told.len() < MOST_TOLD && told.insert((ip, record.text.clone())) {
                        slot.see((Some(ip), record.text.clone().into_bytes()));
                    }
                }
            }
        }
    })
}

/// Whether a program listens on this port of this computer. It is told by an empty answer.
pub(super) fn tries_here(port: u16, slot: &Arc<Slot>) -> Outcome<Box<dyn Send>> {
    let slot = Arc::clone(slot);
    runs(move |over| {
        let at = SocketAddrV4::new(Ipv4Addr::LOCALHOST, port);
        let is_there = TcpStream::connect_timeout(&at.into(), HERE).is_ok();
        if is_there && !over.load(Ordering::Acquire) {
            slot.see((Some(Ipv4Addr::LOCALHOST), Vec::new()));
        }
    })
}
