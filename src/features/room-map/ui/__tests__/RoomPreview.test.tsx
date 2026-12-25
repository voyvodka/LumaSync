import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";

import { ROOM_TEMPLATES } from "../../model/roomTemplates";
import { RoomPreview } from "../RoomPreview";

describe("RoomPreview", () => {
  it("draws the room, each piece where it stands, the screen and the strips", () => {
    const { container } = render(
      <RoomPreview
        config={{
          ...DEFAULT_ROOM_MAP,
          dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 },
          tvAnchor: { x: 1.75, y: 0.2, width: 1.5, height: 0.08 },
          usbStrips: [{ stripId: "s", startX: 1.8, startY: 0.15, endX: 3.2, endY: 0.15, ledCount: 90 }],
          furniture: [
            { id: "sofa", type: "sofa", x: 1.5, y: 2.5, width: 2, height: 0.9, label: "Sofa" },
            { id: "arm", type: "chair", x: 0.3, y: 2.5, width: 0.7, height: 0.7, rotation: 45, label: "Armchair" },
          ],
        }}
      />,
    );
    const root = container.querySelector("svg") as SVGSVGElement;
    expect(root.getAttribute("viewBox")).toBe("-0.2 -0.2 5.4 4.4");

    const placed = [...root.querySelectorAll(":scope > g > svg")];
    expect(placed.map((svg) => [svg.getAttribute("x"), svg.getAttribute("y"), svg.getAttribute("width")])).toEqual([
      ["1.5", "2.5", "2"],
      ["0.3", "2.5", "0.7"],
    ]);
    // A rotated piece turns about its own centre, as in the room.
    expect(placed[1]?.parentElement?.getAttribute("transform")).toBe("rotate(45 0.6499999999999999 2.85)");
    const screen = root.querySelector(":scope > svg:has([data-screen])");
    expect([screen?.getAttribute("x"), screen?.getAttribute("y"), screen?.getAttribute("width")]).toEqual(["1.75", "0.2", "1.5"]);
    expect(root.querySelector(":scope > polyline")?.getAttribute("points")).toBe("1.8,0.15 3.2,0.15");
  });

  it("draws a strip round a pole as the pole's ring", () => {
    const wound = { stripId: "s", startX: 2, startY: 1, endX: 2, endY: 1, ledCount: 60, wrap: { diameterMeters: 0.2, turns: 3 } };
    const { container } = render(<RoomPreview config={{ ...DEFAULT_ROOM_MAP, usbStrips: [wound] }} />);
    expect(container.querySelector("polyline")).toBeNull();
    const ring = container.querySelector("[data-pole]")!.getAttribute("points")!.split(" ").map((p) => p.split(",").map(Number));
    for (const [x, y] of ring) expect(Math.hypot(x! - 2, y! - 1)).toBeCloseTo(0.1, 6);
  });

  const drawn = (id: string) => render(<RoomPreview config={ROOM_TEMPLATES.find((template) => template.id === id)!.config()} />).container;

  it("draws the room's own outline, the studio's L with its six corners", () => {
    expect(drawn("studio").querySelector("[data-outline]")?.getAttribute("points")).toBe("0,0 6,0 6,3 3.6,3 3.6,5 0,5");
  });

  it.each(ROOM_TEMPLATES.map((template) => [template.id, template.config().structures ?? []] as const))("marks every window and door of %s, and nothing else of its build", (id, structures) => {
    const kinds = [...drawn(id).querySelectorAll("[data-opening]")].map((mark) => mark.getAttribute("data-opening"));
    expect(kinds).toEqual(structures.map((s) => s.kind).filter((kind) => kind === "window" || kind === "door"));
  });

  it("draws a window along its wall, and a door as a gap with its leaf open into the room", () => {
    const room = drawn("tv55");
    const points = (opening: string) =>
      [...room.querySelectorAll(`[data-opening="${opening}"] path`)].map((path) =>
        [...path.getAttribute("d")!.matchAll(/([MLA])([^MLA]+)/g)].map(([, command, numbers]) => [command, ...numbers!.split(" ").map((n) => Number(Number(n).toFixed(3)))]),
      );
    expect(points("window")).toEqual([[["M", 0, 0.9], ["L", 0, 2.3]]]);
    expect(points("door")).toEqual([
      [["M", 3.425, 3.8], ["L", 4.275, 3.8]],
      // From the hinge a door's width into the room, and round to the side it shuts against.
      [["M", 3.425, 3.8], ["L", 3.425, 2.95], ["A", 0.85, 0.85, 0, 0, 1, 4.275, 3.8]],
    ]);
  });

  it("draws an empty room as its outline alone", () => {
    const { container } = render(<RoomPreview config={DEFAULT_ROOM_MAP} />);
    const root = container.querySelector("svg") as SVGSVGElement;
    expect(root.querySelectorAll(":scope > rect")).toHaveLength(1);
    expect(root.querySelectorAll(":scope > g, :scope > svg, :scope > polyline")).toHaveLength(0);
  });
});
