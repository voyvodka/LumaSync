/**
 * The lights by id, read from the world and written into the same keys Rust writes. A change is taken as
 * it comes: what Rust refuses of one is in its own tests.
 */
import { FIRMWARE_PROFILE } from "../../src/shared/contracts/device";
import {
  BLINK_LIGHT_STATUS,
  FORGET_LIGHT_STATUS,
  LIGHT_BRAND,
  LIGHT_STATE,
  LIGHTS_COMMANDS,
  RETRY_LIGHT_STATUS,
  UPDATE_LIGHT_STATUS,
  type LightChange,
  type LightCommandResult,
  type LightRow,
} from "../../src/shared/contracts/lights";
import type { ShellState } from "../../src/shared/contracts/shell";
import type { LedStrip } from "../../src/shared/contracts/strips";
import { stripsOf } from "../../src/features/strips/model/stripSelectors";
import { forgetWhatItSays, isReachable, lightRows, lightsSnapshot } from "../lights";
import { getWorld, mutate } from "../state";
import { dropLocalOutput, isTesting, localOutputConnected } from "./lighting";
import { patchShellStateAsRust, removeShellStateKeys } from "./shell";
import { status } from "./status";
import type { TypedHandlers } from "./types";
import { isScenePlaying } from "./windowless";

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
  return next;
}

const strips = () => stripsOf(getWorld().shellState as ShellState);

function letGo(strip: LedStrip): void {
  const { serial, wled } = getWorld();
  const { transport } = strip;
  const held =
    transport?.kind === "serial" ? serial.connectedPort === transport.portName : wled.connectedHost === transport?.sink.ip;
  if (transport === null || !held) return;
  mutate((w) => {
    if (transport.kind === "serial") w.serial.connectedPort = null;
    else w.wled.connectedHost = null;
  });
  if (getWorld().serial.connectedPort === null && getWorld().wled.connectedHost === null) dropLocalOutput("released");
}

/** One try at a strip that is on. The world connects one output of each kind. */
function connect({ transport }: LedStrip): void {
  const { serial, wled } = getWorld();
  if (transport?.kind === "serial" && serial.connectedPort === null) {
    mutate((w) => {
      w.serial.connectedPort = transport.portName;
      w.serial.idleEntry = null;
    });
  } else if (transport?.kind === "wled" && wled.connectedHost === null && wled.devices.some(({ host }) => host === transport.sink.ip)) {
    mutate((w) => {
      w.wled.connectedHost = transport.sink.ip;
    });
  } else return;
  localOutputConnected();
}

export const lightsHandlers = {
  [LIGHTS_COMMANDS.GET_LIGHTS]: () => lightsSnapshot(),

  [LIGHTS_COMMANDS.UPDATE_LIGHT]: ({ id, change }) => {
    const light = row(id);
    if (light === undefined) return answer(UPDATE_LIGHT_STATUS.NOT_FOUND, "There is no such light.");
    const isHue = light.brand === LIGHT_BRAND.HUE;
    const stray = Object.keys(change).find((field) => (field === "afterOff") !== isHue);
    if (stray !== undefined) return answer(UPDATE_LIGHT_STATUS.INVALID, "Not a field of this light.", stray);
    if (!isHue) {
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
    if (isTesting() || isScenePlaying()) return answer(BLINK_LIGHT_STATUS.BUSY, "A test or a preview scene has the lights.");
    if (!isReachable(id)) {
      return answer(BLINK_LIGHT_STATUS.NOT_REACHED, "The light took no picture.");
    }
    return answer(BLINK_LIGHT_STATUS.BLINKED, "The light blinked.");
  },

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
      if (strip) connect(strip);
    }
    return answer(RETRY_LIGHT_STATUS.RETRYING, "The light is being tried again.");
  },

  [LIGHTS_COMMANDS.FORGET_LIGHT]: ({ id }) => {
    const light = row(id);
    if (light === undefined) return answer(FORGET_LIGHT_STATUS.NOT_FOUND, "There is no such light.");
    const strip = strips().find((saved) => saved.id === id);
    if (strip === undefined) return answer(FORGET_LIGHT_STATUS.UNSUPPORTED, "The Hue Bridge is forgotten on its own page.");
    const left = strips().filter((saved) => saved.id !== id);
    const standIn = left.some((saved) => saved.enabled) ? undefined : left[0]?.id;
    patchShellStateAsRust({ ledStrips: left.map((saved) => (saved.id === standIn ? { ...saved, enabled: true } : saved)) });
    letGo(strip);
    forgetWhatItSays(id);
    // Never tried while it was off, and on now.
    const untried = row(standIn ?? "")?.state === LIGHT_STATE.OPENING ? left.find((saved) => saved.id === standIn) : undefined;
    if (untried) connect(untried);
    return answer(FORGET_LIGHT_STATUS.FORGOTTEN, "The light was forgotten.");
  },
} satisfies TypedHandlers;
