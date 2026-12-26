import type { TranslationKey } from "@/features/i18n/catalogue";
import { LIGHT_VIEW, lightViewOf, lightWhyOf } from "@/features/lights/model/lightState";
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
  LIGHT_REASON,
  LIGHT_STATE,
  REPLACE_LIGHT_STATUS,
  type AddLightStatusCode,
  type FindLightStatusCode,
  type FoundLight,
  type LightBrand,
  type LightDeviceResult,
  type LightId,
  type LightRow,
  type LightSettings,
  type ReplaceLightStatusCode,
} from "@/shared/contracts/lights";
import { parseCommandError } from "@/shared/contracts/status";

import { markFirmwareAssumed } from "./assumedFirmware";
import { placeAdded, placeMoved, placeOffPort } from "./roomRoster";

/** What stopped it: how the light is in a word, why in one line, and the code behind it. */
export interface AddProblem {
  word: TranslationKey;
  message: TranslationKey;
  code: string;
}

/** What the user has to say or do first: a number of zones, a universe, which of several brands it is, its button, a
 *  setting in its maker's app, or a word to Windows' firewall. */
export type AddNeed = "zones" | "universe" | "brand" | "pairing" | "permission" | "firewall";

/** What became of it: the light to open, a line, what it needs first, or `asked` when the question under what was
 *  found is next. */
export type AddOutcome =
  /** `unsure`: it never says that a picture came, so only the user can. */
  | { kind: "added"; id: LightId; unsure?: true }
  | { kind: "opened"; id: LightId }
  | { kind: "needs"; what: AddNeed; foundId: string }
  /** It has several lights, which stand in the list in its place now: `parts`, by their `foundId`. */
  | { kind: "parts"; parts: readonly string[] }
  | { kind: "problem"; problem: AddProblem }
  | { kind: "asked" };

const COPY: Partial<Record<AddLightStatusCode | ReplaceLightStatusCode | FindLightStatusCode, TranslationKey>> = {
  [ADD_LIGHT_STATUS.ALREADY_ADDED]: "device:strip.add.already",
  [ADD_LIGHT_STATUS.GONE]: "device:strip.add.gone",
  [ADD_LIGHT_STATUS.LIMIT_REACHED]: "device:strip.add.tooMany",
  [ADD_LIGHT_STATUS.NOT_SAVED]: "device:strip.add.notSaved",
  [ADD_LIGHT_STATUS.NEEDS_SETTING]: "device:strip.add.needsSetting",
  [ADD_LIGHT_STATUS.SECRET_NOT_SAVED]: "device:strip.add.keyNotSaved",
  [FIND_LIGHT_STATUS.ADDRESS_INVALID]: "device:page.wled.status.invalidIp",
  [FIND_LIGHT_STATUS.NO_ANSWER]: "device:page.wled.status.discoveryTimeout",
  [FIND_LIGHT_STATUS.OTHER_DEVICE]: "device:page.wled.status.protocolMismatch",
};

const NOT_ADDED = "setup:notAdded" satisfies TranslationKey;

function problemOf(code: AddLightStatusCode | ReplaceLightStatusCode | FindLightStatusCode): AddOutcome {
  return { kind: "problem", problem: { word: NOT_ADDED, message: COPY[code] ?? "device:strip.add.failed", code } };
}

const NEEDS: readonly string[] = ["zones", "universe", "brand"] satisfies AddNeed[];

function refused(result: LightDeviceResult<AddLightStatusCode | ReplaceLightStatusCode>, foundId: string, before: readonly FoundLight[]): AddOutcome {
  const { status, reason } = result;
  if (status.code === ADD_LIGHT_STATUS.HAS_PARTS) {
    const isNew = (each: FoundLight) => each.part !== null && before.every((other) => other.foundId !== each.foundId);
    return { kind: "parts", parts: result.snapshot.found.filter(isNew).map((each) => each.foundId) };
  }
  if (status.code === ADD_LIGHT_STATUS.NEEDS_SETTING && NEEDS.includes(status.details ?? "")) {
    return { kind: "needs", what: status.details as AddNeed, foundId };
  }
  if (status.code === ADD_LIGHT_STATUS.NOT_OPENED && reason === LIGHT_REASON.NEEDS_PAIRING) return { kind: "needs", what: "pairing", foundId };
  if (status.code === ADD_LIGHT_STATUS.NOT_OPENED && reason === LIGHT_REASON.ALLOW_LOCAL_CONTROL) return { kind: "needs", what: "permission", foundId };
  if (status.code === ADD_LIGHT_STATUS.NOT_OPENED && reason === LIGHT_REASON.ALLOW_IN_FIREWALL) return { kind: "needs", what: "firewall", foundId };
  if (status.code !== ADD_LIGHT_STATUS.NOT_OPENED) return problemOf(status.code);
  const standing = { brand: null, on: true, state: LIGHT_STATE.BLOCKED, reason };
  // With what to do about it: nobody meets this but on Linux.
  const why = reason === LIGHT_REASON.PERMISSION_DENIED ? "device:healthCheck.serialHealthCodes.CONNECT_PERMISSION_DENIED.hint" : lightWhyOf(standing);
  return {
    kind: "problem",
    problem: {
      word: reason === null ? LIGHT_VIEW.openFailed.word : lightViewOf(standing).word,
      message: why ?? "device:strip.add.failed",
      // The port's own code says more than that it did not open.
      code: status.details || status.code,
    },
  };
}

