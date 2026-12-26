# Tray and window: checks by hand

Run after a change to the tray, the window's size and place, or how the app starts and quits. CI starts the app
but has no tray to click. The reasons behind each behaviour are in
[`../architecture/ui-and-shell.md`](../architecture/ui-and-shell.md).

`bun run tauri dev` is enough for sections 1 to 5. **Section 6 needs a release build**: a debug build runs without the
single-instance plugin. The app names below are the English ones.

## 1. Start

- [ ] With no saved settings the window opens centred, in the compact size, without an empty frame first.
- [ ] The tabs are Lights, Devices, Room and Settings, and Lights is open.
- [ ] Started with `--tray`, as the login entry does, no window appears; "Open LumaSync" opens it where it was left.

## 2. Close to the tray

Settings → General → "Close button" is on "Keep running".

- [ ] The first close hides the window, the icon stays, and one system notification says where the icon is: at the end of
      the taskbar, maybe behind ^ (Windows), in the menu bar (macOS), in the panel (Linux).
- [ ] With the system's notifications blocked at that first close and allowed again, the next close says it.
- [ ] Later closes show no notification.
- [ ] A running mode goes on while the window is closed.
- [ ] With "Close button" on "Quit", closing ends the app and the lights go out.
- [ ] macOS: enter full screen, close, reopen from the tray, three times. No black screen stays behind, and it is the same
      window each time.
- [ ] Linux without a tray (plain GNOME, no extension): closing minimises the window and says so, a start with `--tray`
      comes up minimised, and with the extension on again closing hides it.

## 3. Size and place

- [ ] Resize and move the full window, close it, reopen it: same size, same place.
- [ ] Switch to compact and back: the full size returns. Compact always opens in its own size.
- [ ] Neither mode can be made smaller than its content (`UI_MODE_MIN_SIZES` in `src/shared/contracts/shell.ts`).
- [ ] Leave the window on a second display, quit, unplug the display, start again: the window is on a display that exists.
- [ ] The tab that was open last is open again after a restart.

## 4. The tray menu

Do these with the window closed unless the line says otherwise.

- [ ] macOS and Linux: a left click on the icon opens the menu, and on macOS the window with it. (Windows: section 5.)
- [ ] "Open LumaSync" does the same.
- [ ] With every light well there is no grey line under it, whatever runs. With a light saved and all of them off
      neither.
- [ ] With a mode on the strip and Hue, unplug the strip. After ten seconds, not before, the menu's second line says
      "Strip: not connected · Go to Device", the icon has a dot, and resting on it says the same under the mode. Plugged
      in again all three go.
- [ ] Pressed in compact, that line opens the full window on the strip's page with the window button leading back to compact. Quit
      there and start again: compact opens.
- [ ] With the mode on the strip alone, unplug it and wait: the line and the dot come, the icon is hollow, and its text
      says the strip and not "Lights off". "Turn Lights Off" from the window, or opening the strip's page, takes them away.
- [ ] The same with the window hidden: after ten seconds one system notification says that the lights went out and which
      light it was. None comes with the window open, with "Notifications" off, after "Turn Lights Off", after locking the
      computer, when the TV is switched off, or while another light still shines.
- [ ] With the mode on the strip alone, lock the computer, unplug the strip and unlock: two minutes later the line and
      the dot are there, the icon's text says the strip and not "Lights off", and one notification says that the lights
      went out. Locked once more before that, it waits for the next unlock.
- [ ] The same with "Off when locked or asleep" off: the notification comes ten seconds after the unlock.
- [ ] With Hue lit and a strip connected that has no LED setup: the line says "LED setup needed", without a dot.
- [ ] With the lights off, unplug the strip: no line, no dot.
- [ ] With a mode on the strip and Hue, switch Hue off in Lights: no line, no dot. Switch the strip off too: the icon is
      hollow and its text says "Lights off", with no line, no dot and no notification.
- [ ] With Hue alone and the bridge without power, choose Ambilight: the line is there as soon as the choice has failed.
      Ten minutes later it is gone.
- [ ] With both gone the line says "2 problems · Go to Lights".
- [ ] With Ambilight on a TV, switch the TV off for good: the line says "Waiting for the screen · Choose Screen", the
      icon is hollow and has no dot.
- [ ] On a first start the line says "No light connected · Add a Light" and leads to Devices, without a dot.
- [ ] The dot is easy to see at 100 % scale on a dark and on a light taskbar, and in the Mac's menu bar.
- [ ] Windows, with the dot there: Settings → Personalisation → Colours → "Custom", and "Choose your default Windows mode"
      from Dark to Light and back. The dot turns from white to black and back at once, in the taskbar and in the list
      behind ^. "Choose your default app mode" alone changes nothing.
- [ ] Windows, the same with Accessibility → Contrast themes: the dot is white under Aquatic, Dusk and Night sky and black
      under Desert, whichever mode was on before, and right again once the theme is "None". Write down what the taskbar's
      background is under each.
- [ ] Open the menu, let the line come or go meanwhile: nothing moves under the pointer until it is closed.
- [ ] "Turn Lights Off" switches them off and then reads "Turn Lights On", which brings the last mode back.
- [ ] With a mode on the strip alone, open the menu and unplug the strip while it stays open: no line changes in the
      open menu, and "Turn Lights Off" still switches off. Opened again, it says "Turn Lights On".
