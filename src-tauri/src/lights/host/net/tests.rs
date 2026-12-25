//! The network over sockets of this computer.

use std::net::TcpListener;

use lights::driver::ms;
use serde_json::json;

use super::*;
use crate::test_wait::{wait_until, Gate};

static UDP: Card = Card {
    brand: "udp",
    seek: Seek::Ask {
        to: &[To::Broadcast],
        port: 9,
        bytes: b"?",
    },
    wire: Wire::udp(9),
    answers: true,
    apart: Duration::ZERO,
};

/// A length, and as many bytes behind it.
static TCP: Card = Card {
    brand: "tcp",
    seek: Seek::Here,
    wire: Wire::Tcp {
        port: 9,
        framing: Framing {
            head: 1,
            body: |head| (head[0] < 100).then_some(head[0] as usize),
        },
    },
    answers: true,
    apart: Duration::ZERO,
};

fn net(port: u16) -> Net {
    let journal = Arc::new(Journal::in_memory());
    let mut net = Net::on_this_computer(Cables::new(Arc::new(|_| false)), journal);
    net.every_port = Some(port);
    net
}

fn open(net: &Net, card: &'static Card) -> (Box<dyn Way>, Arc<Slot>) {
    let slot = Arc::default();
    let way = net.open(card, &Place::Here, &Setup::default(), &slot);
    (way.expect("a way"), slot)
}

fn heard(slot: &Slot) -> Vec<u8> {
    let mut heard = None;
    wait_until("something is heard", || {
        heard = heard.take().or_else(|| slot.take_heard());
        heard.is_some()
    });
    heard.unwrap()
}

fn answered(slot: &Slot) -> Answer {
    let mut answer = None;
    wait_until("the question is answered", || {
        answer = answer.take().or_else(|| slot.take_answer());
        answer.is_some()
    });
    answer.unwrap()
}

#[test]
fn a_light_hears_what_comes_from_its_own_address() {
    let lamp = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let net = net(lamp.local_addr().unwrap().port());
    let (mut way, slot) = open(&net, &UDP);
    way.send(b"hello", None).unwrap();
    let mut datagram = [0; 16];
    let (length, app) = lamp.recv_from(&mut datagram).unwrap();
    assert_eq!(&datagram[..length], b"hello");
    lamp.send_to(b"here", app).unwrap();
    assert_eq!(heard(&slot), b"here");

    // Another light's ear is at another address.
    let elsewhere: Arc<Slot> = Arc::default();
    let udp = net.socket(None).unwrap();
    let _ear = udp
        .ears
        .joins(Some(Ipv4Addr::new(192, 168, 1, 7)), &elsewhere);
    lamp.send_to(b"again", app).unwrap();
    assert_eq!(heard(&slot), b"again");
    assert!(elsewhere.take_heard().is_none());

    // Once it is let go of, nothing is kept for it.
    drop(way);
    let (_other, other) = open(&net, &UDP);
    lamp.send_to(b"late", app).unwrap();
    assert_eq!(heard(&other), b"late");
    assert!(slot.take_heard().is_none());
}

#[test]
fn a_port_nobody_listens_to_is_no_fault() {
    let free = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = free.local_addr().unwrap().port();
    drop(free);
    let net = net(port);
    let (mut way, slot) = open(&net, &UDP);
    for _ in 0..20 {
        assert_eq!(way.send(b"x", None), Ok(()));
    }
    // The reader is still there for whoever answers.
    let lamp = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let app = net
        .socket(None)
        .unwrap()
        .socket
        .local_addr()
        .unwrap()
        .port();
    lamp.send_to(b"here", (Ipv4Addr::LOCALHOST, app)).unwrap();
    assert_eq!(heard(&slot), b"here");
    assert!(slot.take_fault().is_none());
}

