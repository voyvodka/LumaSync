# sACN (E1.31)

From the standard, [ANSI E1.31-2016](https://tsp.esta.org/tsp/documents/docs/E1-31-2016.pdf). Set up by
address, first universe and count.

- 170 pixels to a universe, 128 where each has a white LED; a pixel is never split. One light may span
  several, counted from the first one the user typed: 1 to 63999.
- **A session begins with the counts 1, 86 and 171, then goes up by one.** A receiver that does not know the
  end still has the last session's count and would drop a new picture for up to 2.5 s; one of three
  this far apart always gets through. The standard asks for steps of one, and its rule for receivers
  allows a jump after a reset.
- Each universe gets one packet of each picture, so one count serves as the count of each. A receiver drops
  a packet up to 19 behind the newest, so the end goes on counting: three packets with the "terminated"
  bit, for each universe.
- **Those three have no colours,** only the start code. The standard says to ignore colours beside that
  bit, and receivers that do not know it would show them: the first pixel of each universe turned black.
- **Black goes before them when the light is given back.** The protocol cannot say "as you were", and a
  receiver without a picture of its own would hold our last one for good. One that has its own shows it
  after its timeout, as before.
- No more slots than the layout has: the rest of a universe may be somebody else's.
- Not above 44 frames a second. A changed picture goes out three times, a still one every 900 ms.
- The sender's id is the installation's, so a receiver can tell two computers apart.

## Limits

- It cannot be found and cannot answer; the address is the identity, and a dead one looks like a working
  one. Any answer is noise.
- The standard also asks a source to announce its universes every 10 s; that is left out, as no receiver
  met so far needs it. So is the synchronisation packet: a receiver that has seen one waits for the next,
  and few read it at all.
- **WLED** (`wled00/e131.cpp`, b4f92db) ignores the end and lets go after its own timeout. It is better
  driven as WLED.
- **ESPHome**'s `e131` (e0154eee) ignores it too unless `arbitrate_sources` is set, and then holds the
  last picture. Its `gamma_correct` is 2.8 unless set to 1, which makes our picture too dark, and its RGB
  mode lights a white LED on top. [`ddp.md`](ddp.md) has its better way in.
- **Hyperk** reads raw colours on this port, not sACN. It takes DDP.

Only a real one shows whether a controller wants multicast, which is not sent, and how far a picture over
several universes tears.

The bytes in the tests: a full universe from the tests of the
[`sacn`](https://github.com/RustLight/sacn) crate (MIT or Apache-2.0, 049139a), which names appendix B of the
2018 edition as its source, and a packet of two pixels worked out by hand from the table. Appendix B of the
2016 edition, the one read here, prints other lengths (727D, 7257, 720D); they do not fit its own table. The
crate also ends a stream with the start code alone. No code was taken.
