import { InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { glowPass } from "../bloom";
import { CHIP_DETAIL_PX, ledTape, type TapeOn } from "../ledTape";

const parts = (length: number, leds: number) => {
  const tape = ledTape(length, leds, false, new MeshBasicMaterial());
  const chips = tape.group.children.find((o): o is InstancedMesh => o instanceof InstancedMesh)!;
  const line = tape.group.children.find((o): o is Mesh => o instanceof Mesh && !(o instanceof InstancedMesh) && o.layers.mask !== 1)!;
  return { tape, chips, line };
};

describe("ledTape", () => {
  // Up close a 60-LED strip read as one bar; the maintainer wants to see the 60.
  it("draws one chip per LED saved, spread evenly along the tape", () => {
    const { chips } = parts(1, 60);
    expect(chips.count).toBe(60);
    const at = (i: number) => {
      const m = new Matrix4();
      chips.getMatrixAt(i, m);
      return new Vector3().setFromMatrixPosition(m);
    };
    expect(at(0).x).toBeCloseTo(-0.5 + 1 / 120);
    expect(at(59).x).toBeCloseTo(0.5 - 1 / 120);
  });

  // At half size the glow pass drew a two-pixel line one pixel wide, and its halo came out beaded.
  it("is drawn wider in the glow pass alone", () => {
    const { tape, line } = parts(1, 60);
    tape.setPixelsPerMetre(100);
    const wide = () => new Vector3().setFromMatrixScale(line.matrixWorld).y;
    const draw = (glow: boolean) => {
      glowPass.on = glow;
      line.onBeforeRender(...([] as unknown as Parameters<Mesh["onBeforeRender"]>));
      const drawn = wide();
      line.onAfterRender(...([] as unknown as Parameters<Mesh["onAfterRender"]>));
      glowPass.on = false;
      return drawn;
    };
    line.updateWorldMatrix(false, false);
    const plain = wide();
    expect(draw(false)).toBeCloseTo(plain);
    expect(draw(true)).toBeGreaterThan(plain * 1.3);
    expect(wide()).toBeCloseTo(plain);
  });

  it("shows the line from afar and the LEDs once their pitch spans a few pixels", () => {
    const { tape, chips, line } = parts(1, 60);
    expect(line.visible).toBe(true);
    expect(chips.visible).toBe(false);
    const closeEnough = (CHIP_DETAIL_PX * 60) / 1;
    expect(tape.setPixelsPerMetre(closeEnough - 1)).toBe(false);
    expect(tape.setPixelsPerMetre(closeEnough)).toBe(true);
    expect(chips.visible).toBe(true);
    expect(line.visible).toBe(false);
  });
});

describe("ledTape — on a screen's back", () => {
  const on = { place: (along: number) => [along + 0.5, 0.92] as const, pitch: 1 / 60 };
  const placesOf = (mesh: Mesh) => {
    const place = mesh.geometry.getAttribute("lmPlace");
    return Array.from({ length: place.count }, (_, i) => [place.getX(i), place.getY(i)]);
  };
  const build = (more: Partial<TapeOn> = {}) => {
    const { group } = ledTape(1, 60, false, new MeshBasicMaterial(), { ...on, ...more });
    const [line, , chips] = group.children as [Mesh, Mesh, InstancedMesh];
    return { line, chips };
  };

  it("tells each LED, and the line along its length, where on the picture it is", () => {
    const { line, chips } = build();
    expect(placesOf(chips)[0]![0]).toBeCloseTo(1 / 120);
    expect(placesOf(chips)[59]![0]).toBeCloseTo(1 - 1 / 120);
    expect(new Set(placesOf(line).map(([x]) => x))).toEqual(new Set([0, 1]));
  });

  it("follows a curved panel", () => {
    const { line, chips } = build({ bend: (along) => along * along });
    line.geometry.computeBoundingBox();
    expect(line.geometry.boundingBox!.max.z).toBeCloseTo(0.25 + 0.002);
    const m = new Matrix4();
    chips.getMatrixAt(0, m);
    expect(new Vector3().setFromMatrixPosition(m).z).toBeCloseTo((0.5 - 1 / 120) ** 2);
  });
});
