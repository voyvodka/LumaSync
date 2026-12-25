# Beelight and Lytmi

USB strips with an Artery chip, `2E3C:5740`, 500 000 baud. Facts from
[BuzzLight](https://github.com/TylerBuza/BuzzLight) (MIT, tried on one strip of 75 LEDs),
[signalrgb-beelight](https://github.com/drungrin/signalrgb-beelight) (GPL, facts only) and Soulight (no
licence, facts only), all written from the maker's program.

- `55 AA 5A`, the length low byte first, then the sum of the rest, the key's length XOR `31`, the key, and
  the message XOR the key. The key stands in front of what it hides, so it protects nothing and is always
  the same here.
- **The id is the chip maker's.** An oscilloscope, a radio and flight controllers carry it too. Only a port
  the user chose is asked, and only one that answers in this format is sent an order.
- It says how many LEDs it has, and a frame names all of them. **The first colour is the far end's**, so the
  layout is turned round: LED 1 is the one at the cable, as on every other strip.
- **A beat every 150 ms keeps it ours.** Without one it goes back to its own effects. It is the answer to a
  question the strip asks, and is sent without waiting for one.
- The brightness has been seen to drop by itself, so it is said again every 600 ms. The mode is said every
  5 s, for a strip that was away and came back.
- On the way in it is dimmed to nothing before it is switched on, and stays so until a black picture has
  replaced the one it remembers. Else that one flashes.
- **Answers carry no number**, and the one to every order is the same. At the end the driver waits until
  older ones have passed.
- **It talks unasked**: it asks for beats, and has been seen to send empty messages while idle. So an order
  is said again after a time, and not after a silence that may never come. One real strip lost its first
  answer about the PC mode after the port was opened.
- After an Off it is switched off: a black picture would last only as long as the beat. When its light is
  to come back it does so by itself.
- **Every end sets full brightness.** It dims its own effects too and is remembered, so a strip whose way
  in was cut short would look broken without the app. After an Off it is set when the strip is dark already;
  BuzzLight also sends it to a strip that is off. The same when the cable was pulled on the way in: plugged in
  again, the strip is opened for that even when it is not wanted.

It cannot be asked for its brightness or whether it was on, so both are changed for good: full brightness,
and on.

The bytes in the test are from the tests of BuzzLight.

Only a real one shows most of this: whether both kits count their LEDs from the far end, how long it waits
for a beat, how often it talks while idle, whether saying the mode again flickers, whether it stays off
without a beat, and whether it needs RTS too: BuzzLight raises both lines, the app only DTR.
