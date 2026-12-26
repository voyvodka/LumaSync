import { describe, expect, it } from "vitest";

import { cutText, wellFormed, withoutHalves } from "../wholeText";

const HALF = "😀"[0]!;
const FAMILY = "👨‍👩‍👧";

describe("cutText", () => {
  it("leaves a text that is short enough as it is", () => {
    expect(cutText("Living room", 40)).toBe("Living room");
    expect(cutText("", 40)).toBe("");
  });

  it("counts characters as Rust does, and never cuts one", () => {
    expect(cutText("😀".repeat(50), 40)).toBe("😀".repeat(40));
    expect(cutText(`a${"😀".repeat(50)}`, 40)).toBe(`a${"😀".repeat(39)}`);
  });

  it("leaves out whole what is one character on the screen and several in the text", () => {
    expect(cutText(`${"a".repeat(38)}${FAMILY}`, 40)).toBe("a".repeat(38));
    expect(cutText(`${"a".repeat(35)}${FAMILY}`, 40)).toBe(`${"a".repeat(35)}${FAMILY}`);
    expect(cutText(`${"a".repeat(39)}e\u0301`, 40)).toBe("a".repeat(39));
  });

  it("cuts one that is longer than the limit by itself, rather than leave nothing", () => {
    expect(cutText(`e${"\u0301".repeat(60)}`, 40)).toBe(`e${"\u0301".repeat(39)}`);
  });

  it("drops half a character, which is what is left where something else cut one", () => {
    expect(cutText(`  ${"😀".repeat(3)}${HALF}`, 40)).toBe(`  ${"😀".repeat(3)}`);
  });
});

describe("withoutHalves", () => {
  it("takes out either half alone and keeps every pair", () => {
    expect(withoutHalves(`${"😀"[1]}a😀${HALF}b${HALF}`)).toBe("a😀b");
    const whole = "Salon 😀";
    expect(withoutHalves(whole)).toBe(whole);
  });
});

describe("wellFormed", () => {
  it("is the very same value where there is nothing to take out", () => {
    const value = { rooms: [{ name: "Oda 😀", size: 3, open: true, gone: undefined, none: null }] };
    expect(wellFormed(value)).toBe(value);
  });

  it("takes halves out of texts and keys wherever they are, and leaves the rest untouched", () => {
    const rest = { x: 1 };
    const value = { rooms: [{ name: `Oda ${HALF}` }], [`k${HALF}`]: "v", rest, gone: undefined };
    const clean = wellFormed(value);
    expect(clean).toEqual({ rooms: [{ name: "Oda " }], k: "v", rest: { x: 1 }, gone: undefined });
    expect(clean.rest).toBe(rest);
    expect(Object.keys(clean)).toContain("gone");
    expect(value.rooms[0]!.name).toBe(`Oda ${HALF}`);
  });
});
