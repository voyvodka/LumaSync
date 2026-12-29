//! The UDP sockets, one table for the lights and for whoever looks for new ones: one socket for all
//! brands and one more for each port a brand's lights insist on answering to. Each is there for as long as
//! somebody uses it. What is asked, and of whom, is decided here.
//! docs/architecture/light-host.md, "The network".

use std::collections::HashMap;
use std::io::ErrorKind;
use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

use lights::driver::{Card, Outcome, Seek, To, Trouble, Wire};

use super::names;
use super::slot::Slot;
use super::way::{Asked, Place, Seeks};
use crate::network::mdns::MdnsRegistry;
use crate::network::own::Network;

/// After an error that says nothing about a single datagram.
const PAUSE_AFTER_ERROR: Duration = Duration::from_millis(200);
/// What the reader of a port that is let go of may take to be gone from it. One turn of a thread.
const LETS_GO: Duration = Duration::from_secs(1);

fn lock<T>(shared: &Mutex<T>) -> MutexGuard<'_, T> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(super) fn is_local(ip: Ipv4Addr) -> bool {
    ip.is_private() || ip.is_link_local()
}

#[derive(Clone, Default)]
pub(crate) struct Sockets {
    bound: Arc<Mutex<HashMap<Option<u16>, Kept>>>,
    /// The tests' lights are on this computer.
    loopback: bool,
    /// And at a port the system had free, whatever the card says.
    #[cfg(test)]
    pub(super) every_port: Option<u16>,
    /// In place of the daemon that asks the network.
    #[cfg(test)]
    pub(super) names: Option<&'static MdnsRegistry>,
}

struct Kept {
    udp: Weak<Udp>,
    closed: Arc<Closed>,
}

/// Whether a socket is closed for good, by everybody who had it.
#[derive(Default)]
struct Closed(Mutex<bool>, Condvar);

impl Closed {
    fn waits(&self, at_most: Duration) {
        let closed = lock(&self.0);
        drop(
            self.1
                .wait_timeout_while(closed, at_most, |closed| !*closed),
        );
    }
}

struct Closes(Arc<Closed>);

impl Drop for Closes {
    fn drop(&mut self) {
        *lock(&self.0 .0) = true;
        self.0 .1.notify_all();
    }
}

impl Sockets {
    #[cfg(test)]
    pub(super) fn on_this_computer(every_port: Option<u16>) -> Self {
        Self {
            loopback: true,
            every_port,
            ..Self::default()
        }
    }

    pub(super) fn address(&self, place: &Place) -> Outcome<Ipv4Addr> {
        match place {
            Place::Here => Ok(Ipv4Addr::LOCALHOST),
            Place::Net(ip) if is_local(*ip) || (self.loopback && ip.is_loopback()) => Ok(*ip),
            _ => Err(Trouble::Unsupported),
        }
    }

    /// The socket the lights of this brand answer to, for as long as it is held.
    pub(super) fn get(&self, answers_on: Option<u16>) -> Outcome<Arc<Udp>> {
        let mut bound = lock(&self.bound);
        if let Some(kept) = bound.get(&answers_on) {
            if let Some(udp) = kept.udp.upgrade() {
                return Ok(udp);
            }
            // Its reader may be on its way out, and has the port until then.
            if answers_on.is_some() {
                kept.closed.waits(LETS_GO);
            }
        }
        let closed = Arc::<Closed>::default();
        let udp = match Udp::bind(answers_on.unwrap_or(0), Closes(Arc::clone(&closed))) {
            Ok(udp) => Arc::new(udp),
            Err(error) => {
                let Some(port) = answers_on else {
                    log::warn!("[lights] no UDP socket: {error}");
                    return Err(Trouble::Silent);
                };
                // It is lit all the same, unheard.
                log::warn!("[lights] another program has UDP port {port}: {error}");
                drop(bound);
                return self.get(None);
            }
        };
        let kept = Kept {
            udp: Arc::downgrade(&udp),
            closed,
        };
        bound.insert(answers_on, kept);
        Ok(udp)
    }

