# Room map

Where the lights physically are: the room, the TV, furniture, USB strip runs and Hue lights, drawn as
a 3D room. Most users never open it — first run reaches working ambient lighting without it.
**The room's dimensions, the TV anchor and the Hue lights and zones feed the runtime sampler**, so the
coordinate rules below are load-bearing for them. Everything else, strips and their heights included,
is drawing: no serial or WLED sink reads it (`device-output.md`).

The module is `src/features/room-map/`. Its entry point is `RoomMapSurface.tsx`: the room in 3D
(View) and the editor (Edit, `RoomMapEditor.tsx`, one of the largest
single pieces of UI in the codebase) over one slot. "The plan" in this note and in the code is the coordinate frame,
metres from the corner where the TV wall meets the left one, and no view.

## Decisions

**A channel bound to a Hue zone stores its position relative to that zone, never in world
coordinates.** `zoneRelativePosition` is the persisted truth and the absolute `x`/`y` on the
channel is a stale leftover from before zones existed. Every path that reads a position — the
render, the drag clamp, and the write-back — resolves the parent zone first and projects through
it, and every one of them resolves the zone from the full zone list rather than from the active
selection. An earlier version only enforced the binding while the zone was selected, so selecting
a different zone let its dots drift out of their parent's box and the next save wrote coordinates
that no longer round-tripped. If you touch one of the three, check the other two: they have to
agree on which zone a channel belongs to or the contract breaks on save, not on screen.

**A Hue lamp of several zones is one light in the room and stays one record a zone in the file.** The
bridge gives a gradient strip, a Signe or a tube a channel for each part that has a colour of its own, and
each channel has its record in `hueChannels`: the stream, room-aware sampling, Save to bridge and the numbers
the bridge gives all go by those, and an older build reads them. The room used to draw and move each as a lamp
of its own, three tubes for one. Which belong together is read from `lightKey`, `<service>:<segment>`, which
stays when the bridge numbers its channels anew; a channel of two lamps, or one with no key yet, is a light by
itself. Nothing about it is stored.

It is one conversion at one place. `inLamps` (`model/hueLamps.ts`) turns the stored room into the one shown, and
`useRoomMapDocument` hands that out as `config` and takes every edit back through `withSegments`; the reducer,
history, saves, copies of a room and what the bridge says stay on the records. So nothing behind the document
asks how many zones a light has: a list, a card, a mark, a group and a snap see one light, under its first zone's
number, in the middle of them all. A lamp remembers its records under a symbol, which a spread keeps and JSON
drops, so it cannot reach the file. For the same reason two shown rooms are not compared by their JSON alone: a
lamp turned on its spot reads the same (`spelled` in `RoomView3D.tsx`).

- **What moves no lamp sends what it sent before.** A size typed or a wall pulled is worked out on the records
  (`applyToRecords`, `useRoomSizes`): each has a place of its own to keep, and a cube grows round every one it
  holds. A template, a room switch and the read of the file are on them anyway. An edit of a cube changes the cube
  alone, and one deleted lets each zone out where it had it (`freedLight`). `segmentsOf` keeps a lamp read in one
  room and shown in another by the same rule: a cube of another size leaves its zones as far apart as they were, and
  one that is gone leaves them where they stood. The lamp's middle alone does not tell, since it is the same in the
  middle of a cube of any size.
- **No size or outline leaves a lamp in the corner it cuts off** (`withLightsInside`), by a number, by a wall, by
  another shape or by a call: it comes in whole by the shortest way. A lamp that is inside keeps its very record, so what
  is sent for it is what it was. One in a zone of the room stays in that, and one that fits nowhere stays where it is.
- **What moves a lamp moves every zone by one step**, the one its middle was given, in metres: carried, snapped,
  stepped, raised, put by a number, in a group. A wall, the floor, the ceiling or the edge of its cube stops them all
  where it stops the first; one longer than there stands with its middle in the middle. A turn takes them round
  their middle and then in from a wall by one step, and each step of a scrubbed angle starts from where the scrub
  began, or what a wall pushed it in by on the way out stayed on the way back. Where the room is too narrow for it turned
  so it is not turned: past the walls a place is none, and all its zones were read in the room's middle. An inner wall counts for the zones in no
  cube, as it does for any light. What was not changed is not rewritten, so a room that is only
  opened stays as it is on disk.
- **A lamp can be in a cube with some of its zones**, dragged there before the room knew of lamps. The cube's card
  counts it and shows half a ring, its own card names the cube, and a press takes the whole of it out where it is, or
  wholly in (`cubesOf`, `isPartlyIn`). It is never put right unasked. Let go over a cube, a lamp goes in only if all
  of it lies inside (`zoneDrop`): taken by its middle, it was shifted to fit and lay elsewhere than it was put. A cube holds ten channels, and a lamp counts
  by its own, since that is what the bridge counts.
- A name, a lock, a look and a facing are written to all of them. Before that they are the first zone's that has
  one, and a lamp is locked while any of its zones is.
- A lamp that lies along its zones has an angle, and the card, R and the menu turn it by that. One that shines to one
  side has a facing instead, however its zones stand (`turnAngle`).
- The lit part is cut into a piece for each zone (`scene/lampZones.ts`), each with its own channel's stop of a
  palette by the channel's place in the stored list (`channelStops`): the bridge may number another lamp's between
  them. The real lights are few: a lamp has one, in the mean
  of its zones' colours.
- **Zones someone carried apart are left where they are**, since that is where their light is taken from. A strip
  is drawn through them, bend and all, as the bridge itself places one round a screen. A rigid lamp is drawn whole
  in their middle, with a line through the places they are at (`astray`), and from above and in the flat picture
  every lamp has that line. A move takes them all along as they stand. "Bring together", under "More" of such a
  lamp alone, lays them along the body again (`model/lampTogether.ts`), where the scene draws each one's part of it:
  round their middle, or on a Signe's pole. A strip keeps the longest stretch that is whole, and the rest goes on from
  there; it is known for torn by a gap much wider than the others, in height too, since the bridge itself lays one up,
  over and down round a screen. A zone that is then out of its cube is out of it. `everySegment` gives the records to what
  asks where light really is: whether a speaker or a picture is in a lamp's way.

`one_lamp.json` holds an area with a strip, a Signe, a tube and two bulbs as it stood and as it stood once each was
moved, and what was sent for it, written down before the room knew of lamps. `channels_tests.rs` streams it,
`save_load.rs` saves it to the bridge and `oneLamp.test.ts` makes the same moves on the lamps.

**A Hue zone edit is checked before anything moves.** The rules — the size band, the walls, the ten
lights an area carries, one area per zone — are pure functions in `model/hueZoneRules.ts` that return
either the patch or a refusal, and nothing outside the editor knows them: Rust reads the stored zones
only to resolve bound lights (`hue_config.rs`). `useRoomMapHueZones` plans every edit through its one
`edit` helper, twice: on the map it holds, where a refusal is shown and nothing is written, selected
or added to undo, and again inside `apply` on the state it lands on, so two edits in one tick both
land and an edit from elsewhere is not written over. A refusal found only the second time is shown
too. So an edit is a function of the map it is given, and whatever has to be the same both times — a
new zone's id — is made outside it. A shape is checked only when the edit touches it: the map is not
checked as it loads, and a zone an older build stored past a rule has to stay renamable.

**The map belongs to the surface, not to a face.** `useRoomMapDocument` — the config, history,
selection and save queue, the Hue area the map is bound to, and the bridge's channel seeding — runs
in `RoomMapSurface`, and each face reads it as a prop. So a switch between View and Edit keeps undo,
the selection and a gesture still waiting to save, and the channels are seeded whichever face is
open. The face left behind unmounts, so it takes no keys under the other. The room's WebGL view is not closed with it but parked for 20 s (`park` / `unpark` in
`RoomView3D.tsx`): its canvas comes off the page and stops drawing, and the next 3D view to open —
the other face, or a stage of Edit's — adopts it with its scene and camera. One is kept for
each look, the full one and the calm one from above. A new
context, its shaders and the scene took about half a second plus the fade on every switch, a pause
the maintainer saw each time. The park ends early when the window is hidden or the view never
finished compiling. Hidden means put away — to the tray, or minimised — and the view goes at once.
Covered by another window or another Space, the window's document reads hidden too, but the view
stays mounted for 30 s (`COVERED_KEEP_MS` in `RoomView3DHost.tsx`, read from `useWindowPresence`):
flicking between windows rebuilt the room on every return.

**A view adopted again builds nothing for the same room.** Another page and back reads the map from the file
once more, so every object in it is new; the view compares what is in them (`sameRoom`), and takes the read map as
the one it built from, since the next edit is told by identity. The area is waited for with the map
(`isAreaRead`), and the lamps' shapes and the saved strips are handed on as the very ones of last time
(`useHueLampFamilies`, `useSavedStrips`). Each of these once came a moment later as something new: the room was built
three times on every return, the lamps as bulbs in between, before the page could be used.

**A new view compiles the programs the bloom draws with, not the canvas's.** three keys a program
on its render target and on the shadow switch, and the bloom draws the room twice into its own
targets — lit, and darkened with shadows off — so `compileAsync` on the canvas built programs
nothing drew, and the first frame compiled the real ones on the main thread: 1.9 s on a cold open,
measured, while the stage showed an empty night. `Bloom.compile` compiles both passes' programs
before the view counts as ready; the first frame then took 40 ms. The stage keeps the map's
loading line up until that frame is drawn (`onDrawn`), carrying on from the map's own on a first
open and held back 200 ms on a rebuild so a quick one never shows it; a parked view is adopted
already drawn and shows none. It is not held for the busy minimum (`useHeldFlag`): that kept it over
a room already drawn. A room built later goes the same way: another number of lamps that cast
a shadow, or a finish the room before had none of, needs other programs, and linked by the frame that first
drew with them they took 90 ms each. In a furnished room of 12.5 × 8 m whose Hue lights came in just after
it had opened, that was 0.7 and then 2.7 s in which no press was answered. The canvas keeps its picture until they are
ready (`readyToDraw`), which for an edit that needs none is at once. Three.js is fetched by the first view that opens, not as the map is read: a head
start won nothing measurable (737 ms to the first picture of the L-desk either way), and the first-run
templates loaded a scene nobody had asked for. The editor is fetched as the View | Edit switch is reached;
the first press on Edit is a transition, so the room stays up, the switch keeps its focus and nothing
blanks while the chunk is read.

**A room is built in slices, and a press on another page wins over it.** `roomSteps` yields after each piece, light
and merged mesh; `make` in `RoomView3D.tsx` works through it 8 ms at a time (`SLICE_MS`) and then lets the page have
a turn (`nextTurn`), and the programs are asked for in the same way (`compileScene`). So it goes for a first room,
another room or template, new lamp shapes, and the build after a run of edits. What comes in while the page opens
waits until the first room is on show. The room before stays, live, until the
new one is whole: the next edit gives a half-built one up, and so does leaving the page. A press on the room that
stands finishes it at once (`settleNow`), since a carry lifts from it. An edit with an answer to see now, as a piece
added or turned, is still built in one go.

So the room holds still across View | Edit, and only the chrome arrives: the
dock's box stays where it was while its content rises 4 px into it, and of the corner what the other face
had not fades in. The corner is held at its right end, so what both faces have stands there in one order: the
camera, the daylight, the room-aware pill. With each face's own between them the daylight went 125 px and the
camera 37 at every switch, in a row that faded and dropped as a whole. A stage switch fades the new surface under a dock, a
corner and any alert that stay. A pick from the first-run templates fades the whole face in. The distances live in the keyframes, because WebKit drops a
`var()` read inside one. The flat picture's
place is kept for the session as well, for the same room size (`useFlatView`). The View | Edit switch is the surface's
own, floating over both faces' top bars, so a keyboard switch keeps focus on it. The face is not
stored: the map always opens on the room, and an empty map with no history opens on the templates
before either face, until one is picked. **That first pick opens in Edit, in 3D:** the lit room with its size to
type in the dock, which is what comes next; every later visit opens in View. The keys go to the room and not
into a number, where a stray one would change the size. Without 3D it is the flat picture. A blank room picked there changes nothing and leaves no history;
its mark (`laidOut`, below) says for good that it was picked, so the map opens on it from then on. Empty means nothing the user placed or set that a template would drop: a floor plan
laid under the room counts, and so does a size other than the default. The strip a connect on Devices links does
not count while it lies as that connect left it, nor do the Hue channels the bridge sync seeds, since the sync lands a moment after the map opens
and once took the picker away under a first-time Hue user's pointer; a template keeps both, as it does
the zones and the room's finish.

**Over a room, the templates are a drawer above the dock, and the room behind is the preview.**
Templates, in the dock or the room's settings, opens them over the room instead of replacing it,
so a template is judged in the room it would become. The card the pointer or the keys rest on for
160 ms, still but for a hand's own tremor, is shown in place of the room — laid out by `applyRoomTemplate`, so the strips and lights
kept are the ones a pick would keep — and leaving the cards shows the room again; a sweep across
them builds nothing on the way, and one still being built as the pointer goes on is given up (`giveUp`). A preview is only looked at: nothing reaches the map or its
history, the selection reads as none (it may name a piece the template lacks), and the stage
under the drawer takes no press. A pick leaves the editor where it is; whether the template takes the
room's place, as one undo step, or opens beside it is the next note's. One that opens beside it stays on
show until its write settles, or the room being left flashed up in between, and the room that opens is the
very object previewed, so the 3D room builds nothing twice and its morph plays on. A template is always
seen whole (`previewing`), in what the cards leave free of the stage, over them or beside them, where that is larger
(`insetsBeside`); how the room was being seen is put aside meanwhile and comes back with it. Kept by the room's size
alone, the view of a template was the zoom some earlier one had been left at. A room picked stays as it was tried. The
full-page picker is only the first run's.

**The first screen shows every room without scrolling.** Six cards in three columns and the blank room in a row
of its own, at 900 × 620 and 800 × 560 alike, with the setup bar over them and in both languages: at four cards
in sight the blank room and two more had to be guessed at. The drawings give the height (`TemplateSelector.module.css`):
the rows share what the page has left, so they shrink from 118 to 64 px before anything scrolls, and a longer
text takes its line from them. No constant stands for the rest of the page: one did, and one more line on a card
scrolled it. A window under 640 px takes two columns and scrolls. The size is not asked before the pick, only said to come after it.
What is in a room is said by its drawing; the sentence that said it too is the card's tooltip and its description
for a screen reader, which is a loss for someone who would rather read.

In 3D each change to or from a template plays out piece by piece (`planMorph`, `scene/morph.ts`):
the new room is built and its programs made, then pieces of a kind are paired nearest first, both rooms measured
from their middles since the ids never match, and each pair slides, turns and stretches from where
it stood; a piece the new room has no place for is pressed down into the floor and gone as it gets there, and one
it adds grows up out of it, nearest the middle first, and is not to be seen before: pressed flat, either lay about on
the floor until the last piece had come. A long frame moves them on by 50 ms at the most: the first ones upload the
room, and by the clock alone half the way was over with them. Every moving piece is a lifted copy for the ~0.6 s,
the ones going rehomed out of the old scene before it is disposed; a press, a carry or another
change ends it at once, and reduced motion skips it. The walls and the room's size change at once:
a wall is not a piece that lifts. The editor marks such a change with `morphKey`, so an ordinary
edit never morphs. Another room opening morphs too, in either face, through `roomSeq`; the flat picture shows it at
once and whole.

**One line over the dock says what just happened, with at most one press.** `useRoomNotice` holds it in
the surface and `RoomNotice` draws it in either face, where the key hints stand; while it is up the
hints wait. A newer line takes its place, unless it offers a failed change to the list again. It goes at its press, at the user's next edit, undo or redo,
at a pick, and at a change of face or stage — never on a timer, which a slow reader misses. It follows
`editSeq`, not `saveSeq`: the bridge's lights land through `takeLights` a moment after a room opens, and are
nothing the user did. The surface's own live region reads it out, since a region that mounts with its
text says nothing. Its first use is a new shape that leaves pieces past the walls: how many, and
**Show** picks the first (`outsidePieces`, the test the cards say "Outside" by). A typed size says the same,
or else how many pieces it put over each other (`newlyOverlapping`): over 5 cm, rugs aside, against the room
the size was worked out from, so what lay over something before is not counted. After it, on the same line, how
many Hue lights moved (`movedLights`, by the test Devices compares with the bridge), since the bridge still
has their old places; with nothing else to say, its press opens Devices. A height moves nothing and says nothing.

**Several rooms are kept, and the lights follow the one that is open.** The open room stays at
`ShellState.roomMap`, which every Rust reader and every other writer keeps using, and the others wait
whole in `ShellState.roomLayouts` (`shared/contracts/roomLayouts.ts`), at most twelve. A file without
that key is one room; it gets the key with its second one or with a name. `useRooms` holds the operations
over `model/roomLayouts.ts`, and `RoomPicker` shows them: the open room's name beside View | Edit, in both
faces and with one room too, since its list is where that one is copied and a new one is laid out from a template.

- **A template never takes the place of a room worked on.** It opens as a new room beside it, and the line
  over the dock says which one is kept, with the way back. `isRoomWorkedOn` decides: a typed name says so
  always; a room that holds nothing never is, since a template keeps the connected strips, the Hue lights,
  the zones and the finish; any other room is, unless it is still as its template left it. Without that last
  part three templates tried would be three rooms. A template keeps a connected strip but not its place, so
  one the user bent, raised, locked or moved is something held (`liesAsConnected`): the rule once passed it
  over, and a pick took a strip bent along the walls back to a straight line. A strip put down by hand is
  marked now (`placedByHand`), but one moved in an older build is not, so it is told by its place: straight,
  and where as many connects as there are strips, and one more for a strip gone since, would lay one. That
  covers two an older build laid on one line and one left alone on the second. The trade: 1.5.5-rc.6 moved a
  strip 10 cm a key press, so a lone one three presses down reads as unmoved and a pick straightens it back;
  six or nine presses do not. Where it cannot be told otherwise, a room too many is kept rather than a place
  lost. **A blank room takes the strips as they lay in the room before it,** so an untouched one counts too
  once no other kept room holds such a strip the same way (`liesAsHeld`: port, place, corners, height): with
  the old room deleted, a pick took the last copy of a strip bent along the walls. **A strip nobody placed
  is laid anew in each room a template makes** (`bringStrips`), as a connect lays it there: it lies as its
  connect left it, or behind the screen of a template nobody changed. Carried along instead, it was pushed
  in by a smaller room or left where a screen had been, read as placed, and a blank room tried between two
  templates stayed in the list. The mark stays behind too, where a template gives a marked strip its own
  place. **Which it is, is decided inside the queued write,** on the rooms the file lists then (`onPick`):
  decided at the press, a room whose delete was still on its way counted as holding the strip. The first
  screen always lays out in place, and "From a template…" in the list always adds a room. In a full list the
  drawer says why nothing opens.
- **`RoomMapConfig.laidOut` is how that is known:** the template's id, and `edited` once anything but the
  room's size and finish changed. The reducer sets it on every edit; the three callers that must not mark it
  pass `keepsLaidOut` (a typed size, an outer wall dragged, the floor and walls), so a new kind of edit counts
  without being told to. What the bridge and other pages write goes through `takeLights` or past the editor and
  does not count. A comparison with the templates would have needed no field, but could not see a moved Hue
  light. Absent means worked on, so every room from before the field is kept.
- **A room without a typed name has its template's,** in the current language (`model/roomNames.ts`), kept
  through later edits; a blank room, or a template this build does not know, is "Room N". The same name twice
  is numbered. **A room keeps its number while it keeps its name** (`StoredRoomLayout.number`, written with
  every change to the list by `keepRoomNumbers`, only where the list alone would say another): read off the list
  each time, deleting the first of three made "Room 3" "Room 2", and a second press deleted the wrong room. The table
  is apart from the templates so the surface does not load them, and keeps the name of a template no longer
  offered. The Showroom is one: a shop floor of every model is no room to start from. It is a test fixture now
  (`fixtures/showroom.ts`), the one room that asks every model and structure what a template is asked, and the
  timings below that name it are of that room.
- **A change of rooms is one write.** The room's last edits, its move into the list and the room that opens
  go through a single `shellStore.update` (`changeRoom` in `roomWriter.ts`), so another window and Rust
  read the old pair or the new one, never half of each. If it fails the old room is still open, its edits
  still in it, and the line over the dock says so and tries again. An edit still owed to a room already left
  goes in with the next change of rooms, before the room opens: opened without it, the next save from the
  screen took the edit away again. **Closing the map does not forget one either**, nor what the open room
  could not save: it is written once more as the map goes, then kept past the map (`owed` in
  `roomWriter.ts`) until the next save of anything lands or the map opens again, and it goes in as
  what it changed, over what others wrote meanwhile. If the opening map still cannot save it, the room shows
  it with the failed-save notice and its retry; until then the shell's "settings can't be saved" says it. Only
  quitting the app loses it. **A change to the list that failed is never made later on its own:** a
  delete the user was told had failed must not go through with some other save. It is offered again, all of
  them in one line, which goes before any other (`useRoomNotice`): the line of a copy that got through right
  after a failed name took its place, and the name was nowhere else. The other line waits behind it. A later
  change about the same room, or going to a room whose delete failed, ends the offer, and so does the next
  edit, as with any line.
- **An edit is saved into the room it was made in.** Every save names its room and `writeIntoRoom` looks up
  where that room is kept by the time the write runs: `roomMap`, or its own entry. An edit made while the
  switch was being written goes to the old room, and so does one from a callback that outlived it, such as
  an image still being copied. One that outlives the map itself is written the same way, since the reducer
  of a closed map saves nothing; if the room is on screen again by then, in a map opened since, it goes
  through that map, or its next save would take the edit away. A map is read in the same queue, so there is
  no moment between the two.
- **One change at a time.** A second change of rooms is refused from the first press until its write settles.
  A new name or a delete in the list holds nothing up, or the press that leaves a name field was lost. All of the
  window's room-map writes run in one queue. A map opened again waits for that queue before it reads, or it would show the room the last visit was still leaving.
- **Where a light looks on the picture is set outside the editor** (`lookAt`), so the open room takes it in
  from the file as it takes in a light the bridge names: no step to undo, and no undo or save puts an old one
  back (`looksOnFile`, `keepNamedLights`). It goes with the room like the light's place, and the zones of one
  lamp all have the same. A build from before it does not know it: it lights by the lamp's place, and an undo
  or a change of rooms there can lose it.
- **The writer is a module, not the editor.** `state/roomWriter.ts` lives as long as the page: the queue, the map on
  screen with its undo, what is held, and the change of rooms. `useRoomMapState` opens a map in it and shows
  it, and `useRooms` says in words what became of a change. So the map is saved without a render, and something
  that is no editor can write a room.
- **A write from outside the editor** has one way in, `writeFromOutside`, into any room, with the map open or closed.
  It takes its turn in the queue and is handed the room as it is then, so it sees what was changed by hand
  meanwhile. In the room on screen it first waits until the user lets go and the steps of a held key are saved,
  and is an undo step of its own after theirs; let in earlier, it cut their drag into two steps. A caller gives a
  time after which it no longer waits: that is looked at in the turn itself, or a write told of as lost would
  still land. One that fails is not made later, unlike an edit by hand, because the caller is there to ask again; only
  on screen it stays, under the editor's own notice and retry, and the answer (`unsaved`) says so.
- **The list is changed from outside in two more ways,** both on the rooms as they are at the write's turn:
  `openFromOutside` opens another room or a new one, and `editListFromOutside` names or copies one and leaves the open one
  open. Both wait for the hand, whatever room it is in. `readRoomsNow` reads what such a write would find: the file with
  what is still owed to it, and the open room as it is on screen. What calls all of these is in `room-calls.md`.
- **The last change from outside can be undone alone** (`undoFromOutside`), once, while nobody edited the room since and
  the app runs. On screen it is the undo step that change made. With the map closed it is worked out as that step would
  have been, and not as a copy is put back: that keeps every strip there is, also one the change itself had put there.
- **What was done from outside can be taken back, for as long as the user has not decided** (`ShellState.roomCopies`,
  `contracts/roomCopies.ts`; rules in `model/roomCopies.ts`). Undo is not enough: it is gone when the map closes, and
  a room that was not on screen never had one.
  - *A changed room is kept as it was before the first change from outside,* once, written in the same write as that
    change; one that stood on screen unsaved takes its copy along with the save that lands. Later changes and edits by hand do
    not replace it. It goes when the user puts it back (`putRoomBack`), keeps the room (`keepRoom`) or deletes it, and
    when the room is as the copy again.
  - *Each state in the undo history has the copy that goes with it* (`copyAt` in `roomWriter.ts`), and a save writes the
    copy of the very room it saves. So a step back past the change has none, the redo that crosses it has it again, one
    undone out of a failed save leaves none, and a put back undone from under a later edit gives the way back again. Told
    from the kind of the step instead, each of those was wrong once.
  - *Whoever is not the user puts a room back only if nobody edited it since* (`unlessEdited`). `roomVersion` tells: a
    hash of what a person can change, so new numbers from the bridge, another port or LED count are no edit; two lamps
    in each other's places are. The version a change from outside leaves is noted only when the one before it was still
    there, or the user's edits in between would no longer count. A light or a strip that came to the room meanwhile counts as one: where it stands may be the user's word, and refusing
    once too often loses nothing.
  - *A room removed from outside is set aside whole, with its own copy* (`removeFromOutside`). Six are kept and the
    seventh removal is refused: nothing pushes one out, and reading never cuts the list. Only the user brings one back
    (`bringRoomBack`) or clears it (`clearRemovedRoom`). It comes back at its place in the list and not open, so no
    light moves, and waits while there are twelve rooms.
  - *An edit the user makes while their room is being removed goes to where the room is kept,* and so does a floor plan
    still being copied in: it was theirs, and the room comes back.
  - *A put back reads the file before it looks whether anything is held,* and does nothing between that look and the
    change on screen. Read in between, a drag begun meanwhile was saved over it later.
  - *Into the open room a copy goes as a room opens* (`reconcileRoomSwitch`): the lights and strips are the devices' by
    now, their places the copy's. A strip the room still has by its own id is of the light, and on the port, it has now.
  - *It is a key of its own.* As entries of `roomLayouts` the copies would be cut at twelve rooms, and their extra fields
    dropped by a build that does not know them. The lights follow `roomMap` alone, and a save of the copies applies no
    mode again.
  - *Whatever walks the stored rooms walks the copies:* `mapStoredRooms` for the numbers of the lights, `kept_rooms` and
    `for_each_kept_room` in `shell_state.rs` for the image prune and a moved area. A copy left out would come back with
    lamps in each other's places or without its floor plan.
- **History and selection stay behind.** Another room starts with nothing to undo, and its selection is
  cleared whole, because a copied room has pieces with the same ids. The one exception is a room just made:
  while its line is up Undo is "Go back", since Ctrl+Z right after a pick would otherwise do nothing. The surface
  takes the key while a line offers an undo, wherever the focus is but a field or an open popover: a pick from the
  list leaves it on the list's button, and View has no Undo. Going
  back takes the new room away when nothing was done to it (`goBack`) and leaves it in the list otherwise.
- **The open room can be deleted,** and the one before it opens in the same write, or else the one after;
  the last one cannot. So there is no "Reset map": Blank room starts over and keeps the old room, and
  deleting is its own two presses in the list.
