import { useTranslation } from "react-i18next";

import type { AddNeed, AddOutcome } from "@/features/device/state/addLight";
import type { LightAdding } from "@/features/device/state/useLightAdding";
import { changeLight, takeBackLight } from "@/features/lights/state/lightCommands";
import { lightsStore } from "@/features/lights/state/lightsStore";
import { LIGHT_BRAND, UPDATE_LIGHT_STATUS, type FoundLight, type LightBrand, type LightId, type LightSettings } from "@/shared/contracts/lights";

import { LIST, NOBODY, NOTHING_TYPED, type DetailsStep, type Said, type SeenStep, type Step, type TypedLight } from "../model/addStep";
import { isTyped, type BrandTile } from "../model/brandCatalogue";
import { rowName } from "../model/foundRows";

const OWN_CABLE: readonly LightBrand[] = [LIGHT_BRAND.LUMASYNC, LIGHT_BRAND.ADALIGHT];

/** One of several lights on a device, with what was said of it. */
export interface ChosenPart {
  foundId: string;
  settings?: LightSettings;
}

async function saveSettings(id: LightId, settings: LightSettings): Promise<boolean> {
  try {
    return (await changeLight(id, { settings })) === UPDATE_LIGHT_STATUS.UPDATED;
  } catch (error) {
    console.error("[LumaSync] saving what was said of the light failed:", error);
    return false;
  }
}

interface BrandStepsInput {
  /** The light that is given another device; without one a new light is made. */
  into: LightId | undefined;
  adding: LightAdding;
  setStep: (step: Step) => void;
  /** A press on this one asks something first. */
  asksFirst: (found: FoundLight) => boolean;
  askForBridges: () => void;
  /** It is a light now, and was seen to be. */
  onLit: (id: LightId) => void;
}

/** What a light of another brand needs on its way into the list, one step at a time. */
export function useBrandSteps({ into, adding, setStep, asksFirst, askForBridges, onLit }: BrandStepsInput) {
  const { t } = useTranslation();

  /** The step for what a light needs first. */
  const askFor = (what: AddNeed, foundId: string, said?: Said) => {
    const device = lightsStore.store.get().snapshot?.found.find((each) => each.foundId === foundId);
    if (device === undefined) {
      setStep(LIST);
      return;
    }
    const brand = said?.brand ?? device.brands[0]!;
    const name = rowName({ kind: "light", key: foundId, found: device }, t);
    if (what === "pairing") setStep({ at: "pair", foundId, name, said });
    else if (what === "permission" || what === "firewall") setStep({ at: "permit", foundId, name, brand, isFirewall: what === "firewall", said });
    else if (what === "brand") setStep({ at: "brands", of: { foundId, tiles: device.brands.filter((each) => !OWN_CABLE.includes(each)) } });
    else setStep({ at: "details", brand, foundId, lacks: what, typed: NOTHING_TYPED, isDark: false });
  };

  /** Where an add leads, beside the page that `adding` opens by itself. */
  const follow = (outcome: AddOutcome | null, said?: Said, from: DetailsStep | null = null) => {
    if (outcome === null || outcome.kind === "problem") return;
    if (outcome.kind === "needs") {
      askFor(outcome.what, outcome.foundId, said);
      return;
    }
    if (outcome.kind === "parts") {
      // A light that is given another device takes one of them, from the list.
      setStep(into === undefined && outcome.parts.length > 0 ? { at: "parts", parts: outcome.parts } : LIST);
      return;
    }
    if (outcome.kind !== "added" || !outcome.unsure) {
      if (outcome.kind === "added") onLit(outcome.id);
      setStep(LIST);
      return;
    }
    const brand = lightsStore.store.get().snapshot?.lights.find(({ id }) => id === outcome.id)?.brand;
    if (brand) setStep({ at: "seen", id: outcome.id, brand, from });
  };

  const lightIt = async (foundId: string, said?: Said): Promise<AddOutcome | null> => {
    const working = into !== undefined ? adding.move(into, foundId) : said === undefined ? adding.add(foundId) : adding.add(foundId, undefined, said);
    const outcome = await working;
    follow(outcome, said);
    return outcome;
  };

  const askAddress = (brand: LightBrand) => setStep({ at: "details", brand, foundId: null, lacks: null, typed: NOTHING_TYPED, isDark: false });

  /** What the user said of a light that cannot. Comes back with a line when it led nowhere. */
  const askDetails = async (details: DetailsStep, typed: TypedLight, settings: LightSettings): Promise<string | null> => {
    const said = { brand: details.brand, settings };
    // Rust takes a replaced light's count from its row, and asks only where that has none.
    if (details.foundId !== null && into !== undefined && !(await saveSettings(into, settings))) return t("device:light.notSaved");
    const working =
      details.foundId === null
        ? adding.addAt(typed.address, into ?? null, { ...said, asksFirst })
        : into === undefined
          ? adding.add(details.foundId, undefined, said)
          : adding.move(into, details.foundId);
    const outcome = await working;
    if (outcome?.kind === "problem") {
      const { message, code } = outcome.problem;
      return t(NOBODY.includes(code) ? "setup:address.nobody" : message);
    }
    follow(outcome, said, { ...details, typed });
    return null;
  };

  /** A light nobody saw is no light: it leaves the list, and what was said of it is asked again. Comes back with a line
   *  when it is still there. */
  const answerSeen = async ({ id, brand, from }: SeenStep, isLit: boolean, there: readonly string[]): Promise<string | null> => {
    if (isLit) {
      onLit(id);
      setStep(LIST);
      adding.done(id);
      return null;
    }
    // The first start's page goes as soon as no step holds it and there is a light: this one has to be gone by then.
    if (!(await takeBackLight(id))) return t("device:strip.forgetLightFailed");
    setStep(from === null ? { at: "brand", tile: brand, since: there } : { ...from, isDark: true });
    return null;
  };

  /** A brand whose light is not in the list. `there`: what is, by now. */
  const pick = (tile: BrandTile, there: readonly string[]) => {
    if (tile === LIGHT_BRAND.HUE) askForBridges();
    if (isTyped(tile)) askAddress(tile);
    else setStep({ at: "brand", tile, since: there });
  };

  /** The brand of a device that several share. */
  const pickFor = (foundId: string, tile: BrandTile) => {
    // Why it failed stands on its row.
    if (tile !== "usb") void lightIt(foundId, { brand: tile }).then((outcome) => outcome?.kind === "problem" && setStep(LIST));
  };

  /** All that were chosen of one device, one after another. What fails stays on the page, with why. */
  const lightParts = async (chosen: readonly ChosenPart[]) => {
    let isWhole = true;
    for (const { foundId, settings } of chosen) {
      const outcome = await (settings === undefined ? adding.add(foundId) : adding.add(foundId, undefined, { settings }));
      if (outcome?.kind === "added") onLit(outcome.id);
      else if (outcome?.kind !== "opened") isWhole = false;
    }
    if (isWhole) setStep(LIST);
  };

  return { askFor, follow, lightIt, lightParts, askAddress, askDetails, answerSeen, pick, pickFor };
}
