import { FIXTURE_ORDER, type LampFamily } from "@/features/room-view/model/lampFamily";
import { DECOR_LIGHT_FIXTURES, type DecorLightFixture } from "@/shared/contracts/roomMap";

/** `floorLamp` as `floor_lamp`. */
export const lampWord = (family: LampFamily): string => family.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

const FAMILY_OF: ReadonlyMap<string, LampFamily> = new Map(FIXTURE_ORDER.map((family) => [lampWord(family), family]));
export const LAMP_WORDS: readonly string[] = [...FAMILY_OF.keys()];
export const lampFamilyOf = (word: string): LampFamily | undefined => FAMILY_OF.get(word);

const OF_THE_HOUSE: readonly DecorLightFixture[] = Object.values(DECOR_LIGHT_FIXTURES);
export const HOUSE_LIGHT_WORDS: readonly string[] = OF_THE_HOUSE.map(lampWord);
export const houseLightOf = (word: string): DecorLightFixture | undefined => OF_THE_HOUSE.find((fixture) => lampWord(fixture) === word);
