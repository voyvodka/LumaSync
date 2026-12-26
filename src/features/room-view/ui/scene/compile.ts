import type { Camera, InstancedMesh, Line, Mesh, Object3D, Points, Scene, WebGLProgram, WebGLRenderer } from "three";

import { nextTurn, SLICE_MS } from "@/shared/lib/nextTurn";

type Compiler = Pick<WebGLRenderer, "compileAsync"> & Partial<Pick<WebGLRenderer, "info">>;

/** three's types leave out what its own `compileAsync` asks. */
type Program = WebGLProgram & { isReady(): boolean };

/** Does `each` with room for a press in between; false once `scene` was freed meanwhile, as a closed view's is. */
async function inTurns<T>(scene: Scene, all: readonly T[], each: (one: T) => void, prepare: () => () => void = () => () => {}): Promise<boolean> {
  for (let i = 0; i < all.length; ) {
    const until = performance.now() + SLICE_MS;
    const putBack = prepare();
    try {
      do each(all[i++]!);
      while (i < all.length && performance.now() < until);
    } finally {
      putBack();
    }
    if (i < all.length) await nextTurn();
    if (scene.children.length === 0) return false;
  }
  return true;
}

/** Makes the programs `scene` is drawn with, and does ahead what else three leaves to an object's first frame. `prepare`
 *  sets the renderer up for each slice and returns how to put it back. */
export async function compileScene(renderer: Compiler, scene: Scene, camera: Camera, prepare?: () => () => void): Promise<void> {
  const drawn: Object3D[] = [];
  scene.traverse((object) => {
    if ((object as Mesh).isMesh || (object as Line).isLine || (object as Points).isPoints) drawn.push(object);
  });
  const waits: Promise<unknown>[] = [];
  // What a program is chosen by, of all that differs between two objects of one material here.
  const asked = new Set<string>();
  const ask = (object: Object3D) => {
    const { geometry, material, isInstancedMesh } = object as InstancedMesh;
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    const key = `${[material].flat().map(({ id }) => id)} ${object.receiveShadow} ${isInstancedMesh}`;
    if (!asked.has(key)) waits.push(renderer.compileAsync(object, camera, scene));
    asked.add(key);
  };
  if (!(await inTurns(scene, drawn, ask, prepare))) return;
  await Promise.all(waits);
  const programs = (renderer.info?.programs ?? []) as Program[];
  // three waits for the one a material was given last, and one drawn in both passes, or with shadows and without, has two.
  while (scene.children.length > 0 && programs.some((program) => !program.isReady())) await new Promise((resolve) => setTimeout(resolve, 10));
  // Its log and its uniforms are asked of the graphics process at its first use, half a millisecond and more for each.
  await inTurns(scene, programs, (program) => program.getUniforms());
}
