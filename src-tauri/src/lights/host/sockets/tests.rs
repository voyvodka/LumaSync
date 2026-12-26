//! The sockets, over addresses of this computer.

use lights::driver::{Driver, Setup};
use lights::drivers::{govee::Govee, nanoleaf::Nanoleaf, twinkly::Twinkly};

use super::*;
use crate::lights::host::cable::Cables;
use crate::lights::host::finder::Finder;
use crate::lights::host::journal::Journal;
use crate::lights::host::net::Net;
use crate::lights::host::way::Ways;
use crate::network::mdns::MadeUpDaemon;
use crate::test_wait::wait_until;

static CARD: Card = Card {
    brand: "udp",
    seek: Seek::Ask {
        to: &[To::Multicast([239, 255, 255, 250]), To::Broadcast],
        port: 9,
        bytes: b"?",
    },
    wire: Wire::udp(9),
    answers: true,
    apart: Duration::ZERO,
};

fn lamp() -> (UdpSocket, u16) {
    let lamp = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = lamp.local_addr().unwrap().port();
    (lamp, port)
}

fn seen(slot: &Slot) -> (Option<Ipv4Addr>, Vec<u8>) {
    let mut sight = None;
    wait_until("it is seen", || {
        sight = sight.take().or_else(|| slot.take_sight());
        sight.is_some()
    });
    sight.unwrap()
}

#[test]
fn an_address_is_asked_and_its_answer_says_where_it_came_from() {
    let (lamp, port) = lamp();
    let sockets = Sockets::on_this_computer(Some(port));
    let slot: Arc<Slot> = Arc::default();
    let searching = sockets.search(&CARD, &Asked::Only(Place::Here), &slot);
    let searching = searching.unwrap();
    let mut datagram = [0; 16];
    let (length, app) = lamp.recv_from(&mut datagram).unwrap();
    assert_eq!(&datagram[..length], b"?");
    lamp.send_to(b"me", app).unwrap();
    assert_eq!(seen(&slot), (Some(Ipv4Addr::LOCALHOST), b"me".to_vec()));
    drop(searching);
    let by_hand = Card {
        seek: Seek::ByHand,
        ..CARD
    };
    let by_hand: &'static Card = Box::leak(Box::new(by_hand));
    let none = sockets.search(by_hand, &Asked::Everybody, &slot);
    assert_eq!(none.err(), Some(Trouble::Unsupported));
}

#[test]
fn a_question_to_one_address_goes_to_no_group() {
    let sockets = Sockets::default();
    let Seek::Ask { to: groups, .. } = CARD.seek else {
        unreachable!();
    };
    let near = Ipv4Addr::new(192, 168, 1, 7);
    let goes_to = |to| sockets.receivers(groups, &to);
    let alone = goes_to(Asked::Only(Place::Net(near)));
    assert_eq!(alone, Ok(vec![near]));
    let everybody = [Ipv4Addr::new(239, 255, 255, 250), Ipv4Addr::BROADCAST];
    assert_eq!(goes_to(Asked::Everybody), Ok(everybody.to_vec()));
    let far = Place::Net(Ipv4Addr::new(8, 8, 8, 8));
    assert_eq!(goes_to(Asked::Only(far)), Err(Trouble::Unsupported));
}

#[test]
fn only_the_local_network_is_written_to() {
    let sockets = Sockets::default();
    let opens = |ip: [u8; 4]| sockets.reaches(&Place::Net(Ipv4Addr::from(ip)));
    for ip in [
        [192, 168, 1, 7],
        [10, 0, 0, 1],
        [172, 16, 3, 4],
        [169, 254, 1, 1],
    ] {
        assert!(opens(ip), "{ip:?}");
    }
    for ip in [
        [8, 8, 8, 8],
        [127, 0, 0, 1],
        [0, 0, 0, 0],
        [255, 255, 255, 255],
        [239, 255, 255, 250],
        [172, 32, 0, 1],
    ] {
        assert!(!opens(ip), "{ip:?}");
    }
}

#[test]
fn a_port_another_program_has_leaves_the_light_unheard_and_not_unlit() {
    let taken = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).unwrap();
    let port = taken.local_addr().unwrap().port();
    let sockets = Sockets::on_this_computer(None);
    let fallback = sockets.get(Some(port)).unwrap();
    assert_ne!(fallback.port(), Some(port));
}

/// The card of a brand whose lights answer to one port of ours, at a port the system had free.
fn answering_to_one_port(card: Card) -> (&'static Card, u16) {
    let (free, answers_on) = lamp();
    drop(free);
    let Wire::Udp { port, .. } = card.wire else {
        unreachable!();
    };
    let wire = Wire::Udp {
        port,
        answers_on: Some(answers_on),
    };
    (Box::leak(Box::new(Card { wire, ..card })), answers_on)
}

fn is_free(port: u16) -> bool {
    UdpSocket::bind((Ipv4Addr::UNSPECIFIED, port)).is_ok()
}

