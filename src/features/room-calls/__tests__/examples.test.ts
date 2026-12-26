// Whole calls with their whole answers, as another program would keep them to test itself against. A word that begins
// with `$` stands for one that the app makes up: it is learned where it is first answered, and said back in later calls.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { initI18n } from "@/features/i18n/i18n";
import type { OutsideRequest } from "@/shared/contracts/lightingRuntime";
import { hueRow, lightsNow, stripRow } from "@/test/lights";
import { put } from "@/test/storedFile";

import { answerCall } from "../answerCall";
import { AREA, LAMP_KEY, stored } from "./fixtures/rooms";
import { does, double, play } from "./lightsDouble";
import { __forgetLastChange } from "../state/askLights";

vi.mock("@/features/persistence/shellStore", async () => ({ shellStore: (await import("@/test/storedFile")).shellStore }));
vi.mock("@/features/hue/hueOnboardingApi", async (load) => ({
  ...(await load<object>()),
  getHueAreaChannels: async () => ({ status: { code: "HUE_AREA_CHANNELS_OK", message: "", details: null }, areaId: AREA, channels: [{ index: 0, channelId: 0, lightKey: LAMP_KEY, lightIds: ["light-1"], positionX: 0, positionY: 0, positionZ: 0 }] }),
  getHueLightNames: async () => ({ status: { code: "HUE_LIGHT_NAMES_OK", message: "", details: null }, lights: [{ id: "light-1", name: "Hue floor", archetype: "floor_shade" }] }),
}));
vi.mock("@/features/lights/lightsApi", async (load) => ({
  ...(await load<object>()),
  getLights: async () => lightsNow(...double.rows),
}));
vi.mock("@/features/mode/modeApi", async (load) => ({ ...(await load<object>()), getLightingRuntime: async () => double.runs, setLightsFromOutside: (request: OutsideRequest) => does(request) }));
vi.mock("@/features/mode/lightingRuntimeEventsApi", () => ({ listenLightingRuntime: async () => () => {} }));

interface Example {
  about: string;
  steps: ({ ask: { id: number } } | { answer: unknown })[];
}

const FOLDER = join("src", "features", "room-calls", "__tests__", "examples");
const examples = readdirSync(FOLDER).map((name) => [name, JSON.parse(readFileSync(join(FOLDER, name), "utf8")) as Example] as const);

const isLabel = (value: unknown): value is string => typeof value === "string" && value.startsWith("$");

/** `said` with the words that `wanted` has a label for put in their place, each learned the first time. */
function labelled(said: unknown, wanted: unknown, known: Map<string, string>): unknown {
  if (isLabel(wanted) && typeof said === "string") {
    if (!known.has(wanted)) known.set(wanted, said);
    return known.get(wanted) === said ? wanted : said;
  }
  if (Array.isArray(said) && Array.isArray(wanted)) return said.map((one, i) => labelled(one, wanted[i], known));
  if (typeof said !== "object" || said === null || typeof wanted !== "object" || wanted === null) return said;
  return Object.fromEntries(Object.entries(said).map(([key, one]) => [key, labelled(one, (wanted as Record<string, unknown>)[key], known)]));
}

const inWords = (asked: unknown, known: ReadonlyMap<string, string>): string => JSON.stringify(asked, (_key, value: unknown) => (isLabel(value) ? (known.get(value) ?? value) : value));

/** How long after the answer before it a call is asked, where that is told by its answer. */
const AFTER_MS: Readonly<Record<string, readonly number[]>> = { "lights-set.json": [0, 2000, 600] };

describe("the example calls", () => {
  beforeAll(() => initI18n("en"));
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(examples)("%s", async (name, { steps }) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    put(stored());
    play({ kind: "ambilight" });
    double.rows = [stripRow("lit", { id: "strip-a41", name: "Behind the TV" }), hueRow("lit"), stripRow("unreachable", { id: "strip-c90", name: "Shelf", brand: "wled" })];
    __forgetLastChange();
    vi.useFakeTimers({ toFake: ["Date"] });
    const waits = [...(AFTER_MS[name] ?? [])];
    const known = new Map<string, string>();
    let said: unknown;
    for (const step of steps) {
      if ("ask" in step) vi.setSystemTime(Date.now() + (waits.shift() ?? 0));
      if ("ask" in step) said = JSON.parse((await answerCall(inWords(step.ask, known)))!);
      else expect(labelled(said, step.answer, known)).toEqual(step.answer);
    }
  });
});
