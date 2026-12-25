# Art-Net

From the standard, [Art-Net 4](https://art-net.org.uk/downloads/art-net.pdf), document revision 1.4dp.
Art-Net™ Designed by and Copyright Artistic Licence. The standard asks for that sentence in the user guide
of every product that uses it. **The brand is not offered before that sentence stands in the README or in
the app.**

Set up by address, first universe and count.

- To one address only. The standard allows no broadcast of colours.
- 170 pixels to a universe, 128 where each has a white LED; a pixel is never split, and the length is
  even. Universes go from 0 to 32767. **Without a choice the first is 1,** as with sACN and WLED: the
  standard gives up 0, but AWTRIX and many controllers still start there, so the user is asked.
- The count of the packets goes from 1 to 255. 0 would switch it off. **A session begins with 1, 86 and 171:**
  a node that still has the last session's count and drops what is a little behind it, as with sACN,
  would stay dark for some seconds after Off and On. One of three this far apart always gets through.
- **A node is asked whether it is there.** The standard wants a poll every 3 s and gives an answer up to a
  second. That finds nodes, names them by their MAC, notices one that lost its power, and confirms an Off.
  A poll to one address has to name a range of universes; ours is all of them, so a wrong first universe
  does not make a node look dead.
- **Many controllers answer no poll and get their light all the same.** The user typed where they are. For
  those nothing can be confirmed, which is why the card says `answers: false`.
- 44 frames a second, the rate of DMX, unless the node says it takes more; then at most 60. A changed
  picture goes out three times, a still one every 900 ms.
- **The end is black, also when the light is given back.** The protocol has no end, and a node repeats its
  last picture for good. No more slots than the layout has: the rest of a universe may be somebody else's.
- No ArtSync. After the first one a node waits for the next for four seconds.
- In a search only a node with an output counts. Consoles and visualisers answer too, and a WLED, which
  says so in its report, is found and driven as WLED.

## Limits

- Answers go to port 6454 of this computer, whatever port asked. Another Art-Net program there may hold
  it; then nothing is confirmed and the light still works.
- We ask and do not answer, so consoles do not see this computer.
- **Two things are not as the standard wants them.** A product that polls should carry a registered maker's
  code; ours says 00FF, "unknown", as other open senders do, because LumaSync has none. And a controller is
  not to send to a universe that no node lists; we send all the same, because the user typed the address
  and many controllers answer no poll.
- A node that hears a second sender mixes the two, by the brighter value or by the later one, until one has
  been away for ten seconds. It says so in its answer; nothing is done with that yet.
- **A first universe that no answer lists is pointed out** (`Look::hint`), and the light is sent to all the same:
  some controllers take more than they list, so it is no proof. A node with more than four outputs sends
  several answers, and all of them are read.

Only a real one shows how far a picture over several universes tears, whether controllers take 60 a second
as they say, and what a cheap one does with the poll.

Known receivers: WLED (`wled00/e131.cpp`, b4f92db) drops a poll under 16 bytes in version 16.0.0 and goes
back to its own picture after a timeout; AWTRIX NG (8137cee) starts at universe 0 and goes back to its apps
after five seconds.

The bytes in the tests: header and padding as in the tests of
[hypercolor](https://github.com/hyperb1iss/hypercolor) (Apache-2.0, f0989eb), worked out again from the
standard's table. The reading of an answer was also tried on one captured by others from OLA 0.10.9. No code
was taken.
