// The strip that lights a screen with an angle from behind.
import { describe, expect, it } from "vitest";

import type { RoomMapConfig, TvAnchorPlacement } from "@/shared/contracts/roomMap";

import { roomMapReducer, type RoomMapState } from "../../state/roomMapReducer";
import { backlightOf, tvEdited } from "../backlight";
import { followMonitor } from "../followedScreen";
import { newStripPlace } from "../newStripPlace";
import { after, heading, monitor, opened, room, strip } from "./fixtures/turnedScreen";

describe("the strip behind a turned screen", () => {
  const spun = (config: RoomMapConfig, rotation: number) => after(config, tvEdited(config, { rotation }));
  const bindings: [string, Partial<TvAnchorPlacement>][] = [["guessed", {}], ["named", { backlightStripId: "s" }], ["none", { backlightStripId: null }]];

  it.each(bindings.flatMap(([name, over]) => [180, 200, 270, 90].map((rotation) => [name, rotation, over] as const)))("%s, stays the screen's light at %s°", (name, rotation, over) => {
    const from = opened(room({ furniture: [], tvAnchor: monitor({ y: 1.5, ...over }), usbStrips: [strip({ startY: 1.525, endY: 1.525 })] })).config;
    const to = spun(from, rotation);
    const [was, now] = [from.usbStrips[0]!, to.usbStrips[0]!];
    if (name === "none") {
      expect(backlightOf(to)).toBeNull();
      expect(now).toEqual(was);
      return;
    }
    expect(backlightOf(to)).toMatchObject({ named: name === "named", strip: { stripId: "s" } });
    expect(heading(now)).toBeCloseTo((rotation + 180) % 180, 0);
    expect(Math.hypot(now.endX - now.startX, now.endY - now.startY)).toBeCloseTo(0.5, 2);
  });

  it("goes round step by step in one gesture as far as the screen does, and back to where it lay", () => {
    const start = opened(room({ furniture: [], tvAnchor: monitor({ y: 1.5 }), usbStrips: [strip({ startY: 1.525, endY: 1.525 })] }));
    const step = (state: RoomMapState, rotation: number, at: number) => roomMapReducer(state, { type: "apply", patch: (_now, base) => tvEdited(base, { rotation }), gesture: { key: "k", at } });
    const quarter = [195, 225, 270].reduce((state, rotation, i) => step(state, rotation, i), start);
    expect(heading(quarter.config.usbStrips[0]!)).toBeCloseTo(90, 0);
    expect(step(quarter, 180, 4).config.usbStrips).toEqual(start.config.usbStrips);
  });

  it("named while it lies askew, keeps that: as the room opens, and to the screen once it turns", () => {
    const askew = strip({ startX: 2.26, startY: 0.09, endX: 2.74, endY: 0.19, portName: undefined });
    const stored = room({ tvAnchor: monitor({ backlightStripId: "s" }), usbStrips: [askew] });
    const open = opened(stored).config;
    expect(open.usbStrips).toEqual([askew]);
    expect(heading(spun(open, 270).usbStrips[0]!) - heading(askew)).toBeCloseTo(90, 0);
  });

  it("named only now, is laid along the screen it was across", () => {
    const from = opened(room({ furniture: [], tvAnchor: monitor({ y: 1.5, rotation: 270 }), usbStrips: [strip({ startY: 3, endY: 3, portName: undefined })] })).config;
    const to = after(from, tvEdited(from, { backlightStripId: "s" }));
    expect(heading(to.usbStrips[0]!)).toBeCloseTo(90, 0);
  });

  // Along a turned screen to 30 degrees off it and along a straight one to 10: put straight it lost its light.
  it.each<{ turns: number[] }>([{ turns: [180] }, { turns: [195, 180] }, { turns: [190, 180, 190] }])("a guess that lay off it is laid along it where it would be its light no more: $turns", ({ turns }) => {
    const wall = strip({ startY: 0.02, endY: 0.02 });
    const from = opened(room({ furniture: [], tvAnchor: monitor({ y: 0.1, rotation: 200 }), usbStrips: [wall] })).config;
    expect(backlightOf(from)?.strip.stripId).toBe("s");
    const to = turns.reduce((config, rotation) => spun(config, rotation), from);
    expect(backlightOf(to)?.strip.stripId).toBe("s");
    if (turns[turns.length - 1] === 180) expect(heading(to.usbStrips[0]!) % 180).toBeCloseTo(0, 1);
  });

  it("keeps the light of a second monitor turned in, once that is followed and put straight", () => {
    const second = { id: "m", type: "other" as const, variant: "monitor" as const, x: 2.8, y: 0.09, width: 0.5, height: 0.2, rotation: 200 };
    const two = opened({ ...room({ usbStrips: [strip({ startX: 2.8, endX: 3.3, startY: 0.02, endY: 0.02 })] }), furniture: [...room().furniture, second] }).config;
    const followed = after(two, followMonitor(two, "m"));
    expect(backlightOf(followed)?.strip.stripId).toBe("s");
    expect(backlightOf(spun(followed, 180))?.strip.stripId).toBe("s");
  });

  it.each([225, 250, 270, 90, 135])("named only now, ends along a screen at %s° whichever way it lay", (rotation) => {
    for (const lay of [{ startX: 1, endX: 1.5, startY: 3, endY: 3 }, { startX: 4.9, endX: 4.9, startY: 2, endY: 2.5 }]) {
      const from = opened(room({ furniture: [], tvAnchor: monitor({ x: 3, y: 1.5, rotation }), usbStrips: [strip({ ...lay, portName: undefined })] })).config;
      const off = Math.abs(heading(after(from, tvEdited(from, { backlightStripId: "s" })).usbStrips[0]!) - (rotation % 180));
      // One within 30 degrees of it lies askew, which is the user's.
      expect(Math.min(off, 180 - off)).toBeLessThan(30);
      if (rotation === 225 || rotation === 135) expect(Math.min(off, 180 - off)).toBeCloseTo(0, 0);
    }
  });

  it("goes behind it when it is new", () => {
    const config = room({ furniture: [], tvAnchor: monitor({ y: 1.5, rotation: 270 }) });
    const place = { stripId: "n", ledCount: 30, portName: "COM4", ...newStripPlace(config) };
    expect(heading(place)).toBeCloseTo(90, 5);
    expect(backlightOf({ ...config, usbStrips: [place] })?.strip.stripId).toBe("n");
  });
});