const rows = (): readonly LightRow[] => lightsStore.store.get().snapshot?.lights ?? [];
const foundNow = (): readonly FoundLight[] => lightsStore.store.get().snapshot?.found ?? [];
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
    return { kind: "problem", problem: { word: NOT_ADDED, message: "device:strip.add.failed", code: parsed.code ?? parsed.message } };
  }
}

/** Makes what was found a light of its own. One that is a light already is opened. */
export function addFound(...device: Parameters<typeof addFoundLight>): Promise<AddOutcome> {
  return told("adding the light", async () => {
    const before = rows();
    const there = foundNow();
    const result = await addFoundLight(...device);
    const id = result.lightId;
    if (result.status.code === ADD_LIGHT_STATUS.ALREADY_ADDED && id !== null) return { kind: "opened", id };
    if (result.status.code !== ADD_LIGHT_STATUS.ADDED || id === null) return refused(result, device[0], there);
    const light = result.snapshot.lights.find((row) => row.id === id);
    const port = light ? portOf(light) : null;
    if (light && port !== null) {
      markFirmwareAssumed(port, saidNothing(light));
      await placeAdded(port, stripRows(before).length === 0);
    }
    lightAdded.emit({ id });
    return light?.device?.confirmed === false ? { kind: "added", id, unsure: true } : { kind: "added", id };
  });
}

/** Gives the light `id` what was found, in place of the device it had. */
export function moveOnto(...given: Parameters<typeof replaceLightDevice>): Promise<AddOutcome> {
  const [id] = given;
  return told("giving the light another device", async () => {
    const before = rows();
    const old = before.find((row) => row.id === id);
    const first = old?.brand === null && !(await hasFirmware(id));
    const there = foundNow();
    const result = await replaceLightDevice(...given);
    if (result.status.code !== REPLACE_LIGHT_STATUS.REPLACED) return refused(result, given[1], there);
    const now = result.snapshot.lights.find((row) => row.id === id);
    const port = now ? portOf(now) : null;
    const from = old ? portOf(old) : null;
    if (now && port === null && from !== null) await placeOffPort(from, id);
    if (now && port !== null) {
      markFirmwareAssumed(port, first && saidNothing(now));
      const alone = stripRows(before).every((row) => row.id === id);
      await placeMoved(from, port, alone);
    }
    lightAdded.emit({ id, replaced: old !== undefined && old.brand !== null });
    return { kind: "added", id };
  });
}

interface Typed {
  /** `undefined`: whoever is there. */
  brand?: LightBrand;
  settings?: LightSettings;
  /** One that this is about stays among what was found, whose press puts the question. */
  asksFirst?: (found: FoundLight) => boolean;
}

/** Asks what is at `address`, and makes it a light, or the new device of `light`. */
export function addAt(address: string, light: LightId | null, { brand, settings, asksFirst = () => false }: Typed = {}): Promise<AddOutcome> {
  return told("asking the address", async () => {
    const { status, foundId, snapshot } = await askAddress(brand, address, settings);
    if (status.code !== FIND_LIGHT_STATUS.FOUND || foundId === null) return problemOf(status.code);
    const found = snapshot.found.find((each) => each.foundId === foundId);
    const own = found?.lightId ?? null;
    if (own !== null && light !== null && own !== light) return problemOf(ADD_LIGHT_STATUS.ALREADY_ADDED);
    if (own !== null) {
      // It answers where it was all along.
      await retryOneLight(own);
      return { kind: "opened", id: own };
    }
    if (found !== undefined && asksFirst(found)) return { kind: "asked" };
    // A light that is given another device has its count.
    if (found?.needs && (light === null || found.needs !== "zones")) return { kind: "needs", what: found.needs, foundId };
    if (light !== null) return moveOnto(light, foundId);
    return found?.maybeLightId != null ? { kind: "asked" } : addFound(foundId);
  });
}
