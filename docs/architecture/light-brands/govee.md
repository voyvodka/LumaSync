# Govee

The documented LAN API and the colour stream inside it, which Govee's desktop program uses and does not
document. The user switches on "LAN Control" in the Govee app first.

**Not switched on in the app yet:** the stream is known from others' tests alone, and most rows of the
model table from one lamp each.

## The wire

- Every lamp answers on port 4002 of this computer, each time from another port of its own. Commands go
  to 4003, the search to 4001. Newer models miss the multicast, so the search is broadcast too.
- The lamp's address is the sender's. The one in the search reply is not read; H6056 and H6076 leave it
  out.
- A stream message is `BB`, length, opcode, data, XOR of all before. **The length has to be the data's
  own.** Firmware drops a frame with a wrong one, shows as many colours as it covers, or ignores it,
  depending on the model.
- Commands closer than 100 to 250 ms are lost, and a frame right after the start of the stream as well.
  A state read within 0.4 s of a command can be the old one. So each command has its gap, is read back
  and is sent again.

## The stream's start and end

- **It is not started again under a picture.** A second start can be seen as a blink on many models.
  Before the first frame a lamp that says it did not take the start gets another. One that says so three
  times is refused, not called lit.
- `status` says whether the lamp is in the stream. Not all firmware answers it. Without an answer the
  picture waits 0.4 s, not longer. **Firmware without `status` gets the start twice:** one that got lost
  would leave the lamp in its own colour, and nothing would say so. Should both get lost, it stays so
  until it is chosen again.
- Such a lamp is asked for its plain state alone while it streams. That shows a power cut of 12 s and more; a
  shorter one leaves it dark until it is chosen again.
- **H6022 answers nothing from the start of the stream to its end** (`mute` in the table), also after a
  crash of the app that started it. When a lamp we still owe its end is silent, `look` ends that stream
  and asks again. This is the one case in which `look` sends an order. **Any answer during the stream
  says that it is out of it**, so a power cut of any length is noticed, whether or not this model knows
  `status`; nobody has said. A person who switches it off cannot be noticed. For a mute model that is not
  in the table and does not know `status`, a power cut cannot either.
- The end is read back, and sent again to a lamp that stays silent: a mute one may not have got it.
  Firmware that never says its mode is told twice.
- A reply with swapped length bytes (`bb 01 00 b2 00 08`, H6008) comes from firmware that renders no
  stream. It is refused.

## What the user had

- A lamp that was off is painted black before it comes on, and gets its own colour back before it goes
  off again: it comes on in the last colour it was given.
- A lamp in white is painted black as well. One owner saw an H6076 take no stream in white, and other lamps
  are said to keep their white LEDs lit under it.
- **A lamp found in our black is given back what it was**, whatever it was at first. It is painted for
  what it shows each time it is opened, so a white chosen in the Govee app while we stream ends in our
  black too. After a crash that black also says that the lamp is still ours, when a power cut or a minute
  without frames has ended the stream and `status` says it is not in one.
- **A person who switches off a lamp we painted finds their colour in it again.** Before it is left alone the
  stream is ended, and a lamp in our black gets its own colour. It is not switched on for that: a lamp takes a
  colour while it is off, as at the start.
- **A white chosen in the Govee app outshines the stream** on firmware that stays in it, so the lamp would be
  called lit while it shows white. It is asked for its state beside `status`, and such a white is a person's.
  It counts only while `status` says that the stream runs: out of it, it may be the white from before. A lamp
  that could not be painted out of its white at the start is not judged by it.
- No other lamp is painted. The API cannot read a scene and shows the last plain colour instead; some
  models go back to the scene when the stream ends, and an order to take a colour would end it for good.
  A scene that ran on a lamp whose last plain colour was a white is lost.
- **A scene does not outlive a locked screen.** The lamp is off then, and one that is off is painted black before
  it is lit again, or it would flash. At the end it has its plain colour.
- **H618A keeps the last picture when its stream ends** (`keeps_picture` in the table). It is painted in
  its own colour, so a scene does not come back on it. After a crash it is taken for ours for an hour if
  its colour is unchanged: out of the stream it looks the same whether our picture is still up or not.
