import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { screenHold } from "@/features/room-view/model/screenHold";
import { DEFAULT_ROOM_MAP, type RoomMapConfig, type TvAnchorPlacement } from "@/shared/contracts/roomMap";

import { ScreenGlyph } from "../ScreenGlyph";

const desk = { id: "desk", type: "table" as const, variant: "desk" as const, x: 1.5, y: 0, width: 1.6, height: 0.7 };
const draw = (tv: Partial<TvAnchorPlacement>, onDesk = false) => {
  const tvAnchor = { x: 1.9, y: 0.05, width: 0.8, height: 0.06, ...tv };
  const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, tvAnchor, furniture: onDesk ? [desk] : [] };
  const hold = screenHold(config)!;
  const { container } = render(<ScreenGlyph width={tvAnchor.width} depth={tvAnchor.height} kind={hold.kind} aspect="16:9" hold={hold} />);
  return { container, stand: container.querySelector("[data-stand]")?.getAttribute("data-stand") ?? null };
};

describe("ScreenGlyph", () => {
  it("draws what the room holds the screen by, and nothing for a style it cannot show", () => {
    expect(draw({ screenStyle: "plate", mountHeightMeters: 0.8 }).stand).toBe("plate");
    expect(draw({ screenStyle: "plate", mountHeightMeters: 1.8 }).stand).toBeNull();
    expect(draw({ screenStyle: "frame", mountHeightMeters: 1.8 }).stand).toBe("frame");
    expect(draw({ screenStyle: "frame" }).container.querySelector("[data-stand=frame]")?.getAttribute("stroke")).toBeTruthy();
    expect(draw({ screenStyle: "disc" }, true).stand).toBe("disc");
    expect(draw({ screenStyle: "arm" }, true).stand).toBe("arm");
  });

  it("draws a screen that names no style as it does with nothing known of its stand", () => {
    for (const onDesk of [true, false]) {
      const { container } = draw({}, onDesk);
      const plain = render(<ScreenGlyph width={0.8} depth={0.06} kind={onDesk ? "monitor" : "tv"} aspect="16:9" />);
      const shapes = (root: Element) => root.innerHTML.replace(/[«_:]?r[^"#)]*/g, "");
      expect(container.querySelectorAll("rect, path, circle").length).toBe(plain.container.querySelectorAll("rect, path, circle").length);
      expect(shapes(container)).toBe(shapes(plain.container));
    }
  });
});
