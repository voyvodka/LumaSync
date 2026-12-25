import { describe, expect, it } from "vitest";

import { asSeen, createLiveColours, LIVE_PLACES, softPicture } from "../liveColours";

const RED = [255, 0, 0];
const BLUE = [0, 0, 255];
const leds = (...colours: number[][]) => Uint8Array.from(colours.flat());

describe("createLiveColours", () => {
  it("keeps each strip in a row of its own, each LED over its share of it", () => {
    const live = createLiveColours(["a", "b"]);
    expect(live.write("b", leds(RED, BLUE))).toBe(true);
    const data = live.texture.image.data as Uint8Array;
    const at = (row: number, place: number) => [...data.slice((row * LIVE_PLACES + place) * 4, (row * LIVE_PLACES + place) * 4 + 3)];
    expect(at(1, 0)).toEqual(RED);
    expect(at(1, LIVE_PLACES / 2 - 1)).toEqual(RED);
    expect(at(1, LIVE_PLACES / 2)).toEqual(BLUE);
    expect(at(0, 0)).toEqual([255, 255, 255]);
    expect(live.row("b").lmRow.value).toBe(0.75);
  });

  it("says whether the picture changed, and takes no strip it does not know", () => {
    const live = createLiveColours(["a"]);
    const version = () => live.texture.version;
    live.write("a", leds(RED));
    const drawn = version();
    expect(live.write("a", leds(RED))).toBe(false);
    expect(live.write("b", leds(BLUE))).toBe(false);
    expect(live.write("a", new Uint8Array())).toBe(false);
    expect(version()).toBe(drawn);
    expect(live.write("a", leds(BLUE))).toBe(true);
    expect(version()).toBe(drawn + 1);
  });
});

describe("asSeen", () => {
  it("lifts a dim colour with its hue kept, and leaves a full one and black as they are", () => {
    const [full, dim] = [[255, 128, 0], [14, 7, 0]];
    const seen = asSeen(Uint8Array.from([...full, 0, 0, 0, ...dim]));
    expect([...seen.slice(0, 6)]).toEqual([...full, 0, 0, 0]);
    const [red, green, blue] = seen.slice(6);
    expect(red).toBeGreaterThan(2 * 14);
    expect(green! / red!).toBeCloseTo(0.5, 1);
    expect(blue).toBe(0);
  });
});

describe("softPicture", () => {
  const screen = { width: 1.6, height: 0.9 };
  const colourAt = (picture: ReturnType<typeof softPicture>, x: number, y: number) => {
    const { data, width, height } = picture.texture.image as { data: Uint8Array; width: number; height: number };
    const at = (Math.floor(y * height) * width + Math.floor(x * width)) * 4;
    return [...data.slice(at, at + 3)] as [number, number, number];
  };

  it("has each side's own colour at that side and both of them in the middle", () => {
    const picture = softPicture([{ x: -0.78, y: 0 }, { x: 0.78, y: 0 }], screen);
    picture.write(leds(RED, BLUE));
    const [left, middle, right] = [0.02, 0.5, 0.98].map((x) => colourAt(picture, x, 0.5)) as [number, number, number][];
    expect(left![0]).toBeGreaterThan(240);
    expect(left![2]).toBeLessThan(80);
    expect(right![2]).toBeGreaterThan(240);
    expect(middle![0]).toBeGreaterThan(120);
    expect(middle![2]).toBeGreaterThan(120);
  });

  it("is upright: what is over the screen's middle is up in the picture", () => {
    const picture = softPicture([{ x: 0, y: 0.43 }, { x: 0, y: -0.43 }], screen);
    picture.write(leds(RED, BLUE));
    expect(colourAt(picture, 0.5, 0.95)[0]).toBeGreaterThan(colourAt(picture, 0.5, 0.05)[0]);
  });

  it("is one colour where nobody said how the strip runs, and takes a strip of another length", () => {
    const plain = softPicture([], screen);
    plain.write(leds(RED));
    expect(colourAt(plain, 0.1, 0.1)).toEqual(RED);
    expect(colourAt(plain, 0.9, 0.9)).toEqual(RED);
    const picture = softPicture([{ x: -0.78, y: 0 }, { x: 0.78, y: 0 }], screen);
    picture.write(leds(RED, RED, BLUE, BLUE, BLUE));
    expect(colourAt(picture, 0.98, 0.5)[2]).toBeGreaterThan(240);
  });
});