- An Off switches the lamp off first and ends the stream then, or it would show its own colour for half a
  second. A lamp that has to be painted cannot be spared that: its own colour is seen for about 0.4 s.
- A colour that the lamp did not take is still owed. A white is not compared: a lamp keeps the nearest it
  has.
- Brightness is not touched. On several models it dims the stream too.

## The model table

`src/drivers/govee/models.json` has what others have proven per model, each row with its source, so that
a correction is one line. The network never reports a count. A model without one asks the user, who sees
only the last zone lit: that is the one that fails in every known way.

- **A lamp never gets more colours than it takes.** One too many turns an H61F2 or an H70C5 dark, and an
  H6022 drops the frame. The H70C5 has 300 LEDs and takes 44 colours, for its first 44.
- Fewer colours than LEDs are spread in one of two ways. **Only a divisor of the count looks the same in
  both**, so only those are offered (`Look::counts`). Another number is sent as it is, because the strip may have
  been cut to it.
- A lamp shows fewer pictures a second the more colours each has. `pace` holds measured steps. The H6022
  starts at 33 zones and not at its 132, which it shows three times a second.
- The flag after the opcode blends neighbours. H606A takes 10 colours without it, and with it up to 90
  from the other end.
- Values are taken as linear light. H61D3, H612B and H612D were seen to do so. H16C0 corrects them itself
  and gets sRGB.

| Model | Known from | Weak point |
|---|---|---|
| H619A | a capture of the vendor's program, several projects | that program sends 10 blended colours; 20 without blending has no published test |
| H61F2, H6022 | a lamp each, up to and past the count | what blending does |
| H61A0 | a lamp, each LED by itself | its pace, judged by eye |
| H6056 | lamps | what more than 12 colours do is disputed; H6056 may start at either bar |
| H6076 | three lamps, two of which failed at 15 | |
| H618A | two projects | more was not tried |
| H612D | its listed LED count, and one owner who runs 60 | 40 seen to work, 64 dark; the test of 60 is not published |
| H70C5, H606A | one owner each | H606A by webcam |
| H705C | an owner's report: no stream | |

## When a lamp is found and stays silent

That is what a Windows firewall without a rule for UDP port 4002 looks like: the search is answered and
nothing else. Another program that streams to a mute lamp looks the same. `look` says `Unheard` then, and
`Silent` for a lamp without power, which is not found either.

## What only a real lamp can show

- Whether silence ends the stream on H619A, and whether being asked holds it.
- H619A without blending; the curve of every model that is not named above.
- Whether every lamp goes dark when it is switched off in the stream, and takes a colour while it is off.
- Which other models keep the last picture, and whether H618A drops it by itself.
- Whether a lamp answers the search when it is sent to its own address. One that does not is asked through the
  group at each start, once.
- Whether H6022 answers `status` when it is not in the stream, and the search when it is.
- How many frames get lost, and how late the light is. Some units doze between Wi-Fi beacons and answer
  after a quarter of a second.

## Sources

Facts only; no code was taken.

- [govee-toolkit](https://github.com/damient/govee-toolkit), [suffuse](https://github.com/andyed/suffuse),
  [ha-liday-show](https://github.com/gdeboos/ha-liday-show),
  [tv-backlight](https://github.com/literallyJoel/tv-backlight), all MIT.
- [OpenRGB](https://gitlab.com/CalcProgrammer1/OpenRGB), GPL: issue 6071 for H606A.
- [dj-ledfx](https://github.com/anirudhlath/dj-ledfx), [Glim](https://github.com/duudiis/Glim) and
  [PYTHON-BRIDGE](https://github.com/bbuuuiiii04/PYTHON-BRIDGE), without a licence.
- A capture of the vendor's program with an H619A in
  [diyhue_test_files](https://github.com/hendriksen-mark/diyhue_test_files), without a licence.

Bytes in the test: a frame worked out from the layout, and published examples whose sums were worked out again:
red and blue is `BB 00 08 B0 00 02 FF 00 00 00 00 FF`, where the two `FF` cancel and the rest gives `01`.
