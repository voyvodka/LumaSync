/** The lights by id: the list, read from the world. */
import { LIGHTS_COMMANDS } from "../../src/shared/contracts/lights";
import { lightsSnapshot } from "../lights";
import type { TypedHandlers } from "./types";

export const lightsHandlers = {
  [LIGHTS_COMMANDS.GET_LIGHTS]: () => lightsSnapshot(),
} satisfies TypedHandlers;
