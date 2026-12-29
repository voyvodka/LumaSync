import { LIGHT_SCHEDULE_COMMANDS } from "../../src/shared/contracts/lightSchedule";
import { getWorld } from "../state";
import type { TypedHandlers } from "./types";

export const scheduleHandlers = {
  // No time comes round by itself in the mock: a scenario says how the last one went.
  [LIGHT_SCHEDULE_COMMANDS.GET_LIGHT_SCHEDULE]: () => ({ revision: 1, refused: getWorld().scheduleRefused ?? null }),
} satisfies TypedHandlers;
