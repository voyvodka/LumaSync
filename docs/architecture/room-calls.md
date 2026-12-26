# The rooms and the lights, for a program outside the editor

`src/features/room-calls/` answers one call at a time, as JSON in and JSON out: it reads the rooms, tries a change of
them, and makes it. It reads and sets the lights too. `answerCall` is the only way in. Nothing in the app imports it yet, so it is in no bundle; what comes
to call it loads it with `import()`, so that neither the start of the app nor the 3D room carries it.

## What a room is called by

- **In metres of the room, and never in the units it is stored in.** `x` runs right along the front wall, `y` away from
  it, a place is the middle of a thing, and a `turn` is where its front looks: 0 to the back wall, 90 to the left. A
  stored rotation means a different front for a desk than for a sofa (`backTurn`), a third for the screen and a fourth for
  a Hue lamp, and none of that leaves `describe.ts`.
- **A room is described as it is drawn,** from the models the 3D view reads (`classifyFurniture`, `screenHold`,
  `drawnStripPath`, `pictureDrawn`). A piece that names no model is the one it looks like, and a height nobody set is the
  model's own.
- **A Hue lamp of several zones is one lamp,** as the room shows it (`inLamps`), though the file has a record for each:
  one id, the middle of its zones, and as its `turn` the way it lies from the first zone to the last, counted as a beam's.
  One that shines to one side has where it shines as its turn, like any other.
- **`seen` is `roomVersion`.** A change carries the one it was worked out from, and is refused as `changed` for another.
- **Ids say nothing of the machine.** A lamp's is a hash of the bridge's key for it, by its first zone whichever of them
  is asked for; a strip's light is the saved strip.
  Ports, addresses, the area and floor plans are left out, and so is a strip that is only drawn: it is of no light.
- **One table has the words** (`kinds.ts`): sizes, tones and what stands on what are the library's own, and a test fails
  when the library gains a model with no word.

## A change

- **A trial and the change are one piece of code** (`carryOut`). The changes of a call are done in order on a copy of
  the room, each settled by the editor's own reducer; what differs in the end is written as one patch, so a call is one
  step to undo. The answer is read from that patch laid over the room once, as the writer does it.
- **New ids come from what was asked** (`idFrom`): from `seen`, or from the caller's own word for a new room. The trial so
  gives the ids that the change will, and the same word again finds the room it made instead of making a second one.
- **The work is done before the write's turn, not in it.** A full room and a hundred changes take long enough to be seen,
  so the page gets its turn between two changes (`Pace`), and a call that works too long is given up whole. At its turn the
  write only looks whether the room is still the very one the work was done on; if the bridge or a port changed it
  meanwhile, the work is done again. The answer has to fit a message before anything is written.
- **The lamps are under the bridge's numbers of now** (`roomsNow`). A record is found by its number, and one under an old
  number is another lamp's: putting a lamp there took that one's place away. A reading call lays the numbers over what it
  read and writes nothing; before a change they are asked for anew and go into every room first, as when the editor opens
  (`takeLightsFromOutside`). That is nobody's edit.
- **A lamp of several zones is set whole,** through the functions the hand and the card use, and written back to every
  record (`withSegments`). It is turned first and then put with its middle at the place; the walls, the edge of its cube
  and an inner wall bring all of it in by one step (`lightInside`), and where the room has no place for it so, the change
  is refused. Said again as it was read, nothing of it is written. One that a room has never had gets a record for each
  zone, as they stand to one another in the bridge, or along the lamp's body where the bridge has them on one spot or is
  away (`alongBody`). Zones that were carried apart by hand go as they stand: no call brings them together.
- **A new screen faces who sees it,** as one from the library does: over a desk who sits there, and out of the wall where
  what it stands on has its front to one. A place or an angle that is asked for goes before that, and one that was there
  already keeps the way it faces, as when it is carried.
- **The answer is the room as the next read has it.** A light that a smaller room took out of its zone at a height nobody
  knew kept that open, and whose height it is was said by the next read of the bridge: the room was another then than its
  `seen`, though nobody had touched it. The call settles it itself, by the same rule (`withFreedHeights`).
