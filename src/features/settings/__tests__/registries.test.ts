import { describe, expect, it, vi } from "vitest";

import { SECTION_IDS, type SectionId } from "@/shared/contracts/shell";
import type { Equals } from "@/test/typeEquals";

vi.mock("@/features/hue/useHueOnboarding", () => ({ useHueOnboarding: () => ({}) }));

import { SECTION_REGISTRY, type SectionEntry } from "../SettingsLayout";

describe("SECTION_REGISTRY", () => {
  it("has exactly one panel per section", () => {
    const covered: Equals<keyof typeof SECTION_REGISTRY, SectionId> = true;
    expect(covered).toBe(true);
    expect(Object.keys(SECTION_REGISTRY).sort()).toEqual(Object.values(SECTION_IDS).sort());
  });

  it("does not compile with a section missing", () => {
    const { [SECTION_IDS.ROOM_MAP]: _roomMap, ...withoutRoomMap } = SECTION_REGISTRY;
    // @ts-expect-error — the room map would have no panel.
    const incomplete = withoutRoomMap satisfies Record<SectionId, SectionEntry>;
    expect(Object.keys(incomplete)).not.toContain(SECTION_IDS.ROOM_MAP);
  });
});
