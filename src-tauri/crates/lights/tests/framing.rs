use lights::driver::{Framing, Trouble};
use lights::framing::Messages;

/// One letter and one length byte in front.
fn messages() -> Messages {
    Messages::new(Framing {
        head: 2,
        body: |head| (head[0] == b'M').then_some(usize::from(head[1])),
    })
}

#[test]
fn a_message_is_whole_however_it_arrives() {
    let stream = b"M\x03abcM\x00M\x02de";
    for size in 1..=stream.len() {
        let mut messages = messages();
        let mut cut = vec![];
        for part in stream.chunks(size) {
            messages.feed(part);
            while let Some(message) = messages.cut().unwrap() {
                cut.push(message);
            }
        }
        assert_eq!(cut, [&b"M\x03abc"[..], b"M\x00", b"M\x02de"], "{size}");
    }
}

#[test]
fn a_stranger_is_an_error_and_not_a_wait() {
    let mut messages = messages();
    messages.feed(b"HTTP/1.1 400");
    assert_eq!(messages.cut(), Err(Trouble::Garbled("framing")));
}

#[test]
fn a_length_nobody_means_is_not_waited_for() {
    for body in [|_: &[u8]| Some(usize::MAX), |_: &[u8]| Some(1 << 30)] {
        let mut messages = Messages::new(Framing { head: 1, body });
        messages.feed(b"x");
        assert_eq!(messages.cut(), Err(Trouble::Garbled("framing")));
    }
}
