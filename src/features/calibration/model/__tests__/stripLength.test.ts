import { describe, expect, it } from "vitest";

import { saidLeds, spareLeds } from "@/features/strips/model/stripTape";
import type { StripTape } from "@/shared/contracts/strips";

import { sumSegmentCounts, type LedSegmentCounts } from "../contracts";
import { distribute, draftFromCounts, setCount, toggleEdge } from "../ledLayout";
import { ledsRound, spareOffer, tapeBeside, withSpareApart, withSpareBack, withStripLeds, type StripDraft } from "../stripLength";

const WIDE = { width: 2560, height: 1440 };
const ALL: LedSegmentCounts = { top: 1, right: 1, bottom: 1, left: 1 };
const screenOf = (inches: number, ratio = 9 / 16) => {
  const width = (inches * 0.0254) / Math.hypot(1, ratio);
  return { width, height: width * ratio };
};
const round = (total: number, counts = ALL) => distribute(draftFromCounts(counts, 0), total, WIDE);
const lit = ({ draft }: StripDraft) => sumSegmentCounts(draft.counts);
const spare = (strip: StripDraft) => spareLeds(lit(strip), strip.tape);

describe("how many LEDs go round a screen", () => {
  it.each([
    [24, 30, 45],
    [24, 60, 91],
    [24, 144, 220],
    [27, 30, 52],
    [27, 60, 104],
    [27, 144, 250],
    [32, 30, 62],
    [32, 60, 125],
    [32, 144, 300],
    [55, 30, 110],
    [55, 60, 220],
    [55, 144, 529],
  ])("%i inches at %i a metre", (inches, density, fits) => {
    expect(ledsRound(round(100), screenOf(inches), density)).toBe(fits);
  });

  it("counts the lit edges alone, and none in the stand's gap", () => {
    expect(ledsRound(draftFromCounts({ top: 73, right: 41, bottom: 0, left: 41 }, 0), screenOf(55), 60)).toBe(149);
    expect(ledsRound(draftFromCounts({ top: 34, right: 18, bottom: 28, left: 18 }, 6), screenOf(27), 60)).toBe(98);
  });
});

describe("the offer to take the rest off the edges", () => {
  const offer = (total: number, over: { tape?: StripTape; density?: number | undefined; screen?: ReturnType<typeof screenOf> | null; display?: typeof WIDE } = {}) =>
    spareOffer(round(total), over.tape ?? {}, "density" in over ? over.density : 60, over.screen === undefined ? screenOf(27) : over.screen, over.display ?? WIDE);

  it("says how many fit and how many are over", () => {
    expect(offer(180)).toEqual({ fits: 104, spare: 76 });
  });

  it("is not made without a density, a screen in the room or the display's shape there", () => {
    expect(offer(180, { density: undefined })).toBeNull();
    expect(offer(180, { screen: null })).toBeNull();
    expect(offer(180, { display: { width: 3600, height: 2338 } })).toBeNull();
    expect(offer(180, { display: { width: 1440, height: 2560 } })).toBeNull();
    // An ultrawide's pixels are a little off the 21:9 it is sold as.
    expect(offer(180, { screen: screenOf(34, 9 / 21), display: { width: 3440, height: 1440 } })).not.toBeNull();
  });

  it("is made from three LEDs and a twentieth of the strip on", () => {
    expect(offer(106)).toBeNull();
    expect(offer(109)).toBeNull();
    expect(offer(110)).toEqual({ fits: 104, spare: 6 });
    // Over a twentieth of a short one, and still two.
    expect(offer(24, { density: 13 })).toBeNull();
    expect(offer(25, { density: 13 })).toEqual({ fits: 22, spare: 3 });
    expect(offer(90)).toBeNull();
  });

  it("is not made again of a strip whose own length is known", () => {
    expect(offer(130, { tape: { leds: 180 } })).toBeNull();
  });
});

describe("a strip with a leftover", () => {
  const apart = withSpareApart({ draft: round(180), tape: { ledsPerMeter: 60 } }, 104, WIDE);

  it("begins with what fits on the edges and keeps the strip's length", () => {
    expect(apart.draft).toEqual(round(104));
    expect(apart.tape).toEqual({ ledsPerMeter: 60, leds: 180 });
    expect(spare(apart)).toBe(76);
  });

  it("takes a new number of the strip out of the leftover, and moves the edges only where it is shorter than they are", () => {
    const shorter = withStripLeds(apart, 150, WIDE);
    expect([shorter.draft, shorter.tape.leds]).toEqual([apart.draft, 150]);
    const longer = withStripLeds(apart, 300, WIDE);
    expect([longer.draft, longer.tape.leds]).toEqual([apart.draft, 300]);
    const short = withStripLeds(apart, 90, WIDE);
    expect([lit(short), short.tape]).toEqual([90, { ledsPerMeter: 60 }]);
    const even = withStripLeds(apart, 104, WIDE);
    expect([lit(even), even.tape]).toEqual([104, { ledsPerMeter: 60 }]);
  });

  it("takes an edge's LEDs from the leftover and gives them back to it, and grows past it", () => {
    const edited = (value: number): StripDraft => {
      const draft = setCount(apart.draft, "lr", value, WIDE);
      return { draft, tape: tapeBeside(apart.tape, sumSegmentCounts(draft.counts)) };
    };
    const { left } = apart.draft.counts;
    expect(spare(edited(left + 5))).toBe(66);
    expect(spare(edited(left - 5))).toBe(86);
    const over = edited(left + 40);
    expect([over.tape, saidLeds(lit(over), over.tape)]).toEqual([{ ledsPerMeter: 60 }, 184]);
    const last = edited(left + 38);
    expect([last.tape, lit(last)]).toEqual([{ ledsPerMeter: 60 }, 180]);
    const three = toggleEdge(apart.draft, "bottom", false, WIDE);
    expect(spareLeds(sumSegmentCounts(three.counts), apart.tape)).toBe(180 - sumSegmentCounts(three.counts));
  });

  it("ends with all of it back on the edges", () => {
    expect(withSpareBack(apart, WIDE)).toEqual({ draft: round(180), tape: { ledsPerMeter: 60 } });
    // More than a screen of any size holds: what does not go on is still said to be there.
    const back = withSpareBack({ ...apart, tape: { leds: 4000 } }, WIDE);
    expect(back.tape.leds).toBe(4000);
    expect(lit(back)).toBeGreaterThan(1000);
  });
});

describe("a strip nobody measured", () => {
  // Every total and every edge as it always was: no length of its own.
  it("shares a total over its edges and has the edges' sum for its total", () => {
    const strip: StripDraft = { draft: draftFromCounts({ top: 20, right: 10, bottom: 20, left: 10 }, 0), tape: {} };
    expect(withStripLeds(strip, 80, WIDE)).toEqual({ draft: distribute(strip.draft, 80, WIDE), tape: {} });
    const draft = setCount({ ...strip.draft, links: { tb: false, lr: true } }, "top", 18, WIDE);
    expect(sumSegmentCounts(draft.counts)).toBe(58);
    expect(tapeBeside({}, 58)).toEqual({});
  });
});
