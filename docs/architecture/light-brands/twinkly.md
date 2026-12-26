# Twinkly

Described by the community in [xled-docs](https://xled-docs.readthedocs.io/) (MIT): HTTP for the login and
the mode, UDP 7777 for frames. Twinkly documents nothing. How a real string answers is in the recordings
of [xled](https://github.com/scrool/xled) (MIT).

Facts from [LedFx](https://github.com/LedFx/LedFx) (GPL, no code taken): which products cannot be lit; that a
stream ends in `movie`; the unit of the uptime in each generation; a new login at 95 % of the old one's life;
that some firmware says a frame rate of 1; and which firmware families are of the first generation. **That
list, A B C D E H J K, rests on this one source.** [hypercolor](https://github.com/hyperb1iss/hypercolor)
names only D. If a letter is wrong its lights get version 1 frames and stay dark.

## The login

- A login gives a token that is a header of each request and part of each frame. It lives as long as the
  session and is not the user's secret.
- **One login at a time.** Ours signs the vendor's app out, and its login ends ours: a refused question
  while we stream is another app. Home Assistant's integration signs in again by itself within about half
  a minute, so the two cannot share a string. The user has to be told before adding one.
- A restart forgets the login too, so the uptime is asked before that is believed. It has to have grown by
  the time that passed since the last look, not only to be larger: else a second power cut shortly after
  the first is taken for a person. The first generation counts it in seconds, later ones in milliseconds.
  Lights that do not tell it count as taken, while we stream and at the end.
- **A login runs out,** after four hours or what the answer says. At 95 % of that the session is opened
  again, which holds the picture for about a second. The driver has no clock and counts its questions. An
  Off that comes later signs in again. The questions begin with the first picture, and that can come long
  after the login, or the computer sleeps. So a login can end before its count does. The uptime then says
  that it had run out, and the session is opened again: nobody took the lights.
- At the end a refused login is looked into as well. If another app has the lights by now nothing is put
  back, because that would sign it out. An Off is the user's own wish and signs in once more.
- What cannot be lit one by one is refused before the login: Pro, Plus, Lightwall and the music dongle by
  their product code, gold and silver and the edition of 2018 by their colours. The order of those is not
  known. Too many lights for the firmware are refused before it too, because the vendor's app is what updates
  them. By the description the firmware is told without a login; if a light wants one, it is asked after it.

## Frames

| Version | Taken by | Head | Limit |
|---|---|---|---|
| 1 | the first generation | `01`, token, number of lights | 255 lights |
| 2 | the second, before firmware 2.4.14 | `02`, token, `00` | one datagram |
| 3 | from 2.4.14 | `03`, token, `00 00`, part | 900 bytes a part |

- The family in `gestalt` and the firmware decide. Most lights of the first generation name no family. The
  whole name counts: "AB" is a family of its own that takes version 3
  ([lightbox](https://github.com/asktree/lightbox), facts only).
- **Version 2 cuts nothing, so past 487 lights (365 with white) the network would.** Such a string is
  asked to be updated.
- With a white light in each, white goes first on the wire.
- A frame has every light of the string, black past the layout's end. A shorter one is not shown.
- The lights say their own frame rate, and long strings a low one. Some firmware says 1; that and no
  answer are taken for 20.

## Places

If the user has mapped the lights with the phone, the map gives each its place, else the string is a
chain. A count set by hand makes it a chain too. **The map has no size:** each axis is stretched on its
own, two wide and one high, whatever the light measures. It is passed on as two metres by one and as
not to scale (`Look::to_scale`), so that the user can stretch it. A map in three dimensions is seen from the front. The app
reads no answer over 64 kB, so a string of far more than a thousand lights stays a chain.

## The end

- The mode, the number of the effect and the brightness come back. Below full brightness the lights are
  set to 100 while we stream, after the mode, so that their own picture does not flash. Asked for an
  `effect_id` real firmware answers with a `preset_id`; both are read.
- **A press on the button leaves our full brightness behind.** Our login still counts then, so the driver's last
  word is to ask the brightness and set the user's own. If it is no longer 100, somebody has chosen it and it
  stays. When another app has signed in we cannot do that, and the lights stay at 100 until they are dimmed
  there.
- When the stream stops they fall back to `movie` by themselves. That mode while we stream is a lost
  session, any other is a person, at the button for instance. After a crash `movie` may be ours or the
  user's, so `streaming` says neither.
- Lights that never had a movie refuse that mode with 1104 and get `effect`.

**Bytes in the tests:** the frames of all three versions that xled's tests expect, for the token of a
recorded login; and eight places of a recorded map.

**Only a real string shows** which firmware takes which version, how long it waits for a frame before its
movie, whether a part that got lost holds back the frame, and the highest rate. Also whether it
answers the search when it is sent to its own address; if not, each start asks the group once. A string in a Twinkly
group has not been looked at, and neither has a saturation the user has turned down.