- [ ] While a Hue start hangs (bridge unplugged) the line says "Turn Lights Off" and ends it.
- [ ] Ambilight, Solid Colour and Effect start that mode, and the running one is ticked. The brackets name the colour
      and the effect it comes with, also after another one was chosen in the window.
- [ ] A mode that cannot start says so in a system notification titled with its name ("Ambilight didn't start").
- [ ] Scenes lists the compact window's scenes in its order, the running one ticked. Rename, move, add and delete one in
      the window: the list follows.
- [ ] A ready-made scene plays at the brightness the lights had. The night light plays at its own, and the next mode is
      back at yours.
- [ ] Brightness shows what the lights are at, and is grey while they are off. A step changes the lights and the slider in
      an open window, and is still there after a restart.
- [ ] A scene called "Film & TV" shows its "&".
- [ ] "Show LEDs on Screen" puts the LEDs and the bar on the screen, also with the window closed, and is ticked for as
      long as they are there. Pressed again it takes them off, with a test picture playing too. With no light set up it is
      grey. When it cannot open, the app says so.
- [ ] Started with `--tray`, "Show LEDs on Screen" works before the window was ever opened.
- [ ] Started with `--tray` and the only light not there, a strip unplugged or a bridge without power: a mode or scene
      chosen at once from the menu stays dark, and one notification says why when the wait is over, after half a minute
      for the strip and about three for the bridge. Started the same way with nothing chosen, no notification comes.
- [ ] With a test picture playing, over a mode and over lights that are off: the icon says "Test
      picture", no mode and no scene is ticked, and the on/off line says "Turn Lights Off". That line, a mode, a scene and a
      brightness step each end the picture at once and do what they say; a step brings the mode back at that brightness.
- [ ] "Close Stuck Windows" closes an open LED preview or LED Setup overlay.
- [ ] Windows and macOS: resting on the icon says the mode and the brightness, and "for the open app" while the light of
      an app runs.
- [ ] The icon is filled while the lights are on and hollow while they are off, also over a test picture with the mode
      off. Both are easy to see on a dark and on a light taskbar or menu bar, and in the list behind ^.
- [ ] Windows: after Settings → Display → Scale is changed the icon is sharp again. End "Windows Explorer" in the Task
      Manager and start it again with a mode running: the icon comes back filled.
- [ ] With a newer version published the first line says "Open LumaSync (Update Available)" after the check at the start,
      and the window has its arrow. (Release build, or a check from Settings → About.)
- [ ] The menu follows the app's language when it is changed, names of ready-made scenes included.
- [ ] Set to Turkish and started with `--tray`: the menu is Turkish the first time it is opened, however soon.
- [ ] "Quit LumaSync" with a mode running: the strip goes dark, Hue lights go back to how they were, and the log ends in
      `cleanup complete, exiting`.

## 5. Compact beside the icon (Windows)

Only a real taskbar can show these. Do them once with the icon in the taskbar and once in the list behind ^.

- [ ] A left click opens compact next to the icon, at once and without the full window showing first, and no menu. A
      right click opens the menu, and compact closes.
- [ ] A click on the desktop closes it, and so do a second click on the icon and its own ×. None of them opens it again.
- [ ] Its minimise button closes it to the tray too, and "Open LumaSync" then opens the user's own window, not an icon in
      the taskbar.
- [ ] A double click leaves it open, in front, and Tab goes on into it.
- [ ] A click elsewhere right after it opened closes it as well.
- [ ] Left in the full window, moved, sized and maximized in turn: after a visit "Open LumaSync" opens that window at the
      same place and size, on the same page. Quit and start: the same.
- [ ] With LED Setup open and a change in it, a dialog open, a Hue area being edited, Settings → Apps open, or while
      pairing a bridge: a left click brings that window.
- [ ] With the window open, also under another one or minimised, a left click brings it forward where it is.
- [ ] Moved by its title bar it stays after a click elsewhere, and opens there the next time from the menu.
- [ ] A light's line and the window button lead to the full window at its own place; the same button leads back to compact at
      its own place and not beside the icon.
- [ ] "Show LEDs on Screen" on, then a left click and a click elsewhere: compact stays. Turned off from the menu or the
      bar, compact closes with them.
- [ ] With the taskbar on a second display of another scale, a left click there opens it on that display, sharp and in its
      right size. Then back on the first one.
- [ ] With "Automatically hide the taskbar" on it stands clear of the taskbar. With a taskbar at the top or a side (another
      shell, or Windows 10) it stands beside that.
- [ ] With interface size 125 % it is larger, and nothing in it is cut off.
- [ ] After an hour in the tray it opens as fast as before.
- [ ] Over a game or a film in full screen a left click is not possible; after Alt+Tab it is, and the game goes on.
- [ ] With the keyboard (Win+B, arrows, Enter) the icon can be reached. Write down what Enter does.

## 6. One instance (release build)

- [ ] Starting the app a second time brings the open window to the front and adds no second tray icon.
- [ ] Starting it a second time with `--tray` leaves the window as it is.
