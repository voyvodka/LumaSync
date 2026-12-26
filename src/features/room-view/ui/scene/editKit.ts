// What Edit's tools (`editTools.ts`) build from. Handed to them, as the accents' kit is: they are in the editor's
// chunk, and a static import back into the 3D room's would have that fetched with it.
import { BufferGeometry, Color, Float32BufferAttribute, Group, InstancedMesh, Line, LineDashedMaterial, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, Scene, SRGBColorSpace, Texture, Vector3 } from "three";

import { OVERLAY } from "./bloom";
import { FLOOR_NAME } from "./environment";
import { coilBox } from "./helixTape";
import { pillTexture } from "./pill";
import { SELECTION_COLOUR } from "./selection";

export const EDIT_KIT = {
  three: { BufferGeometry, Color, Float32BufferAttribute, Group, InstancedMesh, Line, LineDashedMaterial, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, Scene, SRGBColorSpace, Texture, Vector3 },
  OVERLAY,
  FLOOR_NAME,
  SELECTION_COLOUR,
  coilBox,
  pillTexture,
};
export type EditKit = typeof EDIT_KIT;
