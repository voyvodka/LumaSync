# Tray and window: checks by hand

Run after a change to the tray, the window's size and place, or how the app starts and quits. CI starts the app
but has no tray to click. The reasons behind each behaviour are in
[`../architecture/ui-and-shell.md`](../architecture/ui-and-shell.md).

`bun run tauri dev` is enough for sections 1 to 4. **Section 5 needs a release build**: a debug build runs without the
single-instance plugin. The app names below are the English ones.

## 1. Start

- [ ] With no saved settings the window opens centred, in the compact size, without an empty frame first.
- [ ] The tabs are Lights, Devices, Room and Settings, and Lights is open.
- [ ] Started with `--tray`, as the login entry does, no window appears; the first click on the tray icon opens it where
      it was left.

## 2. Close to the tray

Settings → General → "Close button" is on "Keep running".

- [ ] The first close hides the window, the icon stays, and one system notification says that LumaSync is running in the tray.
- [ ] Later closes show no notification.
- [ ] A running mode goes on while the window is closed.
- [ ] With "Close button" on "Quit", closing ends the app and the lights go out.
- [ ] macOS: enter full screen, close, reopen from the tray, three times. No black screen stays behind, and it is the same
      window each time.

## 3. Size and place

- [ ] Resize and move the full window, close it, reopen it: same size, same place.
- [ ] Switch to compact and back: the full size returns. Compact always opens in its own size.
- [ ] Neither mode can be made smaller than its content (`UI_MODE_MIN_SIZES` in `src/shared/contracts/shell.ts`).
- [ ] Leave the window on a second display, quit, unplug the display, start again: the window is on a display that exists.
- [ ] The tab that was open last is open again after a restart.

## 4. The tray menu

- [ ] A left click on the icon opens the window or brings it to the front, never a second one.
- [ ] "Open LumaSync" does the same.
- [ ] The line under it names the running mode and its outputs, or says that the lights are off.
- [ ] Lights Off, Ambilight, Solid Colour and Effect start that mode with the window closed, and the running one is ticked.
- [ ] A mode that cannot start says why in a system notification.
- [ ] "Show LEDs on Screen" puts the LEDs and the bar on the screen, also with the window closed, and is checked for as long as they are there. Pressed again it takes them off, with a test picture playing too. With no display or no light set up it cannot be pressed.
      When it cannot open, the app says so.
- [ ] "Close Overlays" closes an open LED preview or LED Setup overlay.
- [ ] The menu follows the app's language when it is changed.
- [ ] "Quit LumaSync" with a mode running: the strip goes dark, Hue lights go back to how they were, and the log ends in
      `cleanup complete, exiting`.

## 5. One instance (release build)

- [ ] Starting the app a second time brings the open window to the front and adds no second tray icon.
- [ ] Starting it a second time with `--tray` leaves the window as it is.
