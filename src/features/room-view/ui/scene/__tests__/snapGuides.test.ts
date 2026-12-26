import { type Mesh, Quaternion, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { EDIT_KIT } from "../editKit";
import { buildSnapGuides } from "../snapGuides";

const DOWN = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2);
const TILTED = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -0.6);

describe("a guide's tag", () => {
  const at = (look: Quaternion, under: boolean) => {
    const guides = buildSnapGuides(EDIT_KIT, { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 });
    guides.setPixelsPerMetre(100);
    guides.orient(look);
    guides.show([], 1, { text: "0.38 m short", x: 0.5, z: 0.25, under });
    const { x, y, z } = (guides.group.children[guides.group.children.length - 1] as Mesh).position;
    return [x, y, z].map((v) => Math.round(v * 100) / 100);
  };

  it("stands higher in the room than its point, wherever its tape runs", () => {
    expect(at(TILTED, false)).toEqual([0.5, 1.23, 0.25]);
    expect(at(TILTED, true)).toEqual([0.5, 1.23, 0.25]);
  });

  // Higher is the same spot from up there, and the point's own square lay over the words.
  it("stands beside its point on screen from straight above, off the tape that leads there", () => {
    expect(at(DOWN, false)).toEqual([0.5, 1, 0.02]);
    expect(at(DOWN, true)).toEqual([0.5, 1, 0.48]);
  });
});