- **The lights and strips are the devices', their places the room's** (`reconcileRoomSwitch`). A light or a
  strip both rooms know takes the place it had in the room that opens, with whatever else a newer build
  stores about that place. What only one of them knows is where rooms were lost:
  - *Lights only the opened room knows stay, with place and zone.* The room being left may have been reset by
    an older build, or the bridge not read yet, and mapping the current lights alone wiped the kept room's for
    good. One whose number is another light's now is set aside by its key; without one it goes.
  - *A strip only the opened room has stays that strip* while it is saved (`stripsOf`). Its absence
    next door means it was deleted there, not unplugged here.
  - *A strip only the room being left has* comes in as a first connect does: it takes the one strip drawn
    there when no other could be meant, held where it was drawn as a connect holds it, unless it had a port
    of its own until now, else it is laid new by `newStripPlace`, the rule a connect uses, which keeps
    inside the room. Left at its old coordinates, a strip 4.5 m long stuck out of a 3.2 m room.
  - *A light the opened room never knew* stays at its place in the bridge's cube, out of any zone.
- **A new room keeps the lights where they are.** `lightsOnSpots` (`model/hueSpots.ts`) is not called: it
  moves locked lights and takes lights out of their zones, and nobody asked for either.
- **A blank room opens in Edit,** where there is something to do with it, and "Go back" from it returns to View
  when that is where it was picked. A first pick undone while its line offers it, or in View, shows the templates
  again: they are where the user came from, and View has no Redo and no templates of its own. Undone in Edit
  once something else was done, it keeps the editor, which has both.

A room that opens refreshes the running mode as any `roomMap` save does. Nothing is pushed to the bridge;
Devices compares it with the open room and may say "not saved" until the first room is open again.

**The corner's lights button is for every light at once, the list for one.** The button (`view/RoomLights.tsx`)
opens `QuickLights` — the column the tray window draws — in a popover: mode, brightness, Solid's
colour and white, the effect. It writes through the same lighting control as Lights, so the room's
mood follows on the next frame. Scenes stay off it;
they are a page's choice, and the popover keeps to what the room changes as you watch. A single light is switched,
blinked and, under Solid, coloured where it is picked ("View has its lights in a list" below).

**There is one room, in 3D, and no 2D plan beside it.** Earlier builds drew the room a second time as a
plan. Whatever the room gained had to be drawn twice, and the two drifted: a gesture, a snap or a mark was in
one and not the other, and a user who had learnt one had to learn the other. What the plan was good at was
seen from straight above, where nothing turns and distances are true, so the 3D room is looked at from there
("From straight above" below) and does what the plan did. Six tasks were done on both before the plan went — an
L-shaped room traced, a strip round a corner, three pieces at given distances, three lights in a zone, three
pieces moved together, a computer picked under a desk — and gave the same rooms in as many actions or fewer.
What was only possible because it was no 3D stays as a flat picture.