    /// The one Hue and WLED browse through: a process has one mDNS daemon.
    fn names(&self) -> Outcome<&'static MdnsRegistry> {
        #[cfg(test)]
        if self.loopback || self.names.is_some() {
            return self.names.ok_or(Trouble::Unsupported);
        }
        Ok(MdnsRegistry::global())
    }

    fn receivers(&self, groups: &[To], to: &Asked) -> Outcome<Vec<Receiver>> {
        match to {
            Asked::Only(place) => Ok(vec![(self.address(place)?, None)]),
            // The tests reach nobody but themselves.
            Asked::Everybody if self.loopback => Ok(vec![]),
            Asked::Everybody => Ok(everybody(groups, &Network::own())),
        }
    }
}

/// Where one question goes, and by which address of ours where that has to be said.
type Receiver = (Ipv4Addr, Option<Ipv4Addr>);

/// Each home network by itself: the system sends a question to everybody by one network alone, and with a VPN
/// on that is the VPN.
fn everybody(groups: &[To], own: &[Network]) -> Vec<Receiver> {
    let home = own.iter();
    let home = home.filter(|network| network.is_home && is_local(network.at));
    let home: Vec<_> = home
        .filter_map(|network| Some((network.everybody()?, Some(network.at))))
        .collect();
    let ask = |to: &To| match to {
        To::Broadcast if home.is_empty() => vec![(Ipv4Addr::BROADCAST, None)],
        To::Broadcast => home.iter().map(|(all, _)| (*all, None)).collect(),
        To::Multicast(group) if home.is_empty() => vec![(Ipv4Addr::from(*group), None)],
        To::Multicast(group) => {
            let group = Ipv4Addr::from(*group);
            home.iter().map(|(_, by)| (group, *by)).collect()
        }
    };
    groups.iter().flat_map(ask).collect()
}

impl Seeks for Sockets {
    fn search(&self, card: &'static Card, to: &Asked, slot: &Arc<Slot>) -> Outcome<Box<dyn Send>> {
        let (groups, port, bytes, answers_on) = match (card.seek, card.wire) {
            (Seek::Ask { to, port, bytes }, Wire::Udp { answers_on, .. }) => {
                (to, port, bytes, answers_on)
            }
            // A name is asked of everybody or of nobody.
            (Seek::Mdns(service), _) if *to == Asked::Everybody => {
                return names::browses(self.names()?, service, slot);
            }
            (Seek::Here, Wire::Tcp { port, .. })
                if matches!(to, Asked::Everybody | Asked::Only(Place::Here)) =>
            {
                #[cfg(test)]
                let port = self.every_port.unwrap_or(port);
                return names::tries_here(port, slot);
            }
            _ => return Err(Trouble::Unsupported),
        };
        let receivers = self.receivers(groups, to)?;
        #[cfg(test)]
        let port = self.every_port.unwrap_or(port);
        let udp = self.get(answers_on)?;
        let searching = Searching {
            _ear: udp.ears.joins(None, slot),
            udp,
        };
        for (ip, by) in receivers {
            // One that does not leave is one more nobody answers.
            let _ = searching.udp.send_by(by, bytes, ip, port);
        }
        Ok(Box::new(searching))
    }

    fn reaches(&self, place: &Place) -> bool {
        self.address(place).is_ok()
    }
}

struct Searching {
    _ear: Ear,
    udp: Arc<Udp>,
}

/// Who hears what comes in, for as long as each [`Ear`] lives.
#[derive(Default)]
pub(super) struct Ears(Mutex<Vec<Listening>>);

struct Listening {
    number: u64,
    /// Only what comes from there, as messages. `None`: everything.
    from: Option<Ipv4Addr>,
    slot: Arc<Slot>,
}

pub(super) struct Ear {
    ears: Arc<Ears>,
    number: u64,
}

impl Drop for Ear {
    fn drop(&mut self) {
        lock(&self.ears.0).retain(|ear| ear.number != self.number);
    }
}