#[test]
fn an_answer_to_a_search_says_where_it_came_from() {
    let lamp = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let net = net(9);
    let slot: Arc<Slot> = Arc::default();
    let searching = net.search(&UDP, None, &slot).unwrap();
    let app = net
        .socket(None)
        .unwrap()
        .socket
        .local_addr()
        .unwrap()
        .port();
    lamp.send_to(b"me", (Ipv4Addr::LOCALHOST, app)).unwrap();
    let mut sight = None;
    wait_until("it is seen", || {
        sight = sight.take().or_else(|| slot.take_sight());
        sight.is_some()
    });
    assert_eq!(sight.unwrap(), (Some(Ipv4Addr::LOCALHOST), b"me".to_vec()));
    drop(searching);
    assert!(net.search(&TCP, None, &slot).is_err());
}

#[test]
fn only_the_local_network_is_written_to() {
    let journal = Arc::new(Journal::in_memory());
    let net = Net::new(Cables::new(Arc::new(|_| false)), journal);
    let opens = |ip: [u8; 4]| {
        let place = Place::Net(Ipv4Addr::from(ip));
        net.address(&place).is_ok()
    };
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
    let net = net(9);
    let fallback = net.socket(Some(port)).unwrap();
    assert_ne!(fallback.socket.local_addr().unwrap().port(), port);
}

/// Answers one connection after the other with these bytes, and gives back what each had asked.
fn server(
    answers: Vec<Vec<u8>>,
    ends: &'static [u8],
) -> (u16, std::thread::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let thread = std::thread::spawn(move || {
        let mut asked = vec![];
        for answer in answers {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = vec![];
            let mut bytes = [0; 1024];
            while !request.windows(ends.len()).any(|end| end == ends) {
                let length = stream.read(&mut bytes).unwrap();
                request.extend_from_slice(&bytes[..length]);
            }
            // A light that is no longer listened to closes the connection.
            let _ = stream.write_all(&answer);
            asked.push(String::from_utf8(request).unwrap());
        }
        asked
    });
    (port, thread)
}

fn http(status: &str, head: &str, body: &str) -> Vec<u8> {
    let length = body.len();
    format!(
        "HTTP/1.1 {status}\r\n{head}Content-Length: {length}\r\nConnection: close\r\n\r\n{body}"
    )
    .into_bytes()
}

#[test]
fn a_question_carries_the_saved_login_and_brings_back_json() {
    let long = "x".repeat(LONGEST_ANSWER + 1);
    let (port, server) = server(
        vec![
            http("200 OK", "", r#"{"on":true}"#),
            http("401 Unauthorized", "", "no"),
            http("302 Found", "Location: http://192.168.1.1/\r\n", ""),
            http("200 OK", "", &long),
        ],
        b"\r\n\r\n",
    );
    let net = net(9);
    let (mut way, slot) = open(&net, &UDP);
    let secret = Secret("abc-1".to_string());
    let mut ask = |request: &Request, secret| {
        way.ask(request, secret, slot.asks());
        answered(&slot)
    };
    let state = Request::get(port, "/api/{token}/state").with("X-Login", "of-the-session");
    assert_eq!(ask(&state, None), Err(Trouble::NeedsPairing));
    assert_eq!(
        ask(&state, Some(&secret)),
        Ok((200, Some(json!({ "on": true }))))
    );
    let refused = ask(&Request::get(port, "/"), None);
    assert_eq!(refused, Ok((401, Some(Value::Null))));
    let redirect = ask(&Request::get(port, "/"), None);
    assert_eq!(redirect, Ok((302, Some(Value::Null))), "it is not followed");
    assert_eq!(ask(&Request::get(port, "/"), None), Ok((200, None)));
    let asked = server.join().unwrap();
    assert!(asked[0].starts_with("GET /api/abc-1/state HTTP/1.1"));
    assert!(asked[0].to_lowercase().contains("x-login: of-the-session"));
    assert!(!format!("{secret:?}").contains("abc"));
}

#[test]
fn a_login_that_leads_somewhere_else_is_not_sent() {
    for bad in ["", "../x", "a/b", "a?b", "a b"] {
        let secret = Secret(bad.to_string());
        assert!(filled_in("/api/{token}", Some(&secret)).is_err(), "{bad:?}");
    }
    assert_eq!(filled_in("/json", None), Ok("/json".to_string()));
}

#[test]
fn a_line_of_json_goes_both_ways_over_a_connection_of_its_own() {
    let (port, server) = server(vec![b"{\"id\":1}\r\n{\"id\":2}\r\n".to_vec()], b"\r\n");
    let net = net(9);
    let (mut way, slot) = open(&net, &UDP);
    way.ask(&Request::line(port, json!({ "a": 1 })), None, slot.asks());
    assert_eq!(answered(&slot), Ok((200, Some(json!({ "id": 1 })))));
    assert_eq!(server.join().unwrap(), ["{\"a\":1}\r\n"]);
}

#[test]
fn two_lights_of_one_program_share_a_connection_and_both_hear_its_end() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let net = net(listener.local_addr().unwrap().port());
    let ((mut one, first), (mut two, second)) = (open(&net, &TCP), open(&net, &TCP));
    let (mut program, _) = listener.accept().unwrap();
    assert!(Arc::ptr_eq(one.turns(), two.turns()));
    one.send(b"a", None).unwrap();
    two.send(b"b", None).unwrap();
    let mut got = [0; 2];
    program.read_exact(&mut got).unwrap();
    assert_eq!(&got, b"ab");

    // In pieces that end in the middle of a message.
    program.write_all(&[2, 7]).unwrap();
    program.write_all(&[8, 1, 9]).unwrap();
    for slot in [&first, &second] {
        assert_eq!(heard(slot), [2, 7, 8]);
        assert_eq!(heard(slot), [1, 9]);
    }
    // Not its protocol: out of step for good.
    program.write_all(&[200]).unwrap();
    for slot in [&first, &second] {
        wait_until("its end is told", || {
            slot.take_fault() == Some(Trouble::Garbled("framing"))
        });
    }
    assert_eq!(one.send(b"a", None), Err(Trouble::Gone));
    let (mut again, _) = open(&net, &TCP);
    assert_eq!(again.send(b"a", None), Ok(()), "a new one is made");
}

