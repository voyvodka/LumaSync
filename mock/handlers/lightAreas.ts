import { LIGHT_AREA_COMMANDS, LIGHT_AREA_STATUS } from "../../src/shared/contracts/lightAreas";
import { MOCK_ASPECT, mockLightAreas, SHARE_BY_HAND } from "../lightAreas";
import { status } from "./status";
import type { TypedHandlers } from "./types";

export const lightAreaHandlers = {
  [LIGHT_AREA_COMMANDS.READ]: ({ areaId, lights }) => ({
    areas: mockLightAreas(areaId, lights),
    aspect: MOCK_ASPECT,
    shareByHand: SHARE_BY_HAND,
    status: status(LIGHT_AREA_STATUS.READ, "Where each light looks."),
  }),
} satisfies TypedHandlers;
