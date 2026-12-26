import { Group, Mesh, Scene } from "three";
import { describe, expect, it } from "vitest";

import type { MorphPiece } from "../../../model/templateMorph";
import { type LiftedPiece, liftPiece } from "../lift";
import { startMorph } from "../morph";

const piece = (objectId: string): MorphPiece => ({ objectId, kind: "sofa", x: 1, z: 1, width: 1, rotation: 0 });

function room() {
  const scene = new Scene();
  const lift = (): LiftedPiece => liftPiece(scene, { spans: [], extras: [new Mesh()], pivot: { x: 1, z: 1 } });
  /** The lifted ones that are to be seen. */
  const seen = () => scene.children.filter((child) => child instanceof Group && child.visible).length;
  return { scene, lift, seen };
}

/** Plays it at a frame each `every` ms until `until`. */
const play = (morph: ReturnType<typeof startMorph>, until: number, every = 10) => {
  for (let now = 0; now <= until; now += every) morph.step(5000 + now);
};

describe("startMorph", () => {
  // Pressed flat after 0.3 s, a piece that went lay on the floor until the last one had come.
  it("takes a piece that goes away the moment it is down, while the rest is still under way", () => {
    const { lift, seen } = room();
    const morph = startMorph({ matched: [{ from: { ...piece("a"), x: 3 }, to: piece("a") }], leaving: [piece("b")], arriving: [] }, lift, [lift()]);
    play(morph, 290);
    expect(seen()).toBe(2);
    morph.step(5300);
    expect(seen()).toBe(1);
    expect(morph.step(5310)).toBe(true);
  });

  it("shows no piece before its turn to come up", () => {
    const { lift, seen } = room();
    const morph = startMorph({ matched: [], leaving: [], arriving: [piece("a"), piece("b"), piece("c")] }, lift, []);
    expect(seen()).toBe(0);
    play(morph, 50);
    expect(seen()).toBe(2);
    play(morph, 1000);
    expect(morph.step(9000)).toBe(false);
  });

  // The first frame of a new room is a long one: by the clock the pieces were half way there after it.
  it("goes on from where it was after a long frame", () => {
    const { scene, lift } = room();
    const morph = startMorph({ matched: [{ from: { ...piece("a"), x: 3 }, to: piece("a") }], leaving: [], arriving: [] }, lift, []);
    morph.step(5000);
    morph.step(5400);
    expect(scene.children[0]!.position.x).toBeGreaterThan(2.9);
  });
});
