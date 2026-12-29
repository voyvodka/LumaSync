/**
 * The lights by id, read from the world and written into the same keys Rust writes. A change is taken as
 * it comes: what Rust refuses of one is in its own tests.
 */
import { FIRMWARE_PROFILE, type UsbBoard } from "../../src/shared/contracts/device";
import { LIGHTING_ORIGIN, LIGHTING_RUNTIME_COMMANDS } from "../../src/shared/contracts/lightingRuntime";
import {
  ADD_LIGHT_STATUS,
  BLINK_LIGHT_STATUS,
  FIREWALL_SETTINGS_STATUS,
  FIND_LIGHT_STATUS,
  FORGET_LIGHT_STATUS,
  LIGHT_BRAND,
  LIGHT_SEARCH_STATE,
  LIGHT_STATE,
  LIGHTS_COMMANDS,
  REPLACE_LIGHT_STATUS,
  RETRY_LIGHT_STATUS,
  UPDATE_LIGHT_STATUS,
  type LightChange,
  type LightCommandResult,
  type LightDeviceResult,
  type LightReason,
  type LightRow,
  type LightSearchState,
  LIGHT_REASON,
  PAIR_LIGHT_STATUS,
  REPORT_LIGHT_STATUS,
  type LightBrand,
  type LightSettings,
  type UsbLightBrand,
} from "../../src/shared/contracts/lights";
import lightBrands from "../../src/shared/contracts/lightBrands.json";
import type { ShellState } from "../../src/shared/contracts/shell";
import type { LedStrip } from "../../src/shared/contracts/strips";
import { wledAddressError } from "../../src/features/device/model/wledStatus";
import { stripsOf } from "../../src/features/strips/model/stripSelectors";
import {
  added,
  brandById,
  brandsOf,
  changedBrandRow,
  forgetWhatWasFound,
  infoOf,
  isForgotten,
  isOffered,
  movedLight,
  notYet,
  stopWaiting,
  waitForThePress,
  type FoundBrand,
} from "../brandLights";
import { withBrandRow } from "../brandRows";
import { foundById, foundLights, movedOnto, searchEnd, searchState, troubleOf } from "../found";
import { forgetWhatItSays, isReachable, lightRows, lightsSnapshot } from "../lights";
import { getWorld, mutate } from "../state";
import {
  dropLocalOutput,
  isTesting,
  lightingRuntimeHandlers,
  localOutputConnected,
  restartHue,
  turnStripsOff,
} from "./lighting";
import { connect, letGo } from "../stripLinks";
import { patchShellStateAsRust, removeShellStateKeys } from "./shell";
import { status } from "./status";
import type { TypedHandlers } from "./types";
import { isSetOnScreen } from "./onScreen";

/** Of a brand the app drives no light of. */
const isBrandRow = ({ id, brand }: LightRow) => brand !== LIGHT_BRAND.HUE && !strips().some((strip) => strip.id === id);

const row = (id: string): LightRow | undefined => lightRows().find((light) => light.id === id);

function answer<T extends string>(code: T, message: string, details: string | null = null): LightCommandResult<T> {
  return { status: status(code, message, details), snapshot: lightsSnapshot() };
}

/** `null` clears a field, absent leaves it. */
function merged<T extends object>(into: T, fields: object): T {
  const next = { ...into, ...fields };
  return Object.fromEntries(Object.entries(next).filter(([, value]) => value !== null && value !== undefined)) as T;
}

function changed(strip: LedStrip, change: LightChange): LedStrip {
  const { hardware, brand } = change;
  const profile = brand === LIGHT_BRAND.ADALIGHT ? FIRMWARE_PROFILE.ADALIGHT : FIRMWARE_PROFILE.LUMASYNC_V1;
  const next = {
    ...strip,
    hardware: merged(strip.hardware, { ...hardware, ...(brand ? { firmwareProfile: profile } : {}) }),
  };
  if (change.name !== undefined) next.name = change.name?.trim().slice(0, 40).trimEnd() || undefined;
  if (change.layout !== undefined) next.layout = change.layout ?? undefined;
  if (change.tape !== undefined) {
    const tape = merged(strip.tape ?? {}, change.tape);
    // One that says nothing any more is none, as in the file.
    next.tape = Object.keys(tape).length > 0 ? tape : undefined;
  }
  return next;
}

