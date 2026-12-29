# The schedule of the lights

At a time of day, on the days picked, the lights go off, or come on in Ambilight or a scene. It is a list in
Settings, empty until the user adds a time.

Implementation in `src-tauri/src/schedule/`: `saved.rs` reads the list and Rust's own note, `table.rs` decides
what is due by a clock that is handed in, `mod.rs` is the thread between the two. What is done to the lights is
in `commands/lighting_mode/outputs/scheduled.rs`. The shapes are in `src/shared/contracts/lightSchedule.ts`, the
page in `src/features/schedule/`.

## Decisions

**Rust runs it, while LumaSync does.** The window may be closed. Nothing wakes the computer or starts the app: the
page says so and offers launch at login beside it.

**No sunrise or sunset.** Both need a place, which would have to be asked for online or typed. They would fit once
somebody can pick a place that is worked out on the computer alone.

**An entry says the whole light.** Off is for every light. A scene or Ambilight is for every light there is by then,
also one that was added later, or for those the entry names, and then the others go off. "The lights that are on"
would have been another light every evening. So the page fills the names in where some lights are off as a light is
picked, and the row says "Only …". Ambilight comes at the user's own brightness, not at the level of the scene it
last was. Solid and Effect are there through their scenes.

**It stays until the next entry or the user's own choice.** What an entry sets is saved as a choice is, so a restart
brings it back. An app that comes to the front still gets its light: nobody chose this one just now.

**Local time, worked out anew each time.** A time that summer time skips runs right after the gap; one that comes twice
runs the first time. Of two at the same minute the later in the list counts.

**The clock is read every 60 s at most, while an entry is on.** The next time is slept to exactly, but no system says
in the same way that its clock or its zone was changed, and a thread that slept through a suspend wakes with a wrong
rest. No listener is needed for any of it, and with no entry on there is no thread.

## What is missed

- *Somebody is there, or LumaSync has just started:* the last entry counts for five minutes (`LATE`); an older one is
  left out. An evening light at midnight, because the app was started then, helps nobody.
- *The user is away, locked or asleep:* the last one since they left counts at any age. The computer that sleeps looks
  at no clock, so the return asks first (`before_the_return`), on the thread that heard of it and before
  `prepare_away`: otherwise what ran before would come up for a moment ahead of an Off.
- *A save runs nothing of the past.* The old list is asked up to now, then the new one counts from now.
- *Nothing runs twice.* `lightScheduleNote` holds when the list was last looked at, and of each entry the day and the
  time it last came round. A restart takes only what is later, so an Off that the user pressed a minute after an entry
  stays; a clock that is set back meets them all. An entry that is given a later time the same evening runs again. A time in the future, from a clock that ran ahead, is taken for now.

## When the lights are not free

**Behind a lock it is saved at once and becomes what comes back** (`keep_scheduled`). The entry goes into the same place
the lock keeps what it put out (`PutOut`), and the return runs as always, with its wait for a strip that wakes late. For
an Off nothing comes back. Where nothing was lit at the lock, a light fills the empty place. Asked for as a request it
would have been refused, and kept beside the return in memory it would be lost with a restart, or run against it.

**Under an app's light it changes what the app gives back** (`Before`). The app's light stays, on the lights it has. An Off
put there is a real one at the end (`Before::put_out`): the lamps go off, where lights that were off before the app are
only handed back. The lights the entry switches wait for that end too. They are in the note as well, and a launch switches
them if LumaSync ended under the app. A light that is forgotten meanwhile is passed over,
and with all of them gone that were to come on nothing is switched.

**A test, a picture, LED Setup, an edit of a scene or a start under way is waited for.** One entry waits, whatever its age,
and is tried again as the hold ends and each round. A newer one takes its place. A light the user chooses meanwhile drops it
(`app_light::hand_choice`); a dim or a switch of one light does not. It is not in the note as done, so a restart within the
five minutes still runs it.

A light that is kept on behind a lock (`awayLights` `"keep"`) is free, so an entry runs there, but for Ambilight, which has no
screen to follow and waits for the return.

**On Linux no lock and no sleep is heard**, so an entry runs behind a lock, and one that was slept through counts for five
minutes only. The page says so there.

## A row says what went wrong

`get_light_schedule` and `light-schedule://changed` name the last entry that did not start, in the words of a choice, or that none
of its lights is there any more. It holds until another entry runs or the list changes. An entry that ends in what comes back
is not followed further: the return says its own faults.