#[test]
fn a_brands_port_is_free_once_neither_a_search_nor_a_light_uses_it() {
    let (_lamp, port) = lamp();
    let sockets = Sockets::on_this_computer(Some(port));
    let (card, answers_on) = answering_to_one_port(Govee::CARD);
    let slot: Arc<Slot> = Arc::default();
    let searches = || {
        let to = Asked::Only(Place::Here);
        sockets.search(card, &to, &slot).unwrap()
    };
    let searching = searches();
    assert!(!is_free(answers_on));
    drop(searching);
    wait_until("the port is free after the search", || is_free(answers_on));

    let journal = Arc::new(Journal::in_memory());
    let net = Net::new(Cables::new(Arc::new(|_| false)), journal, sockets.clone());
    let light = net.open(card, &Place::Here, None, &Setup::default(), &slot);
    let searching = searches();
    drop(searching);
    assert!(!is_free(answers_on), "its light is still heard");
    drop(light);
    wait_until("the port is free after the light", || is_free(answers_on));
}

/// A light is opened again at once, and its brand's port must not be taken for somebody else's.
#[test]
fn a_port_that_is_let_go_of_is_ours_again_at_once() {
    let sockets = Sockets::on_this_computer(None);
    let (_, answers_on) = answering_to_one_port(Govee::CARD);
    for _ in 0..200 {
        let udp = sockets.get(Some(answers_on)).unwrap();
        assert_eq!(udp.port(), Some(answers_on));
    }
}

#[test]
fn a_brand_without_a_port_of_its_own_shares_one_socket() {
    let (lamp, port) = lamp();
    let sockets = Sockets::on_this_computer(Some(port));
    let slots: [Arc<Slot>; 2] = Default::default();
    let ask = |slot| sockets.search(&Twinkly::CARD, &Asked::Only(Place::Here), slot);
    let _both = slots.each_ref().map(|slot| ask(slot).unwrap());
    let mut datagram = [0; 64];
    let mut from = || lamp.recv_from(&mut datagram).unwrap().1;
    assert_eq!(from(), from());
}

/// Looked for with the sockets a host has, and with no host at all.
#[test]
fn a_finder_hears_a_light_through_the_sockets_it_is_given() {
    let (lamp, port) = lamp();
    let sockets = Sockets::on_this_computer(Some(port));
    let finder = Finder::new(&sockets);
    let place = Place::Net(Ipv4Addr::LOCALHOST);
    let answers = std::thread::spawn(move || {
        let mut datagram = [0; 64];
        let (_, app) = lamp.recv_from(&mut datagram).unwrap();
        lamp.send_to(b"\x01\0\0\x7fOKDesk\0", app).unwrap();
    });
    let found = finder.at(&["twinkly"], &place).expect("it answered");
    assert_eq!(found.met.name.as_deref(), Some("Desk"));
    assert_eq!(found.place, place);
    answers.join().unwrap();
}

const NANOLEAF: &str = "_nanoleafapi._tcp.local.";

#[test]
fn a_brand_is_found_by_its_mdns_record_and_no_browser_is_left_after_the_search() {
    let daemon = MadeUpDaemon::default();
    let ids = [("id", "AA:BB"), ("md", "NL42")];
    daemon.device(NANOLEAF, "Shapes", [192, 168, 1, 40], &ids);
    let sockets = Sockets {
        names: Some(daemon.registry()),
        ..Sockets::default()
    };
    let heard = Arc::<Mutex<Vec<_>>>::default();
    let keeps = Arc::clone(&heard);
    let tells = move |sighting| keeps.lock().unwrap().push(sighting);
    let mut searching = Finder::new(&sockets).asks(&["nanoleaf"], Asked::Everybody, tells);
    wait_until("it is found", || !heard.lock().unwrap().is_empty());
    let found = heard.lock().unwrap()[0].clone();
    assert_eq!(found.place, Place::Net([192, 168, 1, 40].into()));
    assert_eq!(found.met.identity.as_deref(), Some("aa:bb"));
    assert_eq!(found.met.model.as_deref(), Some("NL42"));
    // Another round goes through the browser that is there.
    searching.again();
    wait_until("it is told again", || heard.lock().unwrap().len() == 2);
    assert_eq!(daemon.told(), [format!("browse {NANOLEAF}")]);
    drop(searching);
    let ended = format!("stop {NANOLEAF}");
    wait_until("its browser ends", || daemon.told().last() == Some(&ended));
    assert_eq!(daemon.told().len(), 2);
}

#[test]
fn a_name_is_not_asked_of_one_address() {
    let daemon = MadeUpDaemon::default();
    let sockets = Sockets {
        names: Some(daemon.registry()),
        ..Sockets::default()
    };
    let near = Place::Net(Ipv4Addr::new(192, 168, 1, 7));
    let asked = sockets.search(&Nanoleaf::CARD, &Asked::Only(near), &Arc::default());
    assert_eq!(asked.err(), Some(Trouble::Unsupported));
    assert!(daemon.told().is_empty());
}

#[test]
fn a_program_on_this_computer_is_found_by_its_port_when_it_runs() {
    let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let finder = Finder::new(&Sockets::on_this_computer(Some(port)));
    let found = finder.at(&["openrgb"], &Place::Here).expect("it listens");
    assert_eq!((found.brand, found.place), ("openrgb", Place::Here));
    let elsewhere = Place::Net(Ipv4Addr::new(192, 168, 1, 7));
    assert_eq!(finder.at(&["openrgb"], &elsewhere), None, "only here");
    drop(listener);
    assert_eq!(finder.at(&["openrgb"], &Place::Here), None);
}
