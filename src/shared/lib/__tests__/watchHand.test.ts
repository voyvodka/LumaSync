import { afterEach, describe, expect, it, vi } from "vitest";

import { watchHand } from "../watchHand";

let stop = () => {};
afterEach(() => stop());
const watched = () => {
  const [down, up] = [vi.fn<() => void>(), vi.fn<() => void>()];
  stop = watchHand({ down, up });
  return { down, up };
};
const send = (type: string, init: PointerEventInit = {}) => window.dispatchEvent(new PointerEvent(type, init));

describe("watchHand", () => {
  it.each([
    ["the pointer let go", () => send("pointerup")],
    ["the system taking it", () => send("pointercancel")],
    ["a move with no button down", () => send("pointermove", { buttons: 0 })],
    ["the window losing the focus", () => window.dispatchEvent(new Event("blur"))],
  ])("says once that the hand is up, by %s", (_, letGo) => {
    const { down, up } = watched();
    send("pointerdown", { buttons: 1 });
    send("pointermove", { buttons: 1 });
    expect(down).toHaveBeenCalledOnce();
    expect(up).not.toHaveBeenCalled();
    letGo();
    send("pointermove", { buttons: 0 });
    window.dispatchEvent(new Event("blur"));
    expect(up).toHaveBeenCalledOnce();
  });

  it("says nothing once it is stopped", () => {
    const { down } = watched();
    stop();
    send("pointerdown");
    expect(down).not.toHaveBeenCalled();
  });
});