**Edit draws the room in 3D, from its corner or from straight above, and the dock is the same for all.** The
editor's stage — 3D | Top in its corner — swaps only how the room is drawn: `RoomView3DHost`
from its corner or from above, or `FlatRoom` in the same slot, under the same dock, history, keys and save. So everything the dock
does is done however the room is seen: the palette adds a piece where it belongs, a pick in the room opens its card,
Delete, ⌘Z and the arrows work, and a selected piece or light is carried and turned
(`useLandCarried`). View carries nothing: it is for looking at the room and its lights, and a drag
there that moved the sofa while turning the room was a layout change made by accident. Carrying and
the strength of the lights' throws are asked of the face on screen rather than fixed when the view is
built, because a parked view changes faces. The floor plan image and the walls' handles are the view from above's, so
picking or adding an image opens that view once the file dialog returns one, and going back to 3D closes its card. A Hue zone is
drawn in the room (`scene/zoneBoxes.ts`): the zone being edited, or else the selected light's, as
its whole cube in its colour, every edge drawn and the sides barely filled, over a solid outline of its
footprint on the floor below, named over its highest corner on screen (over the top's middle the name sat on the lamp inside). A
low wall rising from the bottom kept the furniture readable but hid the near sides, and the cube's
height could not be read. Its base and top read in metres by its outermost upright edge on screen,
and the room's outline is dashed at the ceiling over it: the walls stand cut away at 70% of the
ceiling, so a cube reaching the ceiling rose past them with nothing to say where it stopped. With the zones
toggle the area's others faintly. So a zone picked or added stays in the 3D room,
and its card stays open across a stage switch. The boxes are built with the scene and only shown or
hidden after, so picking a zone rebuilds nothing. A drawn zone is picked in 3D under everything else:
only where the press finds nothing but its floor (`model/zoneGesture.ts`), because its box stands round
the furniture inside it and a nearest-hit rule gave it the sofa's clicks. It is carried from its floor
and resized from eight grips only when it is itself the selection (`ZoneMarks.held`), not when it is
shown for a selected light, whose drag carries the light. The grips keep it a cube and,
sitting on the floor, the cube's bottom: it grows or shrinks from there rather than about its centre, and
⇧ while carrying raises or lowers it along the upright plane facing the camera, as a raised light
rises, held between the floor and the ceiling. While held its lights go with it, each as the box the
carried light shows, where it sits in the cube; their lamps are merged into the room's meshes and
move when the room is built again. The cube stands a few millimetres off the floor, as the cube stands
a centimetre off the walls: flush, its bottom face fought the planks for the pixel. One write on
release: a live write rebuilt the room on every move. The dock
card's height is the base's height off the floor, since a centre's height named no place in the room,
and its edge grows from the base as the grips do, the base giving way only once the top meets the
ceiling. Both fields follow the same rule while dragged across: the 3D room shows the cube
held, and release writes once. In the flat picture, which has no held cube,
each step still writes. A light's card holds its X, Y and height the same way: the 3D room shows the
carried light's amber box where the fields put it (`holdLight`), and release writes once. Its facing
is held during a drag the same way, the box turning with the field. A release the map answers with the
same record puts the preview back (`useHeldEdit`): a light at its zone's edge, dragged further out, left
its box standing. Carried or raised, only its centre is written, so a zone
against a wall stops there instead of shrinking. They are flagged `OVERLAY` for the glow pass, which hides them: its black stand-in
for every other mesh writes depth, and a zone's box drawn that way put out the bulbs inside it. A loose
light let go inside a drawn zone's cube joins it at the spot it was put
down (`model/zoneDrop.ts`); the smallest zone wins where they overlap. One over a zone's floor but
above or below its cube stays loose, since joining would cut its height to the cube's. Only a drawn zone takes it — the
one being edited, or every zone of the area with the eye in "Objects" on — since one hidden took the light
unseen. The light card's zone picker still assigns, at the zone's middle. From its corner the room has no grid, so the room panel hides the switch for it, and the keys list drops the pointer's panning and
box selection. Edit opens on the 3D room; the stage picked
is remembered for the session, like the face, and not stored. The corner's capsule is the same on every stage, and the
daylight, of which there is none to set from above, only shows there that it is full, so the stage
switch and undo stay under the pointer when the stage changes. A second 3D stage instead of moving the dock into View
was chosen because the editor's actions — some forty callbacks over the map, its zones and images —
would otherwise be built twice.

**A piece stores a name only when the user gives it one.** Templates and the library used to write
the type's or model's name into `label`, in the language of the day, so a room laid out in English
still read "Sofa" after a switch to Turkish. Now a piece without a name of its own is called by its
model, else its type, at draw time (`model/furnitureName.ts`), and every reader goes through it. A
stored label that is one of the names earlier builds stored, in English or Turkish, counts as no
name, so maps saved before the change follow the language too, with no migration. Two that share a name are
told apart in the objects list by number ("Nightstand", "Nightstand 2"), as lamps and windows are. Those names are a
frozen list in the module, not a lookup through i18next: a window loads only its own language's
catalogue, so an English name was unrecognisable in a Turkish window after a restart. The list is
the same for every type, so a "Sofa" retyped into a chair reads as a chair. The price: a user who
names a sofa "Sofa" by hand sees it translated.

**A piece drawn flat is drawn the way the 3D room builds it**, in the library, the templates and the flat picture. `objects/FurnitureGlyph.tsx` draws each
piece from above from the same `FurnitureModel` the room reads (`useFurnitureModels`, which keeps a
model object while the piece's reading holds, so an edit re-renders only the pieces it changed), in
the same colours (`furnitureColours`, shared with the room's materials) and to the same rules — an
L only where `cornerFits`, a seat facing the TV wall unrotated. Each drawing stays inside the
piece's footprint at any size, as the 3D models do. A size both draw by, as an L's chaise (`cornerRun`), a wardrobe's doors (`wardrobeDoors`), a TV
unit's open bay (`tvUnitBay`) or a wide monitor's bend (`screenBend`),
lives in that model file, not in either drawing. The screen has its own, `objects/ScreenGlyph.tsx`: a
thin dark panel lit along the side it faces, a TV's case or a monitor's stand behind it, a wide
monitor bent as the room bends it. The panel is about 3 cm deep, under two pixels at a room's scale, so its
strokes are in pixels and only its length is to scale. The template cards draw their rooms with both
(`RoomPreview`). A card also draws the room's own outline, each window as one light line over its wall and each
door as its gap and swing: that is what people know their room by, and the six ready rooms differ in it more than
in their sofas. A door's swing is worked out once, for the card and the mark from above (`doorSwing`).

**Every typed number is one field.** `ui/DecimalField.tsx` is
the room map's only number input: the cards' position, size, height and rotation, a strip's
LED count, a zone's size and height and the room's size. In a card it is `boxed`, larger and in the
interface face under its name, the room's width and depth in the dock among them; in the room panel it is a
bare value beside a word or a mark. It applies on leaving or Enter, shows the interface language's
decimal mark and takes either (`1,5` or `1.5`), and puts the old value back for a
number out of range, as Esc does — the design language's rule, where the fields it replaced had
clamped. Esc also leaves the field and gives the keys to the room, so the next one deselects; in a
popover the popover itself takes the keys, and the next one closes it (`ui/leaveField.ts`, which the
name field shares). ↑/↓ step and apply at once, so a caller that saves per commit passes a gesture key: typed
moves go through the adapter's `moveTo` under `move:<id>`, which also writes a zone-bound Hue
channel's live field. A field shows the map's metres whatever the kind stores: a Hue channel's cube
position through `hueToPlanMetres`/`planMetresToHue`, an image's stored pixels divided by
`PLAN_PX_PER_METRE`.

**A typed width or depth keeps every piece on its wall and in its group.** Everything used to move by half the
growth, which is right for the middle of a room and wrong at its walls: over the six ready rooms at seven sizes
it took pieces off 57 of the 140 walls they stood against and put 17 pairs over each other. `resizeRoom` asks
`sizedContents` instead, which lets go of none and leaves 7 pairs, all where 60 to 80 cm went from a full room.
Height moves nothing but lamps (`underCeiling`), and a wall dragged from above keeps its own rule (`resizeRoomFromSide`): there the user
sees which wall moves, and the room stays where it is.

- *Pieces under 20 cm apart go together* (`settleBodies`), the screen included, as one box. On each axis the box
  looks at the two walls of the outline it stands between, so an L, U or T needs no rule of its own. A wall it
  touches, within 6 cm, it keeps at the distance it had; touching neither, it keeps its share of the free space
  between them. Two pieces with more than that between them may part by a few centimetres.
- *A group that would let go of a wall, or no longer fits, is taken again at 10 cm, then piece by piece.* What
  went from wall to wall stays at the near one, left or TV, since nothing changes its own size: a kitchen row
  stays a row, and a shelf, a desk and a wardrobe 15 cm apart part and keep both walls. What stands on a piece
  or under it (its middle is over the larger one) never leaves it. Only a piece longer than the room is cut.
- *Nothing goes through an inner corner* (`heldInside` in `insideWalls.ts`). An inner corner goes by half the
  growth and a share between the outer walls by up to all of it, so in a room that is no rectangle a share alone
  can end in the wall. What was inside and would not be goes the nearest way one of the walls went instead. A
  bent strip is read leg by leg: one that lies along an inner wall keeps to it, and lets go of an outer wall it
  cannot also keep, because its length stays.
- *A rug, a strip, a lamp follow a piece and join no two* (`goingAlong`): a rug the one it lies under most, a
  strip the one it lies along, a lamp the one it is over or, unless it hangs, within 20 cm of. One that stands
  against a wall itself keeps that wall, but for a lamp over a piece, which stays over it. The rest go by their
  own share, a strip as the box round its run. The screen's strip is seated by the reducer, as after any edit.
- *Hue lights go along too,* the maintainer's choice, so a typed size can write new places for them and Devices
  may then say they are not saved to the bridge. One within 15 cm of a wall keeps its distance to it, a piece
  beside it or not. A light by neither keeps its place in the cube, which is stretched with the room and so is
  its share already; only beside an inner wall is its share another. A zone goes with the lights in
  it that follow a piece, or with the piece its middle is over, and takes its other lights along.
- *What is built in goes by its own wall* (`sizedStructures`): a window, door, niche or picture by its share along
  it, those that were clear of each other laid clear again (`wallRow.ts`, below); a column by its
  share; a beam's ends each to their own wall, so one from wall to wall still is.
- *A lock is against a hand,* so a locked piece moves like the rest: left behind, a wardrobe would end outside.
- *The reader of what a piece covers is one function* (`coveredBoxes` in `roomGroups.ts`), a list of boxes, so a
  piece with an open corner gives one for each of its parts.

**Sizes typed in a row are all worked out from the room before the first.** "2" corrected to "4,5" would
otherwise start from a room squeezed to 2 m, where the shares are gone. The reducer remembers which room each
sized room came from (`fromFirstSize`, `roomBeforeSizes`), keyed by the sized room itself, so there is no moment
to decide when it ends: any other change, the bridge's lights included, makes a room without one, and an undo
back to a sized room finds its own again. So a size typed back gives the same room, field by field, until
another change is made or the room is loaded again. After that it is a size like any other: a rectangle that grew
comes back as it was, but one that shrank, or a shaped room either way, may differ by some tens of centimetres (a
chair in Studio by 35 cm after a metre more and back). A patch for
a size names every list a size can change, moved or not, because it is merged over what the last one left. The
field applies a number once it is finished, so nothing moves while its digits are typed.

**The editor's config, undo history and selection are one reducer, and a gesture reaches it once.**
`state/roomMapReducer.ts` holds all three; `roomWriter.ts` drives it and owns saving. Its actions
are `apply` (a user edit: one undo entry, one save), `readLights` (what the bridge says of its lights, which
`takeLights` has put on file by then and which stays out of history), `undo`/`redo`, and the two selections. An `apply`
may carry a gesture key: consecutive applies under the same key within `GESTURE_COALESCE_MS`, or
flagged as a key auto-repeat or a drag still held, fold into one undo step, and their save waits until the gesture goes
quiet and no pointer is down (leaving the room map flushes it; a face switch need not, as the map outlives the face), so
a drag that rests on its way is saved once, as it is let go. One let go where the page never saw it is noticed by the next move with no button down, or by the window losing the focus (`watchHand.ts`): waiting for a release that never came, a quit lost the edit. A number field dragged across says one step a frame. Arrow nudges, the Hue zone size slider and colour picker, the channel
height slider, the image opacity slider, and the dock's number fields use it.
A size or a place dragged across is worked out from what the drag began on, never from the last step, which the
walls or the ceiling had already cut or moved: a room taken in and let out again kept its cut sofa. That start
is the map as the gesture found it, which `apply` hands to a function patch, or in a card the piece itself
(`state/useDragStart.ts`: a Hue zone, a picture, a floor plan's scale, the room's shape). So a step's patch names
everything any step of the drag may have changed, back where it began included. A new press begins a new
gesture, or two drags across one field were one undo step; it does so even when its first step, taken against
a wall, changes nothing. A drag over the room
does not need it: the view keeps what is held to itself and calls back once, on release. It lets go of it before it calls back, so
what is drawn is the map again: the map may clamp the drop, refuse it, or find nothing changed, and an
unchanged map sends nothing to correct the drawing. A rug as wide as the
room, pulled wider, and a light dropped into a full zone stayed drawn where they were let go. Undo can remove the selected object, so the reducer drops a
selection that no longer resolves. History is snapshots, so a step back or forward is handed the lights the
bridge has named since and the keys they were given (`keepNamedLights`), and none is left once a light has
another's number ("A place follows its light").

**A drag draws what it changes and nothing else.** A wall pulled, a box or a new zone drawn from above lives in a store of
its own (`SketchBook` in `useAboveGround`), which only what draws it reads: held in the editor's state, each step
rendered the dock and every mark over the room. The flat picture moves about by one transform on its layer; its
drawing is a `memo` that takes only what changes it (`FlatPicture`).

**A dragged Hue light meets the same guides as a piece, and the other lights as points.** It snaps
to the TV, the furniture's edges and centres, the room's middle and each other light's stored
position (not where a stack fans it out to), then its zone's bounds clamp it; ⌥ drags it free. Only
a light takes the lights as targets: a sofa caught on every bulb would never sit where it was put.
The guides read the shown area's lights, so another area's never pull one.

**One snap model serves the 3D room and the flat picture, and it never pulls from far.** `computeSnap` in
`snapGeometry.ts` works in plan metres. Reach is set on screen, not in metres: a target catches within `SNAP_ENGAGE_PX` (10 px) and,
once caught, lets go only past `SNAP_RELEASE_PX` (14 px) — a `SnapHold` handed back on each move, so a
drag neither chatters at the edge nor is tugged across the room. The flat picture converts with its zoom; the
3D room with the floor's projected scale at the carried point. Either way a fitted-small room never
holds past 15 cm, and catches within about 11 (`snapReach` keeps the two radii in their 10 : 14
ratio). What each drag meets:

- furniture and the TV by edge and middle; a piece turned a quarter by the box it covers, one turned
  otherwise by its middle alone (its edges are off the axes);
- the room's walls, flush, for a piece or the TV; a light hangs where it is put, so it meets none;
- for a light, the other lights as points, and each one's mirror across the screen's middle line
  (the screen always faces down the plan, so that line is `x = tv.x + tv.width / 2`). The mirror is
  met on both axes at once, by distance, and outranks the per-axis targets — it is the pair being set
  up; its guide is tagged "symmetric".

⌥ held moves free for that drag (Figma and Blender suspend snapping with a held key the same way); the magnet beside undo and redo
turns it off for good (`roomMapSnapToObjects`, absent ⇒ on). The grid's snap is separate: it
follows "Show grid", and the nearer of a piece's two sides takes a line (`sideToGrid`). In the 3D room the TV meets only side-to-side targets, because its scene box is the glass,
not the footprint the map stores, and the carry hint names ⌥ while snapping is on.

**A carried light stands where it will land before it is let go.** The landing seats a Hue light on
the piece under it (`seatMovedLight`), so the 3D ghost runs the same function on every move and rises
or drops by the height it returns; a release never jumps. ⇧ lifts from that seated height, so the
ceiling stop still holds over a desk. The tag names the height it will land at, as the panel shows it after.
`placedSurfaceTop` is the one expression for a piece's top at its stored height: the scene stands
lamps on it and the seat reads it, and two copies drifted would put the ghost and the landing at
different heights.

**Channel-to-zone assignment keeps three shapes in sync by hand.** One handler serves both ways a
light changes zone — the zone picker on the light's card and the light chips on the zone's —
because both have to write the same three fields: the channel's `zoneId` (the join key), its
`zoneRelativePosition` (where the light stands, read in the zone's cube and held to it), and the zone's
`channelIndices` (denormalised for the runtime sampler). Letting those drift desyncs the frame
builder from the zone-cap validator. Both offer only the shown area's zones and lights, since a pick
across areas is one the backend refuses, and both hold still for a locked light. A light already
inside the zone does not move when it joins; one outside comes to the nearest point inside. Joining
at the centre moved a light the zone already held.

**Hue channels are bridge-managed; the editor never deletes one.** Only the Hue app or the bridge
can remove a channel from an entertainment configuration, so LumaSync has no delete affordance for
them. An earlier build spliced them out of `config.hueChannels` by array index, which detached the
channel from its zone in a way the user had not asked for *and* shifted every later channel's slot.
A light leaves its zone through its zone picker instead. Anything reaching for a channel by array
position rather than `channelIndex` is repeating that bug.

**LED Setup owns the strip's edge counts; the map does not propose them.** The map once measured a
strip against the TV and handed per-edge counts to LED Setup as a draft ("LED counts from the map").
It was removed with the canvas-first LED Setup: two places that could set the same counts meant the
user had to reconcile them, and a strip drawn by eye in a room map is a worse measurement than the
number printed on the strip. LED Setup itself reads one thing of the map: the size of the followed screen, and
with the strip's density it says about how many LEDs fit round it (`spareOffer`). It changes nothing until the user
presses "Set the rest aside", and says nothing where the screen's shape is not the display's. Its other half stands: a
strip's count follows LED Setup, never the other way.

**A linked strip's LEDs and density are read from the strip, not from its place.** `withStripTapes`
(`model/stripTapes.ts`) lays them over the placement before anything reads the room, wherever the strip hangs, and
its card says them as text with LED Setup as the button. The placement's `ledCount` and `ledsPerMeter` are a copy for
older builds, written by LED Setup's save (`syncStripCopy`); an undo can bring an older one back, and no reader of
this build looks at it. The two fields stay for a strip drawn without a port, for one whose port no saved strip has,
and for two placements on one port, which are two pieces with a count of their own: neither the save nor the
reading touches those. A density is never put on a placement that has none said where that would stop it from
lighting its screen: absent, it says that no hand has placed the strip (`backlightOf`).

**The editor never mints a Hue channel, and every consumer addresses one by the bridge's
`channelId`.** An "Add Hue channel" button once stamped a local `channelIndex` — by array length,
which on a gapped map duplicated a live index — for a marker matching nothing on the bridge. It is
gone: channels enter `hueChannels` only by seeding from the bridge's own list
(`readLights` in `model/hueLightNumbers.ts`, shared by the room map and the Devices panel so the two
cannot disagree about which channel is which). That is the one place a placement meets its live channel,
so it stamps `channelId` and `lightKey`; the stream start and room-aware sampling
(`to_channel_placements` → `apply_channel_placements`) match on the key first and the write-back
(`merge_service_locations`) on `channelId`, and both skip a record without one. Which light gets which
colour still comes from the bridge's channel array (`flatten_light_slots` in
`commands/hue/sender/http_fallback.rs`), so a bad placement can move a real channel's sampled region or its
bridge position, never re-route a light.

**A place follows its light, not its number.** The bridge numbers its channels anew when a light leaves the
area or joins it, and every record of a light stands under its number: the room's own, the kept rooms', the
zones' lists, the last known bridge positions and the object ids. Matched by number, the first of three
lights removed on the phone gave the second one the first one's place, name and lamp, and the third the
second's, and nothing said so. So each record carries its light's key (`lightKey`: the entertainment service
and segment of every member of the channel, sorted), and `model/hueLightNumbers.ts` renumbers on each clean
read, by key:
- **One write for all of it** (`readLightsInRooms`): the open room, every room in `roomLayouts`, the copies in
  `roomCopies` and their zones, and `hueBridgeSyncedPositions`. Only the open room gets a light nobody has placed; a kept one meets it
  when it opens. Whoever reads the area puts it there *before* it shows the list, since the new list against
  a room under the old numbers names every light wrong: `useHueAreaChannels` on the Hue page, `takeLights` for
  the map.
- **A channel that lost a lamp or took one in keeps its record.** Its key changes with its members, so when
  no record has the key, the one that shares a lamp with it is taken (`onlySharing`). When two do, the lamps
  were put on one channel, and it is neither's: both are set aside and come back if the lamps part again.
- **A light that left is set aside** in the room's `hueLightsAside`, whole, and comes back from there to its
  place and its zone. Its numbers in there name no light. It is resized and re-zoned with the room and
  detached when its zone goes, as if it stood there, but makes no zone larger. An area that reads as empty
  sets all of them aside; an answer that is not a clean read says nothing about who left. The last known bridge
  positions go by the bridge's own ids, which can change while the order stays, so they follow those.
- **A read the file refuses is taken again after the next save that lands** (`takeAgain`), the retry's or an
  edit's: that save clears the error, and without it every light counted as unread until the map was reopened.
  A later read that lands clears it as well, unless an edit is still not on file.
- **An area made again after an undone delete has a new id, and its lights new numbers.** Rust moves every record
  from the old id to the new one in one write (`move_area` in `commands/hue/areas/kept.rs`), in the open room,
  the kept ones and the copies, zones and lights set aside included. The numbers follow with the next clean read, by key.
- **The number stays the identity between reads,** so the canvas and its object ids are as they were. What
  holds a number across a read has to let go: the map drops its selection, its undo steps and an open context
  menu (`lightsSeq`), and the read waits until the pointer is up, or the drop would land on the light that has
  the number by then.
- **The file's numbers win in a save.** An edit made while a read was under way still has the old ones, so
  `mergeEditorSave` first puts both of the editor's rooms under the file's (`numberedAs`), each light matched as
  the read matched it: of two channels a split one became, the edit goes to the one that has its record. A
  change of rooms matches by key first too.
- **Rust places the stream's channels by the same rule** (`placed_by`), the lights set aside included, so a
  light is right before any window has read the area. `fixtures/light_places.json` holds both sides to it: a
  light must not stand elsewhere in the picture than in the room.
- **A record with no key is matched by the bridge's id until the first clean read fills it,** in the open room,
  the kept ones and the stream alike (`byNumber`), and by our number only when it has no id either: 1.5.4 and
  older kept none, and the stream leaves such a light where the bridge has it until a window has read the area. That
  read comes once. Matched by our number, the light after a removed one took its place, name and lock for good,
  and its own record was marked nobody's. The id is as old as the number beside it, both stamped by the last
  read, so an area whose ids were given out anew since cannot be told from one that was not. A build before
  keys can also leave two records with one id: it gave each number it read the id now behind it and left the
  numbers past the end as they were. The lower number is the one it showed the light at and any drag went to, so it
  wins (`inOrder`), and the other stays on the map. The bridge may also name no member, or the same one twice
  (`light_key`, `drop_shared_keys`); such a channel goes by its id too, after every known light has its own,
  and nobody is set aside on its word.
- **A record that read finds no light for gets an empty key** (`NO_LIGHTS_KEY`) and goes to none. Builds
  before keys never took a record away, so every install that lost a light has one, and the next lamp to join
  took over its place, name and lock. It stays on the map until a light has its number and then goes: with no
  key nothing could tell its lamp coming back from a new one. An empty area marks none.
- **An older build keeps the keys and the list and heeds neither.** It still shifts every place when a light
  goes, but only the numbers: each record says whose it is, and the next read here puts the numbers back. An
  edit made there to a light it showed under another's record is not put back: it stays with that record and its
  light, and one made under a record that is no light's goes with it. A light
  it finds again it seeds from the bridge; here that one gives way to the place that waited, unless
  somebody placed or named it there (`asTheBridgeHasIt`, `as_the_bridge_has_it`). Whether it was placed is
  judged against the bridge's own position, which a channel keeps beside ours (`bridgePositionX`): a running
  stream lists its lights where we have put them, and compared with that a seeded record looked placed, so the
  place that waited was deleted when the map opened with Hue lit. `fixtures/huePlacesBeforeKeys.ts` holds that
  build's own functions, and `hueLightNumbers.test.ts` runs the file through them.

**The Devices channel map writes the same `hueChannels` the room map does, so it has to carry the whole record rather than flatten it.** It no longer edits positions — placement is authored here — but it still pushes and takes the bridge's arrangement. Its rebuild once emitted a bare `{channelIndex, x, y, z}` literal, dropping `label`, `locked`, `zoneId` and `zoneRelativePosition` on every save: a zone-bound channel came back detached, and with no area attribution a second entertainment area's placements overwrote the first's. `resolveChannelPlacement` returns the stored record with its world position resolved through the zone, and every position write (drag, nudge, the height inspector, "Take bridge's") goes through `model/hueChannelPosition.ts` so a bound channel's `zoneRelativePosition` moves with it — writing only the absolute pair would leave the runtime resolving the old position. Height has its own helper (`setHueChannelWorldZ`) because Rust resolves `center_z + scale_z * relative.z` too.

**A position outside the room is no position.** Up to 1.5.5-rc.6 a room resize added metres to every unbound light's [-1, 1] position, so 5 × 4 m made 8 × 6 m left a light at `x 2.3`. The stream clamped it to a wall and it was drawn off the map. Now `to_channel_placements` skips such a channel, which leaves the bridge's own position in the stream, and `resolveChannelPlacement` stores the bridge's `x`/`y` in its place, keeping the name, lock and height (`isOutsideRoom`, `outside_room`). The lights the same resize left inside the room are as wrong and look fine, so the `11 → 12` step moves them outside too: one light outside proves the resize for its area (`resizedLightsV12.ts`). Lights in a zone and lights an old region override placed keep their position. No editor writes past ±1. Until a clean read of the bridge lands, such a light has no position to show: with the bridge off, or not paired, the plan fans the area's unplaced lights out around the room's middle and the 3D room stands them there at one point (`resolveHueChannelWorld`), and nothing on screen says why. Dragging one places it for good.

**A channel's height carries its provenance, because a stored `z = 0` does not say whether anyone measured it.** Until heights were carried end to end, seeding wrote `z: 0` for every new channel whatever the bridge reported, so a stored `0` is as likely a placeholder as a measurement. `zOrigin` (`"bridge"` | `"user"`, absent ⇒ unknown) settles it without a migration or a schema bump, since an absent field already means "unknown". A new record takes the bridge's `z` stamped `"bridge"`, or `0` with no origin when the bridge reports none. A legacy record with no origin and `z === 0`, not bound to a zone, is a seeding placeholder: it adopts the bridge's height when there is one. A legacy non-zero `z` was authored locally — the height slider, or a zone the channel has since left — so it is stamped `"user"`, and every later slider write (`setHueChannelWorldZ`) stamps `"user"` too. A zone-bound legacy record is left alone — its height is the zone's projection, not a seeded default, and adopting the bridge's would quietly detach it. The start request (`to_channel_placements` in `commands/hue/hue_config.rs`) honours an unknown origin rather than trusting the number: it omits `positionZ`, so the stream keeps the bridge's own height. The bridge write-back consults it the same way: a height of unknown origin keeps the bridge's own `z` instead of writing the placeholder (`merge_service_locations` in `room_map/save_load.rs`; the write path itself is in `hue.md`). The bridge-sync state (`hueSyncState.ts`) does: a recorded arrangement carries `positionZ` only for a height of known origin (or, for a read of the bridge, only when the bridge reported one), and height counts toward "in sync" only when both sides carry one — a snapshot written before heights were recorded compares `x`/`y` alone, so an upgrade does not turn every area "not saved to bridge". "Take bridge's" adopts the bridge's height with `zOrigin: "bridge"` through `setHueChannelWorldZ`, so a zone-bound channel's relative height moves with it (`adoptBridgePlacement` in `hueChannelSeeding.ts`); how the verdict is reached is in `hue.md`. The persisted `z` stays a plain `number`. Sampling reads it (below), with a TV and without one; the region and the topology still read `x`/`y` alone.

**With no TV placed, the screen counts as standing at the middle of the front wall.** It is 1.22 m wide, a 55 inch one, its centre at 40 % of the room's height (`RoomSampling::without_tv`), in the room as drawn or, with none drawn, in the default 5 × 4 × 2.5 m. Someone with Hue lamps and no room never places a TV, and for them depth stood in for the picture's height: a lamp at the front of the room read the top edge, so two Plays beside the screen both followed the sky. Asking for a TV instead would make the room a step of the first setup, and doing it only for areas made in the app would leave two rules to explain. What changed for a user without a TV, in the default room:

| Lamp | Read before | Reads now | Share of its own part, before → now |
|---|---|---|---|
| Front left / right, 1 m up | top edge, left / right | left / right side, middle height | 0.95 → 0.70 |
| Back right, 1.25 m up | bottom right | right side, a little above the middle | 0.10 → 0.37 |
| Ceiling, middle of the room | middle | top middle | 0.50 → 0.62 |

It is Hue's picture alone: strips do not read it, an effect keeps its own virtual screen (`picture-quality.md`), and a solid colour samples nothing. A lamp's row on the Hue page and the area on the real screen are asked of the same geometry (`light_areas`). A test pattern reads the saved room as Ambilight does, with a TV as well: it used to read every room by depth. The assumed screen never goes on the wire (`geometry()` is only ever a placed TV).

**Room-aware sampling goes by the screen, and distance never excludes a light.** When the room map has a TV, the mode payload carries a `roomGeometry` projection — room dimensions, the TV footprint, and the Hue placements again — and the ambilight worker samples each Hue channel by where it stands relative to the screen (`commands/room_affinity.rs`), placed or assumed. The Hue cube maps onto room metres as `x_m = (x+1)/2·W`, `y_m = (1−y)/2·D`, `z_m = (z+1)/2·H`. Horizontal sampling is the light's offset from the TV centre along the picture's right, in half-TV-widths, clamped, so a lamp well to the left of the screen samples its left edge rather than a point off the frame. Vertical comes from **height**, piecewise: floor → bottom row, TV mount height → centre, ceiling → top row. Depth does not stand in for vertical, which is wrong for a floor lamp beside the TV; an unknown height (`positionZ` absent) samples at mount height rather than letting depth decide. The mount height defaults to 40% of the room height (`DEFAULT_TV_MOUNT_HEIGHT_FRACTION`), resolved at runtime rather than written so it follows a room-height edit. Distance from the screen centre — 3-D, normalised by the farthest room corner — only sets the ambience blend (`screen_affinity`) and never how far a lamp looks (that is by what it is, `picture-quality.md`), and no light is ever dropped. Affinity runs from `1` at the screen centre down to `ROOM_AFFINITY_FLOOR` (0.25) at the farthest corner, linearly in distance, rather than to `0`: the scene stage blends `b = 1 − aff·(1 − lean)`, so at `0` a far light took the frame-wide ambience alone and lost its side of the picture, and every lamp at the back of the room showed the same colour. The floor keeps at least a quarter of the light's own region wherever the frame is structured enough to keep regions at all (`lean < 1`). Geometry that fails validation (non-positive room, TV outside it, a mount above the ceiling, a non-finite placement) is logged as `[room-geometry] rejected — <reason>` and the worker reads by the bridge's `x` and depth, the old rule (`legacy_sample_table`), which has no floor; it is never a refused mode change and has no status code. `RoomAwareIndicator` still shows only where a TV is placed, and does not say that removing it turns anything off. Sampling stays relative to the TV rather than to a viewer: a viewer anchor was considered and dropped, and `RoomGeometry` can take an optional one later without breaking the shape.

**A drag reaches the running worker through a cell, not a restart.** `roomGeometry` is deliberately left out of the `apply_mode_change` fast-path equality list. The fast path writes it into `RoomGeometryLive` and bumps a generation counter, with a TV in the room or without one; the worker reads that counter once per frame and rebuilds its per-channel table only when it moved, overlaying `huePlacements` onto the stream's channels by `channel_id` with the same `apply_channel_placements` the stream start uses; an effect redraws its lights from the same cell. Without a TV the placements were once not sent, so a dragged light kept its old place until the stream started again. The placements travel twice because the stream's copy is fixed at stream start — restarting the Hue stream per drag commit is exactly the teardown this avoids. See `capture-and-pipeline.md` for the fast-path rule it is an exception to.

**The geometry is projected when the mode is applied, and never stored.** Rust projects it from the saved `roomMap` and `lastHueAreaId` each time the lighting transaction applies an Ambilight or Effect mode (`room_sampling_from_state` in `commands/hue/hue_config.rs`: `to_room_geometry`, or the room round an assumed screen where no TV is placed). `normalizeLightingModeConfig` still drops the field, so a persisted `lightingMode` can never carry a geometry that outlives its room map. The room map has many writers and none of them knows about the worker, so the reload lives where every write passes: a window's save of `roomMap` or `lastHueAreaId` re-applies the running mode 300 ms after the last one (`lighting-transaction.md`, "Settings refresh"), and the unforced re-apply reaches the worker through the geometry cell below rather than a restart. It used to be the main window listening to its own saves, with a retry around a dispatcher cooldown that dropped rather than queued; a save from any other window was never seen.

**A channel placement names its entertainment area, because `channelIndex` is unique only inside one.** `HueZone` has carried `entertainmentAreaId` since v1.5 (and the since-retired `hueChannelRegionOverrides` was keyed by it); `hueChannels` was the one place that was not, so two areas' channel 0 were a single record and the second area's placements overwrote the first's. The `4 → 5` migration backfills from `lastHueAreaId` — sound because one bridge is paired at a time and, until this landed, a second area *overwrote* rather than joined. A state with no `lastHueAreaId` is left unscoped rather than bound to an invented area, and an unscoped record is adopted by whichever area is being viewed. Treat empty as unscoped rather than testing for `undefined`: the field is nullable like `zoneId` because the Rust mirror echoes `None` back as `null`, and a strict `=== undefined` hides every round-tripped record from every area.

**The editor shows one area at a time, and the object-id scheme is why.** Room-map object ids are `hue-<index>` with no area (`model/objectId.ts`), so rendering two areas at once makes a selection ambiguous — every mutation matching on `channelIndex` alone would hit the same-numbered channel in the other area. `useRoomMapDocument` filters to the active `hueAreaId` and writes back through `replaceHueChannel`, which matches area *and* index against the full stored list. With a bridge and no area chosen there is no light and no zone in the room, and the dock's note offers the choice, or to make one where the bridge has none (`lightsOnShow`, `useMissingHueArea`): every area's at once stood over each other. After a forgotten bridge, where there is no area to choose, every area's lights are drawn, and two with the same number share an id: a pick or a drag of either is the first one's. The filter has to cover every reader and writer keyed on an object id, not just the drawing: the object list, the inspector and the property bar once read the unfiltered config, and the nudge, typed-position, lock and zone-assignment paths matched on the index alone, so another area's same-numbered channel was listed, shown or moved. They all go through `model/hueChannelScope.ts` or the editor's area-scoped config now. Placing several areas independently is P3 work and needs a wider id first.

**Rust's room-map structs are read, never handed back.** `HueChannelPlacement` in `models/room_map.rs` holds only what the write-back to the bridge reads, and `hue_config.rs` deserialises its own reduced records. A command that took the channel list and returned it would erase every field its Rust struct lacks: `locked` was lost that way until zones stopped going through Rust.

**An editor's output is a subset, so it is merged into `hueChannels`, never assigned over it.** The panel only ever sees the channels one bridge is currently reporting. Assigning that array onto the config deleted every placement outside the view — another area's, and all of them while the bridge was unreachable. `mergeHueChannels` keeps the untouched records, which is the same rule as "the editor never deletes a Hue channel" applied to the save path rather than to a delete button.

**A zone is a cube in metres, so its Hue scales differ.** The Hue frame is unitless: every axis runs
−1 to 1 and the room is stretched onto it per axis (width to x, depth to y, height to z). A zone has
one edge in metres on all three sides, and each axis's scale is that edge over its own side of the
room; from above it is a square and in 3D a cube. An earlier build made the three scales equal, the
shape the Hue app's editor draws, but in a real room that is a flat box (6.25 × 4 × 1.35 m in a
12.5 × 8 × 2.7 m one), and the maintainer chose the cube the room shows. The cost is the ceiling: a
cube cannot be taller than the room, so the edge runs from the band on the longest side (`0.05 ×`
it) to the shortest side, nearly always the height (`zoneEdgeBounds`); in a room too long for any
cube the two meet and the scales are held to the band per axis. The bridge never sees a zone — only
the positions resolved through it (`hue.md`, "Entertainment positions"). A bound light stores its
place relative to the zone's centre, so moving or resizing the zone carries its lights with it; a
dragged bound light is held inside its zone and leaves it only through its zone picker. Loose lights
and overlapping zones are both allowed. The dock edits the edge in metres, grown about the centre and
capped where the far side meets a wall, the floor or the ceiling (`maxZoneEdgeAt`), and the centre's
height; from above "Add zone" arms a draw, a square a drag pulls out, and a click drops half the tallest
cube (`model/zoneRect.ts`). Every write goes through
`withCubeEdge` (`model/zoneCube.ts`), which clamps the edge and the centre so `|center| + scale ≤ 1`
on every axis, and `hueZoneRules.ts` refuses a zone that breaks the band (`ZONE_SCALE_MIN` to 1 per
axis) or leaves the cube, whichever path wrote it. A room resize makes stored zones cubes again
rather than refusing them. `isCubeZone` compares in metres within a millimetre: scale × side picks up ~1e-7
through JSON and f32, and a tighter test rewrote the file on every load.

**A file an older build wrote is made a cube where it is read, and a light moves only out of its
zone.** The `11 → 12` migration (`cubeZonesV12.ts`, a frozen copy) gives each zone the middle of its
three sides in metres, grown to cover its bound lights' spread and capped at the ceiling, with its
centre moved only as far as covering them needs. Each bound light's relative position is then
rewritten from the new cube, so it resolves where it did; one the capped cube still cannot hold
leaves the zone at the position it had, since clipping it would move it on the bridge. Schema 12
shipped in no build when the step changed from cubes in Hue units to cubes in metres, so the step
was rewritten rather than followed by a `12 → 13`; a released step stays frozen. The live
`cubeZones` runs on every load and room switch, because a file from the Hue-unit build or a v11
build can hold a zone that is not a cube in metres. Before v11, zones were made at `centerZ 0,
scaleZ 0.5`, which held every bound light to the middle half of the room's height; `10 → 11` opened
them floor to ceiling, keeping each light's height. Readers keep the general `center + scale ·
relative` formula on every axis.

**The editor's chrome is one floating dock of fixed height, and the room gets the rest.** A toolbar
above, chips down the left, a 300 px side dock and a coordinate readout used to take a quarter of the
window and every fit's zoom with it. Now the room fills the face; the View|Edit switch, a corner
capsule (undo, redo, zoom, the keys) and the room-aware pill float over its top, and one 68 px dock
floats over its foot (`ui/dock/`). While nothing is selected the dock's slot is Add,
the templates, the room's width and depth and the Hue area's state — and Add opens the library above it: shelves of cards, each
piece drawn from above, at a fixed height so a change of shelf moves nothing
and only fades the next one in. There are
two shelves: Furniture, led by the TV, and Light, which holds the LED strip and, with a Hue side, a
zone — a third shelf for the screen and the strip split the lights in two. Furniture's cards are what people
call the things, not the stored types: a desk and a bookshelf are models of a table and of storage and have cards
of their own, so the plain table is the dining or coffee table it reads as. TV and monitor are two cards for the
one screen: the one the room has is ticked and selects it, the other makes it that where it stands. Two rows of
tiles in the slot left no room for kinds the room gains, and the image, which traces the room
rather than furnishing it, moved to the room's settings. With a selection the slot holds its card
(below); the rail opens the objects list and the room's settings as popovers above it.
The height never changes with what it shows, so nothing above it moves, and `ROOM_MAP_FIT_INSETS`
keeps a fit's room clear of both bands. The objects list is the keyboard's way to select furniture,
the TV, strips and images at all, and the way to reach a piece the dock covers. A selection made
from the dock lands keyboard focus on the card's first field and gives pointer focus back to
the editor root; one made in the room leaves focus alone and is announced instead. A button that
goes with its own press (Unlock, Lock, "Straighten") would drop the keys on the page body: pressed by
keyboard or out of the open sheet it hands them to More, otherwise to the editor. A value typed in the
dock is saved before a press on the room or outside a popover takes its field away (`leaveFieldIn`),
since React reports no blur for a field it unmounts. Escape in the
dock goes back to the editor without letting go; on the room, and on ✕, it steps back one
selection — an object, then the zone it was picked over, then the palette — and a click on empty
ground lets go of both (`clearSelection`), since `select(null)` alone left a zone selected under the
palette.

**With nothing selected the room's own size is in the dock, by name** (`dock/RoomSizeFields.tsx`): a template
is picked by its look and is the wrong size for nearly everyone, and in the panel the three numbers stood behind
a button, told apart by a small arrow each. They are a card's own fields, under Width and Depth, and are
in no second place. Height, shape and the rest stay in the panel, since few change them. They stand outside the
toolbar of buttons, whose arrow keys a number needs for itself. While a template is on show in the room's place
they keep the saved room's numbers and take nothing. The longest Hue note leaves 79 px beside them at 800 px, in
Turkish.

**A card is one row, every value under its name.** It was two rows of frameless values marked by a
letter or a small glyph (X, ↔, ⌀) and up to six icons in a row. Nothing told a value from an action,
Y stood for a height in one place and an axis in another, and picking another kind moved nearly
every edge. Now each kind says its card once as data (`ui/dock/card.ts`, built by the `*Card.tsx` in
`ui/objects/`) and one bar lays them all out (`CardBar`), so a new kind cannot bring a layout of its
own:

- *The models are picked by their pictures* (`objects/ModelGrid.tsx`): a row of three, or four to a row where there are
  more, under the one that goes by the piece's size and place. The pictures are drawn from the 3D models by
  `node scripts/build/model-pictures.mjs` and committed as WebP (`objects/modelPictures/`), since drawing them in the
  app would open a second WebGL context for a list, and starting one there takes longer than reading the list. Beside
  them `made.json` keeps what each model was made of: its points, its box and its mean colour.
  Nothing notices a model added, removed or changed since: run the script again after one and look at the pictures.
  The lamps have theirs the same way (`objects/lampPictures/`), for a Hue lamp's models and the
  house's own: each is lit in a warm white in a small dark room, with the floor, the wall or the ceiling it belongs to,
  since a lamp is told by its light, and one that hangs by what it hangs from. They are files of their own, not inlined, so the card's chunk does not grow with them.
- *The 15° step sits in the box of the angle* (`angleField`'s `action`): a button apart from the number it steps
  read as another thing. A desk's and a Hue lamp's angle is under "More", so their buttons stay in the row, and a group and a
  TV that hangs have no angle to sit in.
- *The room's panel holds the room*: height, shape, floor and walls, and the grid where one is drawn. What is done in it
  stands where it is used: the magnet over the room, the eye that draws every zone's bounds over the Hue lights in
  "Objects", a floor plan among the furniture in "Add", and a copy or a template under the room's name.
- *Three looks for three things.* A box is a value to change, a filled button does something, plain
  text only tells. Amber is at most one button, and only where it is what to do next: a house light's
  "Use a Hue light", a strip off its wall.
- *One grid.* Every value is a whole number of 40 px columns with 8 px between, and a name starts
  where its value does, so an edge stays put from one card to the next and between the languages.
- *What does not fit goes under "More", never away.* `useFitting` measures the space and gives up
  the least used value first, a width with its depth. More is the same button on every card, and the place on the floor
  is always its last pair: it is mostly dragged, so typing it can wait a press.
- *What is done from "More" is a plain list* (`dock/MoreMenu.tsx`), the same on every card. As buttons of different
  widths, wrapped, no two edges lined up. One action is one 32 px row: its icon in a column of its own, its word, and
  where it is on, a check at the end. What shapes or places the piece comes first, then what leads to another page,
  then the lock, a thin line between them (`MenuVerb.group`). The values over them stand two to a row, a width beside
  its depth and the place last; an odd one takes a whole row, so no box ends where nothing begins (`fieldRows`). The
  arrows, Home and End go between the rows, Escape back to the button; opened by keyboard, it takes the focus in.
- *How high a thing hangs or stands is not on its card.* It is set on the stick beside it in the room ("One height, one
  place", below). A strip's is, since it has no stick, and so are the sizes, a window's sill among them. A height the app picks itself (the screen's 40 %, a strip at
  the skirting) shows as a placeholder and is never written.
- *A locked object says so by its main button*, which unlocks it, and holds everything else.
- *Several are picked the same way everywhere*: ⇧ and a click adds one or takes it away, in the
  room and in the objects list, where ⇧ and Enter do it by keyboard and the list stays open for the next; a plain
  press on one of them keeps the group, one on anything else lets it go, and from above carries that one alone. Looked down on, a drag of the floor is a
  box that picks what it takes in; from its corner that drag turns the room. A window and a door, built into their walls, and a floor plan are picked alone. The arrows
  move all of them (`nudgeGroup`), R turns them and ⌘D copies them (`useGroupKeys`), a held arrow or R one step to undo. One that
  an undo or the bridge takes away leaves the group with it, and one left alone is no group.
- *Several selected are one card*: how many, which, one bin, and the turn and copy icons a single piece has, in the same
  places to the pixel (the bin is as wide as the bin and "More" there, `Main.last`), off where the group has nothing to turn or no copy. The bin, Delete and the menu's
  Delete are the same call (`removeGroup`), a locked piece and a Hue light staying. The card used to
  be the last-picked piece's, whose bin took that piece alone.

**From straight above it is the same room, locked, calm, and marked.** T, or Top in the corner, turns the 3D
room up until the TV wall is at the head of the screen, and back to where 3D looked from. There the camera only
moves and zooms (`aboveView.ts`), so a drag on a piece carries it at once, with nothing picked first, and ⇧ raises
nothing.

- *A second view draws it.* The full look (glow, shadows, the lamps' light) is for looking at the light, and hid
  what stood under it. The calm one has daylight alone, plain shading and lamps at nothing; what hangs over the
  room keeps its press area but not its body. The full view turns first (300 ms), the calm one opens over it and
  fades in, and the full one is parked as on any switch. One view changing its look had to build its scene twice
  per visit. A computer that draws the lean room, or has no second context to give, does use one view for both, whichever
  look or face it was opened for (`look: "full"` on the kept view); one opened for the calm look then draws 3D without glow and shadows.
- *Both are kept for the 20 s.* The first way up takes about 0.8 s and a return about 0.65 s with no frame
  over 12 ms. The second view costs about 80 MB of the graphics process and 10 MB of the page, given back after
  the 20 s. (Headless Chrome, 1000 × 700 at 1.5×, a crowded room, 2026-12-25.)
- *It costs what the 2D plan did.* The same day, moving the view: 6.1 ms a frame (165 Hz, the screen's own limit) in
  the full look, the calm one and the plan there was alike, and 16.7 ms (60 Hz) with no graphics card, where the 3D room
  from its corner takes 50 ms. The marks' own share fell from 3.5–5.2 ms of script a frame to 1.3–1.4 when only
  their layer moves with the view (`Marks` in `AboveOverlay.tsx`): keep where the plan lies out of what they are drawn from.
- *What a centimetre-wide thing is drawn as is a mark* (`ui/above/`, over the canvas): the bridge's own number for a
  light, a ring for what hangs overhead, a strip six pixels wide at any zoom with its height beside it, a line for a
  window and a picture, the swing of a door, a computer through the desk over it. They are placed from the frame the
  view has just drawn (`onFrame`) and inside it (`flushSync`): a render later they trailed the room. They are those of the map the room was last drawn from (`AboveFrame.drawn`):
  under a held R it is built again at most every 200 ms, and by the map of now a number stood where its lamp was not yet. But for what is
  pulled or typed in they take no presses: the canvas has every pointer, and asks `aimAt` (`model/aboveMarks.ts`)
  what a press is on before it asks the scene. So a lamp over the coffee table is taken by its ring, and the table inside it. Everything
  picked is marked among them, a whole group too: the room's own mark is under a strip and a number.
- *The picked piece has a frame*, handles and a knob (`SelectionFrame`, `usePieceHandles`), the scene
  drawing it as they go (`holdPiece`) and one write when let go. A handle goes as far as the walls, inner ones too, let the
  size be (`fitsSized`), the other side staying: past a wall the piece was pushed back in as it was let go. Turned beside a
  wall it is shown where it lands. The scene's own mark stays off it, since the two
  doubled every line. Its distances (`model/pieceGaps.ts`) are to the wall or the piece it faces on each side,
  past rugs and what it lies over; typing one moves the piece across that way alone. The screen's to its two sides stand close by it,
  between it and its height stick.
  Words keep clear of the view's foot, where the key hint and the dock lie over the room (`ROOM_MAP_FOOT_PX`, given down as
  `WordsFloorContext`): with no room under the piece its name goes over it, past the knob, and the distance under it into it, and
  the height of a strip on the front wall stands in the room. The word of the strip behind the screen stands before the screen, or
  behind it where a handle of its desk or the picked piece's name or distances would lie over it (`placeScreenWord`): a desk turned
  by a quarter has its middle handles there. By the back wall the name is behind the screen itself, so the word asks where name and
  distances go (`placeName`, `placeGap`, the same the picked piece draws them by) and goes past them. The room itself is fitted
  as before: smaller, it would lose a seventh of its size to a line that is there while something is picked.
- *The few marks that take the pointer give the room the rest of what is the room's.* The handles, the knob, the distances and
  the notch's marks lie beside the canvas, not in it, so `AboveOverlay` hands it the wheel, opens the piece's own menu, lets
  a drag through while Space is held, and counts as the room for a library card let go. None of them is a button:
  one keeps the focus after a press, and R and the arrows were dead until the room was clicked.
  A handle and a distance are taken from further than they are drawn, so off the drawn mark a press is what lies there
  (`passPress`): a lamp, a strip or a piece beside the picked one or on it, but not what that stands on, nor a rug, which lie
  under all its handles (`pressIsFor`). A press on a handle that never moved goes on to the room as a click, with Shift too; on the
  drawn mark only where something else lies under it, since the floor's would let go of the piece.
- *The grid is the room's own switch.* A carried side lands on a line within the reach a guide has, the lines
  counted from the room's middle, as they are drawn.
- *A zone is drawn over the furniture there*, without its two heights, which fell on one spot: the stick has its base.
- *What a press on the ground itself does is asked in one order* (`AboveGround` in `aboveView.ts`, answered by
  `useAboveGround`): a zone being drawn and a picked floor plan image come before whatever stands there, then the view asks what
  that is, and only for nothing at all is it a wall or the box on the floor. So a sofa against a wall is still the
  sofa. The view keeps the pointer throughout, so Escape, a lost pointer and the slop are the ones every carry has.
- *A wall is pulled by a line that says its length* (`model/aboveWalls.ts`, `AboveSketch`): "5.00 → 5.50 m" on an outer wall, which
  goes in 5 cm steps, and the lengths of both its neighbours on an inner one, which goes to the centimetre. Only
  the outline is drawn as it goes, and the map is written once, on release: a room built for each step takes 40 ms,
  and one squeezed on the way pushed its furniture together for good. An outer wall resizes the room by
  `resizeRoomFromSide`; the middle of the room is the scene's origin, so the view is moved by as much
  (`stay`), or everything that had not moved jumped by half the pull, and the same for its undo. An inner wall stops at the last
  outline the contract accepts. A double-click on a plain room's wall cuts a U notch — only there, since eight
  corners is the most an outline may have. A cut has two marks of its own (`AboveNotch`): one that slides it along
  the walls and one that takes it away. All of it is the pointer's alone; the Shape row and the size fields are the
  keyboard's way to the same rooms.
- *A floor plan image lies on the floor to place pieces by* (`scene/floorPlans.ts`), and pieces turn faint while it is picked. Its
  place is stored in pixels of the drawing the 2D plan had, 80 to a metre. That is part of the file format now
  (`PLAN_PX_PER_METRE` in `model/floorPlan.ts`), so an image placed in an earlier build lies where it did, and nothing was migrated. It
  is taken with a click on bare floor once nothing else is picked, and then carried from anywhere on it, over
  whatever stands there; four corners size it, both ways alike. In 3D from the corner it is not drawn: it
  would be a page on the floor of a furnished room.

**Where no 3D can be drawn the room is a flat picture, and it is kept small** (`ui/flat/`). It is for two people: one
whose computer opens no WebGL, who gets it with a line and a way to try again, and one who works in the system's
high contrast colours, for whom it is a third segment beside 3D and Top, since a lit room is the one thing those
colours cannot reach. The lines, the numbers and the selection are drawn in them, and each light is a Tab stop
under its name, which no light in a 3D canvas can be.

- *Pieces, lights, windows, doors and pictures move here, and nothing else ever does* (`movesFlat`). That is the rule that keeps it from growing into a second
  plan. It has no size handles or turn knob, no walls to pull, no notch, no strip points, no zone to draw or carry
  and no floor plan image; each has the cards, the room's panel or the keys, and the 3D room. What the panel, the camera button
  and a strip's card say of dragging is said for this picture where it is all there is. A strip's points are drawn only once the
  keys are on one, as marks that take no press. A strip picked together
  with pieces goes with them, as it does with the arrows. Something new for the room is added to the 3D room, and here only as far as
  it must be seen.
- *It is made of what is there.* The pieces are the library's drawings, everything over them is the marks from above
  (`AboveLayer`, given a frame by it and not by the 3D view), a press is asked of the same `aimAt`, a drop goes
  through `landCarried`, a library card through the same `useLibraryDrop`, and what is held is drawn where that landing would put it
  (`landsBy`), so letting go never jumps. With a piece in the hand the other keys wait, but for Esc: nothing here is turned in the
  hand, and a key that turned or stepped it wrote a change of its own under the drag.
- *Its wheel is a listener of its own, not React's,* which is passive: the window zoomed under a pinch.

**One height, one place: a stick beside the thing in the room** (`HeightStick`). A light, a lamp of the house, the
screen, a picture and a zone are raised by it, from the floor under them to the ceiling, in 3D, from above and in the
flat picture alike. The card had the same value as a number and a slider, and the maintainer asked which of the two to
use; the one in the room shows what it does, so the card's went (`Card.stick`). So the stick has to do all the field
did. It is a slider to a reader and to the keys; its number is pressed to type the height whole, or reached by Enter or
Tab from the slider, and cleared it goes back to the app's own height. Within 4 cm of where the lamp hangs, or of the
top of the piece under it, a drag is taken there; a key and the number are not, since 5 cm steps would never have left
the stop. The stop itself is a button for the keys too. On a locked thing the stick still says how high it is, and
holds still. And it is there whenever its thing is picked: one that went out of sight has it at the edge it went past.
The view reports where the selection stands
after each frame it draws (`onSpot`, `standingSpot.ts`), and the stick writes its transform straight to
its element: no loop of its own, no render while the camera turns, nothing at all while the room is
still. It is read against the room, so its thumb is level with the light, except where the room draws
the light at a height of its own (a ceiling light at the ceiling, a table lamp on its table): the thumb
is then the stored height, which the stream samples, and the amber box stands where the light will be
drawn, by the fixture's own rules (`lampFixture`). A light whose height is not known reads as the
screen's, where the room draws it and the stream samples it. A zone that holds the light
to a part of the height marks that part on it, and where the top row or the dock cuts it short it
keeps the scale and a drag goes on past its end. Only a room too small on screen for a hand to stop a
centimetre in is spread over a stick of its own length. Escape or a lost pointer mid-drag puts the
height back, as with a carried piece, and a drag brought back to its start leaves no undo step. A stick
that goes under the hand drops what its card only held, and one that goes or is locked with the focus on it hands the
keys back to the editor. It
changes sides at the window's edge and goes while the light is carried. It is drawn
outside the dock through a context, not props: a card fading out keeps the props it had, and its
stick would have stood beside the next light. A strip has none and keeps its field: its height is drawing-only, and a shaped one has a
height for each of its points. From straight
above and in the flat picture floor and ceiling are one spot, so there it has one length and a scale of its own, its
ends and the piece under the light named; the flat picture says where what is picked stands by `flatSpot`. It is a chunk
of its own, fetched with the first light picked in 3D, to keep the room map's under its budget.

**A furniture or TV card dragged out of the library is the piece itself until it is let go.** Past
the click slop the drawer closes and the card's real model floats on the 3D floor under the pointer
(its glyph in the flat picture), warm-tinted over an amber footprint band, so it never reads as
a placed piece; where its middle falls outside the room the band turns red (dashed in the flat picture) and
the cursor says no. Letting go adds it there in one history step and selects it, the 3D ghost
sinking the last 12 cm onto it; Escape, letting go over the dock or off the room, or the window
losing the pointer adds nothing. Nothing reaches the map, the history or the selection while it is held,
and the view only moves a ghost (`CardTarget.preview`): a build per pointer move is what the
carry's lift was made to avoid. The drag listens on the window, since the card goes with the drawer;
it eats the one click the drag ends with, which on the room's floor would deselect what just landed,
and takes Escape in the capture phase, ahead of the editor's own. Strips and zones stay click-only:
both are placed against a wall or a light, not on the floor. A piece added by a press or duplicated is simply there: only a template raises its pieces. The drawer is its own chunk, fetched when
Add is reached, to keep the room map's chunk under its budget.

**The View face selects lights, not furniture, and shares the selection with Edit.** The 3D
room is drawn as a few merged meshes, so a raycast against them cannot say which piece it hit; the
scene hands back one oriented box per light, piece and screen (`room-view/model/picking.ts`) and a
click tests the ray against those. A light the ray passes through wins over a nearer piece, so a
lamp on a desk or half behind the sofa is still the one clicked, and a light is picked as if it were
at least 32 px across at the current zoom. A press that moves more than 3 px turns the room instead. A click on furniture keeps the light that was selected — View has nothing to say
about a piece, and Edit is one switch away — and a furniture or image selection made in Edit is shown as nothing in
View but left stored for the way back. The selection's mark (`scene/selection.ts`) is moved, never
rebuilt: a floor outline under a piece, a frame in front of the screen, and for a light a ring that
faces the camera, never under 20 px, with a faint copy drawn through whatever stands in front. The
View dock is the editor's box (`ui/dock/DockFrame.tsx`): the button of the list, and beside it all the lights in a
line, or one light's card in the editor's parts, with Blink, "Turn on" for one that is off, how it stands now, and the
way to its place in Edit. The screen is the strip behind it, in the room and in the list, so a press on it picks that
strip; one no strip lights is furniture here. What stops
a light (offline, no port) comes before how bright it is, since a narrow card cuts the line's end.
Edit's Hue card has the same Blink from the same answer (`view/hueBlink.ts`): a running stream blinks its own
lights (`hue.md`), so the button is held only where there is no bridge or no matched light, and while another
light blinks, as on the Devices page: two at once would not tell which is which. Until the area's channels
have been read it says that instead of calling the light unmatched. What a stream cannot reach, or a key the
bridge refuses, is said after the press, whole: beside the name in View, over the dock in Edit.
Identify sends an empty key, which the command resolves from the keychain, so the room never holds a
credential; a strip, or the screen through its backlight strip, blinks as the light it is, by its
id. How each strip stands is that light's word (`useUsbStripStatus`), the one Lights has for it; of two saved
on one port it is the first. A strip's card has that word for every state, and one that cannot be lit, switched off or for want of a port, an answer or its LEDs' setup, says it in Edit too (`awayWordOf`): after its height from above
and in the flat picture, picked or not, under the pointer in 3D, and on its card; the screen under the pointer says it for the strip it lights by. The room of either face draws such a strip dark whatever runs, but for one
linked to no port, which glows with the mode: a room can be planned before its strips are there;
and the wall behind a screen without its strip's light (`unlitStrips`); while the lights are not read yet nothing is. The lamps' colours are placeholders;
while a mode runs they have their own, as the strips do ("The room shows the strips' own colours", below).

**A light has one name in both faces** (`model/lightNames.ts`, read by `useLightNames`): a lamp the user's in the room,
else the bridge's, else its channel's number; a strip the name every page has for the light on its port, else its LED
count. The bridge's name is only shown, never written into the room, so a lamp renamed in the Hue app goes by its new
name here.

**View has its lights in a list beside the room, not in a row under it.** The row held six of twenty lights and said
nothing of the rest. "Lights", at the dock's left end where Edit has "Objects", opens `RoomLightsPanel`: a chunk of its
own, read as the button is reached, 272 px wide from the face switch down, to the dock at most, shut at every start and kept as
it was left for the session.

- *It is no popover.* A press in the room picks a light, and must leave the list open. The room moves into the part
  left free (`leftInset`, eased as a camera move is, the canvas never resized), so no light stands under it; where that
  part is narrower than the room is wide, the room is drawn smaller.
- *What is in it* (`model/lightList.ts`): the Hue lamps, the strips the room draws, and under "Not in the room" every
  other light the user has. The house's own lights are not: nothing drives them, and they are picked in the room. A word stands only by one that cannot be lit. From nine lights on there is a search field and each
  group has a head, whose press picks the group.
- *What is picked* (`useLightPick`) is the selection both faces share while it is one light of the room. Several, and
  one with no place in the room, are kept beside it, and are let go of once anything else is selected. ⇧ adds one, in
  the list and in the room; from two on every row has a tick, so the pointer alone will do. The row the pointer or the
  keys are on rings its light (`hintedId`), the strip behind the screen through the screen.
- *Under the list* is what is done to the one picked: its switch, Blink and, of a Hue lamp, "Set on screen"
  (`useLampOnScreen`; `ui-and-shell.md`, "Set on the screen"), which the dock's card then leaves out. A
  Hue lamp's switch is all of Hue's and says so. The panel hangs from the top and gives way at its foot: the place is
  as tall with nothing picked, and a white, which is 104 px shorter than the wheel, leaves the list as long as that
  does. So neither a row nor "Colour | White" moves under a second press, and nothing keeps a hole for the wheel. In a
  window under 1000 px wide or 720 high the two take turns in one place, and ‹ leads back.
- *Its colour* is there too, under Solid (`useLightPaint`, `model/lightColours.ts`, `contracts-and-state.md` for how it
  is kept). With nothing picked the wheel is everybody's, the one of the Lights page, and takes back what single lights
  had. With lights picked it is theirs alone, and "Brightness" is a share beside everybody's: a warm white has no darker
  shade, so without one there is no dim white lamp. A dot stands only by a light that has a colour of its own, stretches
  as a bar. "Same as the others" takes what is picked back, "Previous colours" what a colour for all last took, as long
  as nothing else has come (`useSolidColorDraft`, so it stands on the Lights page as well); both have the place of the
  line under the name, so nothing moves. In a film or an effect the colours are kept and not seen: the wheel's place
  says so and leads to Solid, with the kind alone, which brings them back.
- *A stretch of it* is chosen on a bar in the dock's card (`LightBar`, `model/lightParts.ts`), and the wheel, the
  brightness and the way back are then for that stretch. The bar is the strip laid out straight, first LED on the wire
  to last with its sides named from the layout, so it serves one that stands hidden or has no place in the room. A
  strip begun in the middle of a side has that side at both ends. A lamp with several colours has its zones instead,
  chosen whole. Without a layout there is no bar: nobody has said where the strip ends, and a stretch would not be
  shown. The choice is the page's alone and is never sent; the next light that is picked is whole again.
- *The same strip stands out as a band in the room* (`StripBand`, `model/stripBand.ts`), a hand outside its screen or
  along its run, before whatever stands there. It is an SVG over the canvas, not a part of the scene: as wide at every
  zoom, in no pass of the drawing, and in a chunk of its own. The view only says after each frame where a point of the
  room is on screen (`onProject`). Both work by one hand (`useStretchHand`), and the band has no keys, since the bar has.
  A drag round the screen stops at the first LED and the last, for a stretch has one start, and stays there until the
  pointer is back on that side. At the corner where both ends lie the first movement says which is meant. A painting
  holds so many stretches (`PAINT_LIMITS`): one too many is not made for any light, and the list says so. LEDs left
  over past the layout are in neither the bar nor the band. Picked with its band, a
  strip is turned to: the camera goes round to before its screen or its wall (`stripFaces`), a little to the side it
  came from, and no closer than all of it fits. One wound round a pole has the bar alone.
- *A strip with no place in the room* gets one by its port (`withStripForPort`), as it would when it is added, and Edit
  opens on it. The room knows a strip by its port alone, so a WLED device and a light of another brand have no such
  button.

**A room that is not a rectangle is an outline over its dimensions, never a replacement for them.**
`roomMap.footprint` holds 4, 6 or 8 corners of an orthogonal outline (an L, U or T) in plan metres,
read only through `resolveRoomFootprint` in the contract: anything it cannot use — diagonal or
touching walls, a wall under 10 cm, a box that is not exactly `[0, W] × [0, D]` — reads as the plain
rectangle, and nothing is ever scaled to fit or written back on load. `dimensions` stays the bounding
box and the only shape Rust sees: the Hue cube mapping, room-aware affinity and the emitters all use
it, so a lamp standing in a notch is sampled as if the room were the full rectangle. That is a
knowing simplification; the outline decides what the room looks like, not how it is lit. A writer
removes the key for the plain rectangle and changes it with `dimensions` in one apply, so the two
never disagree on disk; an empty room drawn into an L is no longer offered the templates. Its
walls are pulled and cut from straight above ("A wall is pulled by a line that says its length").

**The room's finish is the editor's alone, and an unknown value is kept.** `roomMap.surfaces` names
the floor (`FLOOR_FINISHES`) and the walls' paint (`WALL_COLORS`) from named lists of ten — no hex, so
the palette stays one the lights read well against, and the colours live once in
`room-view/model/surfaceColours.ts` for both the 3D room and the Room settings discs. Only the 3D
view draws it; Rust neither mirrors nor rewrites it (a Hue forget keeps it, `forget.rs` pins that).
`resolveRoomSurfaces` reads it and never writes: a pick spreads over what is stored, so a floor a
newer build chose survives this build changing the walls. A template keeps the room's surfaces, the blank one too: it clears the layout, not the finish. A
pick is a gesture, since every `roomMap` save refreshes the running mode. Glass walls were left out:
a second wall material breaks the scene's fixed draw count, and they wait for their own change.
The lists' order is the discs' order, light to dark and the woods first, so reordering the keys is
free — nothing stores an index. Every plank and tile is a flat quad merged into the floor's one draw,
its `uv` saying where on the piece a point is; the shader draws the seam from that (`SEAMS` in
`scene/finishes.ts`), 4 mm wide and never under its share of a pixel. As gaps between boxes the seams
fell between samples and broke into dashes. Sills carry `NOT_FLOOR` instead, so no line runs round them.
herringbone lays 9 × 45 cm planks on the lattice n·(w, −w) + m·(l, l), one plank along each axis per
point, which tiles with no gap and no overlap; a
checkerboard counts its squares from the room's corner so a notch does not shift the grid. A disc
shows its pattern in CSS (`floorSwatchCss`): rows, a diagonal for the zigzag, a grout grid, a
checker. Ten in one row ran out of the panel, so each set is two rows of five. Herringbone is the
costly one to build: a 10 × 8 m room is about 2,000 planks and 8 ms to lay against oak's 300 and
1.6 ms (Node, M4 Pro), once per scene build and still one draw.

**Every colour a picker offers is told apart from every other.** A piece with no tone stored has a look of its own, and
nearly always one of its named tones is the same: the bookcase's own is oak. Both were offered, the first as a crossed-out
disc, and "Default" and "Oak" could not be told apart in the room either. So the first disc is what the piece is by
itself (`ownLook` in `furnitureModel.ts`), in its colour and named "Default · Oak", and the tone that is the same is not
offered beside it. It is still read: a room that has it stored is drawn as it was, with the first disc marked. To make
the named one different instead would have repainted every room that has it. The one tone made different is the plants'
white pot, too near the cream one a plant comes with. Every kind, the curtains, frames, desk
legs and walls were measured by CIEDE2000, 7 at the least; cream beside the wood's white, which read as one, is 5.2.

**A new paint goes over from the old one** (`scene/recolour.ts`), in the 320 ms the picker's ring needs to be seen to land.
The room is built again for a paint as for any edit, and its parts' vertex colours start as the room before had them,
part by part in the order they were made: a white paint is a lacquer, in another mesh than an oak one, so by its place
in the mesh nothing was found. Another pick on the way goes on from there. In a quick run of them the room is built every
200 ms and not once the run rests, as it is for a drag of a number: waiting, a piece kept the colour the run began with.
A piece taken up is in its own colours at once, since a lift copies them.

**A new floor is laid over the old one, piece by piece** (`scene/floorLaying.ts`, 0.9 s; the maintainer's idea, December 2026).
Straight boards come row by row, herringbone zigzag by zigzag, slabs in diagonals (on a checkerboard a dark line,
then a light one), and what has no pieces, carpet and poured concrete, spreads with a soft edge.

- *No geometry is made for it.* A floor is already a quad for each piece, so each vertex is only given the moment its
  piece lands and the piece's middle, and the vertex shader holds it back until then: a mask in the fragment shader would
  have cost the floor its early depth test. Only the spreading floors discard.
- *A resting floor is drawn by the shader it always had.* The lines are added to the new floor's own material as it is laid,
  so the first change compiles one program, while the old picture stands. The code is in the editor's chunk (`editTools`), since a
  floor is changed nowhere else.
- *The old floor moves into the new scene*, 4 mm under the new one, and goes once the last piece is down. The room's bed is
  2 cm down, so five fit; the lowest is always a whole one, or the bed was seen through fast picks.
- *Another floor picked meanwhile is laid over the one still going*, which goes on under it; and a room built again for
  something else takes the laying over where it was.
- *A board comes in along the floor, away from the camera.* From this camera that looks the same as from above, and a board
  that was really in the air came down through the rug. From straight above it only grows, or it came from outside the walls.
- *It starts in the corner farthest from the camera.* From the middle of the room, the rug hid how it began.

Measured on an RTX 4060 Ti at 1280 × 764: 3.5 ms a frame against 2.7 at rest, at 165 frames a second. With reduced motion, a
template or another room size, the floor is there at once.

**Another model settles into the old one's place** (`scene/newModel.ts`, 0.28 s). The old room is drawn once more and the part of
it round the piece kept as a still over the canvas, which fades in 0.14 s: a piece of the merged room cannot be
made see-through without a material of its own, and the fade costs no draw. Under it the new model is lifted out and comes up
from four fifths, a little past its size and back. A piece with anything on it, a locked thing and a light
included, only fades, or its monitors hung over a desk still coming up; and one on a desk comes up from the desk's top. Only what was picked counts: a table that reads as a coffee table because a sofa was put beside it was
not touched. A view back from the park plays neither: the change was seen in the other look. It is a `Morph` like a template's, so whatever ends that one, as a hand on a piece does, ends this one too.

**Background images are copied in, capped at 20 MB, and pruned only at startup.** An imported
image is copied into `room-map-backgrounds/` in the app data dir under a UUID name, because the
`fs:allow-read-file` capability is scoped to exactly that directory and the source may be on a
removable disk. The room decodes the whole file into the webview, so `copy_background_into`
(`src-tauri/src/commands/room_map/background.rs`) refuses anything past
`MAX_BACKGROUND_IMAGE_BYTES` with `ROOM_MAP_BACKGROUND_TOO_LARGE`, checked from the metadata and
again while copying, since a file can grow in between. `ROOM_MAP_BACKGROUND_MAX_MB` in the
contract is the number the UI quotes; a Rust test holds the two equal.

A deleted layer leaves its copy behind, so the startup path deletes copies that no
`imageLayers[].path` (or the legacy `backgroundImagePath`) names, in `roomMap`, in a room kept in
`roomLayouts` or in a copy in `roomCopies`. It reads them through
`PersistedShellState::room_map_image_paths` in `shell_state.rs`, the file's only reader, never from
the file itself. It runs once, at startup, and never on import or delete: the editor's undo is in memory and can bring a deleted
layer back within a session, which would then point at a file already gone. Two more rules keep it
from deleting something live. A store without an `imageLayers` array, or with a `roomLayouts` or `roomCopies` that cannot be read, prunes nothing — an unreadable
or reshaped `shell-state.json` must not read as "no image is used". And a copy younger than an hour
is spared, because a dev and a release build share the app data dir and the other may be in the
middle of an import.

**A press is a click until it has moved 6 px, and only then a drag; Esc puts a drag back.** One
rule for every handle and carry, in 3D and in the flat picture (`CLICK_SLOP_PX` in `snapGeometry.ts`, read
through `ui/objects/dragIntent.ts`). At 3 px a trackpad click's wobble moved what was only being
selected — for a Hue light that meant a write-back to the bridge. Once a press passes the slop it stays a drag even if it comes back
near its start. Esc mid-drag restores the start and writes nothing, caught on the window ahead of
the editor's own Esc so the selection survives. A drag also stops at the room's walls, the same
`slidInside` / `keepStripInside` that typed positions and arrow nudges go through. A move or a turn
never resizes a piece: only an edit that changes its size is cut to the room (`keepEditedInside`),
since a turn passes through angles where a long piece does not fit. The marks drawn over the room (a notch's grip, a
floor plan's corners) go through `objects/usePointerDrag.ts`.

**The frame's handles reach outward.** Furniture and the TV share `SelectionFrame` (the TV without
the turn knob). Each 10 px mark has a 32 px target that takes only
4 px of the piece, since centred targets covered a TV a few pixels deep. A middle handle narrows on a
short side rather than cover the corners, and the front handle, under the turn knob, keeps 24 px on a
shallow piece (`handleTargets`). A side under 24 px on screen cannot hold two marks apart, so a thin
piece — the TV, a shelf, a rug zoomed far out — has one handle at the middle of each end, for its
length, and none over its body (`frameHandles`): in pairs they hid an 8 cm TV and its name. An end
leaves the depth as it was, even under the 24 px floor a dragged side stops at. A resize keeps the
handles it began with until it ends; a corner that vanished as it made the piece thin never let go.
A selected TV is named under the frame, as furniture is.

**A group in 3D is marked whole, carried whole and stepped whole.** Every one of it has the selection's mark, the
picked one's the strongest. A press on any of it that moves carries them all, where one piece alone has to be picked
first: a group was already picked. It stops on the way where it will land, by the same `groupStep`, neither turns nor
rises, and meets guides without its own members among them. What rides on one of it, a desk's monitor say, goes along
picked or not, whichever of the group is taken hold of and with the arrows too (`ridersOf` in `room-view/model/riders.ts`,
the one reader of what stands on a piece): asked of the pressed piece alone, a desk carried by its chair left the
monitor in the air. A held key reads it once, as it was pressed, or a desk held over a speaker on the floor would take
that along. The arrows on one desk alone take it along by the same reading, and so do a place typed for the desk, on its card or as a distance from above (`placedAt`), and a turn of it alone, by R, the menu, its
knob or its angle (`turnedBy`, `furnitureEdited`). One rule moves what rides, in the hand as well (`takenAlong`): the speakers, the computer and the monitor go
round the desk's middle, each turned as far as the desk (the screen's own angle is below, "The screen the lights follow has an angle"). A strip laid along a desk, round it or by one edge, goes and turns with it too (`deskLaidAlong`): within 5 cm of the edge
all its length and no higher than the top. One that has another place to keep stays there: the screen's light, one round a pole, one along
a wall of the room, one along two desks, a locked one. From above the marks go with them, and the screen's own strip as the screen does. Held arrows slide each
piece in place (`pieceNudges`, `ui/slidPieces.ts`)
and the room is built once they rest, or a strip among them comes onto a column or off it: built at each step, a held key stood still until it was let go. A lamp's light is
built into the room, so on both ways its mark goes ahead and the lamp follows as the room is built. A ⇧-click brings
the camera to no light, since what is looked at then is the group.

In Edit's 3D room only the selected object is carried (`pressStartsCarry` in
`room-view/model/carryIntent.ts`); a drag that starts on anything else turns the room. Carrying from
any press made turning the room from over the sofa move the sofa — most of the view is furniture.
The cost is one click before a move, and the camera hint says so. ⇧ carries a light, the TV, a picture
or a whole strip up and down instead. Furniture, the TV, a strip and a
Hue light can all be carried; the selected one is taken wherever the press lands on it, even behind
something nearer (the TV's backlight strip covers the TV). It is dragged across the level it stands
at, so a pendant follows the pointer rather than the floor under it, and it lands through
`landCarried` (`model/carryLanding.ts`), the same per-kind adapters a typed position uses: a light
stays in its zone and everything stops at the walls. Furniture and the screen turn. The TV takes its
backlight with it (`backlightOf`, below), so moving the screen never leaves its
backlight drawn as a stray line along the wall.

**A picked strip is shaped in 3D by squares** (`model/stripDrag.ts`, `ui/stripShaping.ts`,
`scene/stripHandles.ts`): one on each point, a smaller hollow one in the middle of each leg, which a corner
is drawn out of. Every shape a strip can have can be given here, by the mouse, a finger or the keys.

- A square slides across the level its point stands at, and with ⇧ goes up and down along the upright plane
  facing the camera. Either way goes on from where the other left it, so a corner is drawn out over a door's
  foot and up to its top in one drag, which is one undo step. A point brought back where it was is none.
- Moving one point leaves every height as it is drawn (`movePoint`). A strip with no height of its own hangs by
  where its middle lies, skirting or floor, so one end pulled off the wall took the other down with it: where
  that would happen the heights are written, by a drag, an arrow and the card's place fields alike.
- It lands on a wall and level or plumb with the points beside it, within the reach a carry snaps at
  (`snapReach`), and raised at their height or the floor. Both plan axes at once put it right over its
  neighbour. ⌥, or snapping turned off, leaves it free. The tag beside it says its height as it rises and how
  much of the tape is missing or over, which the card says only once it is let go.
- **The strip is drawn as it goes, and nothing else is built.** `RoomScene.holdStrip` draws that one strip
  anew with its pick box and its mark, over the room that stands; every edit of one strip takes the same way
  (`redrawnStrip`), so a held arrow or a dragged height moves it at once, and the room is built when the edits
  rest. Held, it is whole, the legs on a wall cut away too, since those are what is being shaped. The screen's
  own strip is left out: its shape and glow are the screen's.
- A square is 12 px in a 32 px target, 44 px for a finger, at any zoom. **Along the tape it takes no more than a
  sixth of its leg** (`onBareTape`), so a third of every leg is left to carry the strip by: in the first window a
  shelf's boards are 60 to 70 px, and their squares took every press. A leg under 96 px on screen has none in its
  middle, which is asked again as the room turns as well as zooms, nor has a strip with eight corners. The
  pointer says which is which: a copy cursor on a hollow square, a hand on the tape and a point. Of squares on one spot of the screen a press takes the picked
  one, else the highest, and a click goes on to the next: looked at from right above, a door's
  foot and top are one spot.
- A click picks the point, for the card's height, the arrows, Page Up and Page Down, which raise and lower it as
  the arrows move it, and Delete. One on a hollow square does nothing: a
  corner on a straight run would change nothing to be seen. A double-click still brings the camera there.
- The squares are a small scene of their own drawn after the glow. In the room's scene they lay under the
  strip's own halo, and the picked one's amber came out pink beside a violet tape. While
  one is held the others' hollow squares are away and its tag is drawn over the rest.
- The camera stays where it is when a strip is picked to be shaped, unlike for a light: come close to, the top
  of the door it was to go round was off the picture.
- A locked strip, one in a group, one round a pole and the one behind the screen show none.
- Another strip picked, or the room changed by another writer, while a square is held puts it back and writes
  nothing.
- **The walls grow to a point put over them** (`standFrom`): they stand over the highest strip on them, and the
  room built with the point there had them taller at once, which read as the camera moving. What hangs on a wall
  that only grows stays drawn.

**In 3D nothing that may not move is lifted.** A drag on a locked selection turns the room, as one on
anything else does, and a locked screen stays standing when its desk is carried from under it. Both
used to follow the pointer and jump back when the landing refused them. A refusal only the landing can
find — a zone full, a light let go in it — comes back as `false` through `useLandCarried`, and the view
puts the piece back; told it had landed, it left the lamp where it was let go while the map kept the
old place.

**In 3D an arrow key means what it means on screen.** The plan's directions moved a piece left on → once
the room was turned round. `arrowOnPlan` (`model/cameraArrows.ts`) turns the key by the camera's
quarter, so a step still runs along a wall; the opening corner stands exactly between two walls, so
the turn leans a little and that corner keeps the plan's directions. The same goes for the zone being
edited, which has no place fields of its own; each step is shown held, as a
dragged field is, since the room is built again only once the steps rest. With nothing selected the arrows
turn and tilt the room by 15°; looked down on, they move the view. Every camera move goes round what it looks
at, never straight across: a held key cuts each step short, and on a straight line each cut left the
camera nearer, until the near plane opened the room. A right-click on a piece selects it and
opens its menu; the view reports it only when the press did not move, since a right-drag moves
the view. A Mac's Ctrl+click is one too, though it comes as the left button.

**A room that cannot be drawn becomes the flat picture, with one line and a way back.** No WebGL, a scene that
throws, the chunk not loading and a context lost for good all reach `onFail`. The surface shows the
flat picture — Edit's stage switch goes, and View stays pressable as another try — and a line over the dock
says so, with Try again, which brings back the face that failed. Closed, the line stays closed until a
new failure. The failure is kept for the session, since a machine with no WebGL has none a moment later
either. A lost context is not yet a failure: the GPU resets and the machine sleeps, and the browser
hands it back within a second. The view waits 1.5 s (`LOST_WAIT_MS`) with the loading line up; before,
only a context that came back was answered, and one that did not left an empty stage. A parked view
whose context went is closed, not adopted.

**A computer that cannot turn the full room gets a lighter one, once.** Full costs a glow over a
second drawing of the scene, shadow maps, the standard shader and four samples a pixel. Lean (`LEAN` in
`RoomView3D.tsx`) drops all four, draws at most 1.5 pixels a point, and lifts the exposure by 1.15 for
the haze the glow lent the room. What decides is the time between frames while something moves
(`frameWatch.ts`), because without a GPU the drawing happens in another process and the time spent here
says nothing: 18 of the last 24 frames over 40 ms. A steady 30 frames a second, which a battery saver
caps a display at, stays full, and one long build or another program's busy second does not count
enough. A frame counts however long it took: a limit of half a second, meant for a window put away,
left the slowest computers on the full room for good. Then it is lean for as long as the app runs, and never judged back: the lighter room is fast by
being lighter, and the two would swap for ever. Smoothed edges are fixed when a context is made, so the
swap opens a new view over the old one, which stays up until the new one has drawn; it waits for the
room to be at rest, nothing held on the canvas or by a field of the dock, and the camera not lent to a
light, and asks again when a hand lets go, since a turn that had already stopped draws nothing more. The new view lies over the old and takes
the pointer from the start, sized and aimed before it can draw, so a click or a turn in that second counts. Nothing is stored, so each start
finds out again. Measured on 2026-12-24 in headless Chrome on a Ryzen 5 5600 and an RTX 4060 Ti, dev build,
1200 × 860, a 300 px turn, median / 95th percentile in ms; "no GPU" is `--disable-gpu`, which draws in
software, and "slow CPU" is DevTools' 6× throttle on the GPU machine:

| | L-desk, 3.2 × 3 m | Showroom, 12.5 × 8 m |
|---|---|---|
| GPU, full | 6.1 / 6.2 | 6.1 / 6.2 |
| Slow CPU, full (stays full) | 18–24 / 55–61 | 24–36 / 55–67 |
| No GPU, full | 83 / 100 | 117 / 150 |
| No GPU, lean | 16.7 / 33 | 16.7–33 / 33–50 |

At 1920 × 1040 without a GPU the Showroom goes from 150 to 33. The lean room also takes the GPU process
from about 300 to 110 MB. The first picture is the full room's either way: about 0.9 and 1 s without a
GPU, 0.7 and 0.8 s with one.

**A turn let go settles in the same time at any frame rate.** three damps by the frame, not by the
clock, so at ten frames a second a turn drifted on, and the still room kept drawing, for some ten
seconds. The damping is raised to the time gone since the last frame (`DAMPING`); a display faster than
60 Hz keeps three's own rate. A still room draws nothing: no frame is asked for unless something moved,
the strips' colours among it.

**A light of another brand stands as a Hue lamp does.** One lamp, or panels, is a `LampStructure` among
`structures` (`kind: "lamp"`, the light's id, `x` and `y` in plan metres, a height over the floor); a row of zones is
a strip that names it by `lightId`. What the light says it is decides, and its brand's form while it was never open
(`model/placeLight.ts`). It is put there from "Not in the room" in the list and from Add.

- *The editor sees lamps, not structures.* `inLamps` adds each to the shown room's lights and takes it out of
  `structures`; `withSegments` writes a change of it back into its own record (`model/brandLamps.ts`). So all that is
  done to a Hue lamp is done to it by the same code: the card, the picture tiles, carrying, hanging, turning, a desk
  that takes it along, the 3D room. It is in no zone of the room, is of no area, and can be taken out.
- *A list of structures an edit writes names no lamp*, because the shown room has none there, and the lamps are put
  back. A light missing from a list of lights is taken out.
- *What it looks like is said of the light, not of its place* ([`light-looks.md`](light-looks.md)): `withLooks` puts it over
  the record's `fixture`, which is what it was put there as, and a model picked on its card goes to the light. Such a
  pick is no step of the room's undo.
- *Its number is made of the record's id*, above any a bridge gives, so a pick outlives an undo.
- *The first record that names a light is its place.* A forgotten light leaves its place, and the next of its kind that
  is put into the room takes the one place that waits.
- *`structures` is saved record by record*, since a look set on the screen is written there while the editor is open. An
  entry without an id stays as it is.
- *Rust reads the places* (`models/light_places.rs`) and samples each zone as a Hue lamp at that point: panels by their
  cells on a face along the wall they are nearest to, a strip evenly along its run, bends and heights with it. They go
  with the room's geometry, so a drag restarts nothing. The strip behind the screen keeps the layout it was given round
  it. Without a place every zone has one colour. A strip put there says its height; one that says none is as high as the
  screen where it is behind it, and at the skirting elsewhere.
- An older build keeps the record and draws nothing for it. A call from another program sees the lamp and does not
  move it.

**A device with lights in it is one of those lamps, and no lamp at all.** A keyboard, a headset, a computer's case or a
gaming chair is a `LampStructure` whose `fixture` is one of `DEVICE_LOOKS` (`room-view/model/deviceLooks.ts`), so the
card, moving, groups, undo and the desk that takes it along are the lamps' own. What is different:

- *It goes to its place by itself* (`model/deviceSpot.ts`), when it is put into the room and when a lamp is made one: the
  keyboard before the monitor, the mouse on its right, the pad under both, a case beside the desk, the chair in front, and
  the free floor in a room with no desk. The places are the owner's, from the side they sit at, and clear of what stands
  there. The keyboard drawn on every desk with a screen goes once one of the user's own lies there (`deskKeys.ts`).
- *It lights itself and the top it stands on.* It is handed to the lights as one outside the room, so it has no real light,
  no pool and no wash on a wall; what it leaves beside it is a soft patch among its own lit parts (`cast`). A headset once
  lit half a room. Its light is a line, a ring or what comes up between keys, and the glow pass gets a tenth of it
  (`QUIET_GLOW`): with a lamp's halo the keys, the fans and the case itself could not be seen.
- *It takes the whole picture* until it is told on the screen where to look (`placed_areas` in `light_area.rs`): where it
  lies says nothing of the picture.
- *Its zones are shown one by one*, where a lamp of another brand has their mean: `useLiveRoom` hands all of them over.
- *Its shapes are in a chunk of their own* (`scene/devices.ts` and the `device*.ts` beside it, `needsDevices`), next to the
  looks', by whose rules it stands. They are as fine up close as they are far off: all sixteen are some 125 000 points in the
  meshes the room has anyway, which costs less a frame than three lamps do. Working them out is what takes time, so each is
  kept and copied into the next build.
  Some have two or three plain variants, picked by the light's id, so that a light keeps its own.
- *It has a front and is turned as a piece is*, in the hand too, and is lifted with its desk. `facing` is the way its back is.

**The room shows the strips' own colours.** In View, while a mode runs, each strip that is linked to a
light has the colours that light is sent, 15 times a second: its LEDs and its line, and for the strip
behind the screen the wall and the glass. So has each Hue lamp, zone by zone ("The lamps have theirs", below), and each light of another brand, which the layout names among the
strips; one drawn as a lamp has the mean of its zones. The page asks with `subscribe_room_lights` and gets raw frames
on a channel (`src/shared/contracts/roomLights.ts`); `RoomFeed` (`commands/room_feed.rs`) sends them. How the
worker finds the time is in [`output-timing.md`](output-timing.md), "The 3D room has a beat of its own and
no wake".

*A layout says whose colours a frame has.* It names every strip the run drives, by its light's id and with
its LEDs, then the lamps' channels, and carries a number that only grows. The worker of a new mode sends
before that mode's layout is made, so each frame also carries what it was cut for (`Cut`: the outputs, their
LEDs, the Hue stream). One that does not match goes nowhere and asks for the layout, once. The page drops a
frame of another number, or holds it for the layout on its way: a mode without a worker (Solid) sends its one
frame before the answer that brings the layout. In that frame each painted light has its own colours (`painted_frame`;
`device-output.md`), laid out by the same functions as what is sent to it. A light the layout leaves out is drawn dark. An Off makes no
layout: one that names no strip would reach the page before the mode does, and the strips would be dark at once
instead of going out. A strip that is added, moved to another port or forgotten restarts the run, which makes the
layout anew. Where the run goes on as it is, the saved strips alone can still make one of its strips another
light (two rows on one port, and the first is forgotten), so the layout is looked at then too (`refresh_later`).

*What the room draws while there are none.*

| Case | The strips |
|---|---|
| Not one frame yet | The mode's still colours; the first frame fades in over 200 ms |
| Frames stop while the mode runs | The last colours stay. A picture that does not change sends none |
| A strip is off, unplugged or silent, or the run leaves it out | Dark, whatever comes for it |
| A strip is linked to no light | The mode's still colour |
| The call fails | The still colours, one line in the log, nothing on screen |
| The lights go off | They go out with the strip's light, in their own colours; one the run left out stays dark |
| They come on again before that is through | From the light that is left: the old colours fade at it, new ones bring the rest back over 200 ms |

Which strips a run leaves out is said by the layout. Where the room asks for none (reduced motion, on a
computer too slow for it) it is read off the list of lights: a strip that is not lit while some light is.
A list with nothing lit says nothing, since it and the mode reach the page one after the other, and what was known
last holds. Edit does not ask: a strip that could be lit has the mode's colour there.

*What stops it.* Leaving View, Off, a covered window (at once, while the room itself is kept 30 s) and a
hidden one (`useLiveRoom`). Rust ends it by
itself when the main window hides, minimises or loads its page anew and when the channel is gone, so a page
that forgot cannot keep it open. Reduced motion keeps the still colours. Edit does too: the room is arranged
there, and a picture that moves under the hand is in the way.

*A frame is one write of one small texture* (`scene/liveColours.ts`): a row for each strip, 512 places
wide, which the strip's materials read by where along the strip a vertex or an LED is (`lmRun`). Nothing is
built again and React renders nothing. The glass and the wall read a second one of 16 × 9 points, each the
mean of the strip's LEDs with the near ones first, taken as light and not as bytes: red beside green met in
mud. It is a soft picture and never the screen's: the strip has no more to say. Neither asks which mode runs, so a
breath darkens the wall with the strip and a scanner's dot lights the part of it that it passes. Where the soft
picture is a sheet of one colour the glass has it in the drawn picture's folds, since a plain sheet read as an
empty panel; not under Ambilight, whose screen may well be one. The folds come with how near to one colour the
picture is (`ONE_COLOUR`) and with the mode's ease, never at a limit: at one, the drawn film flashed up halfway
between Ambilight and a solid colour. A dim colour is lifted on the way in (`asSeen`), its
hue kept: a light at 5 % is seen in a dark room, and here it read as off.

*The lamps have theirs from the same frame.* After the strips' LEDs it has a colour for each entertainment channel of the
layout, and `useLiveRoom` hands it to the zone of the room that has the channel, under the zone's own object id. A lamp's
colour is a tint and a level (`lampHue`, `lampLevel` in `scene/glow.ts`), which the lit part, the wash, the pool, the cone and
the real light all ask: what is sent has both in it, so its strongest part is the level and the rest the tint. A zone that
is sent black is out, as with its light off, whatever the mode's level is; the one real light of a lamp has the mean of
its zones. The zones fade in, go out and stay as the strips do. A lamp the frame has nothing for, or one never
matched to a channel, is as the mode has it, and so are all of them while the stream has no colours yet and a frame
says so by having none. A run on Hue alone has the same feed with no LED in it, at the same beat. It is on before the
stream is (`set_layout` in `room_feed.rs`), since the worker's next frame is all that tells of a stream that comes up.
A frame of it is 16 bytes and three for each zone, 76 for 20 of them, where a strip of 164 LEDs has 508. A run on
neither has no frame: a light of another brand is in none.

*A computer that draws it too slowly gets less.* One picture 15 times a second leaves the page's own frames
on time however long each takes, so the watch above does not see it. The room asks the GPU for a fence after
each such picture instead. It is slow when it is not done after 40 ms, or when the thread was held past 25,
as it is where the processor draws. Eighteen of the last 24 make the room lean and the pace 5 a second; if
that is too slow as well, the still picture stays for as long as the app runs (`livePace.ts`). 40 and not 20,
because a strong GPU that is half asleep takes 20 ms for a large window.

Measured on 2026-12-25 on the machine and in the browser of the table above, the built page, 1200 × 860. The shares
are of one core; "page" is the time between frames of something else that moves on the page, median / 99th
percentile in ms:

| | Drawn a second | Page process | GPU process | GPU | Page |
|---|---|---|---|---|---|
| GPU, at rest, either room | 0 | 0.4 % | 0 % | 0 % | 6.1 / 6.2 |
| GPU, small room, 5.2 × 4.1 m | 15 | 3.6 % | 3.7 % | 7 % | 6.1 / 6.2 |
| GPU, Showroom | 15 | 4.1 % | 3.9 % | 9 % | 6.1 / 6.2 |
| GPU, either room | 5 | 1.6 % | 1.5 % | 3 % | 6.1 / 6.2 |
| No GPU, full, small room / Showroom | 15 | 9 % | 385 / 550 % | – | 16.7 / 33–50 |
| No GPU, full, on 4 threads, small room / Showroom | 14 / 10 | 7 % | 350 % | – | 50 / 67 and 83 / 100 |
| No GPU, lean, small room / Showroom | 5 | 2 % | 20 / 31 % | – | 16.7 / 16.8 |

So a computer without a GPU is on the full room's 15 a second for the first two seconds or so of a start, and then on the
last row, on 4 threads and on 2 alike; the Showroom on 2 threads goes on to the still picture. Over ten minutes the
memory of the page and of the GPU process stays where it was, with 9 000 frames drawn.

**One rule says which strip lights the screen, `backlightOf` (`model/backlight.ts`).** The 3D room, what
is drawn over it, the cards and the density fit all ask it. The screen can name the strip
(`tvAnchor.backlightStripId`), or say it has none (`null`). With neither, one is guessed from how it lies:
a straight strip with no height of its own, along the screen, that runs behind it — up to 35 cm back,
hardly before the glass, and sharing half of the shorter of the two widths, so 3 m behind a 27-inch
counts and so does half a metre behind a 55-inch. A strip on a port is the tape there is, so it comes
before a drawn one, which most templates put behind their screen: first those on a port that lie behind it,
then one a connect left loose on the floor within a metre, of which nothing has been said since (off every
wall, `ledsPerMeter` absent), and a drawn one last. The loose one is read from how it lies, not from a mark
the connect leaves, so a room stored before the rule keeps its light. Between several of the same rank
nothing is guessed: each is drawn where it lies and the screen's card asks. A copy of a strip is put
where it does not take part in this. The rule was a
metre round the screen's middle for every strip, and it swallowed a strip along the desk's front edge,
which was then drawn nowhere and lit the monitor instead.

**The screen the lights follow has an angle, `tvAnchor.rotation`, and most have none.** In the plan's degrees as a piece's:
clockwise, 180 into the room from the TV wall, and absent means 180. A desk at a side wall is why. Its monitor faced the room
whatever the desk did, so every Hue lamp behind the sitter read the picture's left edge and none the right one. Now the lamps
are sorted left and right as someone before the screen sees them.

- **Absent is today's room, to the bit.** `resolveScreenRotation` reads it and `withScreenRotation` alone writes it, which drops
  180; `?? 0`, right for every piece, would have the screen face its wall. One 180 is stored: over a desk that is not square to
  the room, by an edit that brought the screen there (`facingSaid`, asked by the reducer after every edit). Absent there is what
  an older build left, and the desk's next turn sets it right; a monitor turned in by 15° lost those 15° whenever a turn of its
  desk took it past 180. Opening or moving an older room writes nothing. Rust takes its old lines for any number that is 180
  (`TvAnchorPlacement::turned`), not `cos 0`, whose sums differ in the last bit. `screenAngle.json` holds rooms with the bits and the
  hashes the build before gave them, an L, a TV at the 0.40 m it hangs to and a named strip lying askew among them, and both
  languages are held to it.
- **It is asked in the screen's own frame** (`room-view/model/screenFrame.ts`): the plan is turned round the screen's middle until it
  faces the plan's foot, and what was always said there is said again, of the strip behind it, its stand and its wall. The 3D room
  builds the screen as one that faces the room and turns it at the end.
- **The sampler** measures from the middle of the back edge, `x` along the picture's right, and needs nothing else: height and
  distance have no direction (`room_affinity.rs`). A screen flat on a wall has that point on the wall, where a rounded sum falls
  just past it. The room's test is therefore made of the footprint as stored and the point is then held inside: a refused
  geometry sends every lamp to the bridge's own positions.
- **Effects turn the lamps, not the strip** (`Screen::as_seen` in `effects/emitters.rs`). With the strip turned, all of its LEDs share one `x` at a
  quarter turn and a wave from left to right stands still in a room with only a strip. A lamp is clamped to the cube, turned in metres
  and not clamped again; done in the cube, whose `y` runs the other way and whose sides differ, left and right change places.
- **A stored angle that is no finite number is none**, in Rust as it is read and in the editor as a room opens
  (`withReadableScreenAngle`). Rust drops the whole anchor when one field does not parse; and read raw in the editor, a text made
  the next edit write the screen's place as `null`, which ends the same way.
- **It turns with its desk, without asking**, since the real one did (`facesAfter` in `model/screenTurned.ts`), by R, the knob and
  its card. A desk turned by an older build still has its monitor facing the room and is left so on load; its first turn sets the
  monitor to who sits there, or a desk put straight again would have left it facing a side wall. A long screen is slid
  inside at each angle and never cut (`tvEdited`).
- **A TV that hangs has its wall's angle and no other**: its back would go through the wall. Carried within 0.40 m of a wall it
  hangs there and faces out of it, further out it stands as it faced, and "Hang on the next wall" takes it to the next one round that it hangs on
  (`facesCarriedTo`, `onNextWall`): not one too short, one with a piece before it that it would stand on, or an inner wall that
  faces as the TV wall does. R does the same with nothing under it; over a cabinet or a desk it stays, since that would be left
  behind, and the menu and the card still move it. It is drawn hanging to about 1° off square, so its angle can be typed and
  turned until it is square (`ownsItsAngle`), degree by degree onto the wall. One across a corner snaps to the nearer wall on a
  drag, when its middle is within 0.40 m of that. `wallFacing` says how a picture is turned, whose front is the other side of a piece's: a screen needs half a turn more.
- **What hangs it, and lights the wall, is the wall behind it at its angle** (`screenToWall`), and none where no wall runs so. With no
  angle it is the TV wall alone, by the old sum: by the new one a TV stored at the limit came down onto feet, and one before an L's inner
  wall was hung.
- **The strip turns by as much as the screen does** (`turnTaken`), from how it lay as the edit began, and not to the screen's
  angle: a named one may lie askew, and would have been laid straight as the room opened. R without that left a guessed strip
  lying across the monitor, its light gone. A guessed one is along a screen with an angle to 30° and not 10°: a second monitor
  is put turned in by 20°, and the strip on the wall behind it is its light once the lights follow it. Where a turn would leave
  a guessed one further off than that, or a strip named for a turned screen lies across it, it is laid along the screen.
- **A Hue light's mirror** is across the screen's own line at quarter turns, and at other angles there is none: a light is held to the plan's axes.

A lamp behind the screen is sorted as one before it is. A build without the field ignores it and draws the screen facing the room.

**The strip goes where its screen goes.** `seatBacklight` runs on every reducer `apply`. A named strip is
put behind the screen after any edit, its own drag included: the binding is the user's word for where it
sits, and a strip dragged off the screen would light the room as a backlight from across it. A guessed one
is put there when the screen or the room's size changed since the edit began, and is never written
down as the screen's choice, or it could no longer be dragged away. One a connect left loose is put there
as the room is opened, and the next save stores it: drawn at the screen and stored a metre before it, it
left the screen when its density was typed and jumped at the first arrow key. After that a strip's place
alone decides: dragged off it stops being the light, put back it is again. A strip on a port that is put
down off the screen, however far and with or without a screen, is marked with `ledsPerMeter: null`
(`placedByHand`), and so is a drawn one as a connect links it; else it would be taken for one left loose,
now or once a screen stands near. All of it is read from the room the gesture began in, so a screen or a strip moved out and
back leaves no undo step. A template or another room put in place brings strips of its own, and only one lying loose
like that is moved. A locked one is never taken for loose, since no connect locks a strip. A strip that is
the screen's follows it locked or not: it would be drawn across the room while the screen still
lit and picked it as the screen's. A strip connected now goes straight behind a screen that has no connected one
(`newStripPlace`, which a room switch shares). An id
naming no strip reads as absent, and deleting the strip clears it. The strip's own card says the same from
its side, under "More": "Not behind the screen" writes `null`, "Put behind the screen" names one near a
screen that has none. Like `screenKind`, the field is the
editor's alone — Rust stores it in the file it owns and never reads it — so its card offers
it with nothing below changing.

The carried piece itself follows the pointer, not a stand-in. The scene merges every piece into one
mesh per finish, so a piece cannot be moved on its own, and rebuilding the scene costs about 40 ms
for the Showroom — far over a frame. On the first move, `RoomScene.lift` copies the piece's vertices
out of the merged meshes into a group of its own and collapses them onto the origin, a zero-area
point (`room-view/ui/scene/lift.ts`), so nothing is rebuilt while it is held. On landing, the scene
rebuilt from the landed room replaces both. A refused landing, Esc, or a rebuild by another writer
mid-carry copies the vertices back, and so does a landing the map answers with the room it had: a
cabinet carried out past its own corner is clamped to where it stood, no new room comes, and it stayed
outside the walls. The view finds that out from the render that follows the landing (`landed` in
`RoomView3D`), not from the caller, so a zone let go takes the same path. A wheel turn before the first move lifts the piece too. A desk
carries the monitor standing on it: the screen rides along, turns with it and lands where it was held
(`landCarriedWith`), in one undo step. Left behind, the screen hung in the air and then
stood on nothing. A lamp on a piece does not ride. A Hue lamp is not lifted at all, because its
light and glow are built into the scene, so it moves as the amber frame alone.

The card's place, angle and sizes take the same path. Stepped or dragged, each step rebuilt the room —
about 90 ms a step in the furnished Showroom, so dragging the field stuttered. A config that differs
from the one the scene was built from only by one piece, the TV or a strip slid across the floor
(`pieceNudge`) lifts that piece without its riders, which the card does not move, and slides it
and the selection's mark. One at another angle, a piece or the TV, is turned in place with what stands on it, as a carry
turns them, and one at another size is stretched, between a quarter and four times what it was built at; what stands
on a piece made taller goes up with its top. The angle of a plant took a room built five times a second before that, 60 to
110 ms each, and 12 ms for a whole second of the drag since. The room is built once the edits rest for 250 ms
(`SETTLE_MS`) and no pointer is down. A window,
a door or a picture resized or put higher (`hungAnew`) is drawn anew alone, with its wall's gaps and every wall as high
as it asks for (`rehang`): built whole for each, the room showed some four steps a second of a hand's sixty. Any other
edit within 200 ms of a build waits for that rest too, rather than building on every step. A press
in the room builds a waiting one first, and a landed carry builds at once, so a carry never lifts a
piece already lifted. A Hue light, or a strip behind the TV, has nothing to lift and builds as any
other edit does: at once, or at the rest when a build was under 200 ms ago.

Such a build was dearer than it needed to be. Freeing the old scene before the new one drew released
its programs, so each step compiled them again on the main thread (about 30 ms in Chrome, more in
WebKit); the old scene is now freed after the next draw. Generating the rounded boxes was half of
`buildRoomScene`; `block` keeps a template instead. A height step on a Hue light in the
Showroom fell from about 60 ms of main-thread work to about 16 ms.

**A strip in the room names its light** (`UsbStripPlacement.lightId`, `strips/model/placementStrip.ts`). It was found by
its port alone, so a light on the network could have no place of its own, and a cable in another socket had to be
written into the room before the strip was found again.

- *The id counts, and where it names no light that is there, the port does.* A room an older build wrote has the port
  alone and is read as ever; no step rewrites it, and nothing at a launch does. `placementStrip` is the one reader. Until
  the lights are read there is no strip, which is not the same as "of none".
- *The port is written beside the id for every strip on a cable.* An older build knows nothing else, and one that
  opens the file after a strip has changed its socket finds it. So `moveStripToPort` writes the new port into every room
  and copy (`mapStoredRooms`), and not only into the open one.
- *What else stands on the port a strip moves to* was of a strip that is gone. Where the room has a place for the one
  that moves, the other is only drawn from then on; it would be read as a second piece. Where it has none, the place
  that is there becomes its.
- *A strip that goes to the network* leaves its port in every room and keeps its places by the id (`moveStripOffPort`).
- *A build that knows the port alone can pair a place with another strip*, up to 1.5.5-rc.6: it writes the port and
  leaves the id as it was. Here such a place is still the old strip's, since the id counts. Nothing tells the two
  cases apart, a socket that changed and a strip that did.
- *Bound or only drawn* is `isBound`, either of the two. A strip that is only drawn is adopted by the first light that
  is added, goes with a template, and is what a copy of a strip is (`unbound`).
- *Several places of one light are pieces of it*, whether they say so by the id or by the port, and none of them is
  the whole strip.
- *An id is not given twice.* A strip that is added takes none that a place in any room or copy still names
  (`new_strip_id`), or it would lie where a forgotten one lay.
- *Which light it is is no edit* (`roomVersion`), like the port and the count.

## Gotchas

- **Several writers store `roomMap`, and every one of them goes through `shellStore.update`.** The editor, the USB roster (a strip on a connect), LED Setup's copy of the count and the density, and the Devices channel map all write it. The editor used to save the whole config from its reducer — loaded once, saved again on unmount, never listening — so a strip the roster added or a count LED Setup synced while it was open was taken away by its next save; only `SettingsLayout` mounting one section at a time kept that from happening. Now the editor keeps a baseline (the map as it last loaded or saved it) and writes only what changed since, through `mergeEditorSave` (`model/roomMapMerge.ts`): top-level fields by reference, and `usbStrips`, `hueChannels` and `structures` record by record — keyed by `stripId`, by area plus `channelIndex` and by `id`, the lights under the file's numbers — because the other writers write those. What the editor added or changed wins, what it deleted goes, everything else stays as stored. A record the editor changed takes only the fields it changed, so a `portName` the roster stamped or an `ledCount` LED Setup synced on the same strip stays. The first baseline is the stored map before the legacy-background conversion, so that conversion reaches the file. Saves run one after another in one queue for the window, the first at once so the unmount flush is under way before the editor goes, and each reads the baseline when it runs rather than when it was asked for: a save queued behind one that failed then writes the whole map, where it once wrote only its own change and lost the failed one's. Two writers changing the same field of the same record is still last-writer-wins. `verify:shell-contracts` fails on a `shellStore.save` or `saveShellState` that names `roomMap` or `hueBridgeSyncedPositions`. `roomMapVersion` was retired at schema 10 — everyone bumped it, nobody read it.
- **The TV anchor's `x`/`y` is the footprint's top-left corner, not its centre.** The contract says
  so, the canvas draws it so, and Rust's room-aware sampler adds half the width to find the screen
  centre. The one frontend reader that took it for the centre — the since-removed "LED counts from
  the map" — put every derived edge half a TV up and to the left of the drawn one, and a test had
  pinned that. A new reader of the anchor converts from the corner.
- **A light's cube position already follows the room's size.** TV, furniture, strips and image layers are in
  metres. Channels and zones live in the bridge's `[-1, 1]` cube, which spans the room; adding a metre shift to
  them once pushed a channel at `x = 0.5` in a 5 → 7 m resize out to `1.5`, off the cube. So a dragged wall
  writes none of them, and a typed size only those that go with a piece or a wall, through
  `planMetresToHue` in the new room. Stretched with the room, a zone stops being a cube in metres, so both run
  `cubeZones` measured in the room before the change: the edge stays, and each bound light keeps the position
  it was given. A template does the same. A floor plan image moves by half the growth of a typed size, from
  the room's middle.
- **A blank room is an empty template, not the empty map.** It goes through `applyRoomTemplate`
  with `DEFAULT_ROOM_MAP`, so the Hue channels and zones (the bridge sync's) and every port-linked
  strip (Devices') survive, the first one keeping its placement unless nobody had placed it. Writing `DEFAULT_ROOM_MAP` over the
  config once wiped all three, and the map then disagreed with both owners until they re-synced.
- **Undo never takes a Hue light away.** No edit adds or removes one, so a light the bridge named after an
  edit is carried over the undo of it (`keepNamedLights`). Without that the lights went with the undo of a
  first template, and came back only when the map was opened again.
- **A strip's height is the 3D room's alone**, unless it is a light of another brand. `UsbStripPlacement.mountHeightMeters` is optional and
  drawing-only: Rust reads nothing of it for a strip, so there is no mirror. Absent, a
  strip within 25 cm of a wall runs at the skirting and one further out lies flat on the floor
  (`defaultStripHeight`, `model/stripWall.ts`), which its card shows as the field's placeholder.
  `resolveStripMountHeight` takes any finite height at or above the floor with no cap — a room can be
  8 m tall — and the 3D room holds it under its own ceiling; a ceiling lowered under a stored height
  keeps the number in the field while the strip is drawn just under the new ceiling, with no warning
  as the TV's mount height has, since nothing but the drawing reads it. A backlight strip has no height field:
  it is drawn at the screen. The tape is drawn at its real size, 12 × 4 mm, flat against its wall or
  the floor. "Onto the wall" (`stickStripToWall`) lays a strip along its nearest wall 1 cm inside it,
  at its length and running the way it ran. A template moves the strip to its own placement, so the
  heights go with the old place.
- **LEDs per metre make the length; the length never makes the count.** `ledsPerMeter` (1–300,
  `resolveStripDensity`) is the tape's, so a template carries it with the linked strip's LED count.
  With it set, an LED count or density committed in the card refits a straight level run
  (`fitStripLength`, then `keepStripInside`): 90 LEDs at 60 a metre is 1.5 m, the end moved along the
  way the strip runs. One with corners or heights (`isShapedStrip`) keeps its points: typed after the
  shape was made, which is the natural order, a density grew a desk's last leg through the wall and slid
  the whole U across the room, or took a door frame's right side away. The card says what is missing or
  over, and "Fit to … m" is there to press where the longer run stays in the room. Dragging an end changes the run, never `ledCount`, and LED Setup's copy
  is the count and the density alone — refitting there would write the geometry the editor writes and lose a
  drag to last-writer-wins — so a run that no longer matches shows "Fit to … m" in the card instead.
  A refit happens when the count or density *changes*, not when a patch names them: "Onto the wall"
  sends the whole strip, and keying on the field's presence resized a strip it only moved. The TV's
  backlight never refits and is offered no fit — its LED count is the screen's perimeter, and the
  run grown to it carried the strip's middle off the screen, so it stopped being the backlight. A
  straight run a wall is in the way of, an inner one too, is slid along its own line and, with more tape than that
  line has room for, laid from wall to wall (`fitInRoom`): it ran out through the far wall. The card then says how much
  tape is over, and "Fit to … m" names the length it can have. An older build stored such a strip past the wall, and
  it stays so until it is fitted; a point dragged or stepped on it moves alone, since slid whole after every drag its
  start sprang back from where it was put.
- **A strip bends at its `corners`, absolute room points between its start and end.** Optional,
  drawing-only and at most eight (`MAX_STRIP_CORNERS`); `resolveStripCorners` reads any bad entry as
  a straight strip rather than a half-bent one. The array is one value: a patch replaces it whole
  and `null` clears it, and the record merge takes it from one writer like any other field. Every
  move goes through `translateStrip`, which carries the corners — moving only the ends once left a
  strip's corners where it had been. Versions before corners do exactly that, and draw a bent strip
  straight from start to end. The run, its centre (the middle of the box round its points) and the
  length all walk the legs: "Fit to … m" grows the last leg, or drops the corners past its new end.
  A corner is drawn out of the small square in the middle of a leg, and corners
  snap level or plumb with their neighbours like the ends. Each leg is its own tape
  with the LEDs shared out by length, so the pitch holds round a corner, and the strip stays one
  pickable whose legs are what a click hits and what the selection frames. "Onto the wall" is not
  offered for a bent strip; its corners are where the user put it.
- **Each point of a strip has a height, `rises`** (`model/stripPath.ts`): up a wall and across, round a
  door, along a shelf, down a desk's side. One number per point after the start — every corner, then the
  end — in metres over the start, drawing-only. It stands beside `corners` and not in them because a build
  that knows corners alone writes each back as `{x, y}` on any move; a field beside them passes through
  whole. Such a build draws the strip flat at its start's height and keeps its LEDs, density and port.
  Relative to the start, one edit of `mountHeightMeters` in any build moves the whole shape. A list that is
  not one finite number per later point reads as level (`resolveStripRises`): the older build takes a corner
  out and leaves the list one too long. Whoever changes the number of points here writes the list anew
  through `storedStripRises`, or a stale one would fit again with each height on the wrong point; a strip
  that never had heights gets no field.
  - `withPointHeight` lifts one point and leaves the rest. The first bend writes the start's own height too:
    the skirting-or-floor default is read from where the strip lies and would have changed under the shape.
    With heights there is no default to go back to, so the card's field has none. A strip on a port that is
    given heights counts as put where it lies, like one bent or moved (`placedByHand`), and none with heights
    is guessed as the screen's.
  - Every length counts up and down: the run, the fit, the LEDs' share per leg. A fit stops the end at the
    floor or the ceiling and is not offered where they are in its way. Drawn, a point is held between the
    two (`drawnStripPath`), the stored number kept, and the card measures the run as drawn. A point is put
    no higher than it is drawn, a tape's width under the ceiling: lifted to the ceiling itself, a door frame
    that fitted was 2 cm over. Setting one point's height, or fitting the strip, stores every other as it is
    drawn too (`heldInRoom`): one left over the ceiling kept the tape from ever fitting.
  - **A strip with corners or heights is drawn by its tape, `layTape`.** With a density its LEDs keep their
    spacing: a run more than a centimetre too long stays bare at its end, dashed amber, and tape left over is
    folded beside the end, lit like the rest since those LEDs are. Only what LED Setup leaves over gets no light:
    the strip's last LEDs, wherever they lie, are grey, and the colours that come are spread over the others
    (`partlyLit` in `scene/ledTape.ts`). It is folded away from the strip, or to
    the other side where the ceiling, the floor or the skirting would hide it. The card says how much is missing or over, "More" the whole sentence. A straight level strip still spreads
    its LEDs over its run whatever its density says; its card says the difference all the same.
  - In the 3D room (`scene/strips.ts`) a leg is pitched along its slope, then turned. One straight up has no
    way of its own on the plan: it lies flat on the wall within 25 cm, else in the plane of the legs beside
    it. Walls stand 10 cm over the highest point such a strip has on one, up to the 85 % windows get; a
    door's top ran on over the cut wall. Each leg is picked and framed with its `tilt`.
  - A leg on a wall goes with it when the wall is cut away, drawing and pick box both, like a picture: the
    lit frame of a door hung in the air before the desk. This holds for a straight level strip too, whenever
    it was saved. One low enough for the cut wall's stub stays, and a selected strip keeps its amber outline,
    as a picture does. A leg that furniture carries stays with it (`onAnyPiece`): most of its length within
    5 cm of a piece's plan and no more than 5 cm over its top, or the desk stood there without the strip on
    its back edge. A bed counts as high as its headboard only at its head, and a plant or a rug carries nothing.
  - What stands proud of a wall would hide a tape 1 cm off it, so the strip's legs on that wall lie on its
    face: a door's or a window's frame (`wallFrames`), or the skirting for a leg lower than 7 cm. A level leg
    between the two faces of a window's sill board (`sillBoards`) runs on the board's front edge, 9 cm out;
    under the board the room, seen from above, showed none of it. No longer than the board, it goes out alone
    and the legs up the window's sides end on the board; a longer one takes the strip's other legs on that
    wall with it. A leg furniture carries is not moved.
  - Looked down on, two points can fall on one spot. A press takes the highest
    point, or the corner where both are level, and a second click the other. "Remove this corner" and Delete take one out. A point is picked on a strip that is picked
    already. While one is, the card's height is that point's, Delete takes the corner and leaves an end
    alone, and Escape goes back to the strip. In a group no point is picked, since the keys are the group's.
    The arrows and the two place fields move it, exactly, where a drag snaps level with its neighbours; Enter goes into the strip and on to its next point, ⇧ back. A corner brought within 6 cm of its neighbour lands on it, or the
    run between them would lean.
  - "Add a corner" goes on from the picked point (`continueStrip`). From the end, the end becomes the corner
    and a new end runs 30 cm on inside the room's outline, or back, taken hold of: up a shelf's side and
    back along the next board has both points on one spot of the plan, where the button bent the lower run
    instead.
  - **One press lays a strip round what it lies at** (`stripAround`): up, over and down beside a door's frame,
    along a desk's front and back by its sides, to and fro along a bookshelf's boards. Four drags for a door
    were too many. It is the card's main button within 40 cm of one, where "Onto the wall" would be, which then
    waits under "More"; of several, the one the strip lies along best, never two. A strip laid round one piece and
    carried whole to another has the new one as its main button, and "Add a corner" under "More": that it was is read
    from its shape, the run round another piece of the room (`fromOther`), so nothing is stored. A strip shaped by hand
    keeps "Add a corner" and has the offer under "More", as has one on its wall that is not connected yet, whose
    main button is the connection; one laid so has none. It writes ordinary points, so each can be moved after, and
    one undo takes it back.
    - The points come from the piece's own size as the 3D room builds it (`deskPlan`, `shelfPlan`,
      `DOOR_CASING_M`), never from the tape: the card says what is missing or over.
    - It starts from the end the strip's start is nearer, so the cable stays on its side.
    - Nothing is laid outside the room or through another piece (`takenBy`): a desk's side at a wall, or with a
      cabinet as high as its top flush beside it, is left out; a door in a corner, or with a piece close beside its
      frame, has its tape on the frame there, and one with a piece over the frame gets no offer; nor does a shelf
      facing a wall.
    - A corner desk's hollow takes three points and a curved front five, 1 cm out, so the tape shows all along.
      A shelf takes its lowest five boards, all eight corners reach.
- **A strip can be wound round a pole, `wrap`** (`model/stripWrap.ts`): the pole's size, the turns, and for a
  tape without a density how long it is (`lengthMeters`). Optional and drawing-only. The start point is the pole's middle and
  the end is written equal to it, so no build can stretch it: one that does not know `wrap` finds a strip with no
  run, draws nothing of it in 3D, leaves its place alone when the LEDs or density change, and
  hands `wrap` back whole when it moves the strip. An end it pulls away or a corner it adds is not read here.
  - **The contract's own readers know it**: `stripPoints` is the middle twice, `resolveStripCorners` and
    `resolveStripRises` are none. Whatever asks for corners, a run or a fit needs no case for it; what needs the
    pole's size asks `stripExtent` (inside the room, a typed size) or `poleOutline` (the drawing).
  - **A pole stands clear of every wall**, an inner one of an L, T or U and the part cut away too (`nearestInside`):
    held in the room's box alone, one press wound a strip on an inner wall half into it, and one let go in the cut
    came off its pole with no length. `poleOutline` does the same for one stored there, or before the room was cut.
  - **The climb follows from the tape**: √(length² − (turns × once round)²), 3 m five times round 10 cm is
    2.56 m. The turns are held between what the tape goes round and what the ceiling allows (`turnsRange`).
    Stored ones that do not fit, after a new LED count or on a column, are kept in the file and drawn at the app's
    own pick, 20 cm between one turn and the next: held at the limit, the tape lay in a flat ring at the floor.
  - **The tape's length is what is kept, never the climb**: with the climb stored, a strip of no density got another
    length from each thing it was round, and 2.20 m came off its pole as 0.63. Winding writes the length it was drawn
    at, clearing the density the one it had, and a typed climb the one that climb takes.
  - **Its middle in a column of the room is round that column**, square or round, turned as it is, and the card
    says so in place of the diameter. Read from where it stands and never stored. It is put in the column's middle
    when it lands there; an arrow takes it clear of the column in one press, since steps inside it would show
    nothing, alone or in a group (`offColumn`). A typed size takes it along with its column. Turns the app picked are picked anew
    for what it is round now: two round a column went up a thin pole nearly straight.
  - **A column another strip is round already** has the next one start over that one, where the ceiling lets it, else
    between its turns (`clearOfOthers`): two alike were drawn in one place. The height is stored as any other, and
    goes again when the strip leaves the column (`ownHeight`).
  - A column with a strip round it stands as high as the tape goes and is not cut away before the camera. A pole of
    the strip's own reaches from the floor to just over the tape, or the tape would hang in the air.
  - "Wind round a pole" takes the column within 40 cm, else the strip's middle; it clears the corners and heights,
    which an undo brings back. "Take off the pole" lays a straight strip of the tape's length there, along the
    nearest wall unless only the other way has room, beside a column rather than through it, cut to the room.
  - It is never guessed as the screen's light. One the screen names comes off its pole and is seated as any other.
  - Drawn by `scene/helixTape.ts`: one band along the outline, built when the strip changes and not per frame. Its
    line is kept 2 px wide by laying the band again as the view zooms out, since scaled as a straight one it would
    climb further. The glow pass draws a wider copy of it from the same buffer; a morph target would need a shader
    the build leaves out of three. Its mark is a ring on the floor round the pole.
  - Carried across the floor on its own pole it is lifted as built. Over a column, taken off one, or raised, it is
    drawn anew where it would land (`ui/woundCarry.ts`), and its frame, the walls it is caught at and how high it goes
    are that one's: lifted, its tape was inside the column, its pole left the floor, and one taken off a column hung
    in the air as wide as that and met the wall 13 cm short. In a group each such strip is lifted by itself and drawn
    as `carryGroup` would land it (`carryWoundGroup`), so the scene can hold several strips at once.
  - **In a group it keeps its distance from the others, and a column on the way is what makes it late or early**
    (`model/groupedPole.ts`). It counts for the walls with its own pole's size. A 10 cm step cannot take it off a column 40 cm
    wide, so the first press puts it clear of the column and the others follow at their own pace; it stands there until they have
    come as far, then goes with them. Coming back it is home first, and once the steps add up to nothing it is
    exactly as it was, turns and height too, whether they were short, long or round a corner. Going a step ahead for
    good instead, the group came home with its strip on the far side of the column.
    - Where its group has taken it is remembered by the strip the step made, in memory alone: any other edit makes a
      strip without it, and an undo finds that of the one it brings back.
    - Where a wall leaves it no way off its column, the group stops there as at a wall. With nothing but strips on
      columns picked there is nobody to wait for, and each goes on with every press.
    - Two round one column that leave it together keep the heights that kept them apart. One wound there meanwhile
      stays, and the one that comes back starts over it.
    - Under the pointer it leaves where the pointer takes it out of the column, not with the first centimetre.
- **Editor shortcuts stand aside for form fields.** The editor root owns Delete/Backspace, Cmd+Z,
  arrows and the rest, and the dock's fields sit inside it: Backspace in a strip's LED count
  deleted the strip, and Cmd+Z in a field ran the editor's undo instead of the field's own.
  `handleKeyDown` returns early for an input, textarea, select or contenteditable target
  (`isEditableTarget` in `shared/lib/editableTarget.ts`; the global keybinds use its narrower
  `takesText`, since the arrows and Delete mean something to a slider and ⌥1 does not). Space-to-pan has one
  owner too, `useSpaceHeld`: a second window listener swallowed a space typed into any field.
- **The 3D room reads each piece's model from its size and its neighbours.** The stored types are
  a few words (`sofa`, `table`, `chair`, `bed`, `storage`, `plant`, `rug`, `kitchen`, `other`) and
  say little on their own, so the model is read the way a person reads a floor plan: a seat grows
  from a slipper chair through an armchair to a five-seat sofa with its width (one cushion per
  0.62 m between the arms); a table is a desk when the screen stands over it, the desk's return when
  it touches one, a coffee table in front of a sofa, a side table when small, else a dining table; a
  small chair at a desk is an office chair, a wide shallow one a bench; a kitchen piece about a
  fridge's footprint is the fridge, one deeper than 0.85 m the island, any other a counter run.
  Every part stays inside the
  footprint the 2D map gives the piece, at any size — the containment test runs each model at seven
  sizes, including a 3.81 × 0.17 m piece a user really drew. The reading lives in the three-free
  `room-view/model/furnitureModel.ts`, so its card can say what "Auto" reads as without the 3D
  chunk.
- **A monitor stands on its desk.** With no mount height of its own, a monitor over a desk is drawn
  on the desk's top (its stored height, else `DESK_TOP`) on its stand, near the desk's back —
  the room's 40% default sank a wide monitor into the top and floated a small one on a pole. A set
  height is kept but never goes through the top. The card reads the same two heights (`monitorOnDesk`),
  as its empty value and as the lowest it goes. This is drawing only: room-aware sampling still
  reads `tvMountHeight`, so a monitor's light zones can sit a few centimetres off the drawn screen.
- **A user's pick overrides the reading; it never replaces it.** `FurniturePlacement.variant` (a
  table's desk/coffee/dining/side, a chair's dining/office/armchair/bench/stool/beanbag, a sofa's
  straight or corner, storage's sideboard/bookshelf/wardrobe/nightstand/TV unit/dresser, a kitchen's
  counter/island/fridge, a plant's habit, a rug's shape)
  and `tone` are optional; absent is Auto, and `TvAnchorPlacement.screenKind` does the same for TV
  or monitor. `FURNITURE_CATALOGUE` says which type takes which. Three rules hold them together:
  - Every reader goes through `resolveFurnitureType` / `resolveFurnitureVariant` /
    `resolveFurnitureTone`. A type from a newer build reads as `other`; read directly, it threw on
    the colour table the moment the room map opened.
  - Nothing normalises on load. The editor writes `furniture` as a whole array, so a load-time
    clean-up would delete a newer build's choice on the next edit; a value the type does not take
    reads as absent and stays stored.
  - A type change is the one place that clears (`retypeFurniture`): a variant or tone the new type
    does not take goes, because `dining` means a table and a chair alike and a spread would carry it
    across silently.
- **Each model comes in its own size, and a piece takes it only while nobody has set another** (`modelSize`,
  `remodelFurniture`). The type's one size made a 2.4 m fridge and a 1.2 m nightstand. A size counts as untouched
  within a centimetre of what the model it is leaving comes in, and nothing is stored to say so: a flag would have
  had to be kept right by every handle, field and template. So a piece an older build gave its type's size under a
  picked model keeps it, as one set by hand would be. Auto is the type's size. A side that touches a wall stays on
  it, whichever way the piece is turned, both of them in a corner; with none its middle stays, and one that would
  grow through a wall or into a cut corner grows the other way.
  The piece's own height is `topMeters` — `height` on this type is the footprint's depth. The TV
  card offers no field for it: it moved the screen off its wall and read as the screen's size.
  The screen is sized as it is sold, by its diagonal in inches or centimetres
  (`roomMapScreenUnit`), and `screenAspect` gives its shape; `width` stays what is stored, and a
  new diagonal or shape rewrites it about the screen's centre, since Hue sampling and the backlight
  match both read the screen from there. A width the room cannot hold is clamped, so a very wide
  pick reads back smaller. `screenKind` and `screenAspect` are the editor's alone: Rust receives
  them in the file it owns but never mirrors or projects them — `to_room_geometry` copies the anchor
  field by field, and its fixture pins it. `resolveScreenKind` and `resolveFurnitureTop` read the two
  without a type's help, so a value from a newer build or a hand-edited file reads as absent. The
  model, tone, height and screen choices are the 3D room's to draw. Their edits on the card carry a
  gesture key, because a chip or swatch group selects on every arrow key and each save re-applies
  the running mode.
- **A desk's shape, legs and leg colour are three fields of the piece, not models** (`deskShape`, `deskLegs`,
  `deskLegTone`): as variants, four shapes on five kinds of legs were twenty. `resolveDeskStyle` reads them, a
  value it does not know as absent, and gives null for a desk that names none, whose model and drawing are the ones
  every room had. A piece with any of the three is a desk by that alone, screen or not, and a pick stores
  `variant: "desk"` besides, for a build that does not know the fields: there an L is a straight desk over its whole
  box. The two colours only tables take, birch and grey, read as the default in such a build.
- **A corner desk is its run and its wing, for whoever asks** (`room-view/model/deskPlan.ts`). `width` and `height`
  stay the box round both, so its handles, fields and walls work as any piece's. `coveredRects` says which parts of
  the box are desk: what stands on it or under it, where the monitor is held, the pick boxes, the contact shadow, a
  snap, a wall's free stretch and a new piece's place all read it, so the open corner is the floor's and a chair
  there is picked as itself. `deskOutline` is the top's edge, cut from the same plan: the flat drawing is it, the 3D top is
  built on it and the 3D selection follows it. The frame from above stays the box, since its handles resize that.
  `DESK_MIN` is the least each shape is drawn at; a handle and a typed size stop there, or a corner turned into a slab
  under the pointer. The corner sofa still covers its whole box.
- **A new shape goes on outward from who sits there** (`model/deskEdit.ts`). A wing starts 35 cm from the screen's
  middle and clear of every chair at the desk, and stops at a wall, a column and the next piece, to its side and before
  it; the back edge and the other end stay. The same desk the other way round is mirrored about its sitter and stops at
  the same things. A new corner lies over nothing by more than 2 cm that the desk did not lie over before, a piece
  pushed under its edge included; only its run may come out over a chair drawn up to it. The box round it, open corner
  too, has to be inside the room as it stands: slid in there, a turned desk left its back edge. Where not even the least
  corner fits so, the option is there but cannot be picked, and says so; a desk under 1.20 m with that end at a wall has
  none either. The list and the pick read one `reshapeDesk`, so what an option says is what it does.
- **A corner takes in the desk pushed against that end**, which the option says before it is picked, and comes as far
  into the room as that one did; one that is locked, at another height, shaped or wider than a wing could be is not.
  A run is at most 70 cm deep and a wing 60 cm wide, so a top can lose a strip to a new shape: a speaker or a computer
  that stood there is slid to the nearest free place on what is left, and the screen to the back of the run with the strip
  behind it, unless it is locked: then it stays where it was put, a screen on a stand from the floor. A Hue light is not
  slid, since it is where the real one is: the option says that it is left in the air ("Köşe, sağ · üstündeki ışık boşta
  kalır"), and a desk with one on such a strip is not taken in.
- **Looking through a desk's shapes costs nothing.** While the card is up every shape is worked out from the desk as it was before the first,
  so Straight gives back its exact size, the desk it took in and what was slid along, the screen too; later it keeps the run and the whole width.
  The card names the shape that is drawn: a corner an older build made too small for its wing reads Straight, and picking the corner builds it again. Shape
  and legs are an undo step for each press, never joined as a run of swatches is. A desk that stops being one drops
  its wing with the three fields.
- **A desk's legs give way to the computer under it** (`deskStand`), worked out as the room is read, so it holds
  whichever came first and while the computer is moved. A chest takes the end without one, then the front of the
  wing, else it is one drawer hung in the middle; a column moves to the nearest place that clears it.
- **A desk on the wall hangs only where there is one** (`model/deskWall.ts`): behind its back edge, and along its wing
  too for a corner, which the card offers it to only there. Away from a wall it is drawn on the steel frame and the card says so in
  amber; for a corner with its back at a wall, that it is the wing that has none. The pick stays stored and shows again at a wall. When its wall is cut away it still hangs there, with its own
  board for a back: a piece that came and went with the camera could not be picked. A straight desk has nothing on the
  plan to tell its front by, so its drawers go to the sitter's side of a screen and away from a wall at its front.
- **A desk too small for its legs stands on the steel frame too, and the card says so** (`LEGS_LEAST`): a chest and two
  columns want 0.75 × 0.38 m, wooden legs 0.40 × 0.30.
- **A desk raised takes the monitor on it along** (`furnitureEdited`): the mount height is stored from the floor and
  stayed there until the top reached it. A height the ceiling has no place for is not cut to it but kept while the
  monitor is drawn just over the top, so the desk lowered again has its monitor where it was. A locked monitor stays, as it does when its desk is carried, but is never drawn
  under the top. Legs that do not lift put a raised desk back to the height it had before it had those that do, or its
  model's own: a chest of drawers 1.30 m tall was left, with its Height gone from the bar. A desk with a picked look keeps its top 3 cm thick at any height; the plain
  one is stretched with its height, as every piece is, so rooms that stored one are drawn as they were.
- **The screen's picture and its light are one drawing** (`scene/screen.ts`). `lmPicture` draws in the
  shader, with no texture and no frame loop, what each mode puts on the glass: Off a black glass that
  carries the room's own light in soft bars, Solid four folds of the one hue, an effect its palette in
  waves, Ambilight a sunset, the film its lamps follow. The spill, one mesh on the wall and on what the
  screen stands on, reads the same function along the picture's nearest edge, so the wall beside a red
  corner is red. The colour is taken at the mesh's points: read per pixel, one line in the picture drew
  a stripe across the wall. The wall's part follows the gap to the wall — the further off, the wider and
  weaker — and is absent with no strip behind the screen or past 1.6 m; the part on the desk stays, since it
  is the picture's. With the strip's layout known it is multiplied at each point by the share of four whole
  edges' light that the tape on them gives there, each run weighed by its distance: exactly 1 round a whole
  strip, and an edge without LEDs, or the bare part of one its density leaves, fades out with no ridge. The
  stand's gap is left out of it. The water's ripples are on the glass alone: read by the tape, they broke
  its line into bars.
  Without a layout the glow runs as far as the strip does on the plan. A TV stands on two feet or hangs on its plate by how
  far its lower edge is above what is under it, and a monitor on its own column, or from 21:9 up bent
  to a 1.8 m radius (its own width, past that) on a V foot. A TV with nothing below gets a unit of the
  TV unit model. One hung lower than the top it stands over gets no feet: they came out of its glass.
  The spill is an `OVERLAY`, left out of the glow pass, where it cut the halo of a strip on its wall.
- **The strip behind the screen is drawn in its own shape, from LED Setup's layout and nothing else**
  (`strips/model/stripShape.ts`, `scene/rimTape.ts`). The edge counts, the stand's gap, the start and the
  direction give the runs of tape on the panel's back, 16 mm in from its edge, and the cable where the strip
  crosses an edge that has no LEDs; the order is `buildLedSequence`'s, held to Rust's by the fixture both
  languages read. With no density the LEDs are spread over each edge; with one a run has its
  own length, centred. What is left over past the layout (`tape.leds`) is folded to and fro beside the last LED,
  grey, off the screen's middle where its case is (`stripFold.ts`, which LED Setup's canvas uses too): how it
  really lies nobody has said, so it cannot be picked or moved. A second lap is drawn as more runs 12 mm further in, and
  a strip that lies to and fro as its lines, both in the order Rust lights them, so every run reads its own part of the
  strip's colours. `placementTape` finds the layout by the placement's port. A strip without a saved
  layout, without a port, or sharing its port with a second placement has no shape: its glow is drawn as before
  and no rectangle is guessed. The colours come from `lmPicture` at each LED's place, so tape, picture and wall
  agree. From afar each run is one line, and all runs turn to single LEDs at once, by the closest pitch
  round the screen (`CHIP_DETAIL_PX`); the line gives the glow pass 30 % of itself, since at full it hung round
  the screen like a neon tube and then dimmed as the LEDs came in. Selected, it is not ringed: the same tape
  is drawn a second time over everything, on a dark band, since the picture has the strip's own colours along
  its rim, and half white for the same reason: blue on blue did not read as picked. It is never dimmer than
  half and grey-white while nothing is lit, and comes in over 120 ms. A strip
  with no shape is marked by the screen's own frame. The saved strips are read with the map
  (`useSavedStrips`), or the room was built twice as it opened.
- **From above the strip behind the screen is a short tape along its back**, beside the glass and not under it, or it could
  not be told from it or pressed (`behind` in `model/aboveMarks.ts`). All four edges fall on
  one line from there, so its shape is on its card (`model/backlightShape.ts`) and in 3D. The card shows the strip's
  LEDs, its length, what is left over and the port, with LED Setup as its button.
- **A screen's style is what holds it, and it never moves the screen** (`tvAnchor.screenStyle`). A TV has
  two feet, a metal plate or a wooden frame, a monitor its column, a round foot or an arm clamped to the
  desk; the kind's first is stored as nothing, so a room that names none is drawn as it always was. One
  value serves both kinds and is read by the kind the screen is now (`resolveScreenStyle`), so a monitor
  carried off its desk stands on a TV's feet and has its arm again when it is put back. The mount height
  is what the stream samples, so a pick leaves it alone and `model/screenHold.ts` decides what can hold
  the screen there: the room builds it, the flat picture draws it and the card reads it. A picked plate reaches
  35 cm up, as a monitor's stand does. At its feet's 12 cm most TVs hang on the wall over their unit, in
  most templates, and the pick changed nothing. A framed TV hangs by any wall it is near. An arm
  needs a desk and then holds its monitor at any height: its post stands at the desk's edge behind the
  screen, found in the desk's own frame (`armPost`), or through the top where that edge is out of its
  reach. The flat picture finds the post from where it draws the screen, not from where the room moves it to.
  Where the room cannot show the pick, the card says what it waits for (`screenStyleUnseen`), first under
  "More": a desk, or the screen raised from under the top it is over, or lowered to it. A frame
  stands 3.4 cm past the glass, so the light on the wall is measured from its outer edge, or the brightest
  of it fell behind the wood; the glass keeps its size.
- **Two monitors that name a two-arm stand over one desk share it, and nothing says with whom** (`twoArms` clamped to the
  desk, `twoArmsFoot` on a foot; `model/sharedStand.ts`). A stored partner would have had to be kept right through a copy, a
  delete, another desk and the lights following the other monitor. The nearest two within 1.6 m pair first; the pole is
  behind their middle and is drawn with the first, the other brings its arm. A third has a pole of its own. A pick of
  clamp or foot at one is written on both (`model/standEdit.ts`), and one that leaves goes back to a column while the
  stand stays with one arm. Each keeps its own height, angle and tilt, so one over the other is the same stand. An older
  build reads either word as the column and keeps it stored; while two were followed in turn there, a bend and a tilt
  stay with the place and not with the monitor.
- **A screen's bend is a pick** (`screenCurve`: flat, slight, strong; `screenBend`). Absent it is as it always was, slight for a
  monitor from 21:9 up and flat for the rest. Slight is a 1.8 m radius and strong 1 m, the two that are sold; a TV has the
  one bend, 3 m, since at a monitor's it stood out 30 cm. The width stays the straight one across, which is what the
  stream reads. `screenTilt` leans the panel about its middle on what holds it; the strip and the picture go with it.
- **What few rooms have is modelled in a chunk of its own** (`scene/accents.ts`). `needsAccents` says
  whether a room holds any — a screen's style, curtains, a picture, a computer or a speaker, a desk with a
  look of its own — and only then is it fetched: a first room waits for it, so nothing pops in, and on an edit the room before stays up until it is there. A room without them is built from the same
  parts as before. If the chunk cannot be read the room is drawn as if it held none, with a line in the
  log; a corner desk then is its run on the steel frame, not a slab over its open corner. It imports types
  alone and is handed its shapes (`accentKit.ts`): a static import back into the 3D
  room's chunk fails the size gate, which lets that chunk be fetched by `import()` only.
- **Furniture is built from soft shapes, not boxes** (`scene/parts.ts`). `block` rounds its edges,
  `cushion` puffs, `strap` runs a band along a path, `turned` spins a profile, `leaf` droops. The
  rounded box is our own generator: three's emits the same grid on every face whatever its size. Parts
  merge indexed (`joined`), which draws the same triangles from a fifth to a third of the vertices, so a
  span in `scene/lift.ts` counts vertices, never indices.
- **A piece's contact shadow follows what stands on the floor** (`groundShade`). One rectangle the size
  of the footprint darkened the open corner of an L and the bare floor under a table; a table has a
  faint one with a dark foot at each leg, a pot is shaded by its own round.
- **The 3D room keeps its draw count fixed.** Furniture merges into one mesh per material by
  vertex colour, and what hangs on the ceiling into one more per material that casts no shadow —
  the house has no ceiling, so a canopy's shadow from the key light fell on the floor as a blot, and so
  did a tube's end caps and a shade's spider, joined only by a lit part that casts nothing; the lamps' lit parts are one draw per shape (globe, drum shade, flared shade, bar —
  each mesh holds every lamp and shows only its own), floor pools and wall washes one draw each,
  whatever the lamp count;
  contact shadows are geometry with per-vertex alpha merged into one mesh — a stretched blur texture
  smeared on a long sofa — and include a soft band along the foot of every wall. The night backdrop
  is a CSS gradient behind a transparent canvas, so it costs no draw. A window's pane is one more mesh
  when the room has a window: it is unlit, and the scene lays the hour's sky over it, so it brightens
  with Daylight and not with the lamps.
- **Surfaces reflect the room's own sky and floor, not an environment map.** Metal and lacquer had
  nothing to reflect and drew black. `REFLECTION` in `scene/finishes.ts` reads the hemisphere light, so
  a mood carries it, and adds a soft band where a window would be: no texture, no extra draw. The
  Lambert form, which the lighter room draws with, has neither this nor the grain; it keeps the colours, the
  shapes and the floor's seams, so a changed finish has to be looked at in both drawings. A floor has no reflection and a softer sheen: it lies face up to every
  light, and walnut and terracotta drew greyer than their swatches. After an
  update of three, check that every line these edits replace is still in its shaders: a missing one fails without a word.
- **A pool or wash texture is written as data, never drawn.** three uploads a canvas with straight
  alpha, so WebKit un-premultiplies it; a canvas gradient is dithered in premultiplied space, and a
  texel whose colour came out one above its alpha wrapped past 255 to near 0 instead of clamping.
  Magnified over a pool, those texels were soft blobs tinted the lamp colour's complement with dark
  cores — in the app only, since Chromium clamps. `alphaTexture` in `scene/glow.ts` writes white
  texels with the alpha through `putImageData`; measured in a WKWebView, no texel drops below 254.
- **The lamps light the room; they are not painted on it.** The first six lamps in the room each get
  a real `PointLight` (`scene/lampLights.ts`), three of them casting a small cube shadow, and the
  evening rig — sky, key and fill — gives way to two rigs set far apart: a lamp-lit one, a warm
  bounce that takes a third of the lamps' colour (half as saturated for an effect, whose pure-RGB mean
  washed the wood teal), and a night one at a quarter of its sky under a cool moonlight key, so the
  lamps going out reads as the room going dark while its walls and floor still read. The lit rig once sat dimmer than a room with no
  lamps, and Off still showed a fully readable floor. The count is fixed,
  the spare lights dark, because three.js builds its shader programs for a number of lights: a count
  that followed the lamps recompiled the room on every added lamp. A lamp with a real light throws
  no painted wash and most of its pool — at the lights' strength the real light alone left dark
  wood an even brown with no pool under the lamp; one past the six keeps both. Their
  placeholder colour is one warm white — one rainbow colour per lamp read as a party, not a home.
  A one-sided fixture — a Play bar, a Signe, an Iris, a Bloom, a standing spot, a wall light, a wall washer (`ONE_SIDED` in `model/lampFamily.ts`) —
  lights only the side it faces, so it takes one of three `SpotLight`s instead and is drawn turned:
  its lit face, its body and its cone. With no facing stored it turns to the wall it stands nearest
  (`nearestWallFacing`), which is how these lights are set up in a room; a fourth falls back to a
  point light. Go, Iris and Bloom are three archetypes and three models, not one portable lamp.
  A light thrown straight down — a pendant, a downlight — reads nearly as well from a point, so the
  cones go to the sideways ones first. A light by a wall is held back, since it burnt the wall to a flat
  white: a cone's strength is capped by how near the wall it lands on is, and a point light stands at
  least 55 cm into the room. Points fall off gentler than the square (1.25), which lit a table without
  burning it and still reached the far wall. A light starts just under its lit part, which for a Go,
  a pebble on its table, was inside the table: it alone casts from above (`castFrom`).
- **A lamp that is off is drawn by the room's light.** Its lit shape is put away (level 0.004 and under)
  and a frosted one a hair inside it, merged with the body, is what shows. Painted dark instead, an off
  shade was a navy blob whatever the hour. A dim lit shape is added to the frosted one, so a lamp
  at Ambilight's low level is never darker by day than the same lamp off; a bright one covers it
  (`shadeCover`), because added at full it clipped to white on a PC drawing without the glow pass.
- **Each fixture lets its light out the way the product does** (`model/fixtureLight.ts`). One table
  holds, per fixture, the lit part's size and its throw's spread and tilt. The sizes come from
  Philips Hue product pages, as does the 40° of a Centura or Fugato spot. Philips states no angle
  for its decorative lamps, so the other spreads and tilts are recalled, and the table is where a
  correction goes. Which is which lives in its comments, not a field: the 3D chunk has no bytes for
  data nothing reads. A spot whose head is more than 60 cm over what is under it hangs from the
  ceiling, aimed down the wall it faces; standing on the desk, it grew a two-metre pole. A Play bar and a Signe throw level toward their wall, not
  tilted up. A ceiling light throws down. A spot on a stand is aimed up the wall it faces, and a
  wall light up and down it (`back`, a second throw that is drawn but never gets a real light). A
  strip is 2 m and a tube 1.377 m. A pendant is a Cher's 47.5 cm dish, lit all over though the
  real shade is opaque: from the camera above, a dark dish over a lit mouth read as switched off.
  A strip's stated 120° goes unused, since the map does not know which way it is stuck. Spot and
  wall are one-sided now, so the map turns them too.
  The light is the lit part's shape, not a point at its middle. In Edit the throw is a fan opening
  from the lit part's whole face (`fan` in `scene/beams.ts`): a Play bar's 25 cm, a Signe's 1.37 m.
  The wall wash is stretched to the lit part as the wall sees it (`extent` in `scene/glow.ts`): a
  stripe up the wall for a Play bar or a Signe, a band along it for a tube, round for a bulb. A
  line source (20 cm or longer, and twice as long as it is thick: a drum shade is as wide and drew two
  slashes on a dark wall) keeps its stripe at 60% even when it has a real light, since one
  `SpotLight` from its middle leaves only a round spot, and its wash across the line is held to
  1.6 times its length (35 cm at least), or a Play bar's read round. A light at least 10 cm long and
  twice as long as it is thick is selected by a frame along it, as a strip is (`scene/selection.ts`; a one-sided light's pick box, selection frame and held boxes
  turn with its facing):
  a ring sized by a Signe's height drew a 1.6 m disc round the middle of its pole. A `RectAreaLight` would light from the
  surface itself and was turned down: it does not light the room's Lambert surfaces, casts no
  shadow, and its lookup tables would not fit the 3D chunk's budget. More spots per bar were
  turned down too, since the light count is fixed. The two-way archetypes (`up_and_down*`,
  `twilight*`, `pendant_long`) keep their one-way drawing until a fixture of their own: a new
  `HueFixture` value, and with it a room-map contract change.
- **Every archetype the bridge can name has the nearest fixture** (`FAMILY_OF` in `model/lampFamily.ts`). A word
  not listed draws as a bulb, so each new kind of Hue lamp was one until it was added: a Neon, an OmniGlow and
  the wall panels stood in the room as bare bulbs. `fixtures/lamp_archetypes.json` lists all 74 CLIP v2 gives a
  light, and holds to it both the drawing and the height a light is offered at in an area (`hue/areas/place.rs`).
  A light with several channels in its area shows several colours and is no bulb: with a word nobody knows, or
  none, it is a strip. "Panels" are drawn as hexagons: whether they are triangles the word does not say, and the card
  has those too.
- **Eight fixtures are drawn from a chunk of their own** (`scene/lookRoom.ts`, `looks.ts`): panels of three shapes, light
  lines, neon rope, a light column, a square ceiling panel and a wall washer. `needsLooks` (`model/lampLooks.ts`) asks for
  it as `needsAccents` does for its own, so the room before stays up and nothing jumps in; without it each is the nearest
  of the others (`NEAREST`). A build that knows none of them reads the stored name as no fixture picked, and draws what
  the bridge says the lamp is. All their lit parts are one mesh in the glow pass, each part in its own channel's colour
  (`lookGlow.ts`): the lit colour goes down as the light on the wall does, or a dimmed panel was a dark patch in it. What
  lies on a wall goes out of sight with it, lit part, body and what is pressed, or panels a metre wide hung in the air before
  the room; it lies on the nearest one within 60 cm, and how somebody laid theirs nobody says, so the arrangement is
  ours; a rope whose zones say how it runs is drawn there, as a strip.
- **The card's model is picked from a grid of drawings, not a list of names** (`ui/objects/LampGrid.tsx`). Its field finds
  a look by its name or by a lamp sold with it (`model/lampModels.ts`: "glide" gives the light lines), and the first
  tile goes back to the bridge's word. The look is a picture: it moves a light only where one that hangs is picked, which
  goes up to the ceiling, and where "Bring together" lays a lamp's zones along its body. A look has a plain name where the product's says nothing to who does not own it, so a Play bar is
  a "Light bar" and a Signe a "Corner lamp".
- **A Signe on a table is the short one** (`SIGNE_TABLE`), 58 cm and not 1.45 m, and "Bring together" lays its zones
  along that.
- **A light at the ceiling is drawn as one that hangs there** (`scene/lamps.ts`). A spot at the
  ceiling is a downlight — a trim ring round a lens that stands proud of it, since the camera only
  ever sees the ceiling from above — and a bulb there hangs on a short cord from a socket. Both,
  and a pendant, throw their light down as a cone that shadows on one 2D map, and their floor pool
  is the cone's footprint rather than a lamp's wide wash. A light whose bottom is 1.2 m up or more
  shows, while selected or carried, a dashed plumb line to a ring on the floor under it
  (`scene/plumb.ts`): from above, a light in the air reads at any height until its floor point is
  drawn.
- **A Hue light's model and facing are the map's to override.** `HueChannelPlacement.fixture` draws
  a light as another fixture than its archetype names — the bridge only knows the bulb inside a
  lamp — and `facing` turns a one-sided one, in plan degrees clockwise from the TV wall (the
  plan's top), `FurniturePlacement.rotation`'s frame. Both are optional and absent means from the
  bridge and toward the nearest wall; both are drawing only, so neither reaches the stream or
  room-aware sampling, and both are read through `resolveHueFixture` / `resolveHueFacing`, which
  read a newer build's value as absent and leave it stored. The card's facing for a light that names none is worked out as the 3D room does (`model/hueFacing.ts`); the Edit face reads the bridge's archetypes too,
  for the card's "Auto · Play bar".
- **A light set down sits on what is there.** Moved — carried, typed or by the arrow keys —
  a Hue light that stood on the floor or a piece (within 15 cm of its top) goes on standing on the
  new surface the same distance up, and one the new piece would swallow rises onto its top
  (`model/lightSeat.ts`); one hung above both keeps its height. The 3D room already drew a lamp on
  the piece under it, but the stored height — which the stream and room-aware sampling read — was
  left at the floor until typed in. The stop beside the card's height is the piece under the light,
  "Stand on {piece}".
- **A lamp goes with what it stands on** (`lampsOn`): with its desk moved, turned, stepped by a key or in a group, up and
  down with its top (`lampsLifted`), and with a computer or a speaker it is on. A locked one stays, and one in a zone is
  where the zone is. It is no rider of the 3D room, which has no body of a lamp to carry, and lands with the desk.
- **Under a ceiling of another height a standing lamp keeps its metres** (`underCeiling`). Its height is stored as a share
  of the ceiling's, so with the ceiling alone a lamp on a desk rose off it. One that hangs stays as far below the
  ceiling. A height that came from the bridge stays the bridge's share, unless the lamp stands on a piece.
- **A light chosen as a ceiling light goes up to where it hangs** (`model/hueHang.ts`). The 3D room
  draws a ceiling light on the ceiling and a pendant under it whatever the stored height says, and
  the stream samples the stored height, so a light set to Ceiling on the floor glowed overhead and
  was coloured as if at the floor. Choosing Ceiling or Pendant now moves it in the same undo step —
  the ceiling, or a shade 0.75 m below it — unless it hangs already or its zone stops short; a spot
  or a bulb on nothing is offered "Hang from the ceiling", and over a piece only "Stand on {piece}". From above a light that hangs
  overhead is a dashed ring, as a reflected ceiling plan draws what is above the floor, and its
  name reads "— overhead".
- **The room's own build — columns, beams, windows, doors, niches, and the house's own ceiling
  lights — is `RoomMapConfig.structures`**,
  one list keyed on `kind` (`STRUCTURE_KINDS`), drawn in the room and read by
  nothing else, but for the lamps of other brands ("A light of another brand stands as a Hue lamp does"); Rust carries it through a Hue forget untouched (`forget.rs` pins it).
  `resolveRoomStructures` reads it and never writes: an unknown kind or a malformed entry is skipped
  for drawing and stays on disk, and a room resize moves every stored entry's plan points, a
  newer build's kind included (`moveStructures`, `sizedStructures`) — so every kind keeps its points in `x`/`y` or
  `x1`…`y2`, and no kind gives those names another meaning. A window, door or niche stores a point
  and a width, not a wall: the wall is read when it is drawn (`anchorWallItem`, the nearest wall it
  stands in front of, else the nearest by its ends, moved in so its width fits), so a reshaped room
  keeps it on a wall. A resize puts it back on the wall it was on: shifted with the room alone, an
  item on a wall pulled 3 m out was nearer the TV wall and jumped to it. A template lays out its own structures and a blank room has none, and a room with one
  is no longer empty. In 3D, after
  the reference: a door is a real gap in its wall, with a lintel to the wall's top, a casing and a
  wooden leaf 30° open — at 12° and in slate it read as a shut door, the same dark as a pane — and
  the skirting and the foot shade stop at its jambs, a sill across it staying when the wall is cut;
  a window is a frame, an upright about every 80 cm, a sill and one pane on the wall's face, its sky
  blended by vertex from head to sill and following the hour, and the walls
  stand 15 cm above the tallest one, up to 85% of the ceiling, past which its head is cut — a hole
  in a wall standing lower than the window notched its top, which no reference frame shows; a
  niche is a back a shade darker with a shadow under its head, a shaded jamb and a ledge, since a box behind a
  10 cm wall would poke out of the room and lips round it read as a picture frame. What is on a cut
  wall's face hides with it (`spanHider`, the lift's own trick, so the draw count holds). A wall or
  column eases to its new height as the camera turns (`CUT_EASE_MS`, most of the way in 0.2 s) —
  snapping, it flickered while orbiting — and what is on its face goes as it starts down and
  returns once it stands again, since it cannot follow a merged mesh's scale. Columns
  stand at the walls' height, cast no shadow (the walls cast none, and a column's was the heaviest
  shape on the floor) and are cut only in the camera's line to the room — cut for being on the near
  side, one read as a stool; a beam rests on the walls' tops and goes once every wall it rests on
  is cut. From above the marks say what the room does not: a line for a window, a door's
  dashed swing, a beam dashed overhead, a ceiling light a dashed ring. A ceiling light (`kind: "light"`, `DECOR_LIGHT_FIXTURES`) is
  one of the house's, not a Hue light: never streamed and no channel. It is an object of its own
  (`decor-<id>`, `model/decorLight.ts`): picked and carried in Edit as a Hue
  light is, with a card for where it is, how it hangs (`dropMeters`) and its fixture. The card's
  "Use a Hue light" moves the chosen channel onto it — position, height and fixture through
  the channel's own helpers, out of a zone the lamp is not in — and removes it, in one patch, so one
  undo puts both back. It is deleted as a piece is — its card, its menu, Delete, one undo — but not
  duplicated. In 3D it is a Hue
  lamp's fixture glowing in its own white (`kelvin`, 2700 K by default) at a fixed level whatever
  the mode — Off darkens what LumaSync drives, not the house's lights — and it takes glow only,
  after the Hue lamps: no real light (the six are the Hue lights'), and it leaves the room's rig
  alone, so a room with only these keeps the evening one. By a wall a floor pool moves in up to
  40 cm and then narrows to stay on the floor, and a wall wash stays under the cut walls' top: both
  hung past the room's edge onto the backdrop, and narrowed alone a light on the wall lost its pool.
  A light thrown straight down washes no wall — washed, a downlight read as a sconce — and a flush
  ceiling light's diffuser stands proud of its rim, which hid it from a camera always above. The
  readers live in `contracts/roomStructureResolver.ts`, apart from the types: `roomMap.ts` is in the
  entry chunk, and only the lazy room map and 3D view read structures.
- **A computer and a speaker stand on what is under them, and are stored as `other`** (`variant`
  `computer` or `speaker`). A new type broke the 3D room of a build that did not know it, while `other`
  draws its box there and an edit keeps the variant. `classifyFurniture` reads them last, since where one
  stands is read from every other piece: `base` is the top it stands on and `on` that piece's object id,
  `tv` for the unit the room draws under a TV with none. A stored height is the piece's own, from there
  up. A computer over a desk goes under it where it fits, on the floor (`under`), and on top of anything closed
  below; one with `onTop`, which its card sets, stands on the desk while it is over one. A lamp that a hand moves
  never takes one for a surface, so its height stays the desk's; a light over its top is drawn standing on it. In 3D a desk carries both
  with its monitor: they all turn round its middle with it, and one that
  is locked stays. One carried itself is held at the height it would be put down at. A desk's pick box
  takes in the room under it, so a ray that comes in below the top picks the computer and one through
  the top picks the desk. From above a computer under a desk is a broken outline through its top.
- **A box, a small plant or a mirror that is all within a cabinet's outline stands on it** (`hostWhole`), and is
  then 40 % of its usual height until it is given one, or a box on a wardrobe went through the ceiling. In a desk's or a
  table's outline it stays on the floor, since it may as well be under it. Nothing is stored: it is read from where it is.
- **A wall shelf's `topMeters` is where its board is**, as a monitor's is its upper edge, and both are raised by hand
  (`isRaisedPiece`). Nothing but a lamp stands on the board: read as a top, it took up the monitor of the desk below it.
- **A wall's own colour is kept by its place in the outline** (`surfaces.wallsOwn`, read through `resolveWallColors`), beside
  the one for all, so an older build paints them all alike. Painting all of them clears it. A door's is its `tone`.
- **A light bar lies or stands** (`lying` on the light, drawing only): the bridge does not say how one was put down.
- **A floor lamp of the house's own is a `light` structure** like the ceiling's, 1.45 m high until it is given a height; a build
  that does not know the fixture leaves it out and stored.
- **A second monitor is a piece of furniture; the screen the lights follow is `tvAnchor`, always** (`type: "other"`,
  `variant: "monitor"`). The app captures one screen, so a list of screens would have been one more kind of object with a
  row of its own in the snap, the groups, the copies, what rides, the sizes and the view from above, for something no
  light reads; as a piece it has all of those. Rust never sees it: `to_room_geometry` copies the anchor field by field,
  and `channel_placements.json` holds a room with one to the geometry it has without. A build that does not know
  the variant draws its box and keeps the fields.
  - **Its fields are the piece's own.** `width` is the panel's, `height` its foot's depth and always 0.20 m, with the panel over
    the middle; `rotation` 180 faces the room from the TV wall, as a speaker's does; `topMeters` is its upper edge over what
    it stands on, absent for 10 cm under the panel. `screenAspect` and `screenStyle` are read as the anchor's two are.
  - **A height moves the panel and stretches nothing**, unlike every other piece's, and the panel is held 2 cm over the top it
    is on, or one made upright at a set height grew down through the desk. The height stays as stored (`drawnTop`).
  - **Nothing stands on it** (`surfaceTop` 0). Moving a Hue light writes its height from what is under it, and the stream reads
    that: a lamp carried across the desk would have been lifted onto the panel and changed colour.
  - **Both are one drawing** (`scene/panel.ts`): the followed screen and the others get their panel, case, column and glass from
    it, and `monitorHold` says what holds one as `screenHold` does for the other. The glass is dark in every mode, since the app does not
    know what is on it, and dark tells at a glance which screen the lights follow; it reflects the room by the
    same lines of shader (`DARK_GLASS`). All of them are one draw, so its place on the glass is in the texture
    coordinates, in metres. A test lays the two bodies over each other part by part.
  - **It is on the desk as a speaker is**: carried, stepped, raised, turned and slid along with it, as the followed one is, and it stops no wing. A size changes about its middle, which `furnitureEdited` keeps; the unturned box
    kept its left edge, and a turned panel went along the desk as it grew.
  - **A table with one on it reads as a desk, its keyboard before that monitor** (`keys`, on the side it faces). `screenX` stays
    the followed screen's alone, since its desk is found by it. The followed screen is read as before: a TV
    standing low over the same table is no monitor for that.
  - **The first screen of a room is the followed one, and the library's Monitor card always adds**: with a screen there the next
    is a piece, so nothing about the followed screen, its strip or a light changes. It goes beside
    the followed one, 2 cm from it and turned in by 20°, on the sitter's right and then their left, at the same height
    (`model/monitorSpot.ts`); its middle is 10 cm in from the desk's edge, so its panel may reach past the end, as on a real 1.40 m
    desk. Where a TV is followed it goes on the desk, facing its sitter, or brings one. With no such place nothing is
    added and the line over the dock says so. There is no limit; a card dragged lands where it is dropped. The TV card
    still makes the monitor there a TV, and a TV is made a monitor on its own card.
  - **A copy of one on a desk goes to a free side of the monitors there** (`monitorCopy`), or is none: 20 cm off its original it hung
    through it. On a cabinet, a TV unit, a wall or the floor it goes along the line of its panel by its width, on the cabinet
    while that has room. In a group copied without its desk it lands on the floor, as a speaker does.
  - **Speakers go outside all the monitors on the top**, each beside the last one on its side, and both beside the desk where one of
    them has no place on it (`screensReach`).
  - **The followed screen is the first of the monitors' numbers** (`pieceNames`), and `tvAnchor.label` is its own name. It is the
    thing's and not the role's.
  - **The lights follow `tvAnchor`, always; which monitor that is, is changed by handing the role over** (`model/followedScreen.ts`).
    "Follow this screen" puts the monitor in the anchor and the followed one in the piece, middle to middle and at the height each
    is drawn at, in one step. Size, shape, stand, name and lock go with the body, unknown shapes and stands included; anything else
    a later build wrote on the anchor stays with the role. Each goes on facing where it did: a piece with no angle is
    at 0 and an anchor with none at 180, so both numbers are written out, and there and back is the first room. A height is stored unless both stand on a desk with none set: off one,
    unsaid is 40% of the room. It never goes over the ceiling, past which the worker takes no geometry at all. The button is not
    there while a TV is followed: a TV has no piece to become.
  - **A strip hangs where it hangs in the real room: following another monitor moves none** (`handedTo` in `model/backlight.ts`),
    named, guessed, locked or on a port. It is stuck to one screen's back, and carried to the other one it was wrong for both.
    What is read anew is the screen's light: the strip behind the monitor followed now, if one lies there. A named one is
    let go of, since `seatBacklight` puts a named strip behind the screen after every edit, and stays as an ordinary strip; back at
    its monitor it is found again as a guess. "None" stays none. The reducer tells a screen that took the role from one that
    moved by its anchor (`tookRole`), so nothing is stored for it. One on a port with no word on it is held in place, or the
    monitor near it would draw it behind itself as a connect's; and the light that is let go of is written where it was drawn, its height
    too: as an ordinary strip with none it fell to the skirting. One found behind the followed monitor by its height gives that up, since
    a light has none.
  - **The followed screen deleted, the nearest monitor left takes over** (`takenOver`), decided once the whole removal is known: with
    both picked both go, and a locked one stays and takes over. Without it the lights went by a screen made up on the front wall
    with a monitor on the desk. The strips stay as above, a TV's round its wall too.
  - **A room with monitors and no followed screen is left as it is on load.** An older build that deletes the screen makes one, and
    repairing it unasked would move lights; that monitor's card has the button, and it becomes the screen. So does the library's Monitor
    card there (`monitorToFollow`, the nearest the TV wall): a new screen went on the same desk, through it.
  - **The room does not know which display its screen is**, so the line after the button says that the captured one is chosen in
    LED Setup.
  - **From above it has the panel's frame, a handle at each end and the knob, however near it is seen**, and the followed screen
    the same: eight handles round a foot 20 cm deep hid it, and a corner one stored another depth, which moved the panel.
  - **Walls hold it by its panel** (`wallHeld`), 5 cm deep as the followed one is, wherever a wall stops, snaps or keeps a piece. One
    followed on a wall and then let go of has its foot 7.5 cm into it; held by that, the next step or size threw it off the wall.
  - **No box is made into one on its card**: in a room without a screen it stood there as a monitor the lights did not go by.
    One made something else gives up its shape and its stand (`remodelFurniture`, `retypeFurniture`).
- **An upright screen is 9:16, for the followed one too.** Effects take every screen as 16:9 (`SCREEN_ASPECT` in
  `effects/emitters.rs`), so one that crosses the room reaches the upper and the lower LEDs behind an upright screen nearly
  together. Accepted. A build that does not know the shape draws a small screen lying down and keeps the value.
- **What belongs against a wall is put there** (`model/placeAtWall.ts`, in the library's chunk): a desk, a bookshelf,
  a cabinet, a bed and a counter, their backs to the first free stretch of the TV wall, the left, the right, then
  the back one. In the middle of the floor each had to be dragged and turned before it looked like anything. A
  stretch is free of the doors with the way before them, on the next wall too; of a window whose sill is lower than
  the piece, or whose curtain reaches the floor; and of whatever stands as far out as the piece is deep, the screen
  and a lamp included. The piece stands in that stretch's corner, so the middle is left for the screen; a desk goes
  to the TV wall's middle, or under a monitor that hangs there with none. With no such stretch it goes to the free
  floor as everything else does, and a card dragged lands where it is dropped, unturned but for a
  screen (`screenDropped`): a monitor faces who sits at the desk it falls on, and a TV near a wall hangs on it as a carried one does.
- **A new piece on the floor is inside the walls and off a column** (`floorSpot`, for every card and the desk a monitor
  brings). In a full room it goes over what stands there, the middle first: the middle of the box round an L can be
  in its cut, where a desk stood through both inner walls. Only a piece no part of the room is wide enough for stands
  through one, its middle in the room.
- **A pressed monitor goes on a desk** (`placeScreen`): on the one nearest the TV wall, at its middle, and in a room
  with none it brings one, one step to undo. Only the TV wall is asked for that one. It is set to who sits at its desk, as a second
  one is: facing the room from the TV wall over a desk at a side wall, it began a new room with left and right wrong. A plain table at the TV wall counts as the desk, since it reads as one the
  moment a screen stands on it; one in the room is for dining. A TV goes on a TV unit, or hangs as it always did; it
  is moved off a wall it would go through. On a unit along another wall it faces as that does; one loose in the room says nothing
  of its front, so there the TV faces the room. One put with its front to a wall, a desk as well, is taken for turned the
  wrong way round (`rightWayRound`), or the screen looked at that wall. A
  new screen says its kind only where it would read as the other one (`handleAddTv`), so a TV put over a desk is a
  TV. Made the other kind, its size follows only while it is still the one its own kind comes in.
- **The library places a computer and speakers by the screen** (`model/placeExtras.ts`, in the library's
  own chunk). One press adds a speaker on each side of the screen, on the top the screen stands over and
  clear of the lights beside it: before a light that leaves no room next to the screen, and beside the
  unit where its top is full. The two are looked for together, as far out and as far from the wall as each
  other, and apart only where no two places match: alone, a light on one side slid that one out. The computer goes under the free end of the screen's desk, the
  sitter's right first, and at a wing by its inner edge, where it can be reached. In a room without a screen
  they go where any new piece goes. Speakers come as a
  pair, so their card is pressed and not dragged.
- **A picture is a structure that is hung and carried** (`kind: "picture"`, id `picture-<id>`): three
  framed sheets as one, `bottomMeters` up its wall. As a window does, it stores a point and is read onto
  the nearest wall, and every move ends on a wall: the arrows, and a carry in 3D, where it turns to face the room as it passes a corner and ⇧ raises
  it. A build that does not know the kind draws nothing there and keeps it stored. The library and
  Duplicate look for a free stretch of wall by one search (`model/wallSpace.ts`): the one nearest the screen
  or the original on its wall, where a copy hangs as near as it can and a new one in the stretch's middle,
  out of the strip's glow, then the next walls, the left one first because the room is seen from the
  other two. Doors, windows with their curtains, niches, other pictures, the screen, lights, strips on the wall and pieces
  that reach its height count as taken. The walls stand over it as they do over a window, and one
  stored higher than they can is drawn lower, whole. It has its own spans in the merged meshes, apart
  from the rest of its wall's, so it can be lifted alone and still goes with a cut wall. From above it is a line on its wall.
- **What is on a wall follows that wall** (`moveStructures`). A dragged wall writes the outline, and an item's
  own point stayed behind, nearer another wall by then or past the end of its own. So every change of the
  outline or the room's size takes the wall items along, across the wall and in from its ends, from the room
  as it was when the drag began. Walls are the same ones while they run the same ways in the same order: an
  L turned to another corner, or a new notch, leaves each item to the nearest wall.
- **The strip's light falls behind what hangs on a wall** (`StructurePlan.hung`). Its sheet is drawn with a
  polygon offset, which at room zoom brings it some centimetres nearer than it is and washed the print
  beside the screen. In a room with a picture or curtains the wall's part drops the offset; it stands 12 mm
  clear as it is. Other rooms keep it, and are drawn as before.
- **A group moves as one and stops as one** (`model/groupMove.ts`). `groupStep` cuts a step to what the first of them
  to meet a wall has left, so the distances between them hold; each held in the room by itself, the chair stopped and
  the desk went on into it. An inner wall stops them as an outer one does (`stepInside` in `insideWalls.ts`), measured by
  what each covers, so a corner desk may stand round an inner corner; under a hand past it they go on along it, and a
  drop past a notch is taken there. One that already stands in the cut comes out as it likes. One piece alone stops there
  too, by the arrows and carried (`model/innerStop.ts`), a strip and a light among them: it went through and its card
  said Outside. From the corner, from above and in the flat picture alike it is shown at the wall on the way (`carriedTo`,
  `landsBy`), which is where it lands. A place typed for it,
  R and a typed size or angle are held there too (`pieceStopped` in `furnitureEdited` and `tvEdited`): each is taken where the
  room has floor for it, past a corner as well, and else at the wall. A copy of one is held by the same rule from where its original is,
  and a strip's own point too, by the pointer, an arrow or a number (`stripPointStopped`): no further than the runs beside
  it go clear of the walls, since free floor round a corner is no place its tape reaches. An added strip runs along the first
  line with room for one (`openRun`), and an added TV is brought onto the floor beside the cut. What a step takes along is everything but the locked
  and a floor plan; a window and a door are never in one. Two keep a
  rule of their own that holds nobody else up: a light in a zone stops at the zone's edge while the rest go on, and a
  picture goes along its own wall alone, a step away from the wall leaving it there. The strip behind the screen goes
  where the screen goes, and is left alone when it is picked without it. A house lamp and a picture used to stay
  behind, there to be deleted with the rest.
- **R turns a group as one, about its middle** (`turnGroup` in `model/groupTurn.ts`). The middle is the mean of the
  picked ones' own, not of the box round them: a turn leaves the mean where it is, where the box's middle is another
  after each press and the group wandered off. What rides on one of them goes round too and is no part of that middle.
  The screen goes round with the way it faces, one an older build left on a turned desk as it does with that; a strip turns by every point, a
  light keeps its height and takes its stored facing along. The strip that lights the
  screen is the one the key found there, and goes back behind it: a key held for a whole turn has it where it was, and one
  that only lies behind the screen half way round goes on turning. A picture stays on its wall. Turned past a wall, an
  inner one too, all of them come in by one shift (`shiftAllInside`), so the distances hold here as well; where the room
  has no place for them turned so, nothing turns and the line over the dock says it. A held R, on a group or on one piece, is measured
  from where it was pressed (`useHeldTurn`): stepped one from another, what a wall pushed aside on the way stayed aside, and a
  whole turn ended up to 0.9 m off. Held on, it comes out past an angle the room has no place for. A group being carried is still not
  turned.
- **⌘D on a group copies it as one, onto free floor** (`copyGroup` in `model/groupCopy.ts`). One step of all the copies,
  so a chair is still at its desk: the nearest that puts them beside the originals, 10 cm off, else the nearest free
  place in the room. They touch none of the originals, a rug among them, and keep 5 cm off everything else on the floor,
  the lamps standing there too; a rug's copy may go under what is not copied. The copies are picked in the originals'
  place, to be dragged on. The screen, a Hue light and a house lamp have no copy and are left out. With nothing to copy,
  or no free floor, the line over the dock says so, since a key that did nothing read as broken. Held, the key
  copies a group once, also where one piece alone of it has a copy, which is no group any more. A copy of one piece
  still lies 20 cm off its original, over it.
- **A window and a door are added, moved, copied and taken away as a picture is** (`window-<id>`, `door-<id>`,
  `model/openings.ts`, `model/wallItems.ts`).
  Until then a room had those its template gave it. The library sets a window of 1.20 × 1.30 m, 0.90 m up, in the middle of the
  left wall, and a door of 0.85 × 2.05 m in the middle of the back one, across from the screen, or on the next wall round that has a stretch
  clear of what reaches its height; a door's is as clear as it is wide before it, to be opened and walked through. Where furniture stands at them
  all it goes in the longest stretch there is, narrower where it must, since it comes picked and can be moved. It goes along its wall and
  round the corners by the pointer, in 3D, from above and in the flat picture, and by the arrows: at the end of a wall
  (`AT_END`) the arrow that points along the next wall takes it there. ⇧ raises none: how high a window is set is a number, and
  a door stands on the floor. Which way a door opens is one choice of four, by the side its hinge is on as seen from the room, so it
  holds on whichever wall the door is put.
  - *Two openings never share a stretch of wall*, whatever their heights, nor one with a niche: 10 cm are left between, for
    a door's casing and the board under a window (`openingOn`). Under the pointer it stops at its neighbour, and past the
    middle of that goes to its other side; where the wall under the pointer has no stretch as wide, it is shown back at its own place and
    lands there. A width typed stops there too (`widenedOpening`). One an older room has over another stays as it is until it is moved. A
    picture may still be hung over anything by hand.
  - *A picture makes way for one* (`model/makeWay.ts`). Where a window or a door comes to lie over it, the picture goes to the
    nearest free place along the same wall, else on the next one round, in the same step to undo; it stayed, and hung in the open
    doorway. That holds however the opening comes there: carried, stepped, added, copied, made wider, taller or higher, given curtains.
    A window wholly over or under it disturbs nothing, but its curtains hang to the floor. Where no wall has room, or the picture
    is locked, the opening stops beside it, or as far on as it can still be pushed, and a size typed stops there too. The screen, a
    strip and a Hue light are where the light is, so nothing moves those by itself: the opening goes there all the same. One
    an older room has in a doorway stays until either of the two is moved; a size typed or curtains given to the opening move
    neither, and send aside only what they come to reach.
  - *It goes by what is seen.* A picture stored higher than the walls stand, in a room typed lower since, is taken as high as it
    is drawn (`pictureDrawn`, which the 3D room builds it by), or it was left in the doorway. What is on a wall looks for its place
    among the lights on show (`roomToPlaceIn`): another area's, which the room does not draw, took the place a picture was
    shown at, and the drop put it on the other side of the door.
  - *Until the drop it is only shown there*, and is back once the opening is past. Each step asks from where the
    picture hangs in the map, not from the last step, and a held key from the map it was pressed in (`sinceBegun`). By the nearest
    place alone it jumped to and fro under a hand that trembled over its middle or where the room beside it ran out. So
    it leaves the place it is shown at only for one that is clearly nearer and has some room to spare (`shown` in `freeWallSpot`),
    and the drop is handed that place, or it could land on the other side.
  - *A wall that changes keeps them apart* (`laidOnWalls` in `wallRow.ts`), pulled, typed or given another outline: each stays
    where it was, and makes way for the next only as far as it must, by what lay between the two and 10 cm at the most. On a wall too
    short for them all the widest is made narrower first, and stored so: held at its width, a window's glass hung in the open
    doorway. One alone on a wall keeps the width it is stored with and is drawn as wide as the wall. A picture makes
    way where there is room, and takes none from a door: where the door has the last of the wall, it goes to another
    (`clearedWalls`), and stays over the door only where none has room.
  - *A strip laid round one goes with it* (`goneWithOpening`), by the press or by hand: up one side, across and down the
    other within 25 cm of its edges, on the face of its wall. It was left standing beside the door that made way. That it is laid round one
    is read from where it lies before the wall moves, so nothing is stored; one that narrows takes its strip in by as much.
  - *The wall under the pointer is the one it goes to* (`wallSpot`, `gripOn`), whatever its middle is nearest, and the
    spot it was gripped at stays under the hand, as seen from the room. By its middle, a wide window taken by the
    end near a corner stayed on its old wall with the pointer on the next. In 3D the pointer is read at the
    height of the grip.
  - *It is picked and carried alone.* It is built into its wall, so a sofa moved with it would take it nowhere, and
    a group stepped along a wall would push it into the next one.
  - *Its place in the wall is its own from above*: a press there takes it, past a strip or a picture on the wall's face, which keep
    the room's side of that, and the wall is pulled beside it or by its outer edge. Kept for the wall, a drag of the line a window is drawn as made the room larger. What takes its press into the
    room lies under the furniture, and a door's swing takes none: it lies over what stands there. Further out than the
    board under a window (`BOARD_M`) that is a click alone: a drag from there is one of bare floor until the
    window or door is picked (`draggedFrom`), or a box begun along the wall carried the window off.
  - *In 3D* each has spans of its own in the merged meshes, a window's curtains among them, so it is lifted alone and a room draws
    as many meshes as before. The cloth goes along as it was cut and is cut to its new place as it lands. On a cut wall it
    is not there to press, where a door still leaves its gap and its sill; one carried onto such a wall is seen in the hand, and as
    its mark once it lies there. A door is pressed by its leaf as if it were shut, not by the open one, and a window
    with curtains by all that hangs there, rod to hem, and framed so: closed, the cloth is all there is to see of it. View reads
    a press on either as a press on nothing.
  - *A door in the hand is shut, on the face of the walls* (`liftDoor` in `roomScene.ts`). As it stands it is half in its gap. That
    one wall is built whole meanwhile, a few boxes, and the leaf in its casing goes along; the sill and the break in the skirting stay where they
    were until it lands and the room is built with the new gap.
- **The room hangs a window's curtains** (`curtains` and `curtainTone` on the stored window,
  `room-view/model/curtains.ts`) on a rod 32 cm past the
  glass, less where the wall ends or the next opening's casing or board begins, and halfway to a neighbour with curtains of its own
  (`curtainsAt`), 8.5 cm off the wall. From the corner the room opens at, a rod covers the wall
  some 12 cm under its own height, so the window's head is drawn no higher than that, under low walls
  too: over the rod it read as a loose white bar. Its sill is drawn shallower to clear the cloth, and
  behind closed curtains the window is not drawn at all. The cloth stops 8 cm over the
  floor, or over a piece standing before the window. They
  cast no shadow, since a two metre band along a wall laid a bar on the floor, and the folds are shaded
  point by point instead.
- **The running mode sets the room's mood.** `roomMood` (`room-view/model/roomMood.ts`) reads what
  runs from the lighting control state: Off leaves the lamps dark — the rig falls to the unlit room (below),
  the bulbs to frosted glass, the TV to dark glass and its backlight out; Solid lights every lamp in
  its colour at its brightness, never below a floor so 1% still glows; an effect spreads its palette
  over the room, lamp *i* and strip *i* taking stop *i* mod *n*, the sky and the backlight from the
  stops' mean, and the list's drawings its first stop (the mean of a rainbow is a grey that read as
  off) — one middle colour for every lamp had made Effect indistinguishable from Solid white, and
  with no effect chosen yet the room plays the default one, as the contract reads it; Ambilight dims the room to a cinema violet, its lamps low and cool — what a screen throws
  into a dark room. Three levels move apart: the lamps, the
  room's own light, and the strips with the screen's backlight. The room's light followed the lamps
  once, and every mode washed the whole room in its colour; now an effect lights the room at about
  half its lamps, Ambilight at a quarter, while the strips and the backlight — what carries the
  picture — stay at the brightness the user set. The backlight throws a rim around the screen, not
  a round pool. The sky is two registered custom
  properties on the stage (`--lm-room-sky-top`, `--lm-room-sky-mid`), so a change eases the CSS
  gradient, and the lamps ease over 900 ms without rebuilding the scene (`RoomScene.setMood`). These
  are the lamps' colours, and a strip's until its own come or where it has none.
- **How lit the unlit room is is the user's** — the value beside a sun on the horizon, in the corner over the 3D room, in
  View and on Edit's 3D stage (`RoomDaylight`), night (0) to day (100); it sat in Room settings at
  first, which View cannot open, and was not found there. Stored as `roomMapAmbient`, a whole percent (default 35). An unlit room has no one right
  brightness: full night hid the room and its dark lamps, a fixed bright one made a room with its
  lights off read as lit. The default lands on a dusk where both still read; past it the rig and sky
  move toward a neutral day, and under it toward the moonlit night Off once always was. A room with
  no lamps keeps its evening rig at the default. Lit lamps keep their say — a fully lit room's sky does
  not change, a dimmer one gives way to the day by how dim it is, and at full day the rig is still
  half the lamps' — so the setting mostly reads with
  the lights off or dim. It eases with the lamps (`daylight` is a `MoodLevels` level), follows the
  thumb in this window and is saved where it is let go (`previewPreference`), so a drag is one write.
- **A one-sided light shows its throw, faint in View.** Each Hue light with a beam (Play bar, Signe,
  Iris, Bloom, a pendant, a downlight) draws a soft cone from its lit part along its aim
  (`scene/beams.ts`), additive, in its colour, fading to nothing at the mouth and across its sides
  by how square it faces the eye: which way it shines reads without the room lit, and a facing
  changed in the card turns it. While the facing field is dragged, that light's fan alone is reposed
  and its vertices rewritten in place to what the rebuild will draw (`Beams.turn`); release leaves
  it to the rebuild, and dropping the hold puts it back. Faded only along its length, both sides
  added gave it a hard silhouette and it read as a flat wedge. It reaches the wall, floor or ceiling
  its aim meets (0.3 to 2.4 m); one stopping at a metre hung in mid-air. Drawn at its real spread a
  pendant's cone filled the room, so it is drawn at 60% of it. An all-round bulb already reads by
  its glow. Edit draws the fans in full, and keeps half their strength for a light that is off, as
  the dark bulb still says where it is. View draws them at `VIEW_THROW_SHARE` of that and none for a
  light that is off: with no fan at all the room read as empty and gave no direction (2026-12-24,
  replacing View drawing none), while a third or less lost the small lights' direction. A switch
  between the two faces eases the strength as a mood change eases, and jumps under reduced motion;
  the meshes are the same ones.
- **The camera travels to what is picked.** A light or the screen picked in the room or the list
  draws the camera most of the way to it at once and then settles (760 ms, an exponential ease-out),
  framed 1.55× closer with the light at the middle of the part the dock and the list leave free. Aiming 70% of
  the way from the room's centre instead centred the view on neither. Clearing the pick travels back to where the
  camera was; turning or zooming by hand in between (OrbitControls' `start`) forgets the way back, so
  a view the user set is never taken from them. A piece of furniture picked to be carried does not
  move the camera, unless the dock hides its foot: then the view slides up by just that much, at the
  same zoom (`clearOfDock`), and back once the piece is let go. Fitting the room higher for the piece
  was rejected, since every pick would then zoom. Over a light or the screen the pointer shows a chip with its name and whether it
  is lit (`HoverChip`), placed by transform so following the pointer re-renders nothing; it is
  `aria-hidden`, the list having the same lights with their state.
- **The glow comes from the bulbs alone.** `scene/bloom.ts` draws the room a second time at half
  resolution with every material black but the bulbs (`BLOOM_LAYER`), blurs that and adds it over
  the room, so a sofa in front of a lamp still hides its glow. A brightness threshold could not pick
  the bulbs out: a wall a hand from a lamp is lit brighter than the bulb is drawn, and the whole room
  hazed. The canvas stays transparent, the glow's alpha following its light, so a halo past the
  room's edge lands on the backdrop as light. The passes are our own: the blur is halved down six
  sizes and added back up (fewer on a small canvas, where the widest came out a pixel across and
  veiled the room), and the sum, the tone curve and a dither against banding are one last pass
  straight to the canvas. The halo is read from the blur alone, and an LED strip's line is drawn wider
  for the glow pass: a pixel or two across, it came out beaded. three's `EffectComposer` did the same through two full-size multisampled
  targets and about 19 kB of the chunk. Screenshots of the view from a hidden headless page
  catch the canvas's fade-in half done — the whole room looks veiled — so the capture forces it
  opaque; the veil is not in the app.
- **The room's tone curve is three's Neutral without its Fresnel offset** (`setRoomCurve` in
  `scene/bloom.ts`). Neutral takes 4% off every colour for the reflection a product shot has. This room
  has little to reflect, so every colour in shade lost its weakest channel: slate drew navy, oak
  mustard. The curve is edited in three's own shader text, so it holds with the glow and without it, and
  has to be looked at again when three rewords that line.
- **Bare keys belong to the room; modified ones to the whole editor.** Arrows, Delete/Backspace,
  R and Escape act only when the event comes from the editor root or from inside the
  flat picture (`FLAT_ROOM_ATTR`), whose lights take focus. On a dock tile, a segmented control or a menu item an arrow moved
  the selection along with the control, and Delete removed the selected object. Cmd/Ctrl+Z, +D and
  +0 stay editor-wide. The window-wide Space listener also leaves a button, tab, radio or menu item
  alone, because Space is how those are pressed. The view reports a right-click, not
  the editor's root, which a popover's right-click reaches through the React tree from its portal.

- **A Hue channel carries two positions and only one is live.** Once `zoneId` is set,
  `zoneRelativePosition` is what is drawn and the absolute `x`/`y` are leftovers. Three
  call sites derived that independently: the overlay correctly, keyboard nudge and the property bar
  not — so nudging a zone-bound channel wrote a field nothing reads, and the readout showed a
  coordinate the dot was not at. `model/hueChannelPosition.ts` is now the only place that resolves
  or writes a channel position; go through it rather than touching `ch.x` directly.
- **The lock has to be checked by every mutator, not just delete.** `deleteById` consulted
  `isLocked` from the start and `handleRotate` / `handleArrowNudge` never did, so a locked object
  stayed keyboard-movable — a lock that holds against the mouse and not the keyboard reads as
  broken rather than partial.
- **The scale clamp and the bounds check are two different rules, and the zone's card only knew one.**
  Both `scale ∉ [0.05, 1.0]` and `|center| + scale > 1` are refused. Its edge field clamped the
  first, so growing a zone parked against a wall authored a state the rules refuse. The edge
  maximum is bounded by the centre's remaining headroom.
- **The dock's card needs a `key` per selection or in-flight typed text leaks between objects.**
  The dispatcher returns the same component identity for two different USB strips, so React reuses
  the instance and the number field's local draft string — the value the user is mid-way through
  typing — travels to the next object. Two strips on different ports both showed whichever was
  selected last. The key is `kind:id`, so it changes even when the kind does not.
