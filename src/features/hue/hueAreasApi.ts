import {
  HUE_AREA_COMMANDS,
  type AllowHueAreaStatusCode,
  type CreateHueAreaStatusCode,
  type DeleteHueAreaStatusCode,
  type HueAreaChange,
  type HueAreaChangeResult,
  type HueAreaDraft,
  type HueAreaReadResult,
  type SaveHueAreaStatusCode,
  type UndoHueAreaStatusCode,
} from "@/shared/contracts/hueAreas";
import type { CommandStatusOf } from "@/shared/contracts/status";
import { invokeCommand } from "@/shared/ipcApi";

/** The bridge to ask; an empty `username` is the keychain's. */
export interface HueAreaBridge {
  bridgeIp: string;
  username: string;
}

/** One area with every light that can be in it, or a new one for `null`. Writes nothing. */
export async function readHueArea(bridge: HueAreaBridge, areaId: string | null): Promise<HueAreaReadResult> {
  return invokeCommand(HUE_AREA_COMMANDS.READ, { ...bridge, areaId });
}

/** `seenAreaIds` are the areas the user was shown: with another on the bridge nothing is made. */
export async function createHueArea(
  bridge: HueAreaBridge,
  draft: HueAreaDraft,
  seenAreaIds: string[],
): Promise<HueAreaChangeResult<CreateHueAreaStatusCode>> {
  return invokeCommand(HUE_AREA_COMMANDS.CREATE, { ...bridge, draft, seenAreaIds });
}

export async function saveHueArea(
  bridge: HueAreaBridge,
  areaId: string,
  revision: string,
  change: HueAreaChange,
): Promise<HueAreaChangeResult<SaveHueAreaStatusCode>> {
  return invokeCommand(HUE_AREA_COMMANDS.SAVE, { ...bridge, areaId, revision, change });
}

/** Hue leaves the running mode first where the area is the lit one. */
export async function deleteHueArea(
  bridge: HueAreaBridge,
  areaId: string,
  revision: string,
): Promise<HueAreaChangeResult<DeleteHueAreaStatusCode>> {
  return invokeCommand(HUE_AREA_COMMANDS.DELETE, { ...bridge, areaId, revision });
}

export async function undoHueAreaChange(
  bridge: HueAreaBridge,
  undoId: number,
): Promise<HueAreaChangeResult<UndoHueAreaStatusCode>> {
  return invokeCommand(HUE_AREA_COMMANDS.UNDO, { ...bridge, undoId });
}

/** The user's yes to changing an area that was not made here. */
export async function allowHueAreaChange(areaId: string): Promise<CommandStatusOf<AllowHueAreaStatusCode>> {
  return invokeCommand(HUE_AREA_COMMANDS.ALLOW, { areaId });
}
