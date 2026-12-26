# Yeelight

Lamps that list `udp_sess_new` in their search reply. Written from the maker's inter-operation
specification and its UDP supplement, which lies in
[Yeelight-Chroma-Connector](https://github.com/Yeelight/Yeelight-Chroma-Connector) (BSD-3). The user
switches on "LAN Control" in the Yeelight app first.

- **Three ways to one lamp.** Frames go to UDP 55444 with a session's token. The lamp answers only the
  session's own messages there, so orders that matter and every question go to TCP 55443, one line of JSON
  each. What the lamp can do is in its search reply and nowhere else, so `look` searches for it again.
- The list decides the order: `set_scene`, or `bg_set_scene` for a lamp with a light at its back. That
  one is then streamed to, read and put back; the front stays as it is. A lamp that lists no colour, a white
  ceiling light, is refused: `set_scene` alone does not mean colour.
- A lamp without the session is refused as `Unsupported`. The older way, in which the lamp connects back
  to the computer, needs a hole in the firewall and is left out.
- Twenty frames a second. One lamp answered thirty and lost half of forty. TCP takes about sixty orders a
  minute; one question every 5 s stays far below.
- A colour has no brightness of its own, so it goes at full strength with the brightness beside it.
- **A colour at the back without `bg_set_scene` is refused.** `bg_set_rgb` has no room for a brightness. The
  maker's own program sends it the dark colour as it is, and [OpenRGB](https://openrgb.org) and the light bar
  below say a lamp shows only its hue: a dark film would light the wall. `bg_set_bright` beside each colour
  would be forty orders a second, and the bar ignores a brightness that follows a frame. No recorded lamp
  lists the session and the colour without the scene. If one is found, it has to be measured first.
- **A lamp forgets its session** without power, or when a fifth one pushes it out, and then drops frames
  without a word. After three "still here?" without an answer from a lamp that answers over TCP the
  session is opened again.
- For about a second after a frame the light bar says yes to an order and does nothing. `leave` waits that
  out for every lamp, and reads back whether it is on.
- **A flow that ran before is started again** from `flow_params`: how often, what then, and steps of four
  numbers. It is asked alone and only while one runs, since older lamps were reported to have trouble with
  the question. A lamp that then stays off gets its plain colour, and so does one that refuses its own flow:
  the maker does not say how `flow_params` is written. One other project reads it in this order, and no
  recorded answer was found.

A lamp that is switched off in its app comes on again with the next frame, because a scene switches it on;
over a still picture that takes up to a second, and if it is asked in that time it is left off. If it does
stay off, it is left alone too, and keeps the last colour of the film: a colour in a scene is the only one it
takes for sure, and a scene switches it on. "Still here" is answered by a lamp that is off as well, so only
the answer about the power counts.

**The two halves of the light bar are left out on purpose.** `set_segment_rgb` colours left and right, but
carries no brightness: [measured on one](https://github.com/r1st0r/yeelight-ambilight) (no licence, facts
only), the bar shines at full strength whatever the picture, and ignores brightness for a second after
each frame. A dark film would light the wall. `bg_set_scene` has one colour and dims.

**The Cubes are refused**, and so is any lamp that lists `update_leds`. One author's Cube Lites
([yeelight-cube-lite](https://github.com/max-src/yeelight-cube-lite), MIT) stopped within 100 minutes at
five frames a second and had to be unplugged; two a second ran for hours, which is no picture that follows
a screen. The Cube Matrix shows its UDP frames late.

**Bytes in the tests:** the maker's own frame, and the search reply of a bulb from the tests of
[yeelight-control](https://github.com/Artiom-Karimov/yeelight-control) (MIT by its `package.json`), with
another address and id.

**Only a real lamp shows** whether bulbs and strips really stream: so far others have shown it on a light
bar and the Cubes, and bulbs and strips only advertise it. Also how dark colour 0 at one percent is,
whether a lamp takes its own flow back, and whether it answers the search when it is sent to its own address: if
not, each start asks the group once.
