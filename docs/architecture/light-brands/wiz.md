# WiZ

JSON over UDP 38899, without a session. One colour. WiZ documents nothing; the facts come from
[pywizlight](https://github.com/sbidy/pywizlight) (MIT) and its issues.

- **What has no colour gets no order.** The search finds sockets, fans and white bulbs too. The module
  name tells them apart, `ESP10_SOCKET_06` from `ESP01_SHRGB_03`, and an order for a colour could switch a
  socket on. The oldest firmware has no name; there only a bulb that reports a colour is taken.
- Ten frames a second. Nobody has measured a safe limit.
- A frame is the colour at full strength with the brightness beside it, so a dark tone keeps its hue. A
  bulb has a lowest brightness, 10 percent or what `getModelConfig` says. **Below it the colour gets
  darker instead**; else a dark film would stay at a tenth of full light. Whether the two multiply on the
  bulb as they do here has not been seen.
- **Black is colour 0 at the lowest level, not an off.** An off that the bulb reports is then a person's,
  and firmware 1.39.1 stopped answering after an off on twelve of twelve bulbs ([issue
  222](https://github.com/sbidy/pywizlight/issues/222)). That firmware is never switched off, and a bulb
  that was off on it does not get its colour back. Whether the lowest level is dark enough has not been
  seen.
- Newer firmware refuses unsigned orders with `-32602` or `-32605` until the user allows local control in
  the WiZ app: Settings, Security, "Allow all controls". So the bulb is told what it already shows before
  the first frame: nobody sees that, and a bulb that refuses says so before it counts as lit. Signing
  needs the home's key and the time of day, and a driver has neither.
- **A bulb reports the light it is not in as zeros,** and those are not sent back: a `temp` of 0 is
  outside what a bulb takes, and it would answer with the same `-32602` as a locked one. Only a scene, a
  white or a colour is put back.
- **A bulb on the day's schedule** ("Rhythm" in the WiZ app) reports the scene of the hour and a
  `schdPsetId`. That scene by itself would end the schedule, so the bulb gets scene 1000 back, the number
  pywizlight has for it, without a speed or a brightness: those are the schedule's. If the bulb refuses it,
  it gets the scene of the hour, and the schedule has to be started again in the app. No recording
  of a bulb's answer to 1000 was found.
- **`-32602` is also what a single order gets that the bulb does not take.** So when it refuses what it says
  it shows, a colour is tried once, and only if that is refused too the user is told to allow local control.
  The answers have no number: until 400 ms pass without one, the next order waits.
- A scene or an off while we stream is a person, unless the bulb left more than three orders without an
  answer just before: a bulb that had no power wakes in a light nobody chose. A choice made while the
  picture moves is painted over by the next frame.
- **The end begins with a wait** until 400 ms have passed without an answer. The yes to the last frame has no
  number either, and stood for an order that was lost: the bulb kept the film's last colour, and the app
  threw away what was saved.
- After an off the bulb comes back in the last colour it was given, so it is given the user's first. The
  off is read back, because a yes has no number and a late one looks like any other.
- **A bulb switched off in its own app keeps our last colour,** and comes back in it. It would take a colour to
  change that, and one that a colour switches on would light up a dark room. Once a bulb has shown that it
  stays off, it can get the user's back then as well.

**Left out.** Gradient lamps and strips take up to twelve runs of colour in a scene of their own
(`sceneId` 258). That was tried on one model, never as a stream, and a mode saved under that number in the
app wins. They light in one colour. **The user's gradient is lost:** the lamp reports scene 258 and never its
steps, so only the number can be sent back. What the lamp then shows, or whether it refuses, is not known. If
it refuses, it stays in the last colour of the film until something is chosen in the app.

A lamp with two heads gets one colour on both; what was different between them is not put back.

**Bytes in the tests:** the order and the state on a schedule in pywizlight's README, and the bulb state and
module names of its tests.

**Only a real bulb shows** a safe rate, how dark the lowest level is, whether a colour alone switches on a
bulb that is off, what it shows after a power cut, and whether it takes scene 1000 and 258 back. The checks
run with both answers to the third and the last.