impl Ears {
    pub(super) fn joins(self: &Arc<Self>, from: Option<Ipv4Addr>, slot: &Arc<Slot>) -> Ear {
        let mut ears = lock(&self.0);
        let number = ears.last().map_or(0, |ear| ear.number + 1);
        let slot = Arc::clone(slot);
        ears.push(Listening { number, from, slot });
        Ear {
            ears: Arc::clone(self),
            number,
        }
    }

    pub(super) fn each(&self, mut tell: impl FnMut(Option<Ipv4Addr>, &Slot)) {
        for ear in lock(&self.0).iter() {
            tell(ear.from, &ear.slot);
        }
    }
}

/// One socket for who writes and who reads. Its port is free once both have let go of it.
struct Bound {
    socket: UdpSocket,
    /// Dropped after the socket, so that nobody binds the port before it is free.
    _closes: Closes,
}

pub(super) struct Udp {
    bound: Arc<Bound>,
    pub(super) ears: Arc<Ears>,
    over: Arc<AtomicBool>,
    /// Held from saying by which network to the send.
    by: Mutex<()>,
}

impl Udp {
    fn bind(port: u16, closes: Closes) -> std::io::Result<Self> {
        let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, port))?;
        socket.set_broadcast(true)?;
        let udp = Self {
            bound: Arc::new(Bound {
                socket,
                _closes: closes,
            }),
            ears: Arc::default(),
            over: Arc::default(),
            by: Mutex::default(),
        };
        let (ears, over) = (Arc::clone(&udp.ears), Arc::clone(&udp.over));
        let bound = Arc::clone(&udp.bound);
        std::thread::Builder::new()
            .name("lumasync-lights-udp".into())
            .spawn(move || read_datagrams(&bound.socket, &ears, &over))?;
        Ok(udp)
    }

    pub(super) fn send_to(&self, bytes: &[u8], ip: Ipv4Addr, port: u16) -> std::io::Result<usize> {
        self.bound.socket.send_to(bytes, (ip, port))
    }

    fn send_by(
        &self,
        by: Option<Ipv4Addr>,
        bytes: &[u8],
        ip: Ipv4Addr,
        port: u16,
    ) -> std::io::Result<usize> {
        let _one = lock(&self.by);
        if let Some(by) = by {
            socket2::SockRef::from(&self.bound.socket).set_multicast_if_v4(&by)?;
        }
        self.send_to(bytes, ip, port)
    }

    pub(super) fn port(&self) -> Option<u16> {
        let own = self.bound.socket.local_addr();
        own.ok().map(|own| own.port())
    }
}

impl Drop for Udp {
    fn drop(&mut self) {
        self.over.store(true, Ordering::Release);
        // Nothing else ends the reader's wait.
        if let Some(port) = self.port() {
            let _ = self.send_to(&[], Ipv4Addr::LOCALHOST, port);
        }
    }
}

fn read_datagrams(socket: &UdpSocket, ears: &Ears, over: &AtomicBool) {
    let mut datagram = vec![0; 1 << 16];
    loop {
        let received = socket.recv_from(&mut datagram);
        if over.load(Ordering::Acquire) {
            return;
        }
        match received {
            Ok((length, SocketAddr::V4(from))) => {
                let bytes = &datagram[..length];
                ears.each(|wanted, slot| match wanted {
                    None => slot.see((Some(*from.ip()), bytes.to_vec())),
                    Some(ip) if ip == *from.ip() => slot.hear(bytes.to_vec()),
                    Some(_) => {}
                });
            }
            Ok(_) => {}
            // Windows says it here when nobody listens at the address of an earlier write.
            Err(error) if error.kind() == ErrorKind::ConnectionReset => {}
            Err(error) if error.kind() == ErrorKind::Interrupted => {}
            Err(error) => {
                log::warn!("[lights] the UDP reader: {error}");
                std::thread::sleep(PAUSE_AFTER_ERROR);
            }
        }
    }
}

#[cfg(test)]
mod tests;
