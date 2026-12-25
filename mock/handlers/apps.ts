import { APP_LIGHT_COMMANDS } from "../../src/shared/contracts/appLight";
import { appLightsSnapshot, appsWorld } from "../apps";
import type { TypedHandlers } from "./types";

export const appHandlers = {
  [APP_LIGHT_COMMANDS.LIST_OPEN_APPS]: () => {
    const { supported, open } = appsWorld();
    return { supported, apps: supported ? open : [] };
  },
  [APP_LIGHT_COMMANDS.GET_APP_LIGHTS]: () => appLightsSnapshot(),
  // An app is opened from the panel, which nobody does in the middle of an edit.
  [APP_LIGHT_COMMANDS.HOLD_APP_LIGHTS]: () => null,
} satisfies TypedHandlers;
