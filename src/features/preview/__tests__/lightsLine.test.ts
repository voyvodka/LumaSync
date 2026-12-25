import { describe, expect, it } from "vitest";

import { lightsLine } from "../lightsLine";

describe("lightsLine", () => {
  it("says nothing when every light that should be lit is", () => {
    expect(lightsLine({ strip: "lit", hue: "lit" })).toBeNull();
    expect(lightsLine({ strip: "lit", hue: "notSetUp" })).toBeNull();
    // Switched off by the user, whatever else is wrong with it.
    expect(lightsLine({ strip: "off", hue: "lit" })).toBeNull();
  });

  it("names the one that gets nothing first, then the one that is lit", () => {
    expect(lightsLine({ strip: "notConnected", hue: "lit" })).toEqual({
      tone: "trouble",
      words: ["preview:lights.strip.notConnected", "preview:lights.hue.lit"],
    });
    expect(lightsLine({ strip: "lit", hue: "notConnected" })?.words).toEqual([
      "preview:lights.hue.notConnected",
      "preview:lights.strip.lit",
    ]);
    expect(lightsLine({ strip: "noLeds", hue: "leftOut" })?.words).toEqual([
      "preview:lights.strip.noLeds",
      "preview:lights.hue.leftOut",
    ]);
  });

  it("says quietly that they are off", () => {
    expect(lightsLine({ strip: "ready", hue: "ready" })).toEqual({ tone: "quiet", words: ["preview:lights.off"] });
  });
});