#[test]
fn a_program_that_does_not_run_is_silent() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    let slot = Arc::default();
    let opened = net(port).open(&TCP, &Place::Here, &Setup::default(), &slot);
    assert_eq!(opened.err(), Some(Trouble::Silent));
}

#[test]
fn lights_of_a_program_that_does_not_answer_share_one_try_and_hear_an_off_meanwhile() {
    use lights::driver::End;
    use lights::life::Want;

    use crate::lights::host::Wish;

    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    let gate = Gate::default();
    let mut net = net(port);
    net.connects = gate.clone();
    let slots: [Arc<Slot>; 3] = Default::default();
    let wish = |want, turn| Wish {
        want,
        turn,
        source: 1,
        pressed: false,
    };
    let opens = |slot: &Arc<Slot>| {
        let opened = net.open(&TCP, &Place::Here, &Setup::default(), slot);
        opened.err()
    };
    let waiting = || {
        let lines = lock(&net.lines);
        let line_at = lines.values().next().map(Arc::clone);
        drop(lines);
        let making = line_at.and_then(|at| lock(&at).making.clone());
        making.map_or(0, |making| lock(&making.0).waiting.len())
    };
    std::thread::scope(|scope| {
        let lights = slots.each_ref().map(|slot| {
            slot.wish(wish(Want::Lit, 1));
            scope.spawn(|| opens(slot))
        });
        wait_until("all of them wait", || waiting() == 3);
        slots[1].wish(wish(Want::Left(End::Dark), 2));
        let [one, off, other] = lights;
        assert_eq!(off.join().unwrap(), Some(Trouble::Cancelled));
        assert!(!gate.has_opened());
        gate.open();
        for light in [one, other] {
            assert_eq!(light.join().unwrap(), Some(Trouble::Silent));
        }
    });
    assert_eq!(gate.came(), 1, "each made a try of its own");
}

#[test]
fn a_hid_device_has_no_way_yet() {
    static HID: Card = Card {
        brand: "hid",
        seek: Seek::ByHand,
        wire: Wire::Hid { feature: false },
        answers: true,
        apart: ms(0),
    };
    let slot = Arc::default();
    let opened = net(9).open(&HID, &Place::Here, &Setup::default(), &slot);
    assert_eq!(opened.err(), Some(Trouble::Unsupported));
}