const strips = () => stripsOf(getWorld().shellState as ShellState);

/** The most lights there can be. */
const MOST_LIGHTS = 32;
/** The first round of a search. */
const FIRST_ROUND_MS = 1500;

/** Switched on through the lighting, so that one WLED device runs at a time and a running mode takes it in. */
function switchOn(id: string): void {
  const request = { origin: LIGHTING_ORIGIN.USER, lights: { [id]: true } };
  lightingRuntimeHandlers[LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS]({ request });
}

/** The code the panel forces on `command`, for which nothing may have happened. */
function forcedRefusal(command: string, done: string): boolean {
  const code = getWorld().forcedCodes[command];
  return code !== undefined && code !== done;
}

const deviceAnswer = <T extends string>(
  code: T,
  message: string,
  { lightId = null, reason = null, details = null }: { lightId?: string | null; reason?: LightReason | null; details?: string | null } = {},
): LightDeviceResult<T> => ({ ...answer(code, message, details), lightId, reason });

/** What stands between a found device and a light, the same for both commands. */
function refusalOf(foundId: string, allowBoard?: UsbBoard) {
  const found = foundById(foundId, allowBoard);
  if (found === undefined) return deviceAnswer(ADD_LIGHT_STATUS.GONE, "The device is not there any more.");
  const lightId = foundLights().find((each) => each.foundId === foundId)?.lightId ?? null;
  if (lightId !== null) return deviceAnswer(ADD_LIGHT_STATUS.ALREADY_ADDED, "The device is a light already.", { lightId });
  const trouble = troubleOf(found);
  if (trouble !== null) {
    const { reason, detail: details } = trouble;
    return deviceAnswer(ADD_LIGHT_STATUS.NOT_OPENED, "The device could not be opened.", { reason, details });
  }
  if (getWorld().persistFails) return deviceAnswer(ADD_LIGHT_STATUS.NOT_SAVED, "The change was not saved.");
  return found;
}

function newStripId(): string {
  let number = strips().length + 1;
  while (strips().some(({ id }) => id === `strip-${number}`)) number += 1;
  return `strip-${number}`;
}

const isUsbBrand = (brand: LightBrand): brand is UsbLightBrand => brand === LIGHT_BRAND.LUMASYNC || brand === LIGHT_BRAND.ADALIGHT;

/** What stands between a found light of another brand and a row, the same for both commands. */
function brandRefusalOf(foundId: string, found: FoundBrand, settings: LightSettings) {
  const lightId = foundLights().find((each) => each.foundId === foundId)?.lightId ?? null;
  if (lightId !== null) return deviceAnswer(ADD_LIGHT_STATUS.ALREADY_ADDED, "The device is a light already.", { lightId });
  const why = notYet(found, settings);
  if (why?.kind === "parts") return deviceAnswer(ADD_LIGHT_STATUS.HAS_PARTS, "The device has several lights.");
  if (why?.kind === "zones") return deviceAnswer(ADD_LIGHT_STATUS.NEEDS_SETTING, "It cannot say this of itself.", { details: "zones" });
  if (why) return deviceAnswer(ADD_LIGHT_STATUS.NOT_OPENED, "The device could not be opened.", { reason: why.reason });
  return getWorld().persistFails ? deviceAnswer(ADD_LIGHT_STATUS.NOT_SAVED, "The change was not saved.") : null;
}

