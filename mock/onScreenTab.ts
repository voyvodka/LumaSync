/** A tab that stands for a window over the real screen (`?window=on-screen-area-0`): something has to be set there. */
import { asksOf, lampsOf } from "../src/features/light-area/model/lampParts";
import { seedChannelPlacements } from "../src/features/room-map/model/hueChannelSeeding";
import { HUE_COMMANDS, type HueAreaChannelListResponse, type HueLightNamesResponse } from "../src/shared/contracts/hue";
import { ON_SCREEN_COMMANDS, type OpenOnScreenPayload } from "../src/shared/contracts/onScreen";
import { DEFAULT_ROOM_MAP, hueChannelsForArea } from "../src/shared/contracts/roomMap";
import { dispatch } from "./dispatch";
import { patchShellStateAsRust } from "./handlers/shell";
import { getWorld } from "./state";

/** The first lamp of the area that is chosen, the delay, or a test scene. */
export async function setOnThisTab(show: OpenOnScreenPayload["show"]): Promise<void> {
  if (show === "strip") {
    const leds = new URLSearchParams(window.location.search).get("leds");
    await dispatch(ON_SCREEN_COMMANDS.OPEN, { payload: { show, stripId: getWorld().shellState.ledStrips?.[new URLSearchParams(window.location.search).has("off") ? 1 : 0]?.id ?? null, leds: leds === null ? null : Number(leds) } });
    return;
  }
  if (show !== "area") {
    await dispatch(ON_SCREEN_COMMANDS.OPEN, { payload: { show } });
    return;
  }
  const areaId = getWorld().shellState.lastHueAreaId ?? "";
  const { channels } = await dispatch<HueAreaChannelListResponse>(HUE_COMMANDS.GET_AREA_CHANNELS, { bridgeIp: "", username: "", areaId });
  const { lights } = await dispatch<HueLightNamesResponse>(HUE_COMMANDS.GET_LIGHT_NAMES, { bridgeIp: "", username: "", lightIds: channels.flatMap(({ lightIds }) => lightIds) });
  const lamps = lampsOf(channels).map((parts) => ({
    name: lights.find(({ id }) => id === parts[0].lightIds[0])?.name ?? `#${parts[0].channelId}`,
    channelIds: parts.map(({ channelId }) => channelId),
  }));
  // The room's own page gives each light its record, and there is none in this tab.
  const { roomMap } = getWorld().shellState;
  const { resolved, needsWrite } = seedChannelPlacements(channels, hueChannelsForArea(roomMap?.hueChannels ?? [], areaId), roomMap?.zones ?? []);
  if (needsWrite) {
    const elsewhere = (roomMap?.hueChannels ?? []).filter((one) => one.entertainmentAreaId !== areaId);
    patchShellStateAsRust({ roomMap: { ...(roomMap ?? DEFAULT_ROOM_MAP), hueChannels: [...elsewhere, ...resolved.map((one) => ({ ...one, entertainmentAreaId: areaId }))] } });
  }
  const payload: OpenOnScreenPayload = { show, areaId, channelId: channels[0]?.channelId ?? 0, lamps, lights: asksOf(channels, new Map()) };
  await dispatch(ON_SCREEN_COMMANDS.OPEN, { payload });
}
