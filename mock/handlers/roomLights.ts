import { ROOM_LIGHTS_COMMANDS, ROOM_LIGHTS_STATUS } from "../../src/shared/contracts/roomLights";
import { closeRoomLights, openRoomLights } from "../roomLights";
import { status } from "./status";
import type { TypedHandlers } from "./types";

export const roomLightsHandlers = {
  /** Real, not plausible: the frames follow on the channel. */
  [ROOM_LIGHTS_COMMANDS.SUBSCRIBE]: ({ onFrame, slow }) => ({
    ...openRoomLights(onFrame, slow),
    status: status(ROOM_LIGHTS_STATUS.SUBSCRIBED, "The room gets the lights' colours."),
  }),
  [ROOM_LIGHTS_COMMANDS.UNSUBSCRIBE]: ({ subscription }) => {
    closeRoomLights(subscription);
    return { status: status(ROOM_LIGHTS_STATUS.UNSUBSCRIBED, "The room gets no more colours.") };
  },
} satisfies TypedHandlers;
