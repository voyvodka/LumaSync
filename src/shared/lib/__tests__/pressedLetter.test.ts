import { describe, expect, it } from "vitest";

import { pressedLetter } from "../pressedLetter";

describe("pressedLetter", () => {
  it.each([
    ["US and Turkish Q", "z", "KeyZ", "z"],
    ["German", "z", "KeyY", "z"],
    ["German, the key in the US place", "y", "KeyZ", "y"],
    ["French", "z", "KeyW", "z"],
    ["French, the key in the US place", "w", "KeyZ", "w"],
    ["Turkish F", "z", "KeyN", "z"],
    ["Turkish F, the key in the US place", "j", "KeyZ", "j"],
    ["Dvorak", "z", "Slash", "z"],
    ["Shift or Caps Lock", "Z", "KeyY", "z"],
    ["AltGr on a Polish keyboard", "ż", "KeyZ", "ż"],
    ["Russian", "я", "KeyZ", "z"],
    ["Arabic with Shift", "~", "KeyZ", "z"],
    ["a dead key", "Dead", "KeyZ", "z"],
  ])("%s", (_layout, key, code, letter) => {
    expect(pressedLetter({ key, code })).toBe(letter);
  });

  it.each([
    ["Enter", "Enter"],
    ["0", "Digit0"],
    ["ArrowUp", "ArrowUp"],
  ])("is no letter for %s", (key, code) => {
    expect(pressedLetter({ key, code })).toBeNull();
  });
});
