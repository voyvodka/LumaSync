//! The app is killed while a light is lit, for real: another process of this test program lights a lamp
//! on this computer and is ended without a word. What it had written down puts the lamp back.

use std::net::{Ipv4Addr, UdpSocket};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use lights::driver::{ms, Before, Card, Driver, End, Frame, Heard, Link, Look, Met, News, Out};
use lights::driver::{Outcome, Seek, Setup, Wire};
use lights::life::Want;
use lights::light::Rgb8;

use super::super::slot::Wish;
use super::super::time::RealTime;
use super::super::{
    Cables, Host, Hosted, Journal, Key, LightSpec, Net, Place, Sockets, JOURNAL_FILE,
};
use super::fakes::{picture, Lamp, Toy};
use crate::test_wait::wait_until;

const FOLDER: &str = "LUMASYNC_TEST_KILLED_FOLDER";
const LAMP: &str = "LUMASYNC_TEST_KILLED_LAMP";

/// The toy lamp over a real socket, on whatever port the system had free.
struct Lamps;

/// The port goes in as the card's own is fixed.
static PORT: std::sync::OnceLock<u16> = std::sync::OnceLock::new();

impl Driver for Lamps {
    const CARD: Card = Card {
        brand: "toy",
        seek: Seek::ByHand,
        wire: Wire::udp(1),
        answers: true,
        apart: ms(0),
    };
    type Light = Rgb8;
    type Session = ();

    fn met(answer: &[u8]) -> Option<Met> {
        Toy::met(answer)
    }

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<()>> {
        let mut look = Toy::look(link, setup)?;
        look.port = PORT.get().copied();
        Ok(look)
    }

    fn enter(link: &mut dyn Link, now: Option<&Before>, session: &mut ()) -> Outcome<()> {
        Toy::enter(link, now, session)
    }

    fn frame(session: &mut (), frame: &Frame<Rgb8>, out: &mut Out) {
        Toy::frame(session, frame, out);
    }

    fn check(session: &mut (), out: &mut Out) {
        Toy::check(session, out);
    }

    fn heard(session: &mut (), heard: &Heard) -> News {
        Toy::heard(session, heard)
    }

    fn leave(
        link: &mut dyn Link,
        before: Option<&Before>,
        session: Option<&mut ()>,
        end: End,
    ) -> Outcome<()> {
        Toy::leave(link, before, session, end)
    }
}

fn lights_the_lamp(folder: PathBuf, want: Want) -> (Host, Arc<Hosted>) {
    let journal = Arc::new(Journal::at(folder.join(JOURNAL_FILE)));
    let cables = Cables::new(Arc::new(|_| false));
    let sockets = Sockets::on_this_computer(PORT.get().copied());
    let net = Net::new(cables, Arc::clone(&journal), sockets);
    let (time, changed) = (Arc::new(RealTime::new()), Arc::new(|| ()));
    let host = Host::over(time, Arc::new(net), journal, changed);
    let light = host
        .start::<Lamps>(LightSpec {
            id: "lamp".to_string(),
            brand: "toy".to_string(),
            place: Place::Net(Ipv4Addr::LOCALHOST),
            identity: None,
            plug: None,
            key: Key::none(),
            setup: Setup::default(),
        })
        .expect("a thread");
    let wish = Wish {
        want,
        turn: 1,
        source: 1,
        pressed: false,
    };
    host.wish(&[("lamp", wish)]);
    (host, light)
}

/// The process that is killed. It does nothing in a run of its own.
#[test]
#[ignore = "started by `a_process_that_is_killed_leaves_word_of_what_its_light_was`"]
fn lights_a_lamp_until_it_is_killed() {
    let (Ok(folder), Ok(lamp)) = (std::env::var(FOLDER), std::env::var(LAMP)) else {
        return;
    };
    let _ = PORT.set(lamp.parse().expect("a port"));
    let (_host, light) = lights_the_lamp(folder.into(), Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    // Ends by itself only if nobody comes to end it.
    std::thread::sleep(Duration::from_secs(120));
}

struct Folder(PathBuf);

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn a_process_that_is_killed_leaves_word_of_what_its_light_was() {
    let folder = std::env::temp_dir().join(format!("lumasync-killed-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&folder).unwrap();
    let folder = Folder(folder);
    let socket = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = socket.local_addr().unwrap().port();
    let _ = PORT.set(port);
    let lamp = Arc::new(Mutex::new(Lamp::new("a", 9)));
    let over = Arc::new(AtomicBool::new(false));
    let own = socket.try_clone().unwrap();
    let thread = {
        let (lamp, over) = (Arc::clone(&lamp), Arc::clone(&over));
        std::thread::spawn(move || {
            let mut datagram = [0; 256];
            while !over.load(Ordering::SeqCst) {
                // Windows reports a sender that has gone in here.
                let Ok((length, from)) = socket.recv_from(&mut datagram) else {
                    continue;
                };
                if length == 0 {
                    continue;
                }
                let answer = lamp.lock().unwrap().hear(ms(0), &datagram[..length]);
                if let Some(answer) = answer {
                    let _ = socket.send_to(&answer, from);
                }
            }
        })
    };
    let mut app = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "lights::host::tests::killed::lights_a_lamp_until_it_is_killed",
            "--ignored",
        ])
        .env(FOLDER, &folder.0)
        .env(LAMP, port.to_string())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    wait_until("the other process has lit the lamp", || {
        lamp.lock().unwrap().shows == [200; 6]
    });
    app.kill().unwrap();
    app.wait().unwrap();
    assert!(lamp.lock().unwrap().streams, "nobody has put it back yet");

    let (host, _) = lights_the_lamp(folder.0.clone(), Want::Left(End::PutBack));
    wait_until("the next run puts it back", || {
        let lamp = lamp.lock().unwrap();
        !lamp.streams && lamp.shows == [9; 6]
    });
    host.quit(Duration::from_secs(5));
    let left = Journal::at(folder.0.join(JOURNAL_FILE));
    assert!(left.owed("lamp").is_none());
    over.store(true, Ordering::SeqCst);
    let _ = own.send_to(&[], (Ipv4Addr::LOCALHOST, port));
    thread.join().unwrap();
}
