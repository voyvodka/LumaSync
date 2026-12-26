import type { TranslationKey } from "@/features/i18n/catalogue";
import { lightWhyOf } from "@/features/lights/model/lightState";
import { portOf, stripRows } from "@/features/lights/model/stripRows";
import { lightAdded } from "@/features/lights/state/lightAdded";
import { addFoundLight, askAddress, replaceLightDevice, retryOneLight } from "@/features/lights/state/lightCommands";
import { lightsStore } from "@/features/lights/state/lightsStore";
import { shellStore } from "@/features/persistence/shellStore";
import { stripsOf } from "@/features/strips/model/stripSelectors";
import {
  ADD_LIGHT_STATUS,
  FIND_LIGHT_STATUS,
  LIGHT_BRAND,
  LIGHT_STATE,
  REPLACE_LIGHT_STATUS,
  type AddLightStatusCode,
  type FindLightStatusCode,
  type LightDeviceResult,
  type LightId,
  type LightRow,
  type ReplaceLightStatusCode,
} from "@/shared/contracts/lights";
import { parseCommandError } from "@/shared/contracts/status";

import { markFirmwareAssumed } from "./assumedFirmware";
import { placeAdded, placeMoved } from "./roomRoster";

/** What stopped it, in one line, with the code behind it. */
export interface AddProblem {
  message: TranslationKey;
  code: string;
}

/** What became of it: the light to open, a line, or `null` when the question under what was found is next. */
export type AddOutcome =
  | { kind: "added" | "opened"; id: LightId }
  | { kind: "problem"; problem: AddProblem }
  | { kind: "asked" };

const COPY: Partial<Record<AddLightStatusCode | ReplaceLightStatusCode | FindLightStatusCode, TranslationKey>> = {
  [ADD_LIGHT_STATUS.ALREADY_ADDED]: "device:strip.add.already",
  [ADD_LIGHT_STATUS.GONE]: "device:strip.add.gone",
  [ADD_LIGHT_STATUS.LIMIT_REACHED]: "device:strip.add.tooMany",
  [ADD_LIGHT_STATUS.NOT_SAVED]: "device:strip.add.notSaved",
  [FIND_LIGHT_STATUS.ADDRESS_INVALID]: "device:page.wled.status.invalidIp",
  [FIND_LIGHT_STATUS.NO_ANSWER]: "device:page.wled.status.discoveryTimeout",
  [FIND_LIGHT_STATUS.OTHER_DEVICE]: "device:page.wled.status.protocolMismatch",
};

function problemOf(code: AddLightStatusCode | ReplaceLightStatusCode | FindLightStatusCode, message?: TranslationKey | null): AddOutcome {
  return { kind: "problem", problem: { message: message ?? COPY[code] ?? "device:strip.add.failed", code } };
}

function refused(result: LightDeviceResult<AddLightStatusCode | ReplaceLightStatusCode>): AddOutcome {
  const { status, reason } = result;
  if (status.code !== ADD_LIGHT_STATUS.NOT_OPENED) return problemOf(status.code);
  const outcome = problemOf(status.code, lightWhyOf({ state: LIGHT_STATE.BLOCKED, reason }));
  // The port's own code says more than that it did not open.
  return outcome.kind === "problem" && status.details ? { ...outcome, problem: { ...outcome.problem, code: status.details } } : outcome;
}

const rows = (): readonly LightRow[] => lightsStore.store.get().snapshot?.lights ?? [];
/** A controller that says nothing is taken for Adalight, which most ready-made ones run and which cannot answer. */
const saidNothing = ({ firmware, brand }: LightRow) => firmware === null && brand === LIGHT_BRAND.ADALIGHT;

/** Whether the light `id` ever ran on something: one that did keeps that under a controller that says nothing. */
async function hasFirmware(id: LightId): Promise<boolean> {
  const saved = stripsOf(await shellStore.load()).find((strip) => strip.id === id);
  return saved?.hardware.firmwareProfile !== undefined;
}

/** Whatever goes wrong comes back as a line: nothing here throws. */
async function told(what: string, attempt: () => Promise<AddOutcome>): Promise<AddOutcome> {
  try {
    return await attempt();
  } catch (error) {
    console.error(`[LumaSync] ${what} failed:`, error);
    const parsed = parseCommandError(error);
    return { kind: "problem", problem: { message: "device:strip.add.failed", code: parsed.code ?? parsed.message } };
  }
}

/** Makes what was found a light of its own. One that is a light already is opened. */
export function addFound(foundId: string): Promise<AddOutcome> {
  return told("adding the light", async () => {
    const before = rows();
    const result = await addFoundLight(foundId);
    const id = result.lightId;
    if (result.status.code === ADD_LIGHT_STATUS.ALREADY_ADDED && id !== null) return { kind: "opened", id };
    if (result.status.code !== ADD_LIGHT_STATUS.ADDED || id === null) return refused(result);
    const light = result.snapshot.lights.find((row) => row.id === id);
    const port = light ? portOf(light) : null;
    if (light && port !== null) {
      markFirmwareAssumed(port, saidNothing(light));
      await placeAdded(port, stripRows(before).length === 0);
    }
    lightAdded.emit({ id, before });
    return { kind: "added", id };
  });
}

/** Gives the light `id` what was found, in place of the device it had. */
export function moveOnto(id: LightId, foundId: string): Promise<AddOutcome> {
  return told("giving the light another device", async () => {
    const before = rows();
    const old = before.find((row) => row.id === id);
    const first = old?.brand === null && !(await hasFirmware(id));
    const result = await replaceLightDevice(id, foundId);
    if (result.status.code !== REPLACE_LIGHT_STATUS.REPLACED) return refused(result);
    const now = result.snapshot.lights.find((row) => row.id === id);
    const port = now ? portOf(now) : null;
    if (now && port !== null) {
      markFirmwareAssumed(port, first && saidNothing(now));
      const alone = stripRows(before).every((row) => row.id === id);
      await placeMoved(old ? portOf(old) : null, port, alone);
    }
    lightAdded.emit({ id, before });
    return { kind: "added", id };
  });
}

/** Asks the WLED device at `address`, and makes it a light, or the new device of `light`. */
export function addAt(address: string, light: LightId | null): Promise<AddOutcome> {
  return told("asking the address", async () => {
    const { status, foundId, snapshot } = await askAddress(LIGHT_BRAND.WLED, address);
    if (status.code !== FIND_LIGHT_STATUS.FOUND || foundId === null) return problemOf(status.code);
    const found = snapshot.found.find((each) => each.foundId === foundId);
    const own = found?.lightId ?? null;
    if (own !== null && light !== null && own !== light) return problemOf(ADD_LIGHT_STATUS.ALREADY_ADDED);
    if (own !== null) {
      // It answers where it was all along.
      await retryOneLight(own);
      return { kind: "opened", id: own };
    }
    if (light !== null) return moveOnto(light, foundId);
    return found?.maybeLightId != null ? { kind: "asked" } : addFound(foundId);
  });
}
