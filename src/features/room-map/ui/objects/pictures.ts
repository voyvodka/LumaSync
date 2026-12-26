import type { LampFamily } from "@/features/room-view/model/lampFamily";
import type { FurnitureType, FurnitureVariant } from "@/shared/contracts/roomMap";

// Drawn from the 3D models by `scripts/build/model-pictures.mjs`. Files of their own: inlined, all of them were text in
// the card's chunk.
const PICTURES = import.meta.glob<string>("./{modelPictures,lampPictures,screenPictures}/*.webp", { eager: true, query: "?no-inline", import: "default" });

export const modelPicture = (type: FurnitureType, variant: FurnitureVariant): string | undefined => PICTURES[`./modelPictures/${type}-${variant}.webp`];
export const screenPicture = (name: string): string | undefined => PICTURES[`./screenPictures/${name}.webp`];
/** The lamp lit, with the floor, the wall or the ceiling it belongs to. */
export const lampPicture = (family: LampFamily): string | undefined => PICTURES[`./lampPictures/${family}.webp`];
