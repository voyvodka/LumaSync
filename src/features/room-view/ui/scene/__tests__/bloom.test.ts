import {
  BufferGeometry,
  Line,
  LineSegments,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NeutralToneMapping,
  NoToneMapping,
  OrthographicCamera,
  Points,
  Scene,
  ShaderChunk,
  type Vector2,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from "three";
import { describe, expect, it, vi } from "vitest";

import { createBloom, glowPassHides, OVERLAY, setRoomCurve } from "../bloom";

describe("glowPassHides", () => {
  it("leaves out points and every line, the plumb's dashed one too, and keeps meshes to draw black", () => {
    expect(glowPassHides(new Line(new BufferGeometry()))).toBe(true);
    expect(glowPassHides(new LineSegments(new BufferGeometry()))).toBe(true);
    expect(glowPassHides(new Points(new BufferGeometry()))).toBe(true);
    expect(glowPassHides(new Mesh())).toBe(false);
    const overlay = new Mesh();
    overlay.userData[OVERLAY] = true;
    expect(glowPassHides(overlay)).toBe(true);
  });
});

describe("createBloom().compile", () => {
  it("compiles the room as both passes draw it, then puts the renderer back", async () => {
    const wood = new MeshStandardMaterial();
    const mesh = new Mesh(new BufferGeometry(), wood);
    const scene = new Scene().add(mesh);
    const seen: { target: WebGLRenderTarget | null; shadows: boolean; material: Material }[] = [];
    let target: WebGLRenderTarget | null = null;
    const renderer = {
      shadowMap: { enabled: true },
      getPixelRatio: () => 1,
      getSize: (size: Vector2) => size.set(1, 1),
      getRenderTarget: () => target,
      setRenderTarget: (next: WebGLRenderTarget | null) => {
        target = next;
      },
      compileAsync: vi.fn(async () => {
        seen.push({ target, shadows: renderer.shadowMap.enabled, material: mesh.material as Material });
      }),
    };

    await createBloom(renderer as unknown as WebGLRenderer, false).compile(scene, new OrthographicCamera());

    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ shadows: true, material: wood });
    expect(seen[0]!.target).not.toBeNull();
    expect(seen[1]!.target).not.toBeNull();
    expect(seen[1]!.shadows).toBe(false);
    expect(seen[1]!.material).toBeInstanceOf(MeshBasicMaterial);
    expect(target).toBeNull();
    expect(renderer.shadowMap.enabled).toBe(true);
    expect(mesh.material).toBe(wood);
  });
});

describe("createBloom().render", () => {
  // The widest level came out one pixel across on a small canvas, and its glow veiled the whole picture.
  it("blurs through no level under three pixels a side", () => {
    let target: WebGLRenderTarget | null = null;
    const drawn: number[] = [];
    const renderer = {
      shadowMap: { enabled: true },
      autoClear: true,
      getPixelRatio: () => 1,
      getSize: (size: Vector2) => size.set(250, 200),
      getRenderTarget: () => target,
      setRenderTarget: (next: WebGLRenderTarget | null) => {
        target = next;
      },
      render: () => {
        if (target) drawn.push(Math.min(target.width, target.height));
      },
    };
    const bloom = createBloom(renderer as unknown as WebGLRenderer, false);
    const least = (width: number, height: number) => {
      drawn.length = 0;
      bloom.setSize(width, height);
      bloom.render(new Scene(), new OrthographicCamera());
      return Math.min(...drawn);
    };
    expect(least(250, 200)).toBe(3);
    expect(least(1200, 800)).toBe(6);
  });
});

describe("setRoomCurve", () => {
  // three's own text is edited in place: an update that rewords it would bring back the navy slate unseen.
  it("takes the reflection three allows for out of its Neutral curve, once and for all", () => {
    expect(ShaderChunk.tonemapping_pars_fragment).toContain("6.25 * x * x");
    const renderer = { toneMapping: NoToneMapping } as Pick<WebGLRenderer, "toneMapping">;
    setRoomCurve(renderer);
    setRoomCurve(renderer);
    expect(renderer.toneMapping).toBe(NeutralToneMapping);
    expect(ShaderChunk.tonemapping_pars_fragment).toContain("float offset = 0.0;");
    expect(ShaderChunk.tonemapping_pars_fragment).not.toContain("6.25 * x * x");
  });
});
