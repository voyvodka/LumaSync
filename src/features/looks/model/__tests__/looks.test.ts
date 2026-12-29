import { describe, expect, it } from "vitest";

import { HUE_FIXTURES } from "@/shared/contracts/roomMap";
import cases from "@/shared/contracts/__tests__/fixtures/lightLooks.json";
import deviceModels from "@/shared/contracts/deviceModels.json";

import { knownLook } from "../knownLook";
import { type LookFacts, lookOf } from "../lookFacts";

const light = (facts: Partial<LookFacts>): LookFacts => ({ brand: "lamp_array", look: null, partKind: null, usb: null, model: null, names: [], ...facts });
const said = (facts: Partial<LookFacts>) => lookOf(light(facts), knownLook);

describe("what a light is", () => {
  it("goes by the user, then the device, then its number, its model and a plain word, and claims nothing else", () => {
    const names = ["Corsair K70 RGB TKL"];
    expect(said({ look: "mousePad", partKind: "headset", names }).look).toBe("mousePad");
    expect(said({ partKind: "headset", names }).look).toBe("headset");
    // What it says is one word, and its model says which of them.
    expect(said({ partKind: "keyboard", names }).look).toBe("keyboardCompact");
    expect(said({ usb: { vid: 0x054c, pid: 0x0ce6 }, names: ["Wireless Keyboard"] }).look).toBe("gamepad");
    expect(said({ names }).look).toBe("keyboardCompact");
    expect(said({ names: ["Corsair K70 RGB PRO"] }).look).toBe("keyboard");
    expect(said({ names: ["RGB Gaming Mouse Pad"] }).look).toBe("mousePad");
    expect(said({ names: ["USB Lighting Controller"] })).toEqual({ look: "deskDevice", isGuess: true });
    // A name that is an everyday word is only its maker's.
    expect(said({ names: ["Viper RGB"] }).isGuess).toBe(true);
    expect(said({ names: ["Razer Viper Ultimate"] }).look).toBe("mouse");
    expect(said({ names: ["Virtuoso"] }).isGuess).toBe(true);
    // What charges a mouse is none.
    expect(said({ names: ["Razer Mouse Dock Pro"] }).isGuess).toBe(true);
  });

  it("knows a lamp by its maker's code and leaves the rest to its brand", () => {
    expect(said({ brand: "govee", model: "H6076" }).look).toBe("signe");
    expect(said({ brand: "govee", model: "H9999" })).toEqual({ look: "lightstrip", isGuess: true });
    expect(said({ brand: "nanoleaf", model: "NL29" }).look).toBe("squarePanels");
    expect(said({ brand: "lifx", model: "31" }).look).toBe("lightstrip");
    expect(said({ brand: "lifx", model: "317" }).look).toBe("bulb");
    // The user named it by where it hangs.
    expect(said({ brand: "twinkly", names: ["Speaker left"] }).look).toBe("lightstrip");
    expect(said({ brand: "wiz", model: "ESP01_SHRGB1C_31", names: ["Kitchen"] })).toEqual({ look: "bulb", isGuess: false });
  });

  it.each(cases)("is for $brand $name $model $partKind what Rust has it for", ({ brand, name, model, partKind, look, isGuess }) => {
    expect(said({ brand, model, partKind, names: name === null ? [] : [name] } as Partial<LookFacts>)).toEqual({ look, isGuess });
  });

  it("names only looks there are", () => {
    const { usb, codes, devices, words } = deviceModels;
    const named = [...Object.values(usb), ...[codes, devices].flatMap((all) => Object.values(all).flatMap(Object.keys)), ...words.map(([look]) => look)];
    expect(named.filter((look) => !(Object.values(HUE_FIXTURES) as unknown[]).includes(look))).toEqual([]);
  });
});