- **All or nothing.** A refusal is thrown and names the change it was in, or the thing.
- **The editor's rules, and its corrections.** What does not fit is refused where the editor would refuse it. Where the
  editor puts it right, so does the call, and the answer has where it came to be: a piece past a wall stands at the wall,
  a picture under a new window hangs elsewhere, two windows keep their distance.
- **What is gone** is said too: a desk that became the wing of another, or a monitor that the screen's place went to.
- **What goes along** is what stands elsewhere in the answer than before and was named by no change.
- **It waits for a person's hand** like every write from outside (`room-map.md`), for half a minute at most. Then it is
  `busy`, and the write finds itself late and does nothing.
- **An unknown field is passed over, but not inside a change.** There it would be to say done for what was not.

- **Texts** are cut and cleaned as they come in (`shape.ts`): half a character is refused in an id and taken out of a name,
  and a name of which nothing would be seen is none. The other side could not read an answer with half a character in it.
- **Whoever brings the calls counts the changes.** A trial writes nothing and is not counted. It works as much as the
  change does, so what bounds it is the time one call may work.
- **There are two ways back.** `put_back` is all that was done from outside, and lasts until the user decides. `undo` is
  the last change alone (`undoFromOutside`), for as long as the app runs and nobody has edited the room since. In the room
  on screen it is the user's own undo, with its redo; made while the map was closed, the way back is a step there.

## The lights

- **They are asked through the transaction** (`askLights.ts` over `set_lights_from_outside`; who gives way to whom is in
  `lighting-transaction.md`, "A program outside the app"). What is shown, the brightness and one light's switch go as one
  request. A blink comes after it: a strip's own, or the bridge's identify for one lamp.
- **The answer is how the lights are,** read once no change is under way, and never what was asked. A choice of the user's
  that came after it, no light switched on, a brightness while they are off: none of these is a refusal, since the lights
  say it.
- **A refusal means that nothing changed.** Everything that can be known is therefore asked first: the light, the scene,
  the effect, the permission. A blink that fails after the rest was done is only logged.
- **No blink over somebody else.** It is refused as `busy` like the rest, and also while an app has the lights, though these
  can be dimmed then: a blink would take them away from it. After a change that a newer one overtook there is none.
- **The permission to see the screen is never asked for from here.** A start would raise the system's question.
- **Two seconds from the end of one change to the next,** since lights that flash can harm people. Refusals do not count.
- **The page may not call `set_lights_from_outside` yet:** no window has the grant while no code can reach it. It comes with
  what brings the calls (`capabilities/default.json`, `capability_policy.rs`).
- **After 26 seconds the answer is how far the lights are,** a Hue that is still starting among them. The change goes on.

## Who brings the calls, and the page

`answerCall` needs the main window's page. What is known of it, by reading:

- **Closed to the tray** the window is hidden and the page runs on (`prevent_close`, `hide_page`). WebView2 is told that it
  is hidden, so its timers come a second late, and after five minutes a chain of them once a minute. A call uses single
  timers and events alone, and works in slices without a timer (`nextTurn`). Events from Rust are not held back.
- **Started with the login** there is a page too: the window is made hidden and loads as any other. It needs seconds for it,
  and an event sent before its listener is there is lost. So Rust keeps a call until the page has asked for calls.
- **WebKit may stop a hidden page** after some minutes (macOS 14 on, `inactiveSchedulingPolicy`), which nothing here turns
  off. What brings the calls has to set `backgroundThrottling` for the main window, and look at it on a Mac first.
- **Loaded anew, or gone with its process,** the page forgets the call it had (`main_page_loads_anew`). Rust answers
  `failed` for it, or for one that has no answer after 29 seconds, and does not ask again: it may have been done.

## Where a call and the editor differ

- A room made smaller takes its pieces in with it. The editor leaves them outside and says so on their cards, which
  nobody reads here.
- A TV on its unit goes along when the unit is moved. By hand it stays, and is moved by hand.
- A Hue lamp cannot be taken out of a room. It is the bridge's, and the next read of the area would bring it back.
- A field that nothing sets is read and passed over: the height of a rug, the depth of a monitor's foot.
