// The strip that lights a screen with an angle from behind.
import { describe, expect, it } from "vitest";

import type { RoomMapConfig, TvAnchorPlacement } from "@/shared/contracts/roomMap";

import { roomMapReducer, type RoomMapState } from "../../state/roomMapReducer";
import { backlightOf, tvEdited } from "../backlight";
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

  it("goes behind it when it is new", () => {
    const config = room({ furniture: [], tvAnchor: monitor({ y: 1.5, rotation: 270 }) });
    const place = { stripId: "n", ledCount: 30, portName: "COM4", ...newStripPlace(config) };
    expect(heading(place)).toBeCloseTo(90, 5);
    expect(backlightOf({ ...config, usbStrips: [place] })?.strip.stripId).toBe("n");
  });
});
