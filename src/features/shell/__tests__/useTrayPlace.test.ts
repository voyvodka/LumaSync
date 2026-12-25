import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { lightsOf } from "@/features/lights/model/lights";
import { SECTION_IDS, type TrayPlace } from "@/shared/contracts/shell";
import { hueRow, stripRow } from "@/test/lights";

import { createNavigationStore } from "../navigationStore";
import { goToTrayPlace, lightOnScreen, useTrayPlace } from "../useTrayPlace";

const press = vi.hoisted(() => ({ now: null as ((place: unknown) => void) | null }));
vi.mock("../trayPlaceEventsApi", () => ({
  listenTrayPlace: (handler: (place: unknown) => void) => {
    press.now = handler;
    return Promise.resolve(() => {
      press.now = null;
    });
  },
}));

const LIGHTS = lightsOf([stripRow("notConnected", { id: "desk" }), stripRow("noLeds", { id: "shelf" }), hueRow("unreachable")]);

const steps = () => {
  const taken: unknown[] = [];
  const goToSection = (...to: unknown[]) => Promise.resolve(void taken.push(to));
  const openLedSetup = (strip: string | null) => Promise.resolve(void taken.push(["led setup", strip]));
  return { taken, actions: { goToSection, openLedSetup } };
};

describe("goToTrayPlace", () => {
  it.each<[string, TrayPlace, unknown[]]>([
    ["a strip's own page", { place: "light", id: "desk" }, [SECTION_IDS.DEVICES, "strips", "desk"]],
    ["the Hue page", { place: "light", id: "hue" }, [SECTION_IDS.DEVICES, "hue"]],
    ["LED Setup on the strip that lacks it", { place: "light", id: "shelf" }, ["led setup", "shelf"]],
    ["Devices for a light that has gone since", { place: "light", id: "gone" }, [SECTION_IDS.DEVICES]],
    ["LED Setup, for the screen or a strip not saved yet", { place: "ledSetup" }, ["led setup", null]],
    ["Lights, for several", { place: "lights" }, [SECTION_IDS.LIGHTS]],
    ["Devices, to add one", { place: "addLight" }, [SECTION_IDS.DEVICES]],
  ])("leads to %s", async (_to, place, step) => {
    const { taken, actions } = steps();
    await goToTrayPlace(place, actions, LIGHTS);
    expect(taken).toEqual([step]);
  });
});

describe("useTrayPlace", () => {
  it("goes there when the tray's line is pressed, by the lights as they are then", async () => {
    const { taken, actions } = steps();
    const view = renderHook(({ lights }) => useTrayPlace(actions, lights), { initialProps: { lights: [] as typeof LIGHTS } });
    view.rerender({ lights: LIGHTS });
    press.now?.({ place: "light", id: "desk" });
    await waitFor(() => expect(taken).toEqual([[SECTION_IDS.DEVICES, "strips", "desk"]]));

    view.unmount();
    await waitFor(() => expect(press.now).toBeNull());
  });
});

describe("lightOnScreen", () => {
  it("names the light whose page is open, and none in compact or on another page", () => {
    const navigation = createNavigationStore();
    const shown = () => lightOnScreen(navigation.get(), LIGHTS);
    navigation.openSection(SECTION_IDS.DEVICES, "strips", "desk");
    navigation.setVisibleDeviceCategory("strips", "desk");
    expect(shown()).toBeNull();

    navigation.setUIMode("full");
    expect(shown()).toBe("desk");
    navigation.setVisibleDeviceCategory("hue");
    expect(shown()).toBe("hue");
    navigation.openLedSetup("shelf");
    expect(shown()).toBe("shelf");
    navigation.setActiveSection(SECTION_IDS.LIGHTS);
    expect(shown()).toBeNull();
  });
});
