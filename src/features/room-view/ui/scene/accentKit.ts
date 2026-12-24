// What the accents' own chunk builds from. Handed to it rather than imported by it: a static import back
// into the 3D room's chunk has to be fetched with it, and `chunk-budget.mjs` fails the build for one.
import { armPost } from "../../model/screenHold";
import { PALETTE } from "./palette";
import { ball, bar, block, rounded, strap, turned } from "./parts";

export const KIT = { PALETTE, armPost, ball, bar, block, rounded, strap, turned };
export type AccentKit = typeof KIT;