function add(foundId: string, brand?: LightBrand, allowBoard?: UsbBoard, settings: LightSettings = {}) {
  if (forcedRefusal(LIGHTS_COMMANDS.ADD_LIGHT, ADD_LIGHT_STATUS.ADDED)) {
    return deviceAnswer(ADD_LIGHT_STATUS.GONE, "Forced by the panel.");
  }
  const ofBrand = brandById(foundId);
  if (ofBrand) {
    if (lightRows().length >= MOST_LIGHTS) return deviceAnswer(ADD_LIGHT_STATUS.LIMIT_REACHED, "There are too many lights.");
    const refused = brandRefusalOf(foundId, ofBrand, settings);
    if (refused) return refused;
    const { id, lights } = added(ofBrand, settings);
    patchShellStateAsRust({ lights });
    return deviceAnswer(ADD_LIGHT_STATUS.ADDED, "The light was added.", { lightId: id });
  }
  const found = refusalOf(foundId, allowBoard);
  if ("status" in found) return found;
  if (lightRows().length >= MOST_LIGHTS) return deviceAnswer(ADD_LIGHT_STATUS.LIMIT_REACHED, "There are too many lights.");
  // Of a WLED device the brand is known. The world has no light of another one on a cable.
  const said = found.kind === "wled" ? undefined : brand;
  if (said !== undefined && !isUsbBrand(said)) {
    return deviceAnswer(ADD_LIGHT_STATUS.NEEDS_SETTING, "Such a light cannot say this of itself.", { details: "brand" });
  }
  const lightId = newStripId();
  // Off until it is switched on, which is what switches another WLED device off.
  const strip = movedOnto({ id: lightId, enabled: false, transport: null, hardware: {} }, found, said);
  patchShellStateAsRust({ ledStrips: [...strips(), strip] });
  switchOn(lightId);
  return deviceAnswer(ADD_LIGHT_STATUS.ADDED, "The light was added.", { lightId });
}

function replace(id: string, foundId: string, brand?: UsbLightBrand, allowBoard?: UsbBoard) {
  if (forcedRefusal(LIGHTS_COMMANDS.REPLACE_LIGHT, REPLACE_LIGHT_STATUS.REPLACED)) {
    return deviceAnswer(REPLACE_LIGHT_STATUS.GONE, "Forced by the panel.");
  }
  const light = row(id);
  if (light === undefined) return deviceAnswer(REPLACE_LIGHT_STATUS.NOT_FOUND, "There is no such light.");
  const strip = strips().find((saved) => saved.id === id);
  const ofBrand = brandById(foundId);
  if (light.device && ofBrand?.device.brand === light.brand) {
    const refused = brandRefusalOf(foundId, ofBrand, light.device.settings);
    if (refused) return refused;
    patchShellStateAsRust({ lights: movedLight(id, ofBrand) });
    forgetWhatItSays(id);
    return deviceAnswer(REPLACE_LIGHT_STATUS.REPLACED, "The light has the new device.", { lightId: id });
  }
  if (strip === undefined || ofBrand) return deviceAnswer(REPLACE_LIGHT_STATUS.UNSUPPORTED, "What this light is on is not changed here.");
  const found = refusalOf(foundId, allowBoard);
  if ("status" in found) return found;
  letGo(strip);
  const moved = movedOnto(strip, found, brand);
  patchShellStateAsRust({ ledStrips: strips().map((saved) => (saved.id === id ? moved : saved)) });
  forgetWhatItSays(id);
  // One that is off stays off; one without a device had no switch.
  if (light.on || strip.transport === null) switchOn(id);
  return deviceAnswer(REPLACE_LIGHT_STATUS.REPLACED, "The light has the new device.", { lightId: id });
}

export const lightsHandlers = {
  [LIGHTS_COMMANDS.GET_LIGHTS]: () => lightsSnapshot(),

  [LIGHTS_COMMANDS.START_LIGHT_SEARCH]: () => {
    const settled: readonly LightSearchState[] = [LIGHT_SEARCH_STATE.LISTENING, LIGHT_SEARCH_STATE.UNSUPPORTED];
    if (!settled.includes(searchState())) {
      mutate((w) => {
        w.lightSearch = LIGHT_SEARCH_STATE.SEARCHING;
      });
      const { generation } = getWorld();
      setTimeout(() => {
        if (getWorld().generation !== generation || searchState() !== LIGHT_SEARCH_STATE.SEARCHING) return;
        mutate((w) => {
          w.lightSearch = searchEnd(w);
        });
      }, FIRST_ROUND_MS);
    }
    return lightsSnapshot();
  },

  [LIGHTS_COMMANDS.STOP_LIGHT_SEARCH]: () => {
    stopWaiting();
    forgetWhatWasFound();
    mutate((w) => {
      w.lightSearch = LIGHT_SEARCH_STATE.IDLE;
      w.foundAt = [];
    });
    return lightsSnapshot();
  },

  [LIGHTS_COMMANDS.FIND_LIGHT_AT]: ({ address, brand, settings }) => {
    const host = address.trim();
    const { wled, hue } = getWorld();
    const ofBrand = brandsOf().devices.find((each) => each.address === host && (brand === undefined || each.brand === brand));
    if (ofBrand && isOffered(ofBrand.brand)) {
      const typed = infoOf(ofBrand.brand).way === "address";
      const missing = typed ? infoOf(ofBrand.brand).asks.find((asks) => (asks === "zones" || asks === "universe") && !settings?.[asks]) : undefined;
      if (missing) return { ...answer(FIND_LIGHT_STATUS.NEEDS_SETTING, "It cannot say this of itself.", missing), foundId: null };
      mutate((w) => {
        w.foundAt = [...new Set([...(w.foundAt ?? []), ofBrand.id])];
        if (settings?.zones) w.brands = { ...w.brands!, devices: w.brands!.devices.map((each) => (each.id === ofBrand.id ? { ...each, zones: settings.zones! } : each)) };
      });
      return { ...answer(FIND_LIGHT_STATUS.FOUND, "There is a light at the address."), foundId: ofBrand.id };
    }
    if (wledAddressError(host) !== null) {
      return { ...answer(FIND_LIGHT_STATUS.ADDRESS_INVALID, "This is no address in the local network."), foundId: null };
    }
    if (hue.bridges.some(({ ip }) => ip === host)) {
      return { ...answer(FIND_LIGHT_STATUS.OTHER_DEVICE, "What answered is no light of this brand."), foundId: null };
    }
    const forced = forcedRefusal(LIGHTS_COMMANDS.FIND_LIGHT_AT, FIND_LIGHT_STATUS.FOUND);
    if (forced || wled.silent?.includes(host) || !wled.devices.some((device) => device.host === host)) {
      return { ...answer(FIND_LIGHT_STATUS.NO_ANSWER, "Nothing answered at the address."), foundId: null };
    }
    mutate((w) => {
      w.foundAt = [...new Set([...(w.foundAt ?? []), host])];
    });
    return { ...answer(FIND_LIGHT_STATUS.FOUND, "There is a light at the address."), foundId: `wled:${host}` };
  },

  [LIGHTS_COMMANDS.ADD_LIGHT]: ({ foundId, brand, allowBoard, settings }) => add(foundId, brand, allowBoard, settings),

  [LIGHTS_COMMANDS.REPLACE_LIGHT]: ({ id, foundId, brand, allowBoard }) => replace(id, foundId, brand, allowBoard),

  [LIGHTS_COMMANDS.UPDATE_LIGHT]: ({ id, change }) => {
    const light = row(id);
    if (light === undefined) return answer(UPDATE_LIGHT_STATUS.NOT_FOUND, "There is no such light.");
    if (getWorld().persistFails) return answer(UPDATE_LIGHT_STATUS.NOT_SAVED, "The change was not saved.");
    const isHue = light.brand === LIGHT_BRAND.HUE;
    if (light.device) {
      const next = changedBrandRow(light, change);
      if ("refused" in next) return answer(UPDATE_LIGHT_STATUS.INVALID, "Not a field of this light.", next.refused);
      patchShellStateAsRust(next);
      return answer(UPDATE_LIGHT_STATUS.UPDATED, "The light was changed.");
    }
    const ofBrand = isBrandRow(light);
    const stray = Object.keys(change).find((field) => (ofBrand ? field !== "name" : (field === "afterOff") !== isHue));
    if (stray !== undefined) return answer(UPDATE_LIGHT_STATUS.INVALID, "Not a field of this light.", stray);
    if (ofBrand) {
      if (change.name !== undefined) patchShellStateAsRust({ lights: withBrandRow(getWorld().shellState, id, change.name) });
    } else if (!isHue) {
      patchShellStateAsRust({ ledStrips: strips().map((strip) => (strip.id === id ? changed(strip, change) : strip)) });
    } else if (change.afterOff === null) {
      removeShellStateKeys(["hueOffBehavior"]);
    } else if (change.afterOff !== undefined) {
      patchShellStateAsRust({ hueOffBehavior: change.afterOff });
    }
    return answer(UPDATE_LIGHT_STATUS.UPDATED, "The light was changed.");
  },

  [LIGHTS_COMMANDS.BLINK_LIGHT]: ({ id }) => {
    const light = row(id);
    if (light === undefined) return answer(BLINK_LIGHT_STATUS.NOT_FOUND, "There is no such light.");
    if (light.brand === LIGHT_BRAND.HUE) return answer(BLINK_LIGHT_STATUS.UNSUPPORTED, "Its lights blink one by one.");
    if (isTesting() || isSetOnScreen()) return answer(BLINK_LIGHT_STATUS.BUSY, "A test or what is set on the screen has the lights.");
    if (!isReachable(id)) {
      return answer(BLINK_LIGHT_STATUS.NOT_REACHED, "The light took no picture.");
    }
    return answer(BLINK_LIGHT_STATUS.BLINKED, "The light blinked.");
  },

  [LIGHTS_COMMANDS.BLINK_FOUND]: async ({ foundId }) => {
    const found = lightsSnapshot().found.find((each) => each.foundId === foundId);
    if (found === undefined) return answer(BLINK_LIGHT_STATUS.NOT_FOUND, "It is not there any more.");
    if (found.lightId !== null || brandById(foundId) === undefined) return answer(BLINK_LIGHT_STATUS.UNSUPPORTED, "It is a light already, or none that can blink before it is one.");
    await new Promise((done) => setTimeout(done, 1_500));
    return answer(BLINK_LIGHT_STATUS.BLINKED, "The light blinked.");
  },

  [LIGHTS_COMMANDS.OPEN_FIREWALL_SETTINGS]: () => answer(FIREWALL_SETTINGS_STATUS.OPENED, "The settings are open."),

  [LIGHTS_COMMANDS.RETRY_LIGHT]: ({ id }) => {
    const light = row(id);
    if (light === undefined) return answer(RETRY_LIGHT_STATUS.NOT_FOUND, "There is no such light.");
    if (!light.on || light.brand === null) return answer(RETRY_LIGHT_STATUS.SWITCHED_OFF, "The light is off.");
    // The try works, unless its cable is out: what the panel said of the light goes.
    if (light.state !== LIGHT_STATE.UNPLUGGED) {
      forgetWhatItSays(id);
      if (getWorld().telemetry.workerStopped) {
        mutate((w) => {
          w.telemetry.workerStopped = false;
        });
      }
      const strip = strips().find((saved) => saved.id === id);
      if (light.device) return answer(RETRY_LIGHT_STATUS.RETRYING, "The light is being tried again.");
      if (strip === undefined) restartHue();
      else if (connect(strip)) localOutputConnected();
    }
    return answer(RETRY_LIGHT_STATUS.RETRYING, "The light is being tried again.");
  },

  [LIGHTS_COMMANDS.FORGET_LIGHT]: ({ id }) => {
    const light = row(id);
    if (light === undefined) return answer(FORGET_LIGHT_STATUS.NOT_FOUND, "There is no such light.");
    if (isBrandRow(light)) {
      patchShellStateAsRust({ lights: withBrandRow(getWorld().shellState, id, undefined) });
      isForgotten(id);
      // The panel makes a lamp that does not answer any more.
      const owed = light.device !== null && light.state === LIGHT_STATE.SILENT;
      forgetWhatItSays(id);
      if (owed) return answer(FORGET_LIGHT_STATUS.PARTIAL, "The light is still being put back.", "light");
      return answer(FORGET_LIGHT_STATUS.FORGOTTEN, "The light was forgotten.");
    }
    const strip = strips().find((saved) => saved.id === id);
    if (strip === undefined) return answer(FORGET_LIGHT_STATUS.UNSUPPORTED, "The Hue Bridge is forgotten on its own page.");
    const left = strips().filter((saved) => saved.id !== id);
    patchShellStateAsRust({ ledStrips: left });
    if (letGo(strip)) dropLocalOutput("released");
    // No other one comes on for it: with none left on, the strips are off.
    if (!left.some((saved) => saved.transport !== null && saved.enabled)) turnStripsOff();
    forgetWhatItSays(id);
    return answer(FORGET_LIGHT_STATUS.FORGOTTEN, "The light was forgotten.");
  },

  [LIGHTS_COMMANDS.GET_LIGHT_BRANDS]: () => {
    const offered = lightsSnapshot().offered;
    return (Object.keys(lightBrands) as LightBrand[])
      .sort()
      .map((brand) => ({ brand, offered: offered.includes(brand), reachable: true, way: infoOf(brand).way }));
  },

  [LIGHTS_COMMANDS.PAIR_LIGHT]: async (of) => {
    const light = "id" in of ? row(of.id) : undefined;
    if ("id" in of && light === undefined) return answer(PAIR_LIGHT_STATUS.NOT_FOUND, "There is no such light.");
    const device = "id" in of ? brandsOf().devices.find(({ id }) => id === brandsOf().lights[of.id]?.device) : brandById(of.foundId)?.device;
    if ("foundId" in of && device === undefined && foundById(of.foundId) === undefined) {
      return answer(PAIR_LIGHT_STATUS.GONE, "The device is not there any more.");
    }
    if (device === undefined || infoOf(device.brand).way !== "button") return answer(PAIR_LIGHT_STATUS.UNSUPPORTED, "Such a light needs no key.");
    const came = await waitForThePress(device);
    if (came === "stopped") return answer(PAIR_LIGHT_STATUS.STOPPED, "Nobody waits for it.");
    if (came === "never") return answer(PAIR_LIGHT_STATUS.BUTTON_NOT_SEEN, "Nobody let the app in.", LIGHT_REASON.PRESS_BUTTON);
    if (came === "refused") return answer(PAIR_LIGHT_STATUS.REFUSED, "The light gives no key.", "Refused(403)");
    if (light) {
      patchShellStateAsRust({ lights: movedLight(light.id, { device, part: null }) });
      forgetWhatItSays(light.id);
    }
    return answer(PAIR_LIGHT_STATUS.PAIRED, "The light gave its key.");
  },

  [LIGHTS_COMMANDS.STOP_PAIRING]: () => {
    stopWaiting();
    return lightsSnapshot();
  },

  [LIGHTS_COMMANDS.REPORT_LIGHT]: ({ id, seen }) => {
    const light = row(id);
    if (!light?.device) return { ...answer(REPORT_LIGHT_STATUS.NOT_FOUND, "There is no such light of another brand."), text: null };
    const { model, shape, countFrom } = light.device;
    const text = [
      `Seen: ${seen}`,
      `Brand: ${infoOf(light.brand!).label}`,
      `Model: ${model ?? "-"}`,
      `Shape: ${shape ?? "-"}, zones: ${light.deviceZones ?? "-"}, counted by: ${countFrom ?? "-"}`,
      `State: ${light.state}, reason: ${light.reason ?? "-"}`,
      `Code: ${light.detail ?? "-"}, last trouble: -`,
      "LumaSync mock, windows",
      "Seconds since the start, and what happened:",
      "3 Opening",
      "4 opened: 12 zones, 40 ms",
      "4 Lit",
    ].join("\n");
    return { ...answer(REPORT_LIGHT_STATUS.REPORTED, "The report is ready."), text };
  },
} satisfies TypedHandlers;
