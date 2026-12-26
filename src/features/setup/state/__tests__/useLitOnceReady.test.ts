import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { lightAdded } from "@/features/lights/state/lightAdded";
import { lightsStore } from "@/features/lights/state/lightsStore";
import { LAYOUT, brandRow, hueRow, lightsNow, stripRow } from "@/test/lights";

import { forgetPressedLight, useLitOnceReady } from "../useLitOnceReady";

vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));

const bare = stripRow("ready", { id: "tv", layout: null, reason: "setZoneCount" });
const laidOut = { ...bare, layout: LAYOUT };
const opening = stripRow("connecting", { id: "tv", layout: null });
const listed = (...rows: Parameters<typeof lightsNow>) => act(() => void lightsStore.ingest(lightsNow(...rows)));
const added = () => act(() => lightAdded.emit({ id: "tv" }));
const turnOn = vi.fn<() => void>();
const mount = (lightsOff = true) => renderHook((props: { off: boolean; asked: number }) => useLitOnceReady({ lightsOff: props.off, turnOn, lastOutcome: { requestId: props.asked, kind: "off" } }), {
    initialProps: { off: lightsOff, asked: 1 },
  });

beforeEach(() => {
  turnOn.mockClear();
  listed();
});

it("lights a new strip at once, before its LEDs are set up, and once", () => {
  mount();
  listed(bare);
  added();
  expect(turnOn).toHaveBeenCalledTimes(1);
  listed({ ...bare, name: "TV" });
  listed(laidOut);
  expect(turnOn).toHaveBeenCalledTimes(1);
});

it.each([
  ["with no layout yet", bare],
  ["with the layout it was given meanwhile", laidOut],
])("lights one that is still being opened as soon as it is there, %s", (_how, there) => {
  mount();
  listed(opening);
  added();
  expect(turnOn).not.toHaveBeenCalled();
  listed(there);
  expect(turnOn).toHaveBeenCalledTimes(1);
});

it("lights a light of another brand at once: it has no layout to wait for", () => {
  mount();
  listed(brandRow("ready", { id: "tv", on: true }));
  added();
  expect(turnOn).toHaveBeenCalledTimes(1);
});

it("leaves a running mode, which the strip joins by itself", () => {
  mount(false);
  listed(bare);
  added();
  expect(turnOn).not.toHaveBeenCalled();
});

it.each([
  ["Off over lights that are off, in the tray say", (view: ReturnType<typeof mount>) => view.rerender({ off: true, asked: 2 })],
  ["its own switch", () => listed(hueRow("off"))],
  ["Stop on its page", () => act(forgetPressedLight)],
])("leaves Hue dark after %s", (_what, turnOff) => {
  const view = mount();
  listed(hueRow("connecting"));
  act(() => lightAdded.emit({ id: "hue" }));
  turnOff(view);
  listed(hueRow("connecting"));
  listed(hueRow("ready"));
  expect(turnOn).not.toHaveBeenCalled();
  // The next press starts anew, with the switch still off.
  listed(hueRow("off"));
  act(() => lightAdded.emit({ id: "hue" }));
  listed(hueRow("ready"));
  expect(turnOn).toHaveBeenCalledTimes(1);
});

// Its area is saved and read after the press, and its switch goes on with that.
it("lights Hue once its area can be lit", () => {
  mount();
  listed(hueRow("noLights", { on: false }));
  act(() => lightAdded.emit({ id: "hue" }));
  listed(hueRow("off"));
  listed(hueRow("connecting"));
  expect(turnOn).not.toHaveBeenCalled();
  listed(hueRow("ready"));
  expect(turnOn).toHaveBeenCalledTimes(1);
  listed(hueRow("noLights"));
  listed(hueRow("ready"));
  expect(turnOn).toHaveBeenCalledTimes(1);
});

it.each([
  ["Hue", "hue", hueRow("unreachable"), hueRow("ready")],
  ["strip", "tv", opening, bare],
])("does not light a %s that comes back long after the press", (_light, id, away, back) => {
  vi.useFakeTimers();
  mount();
  listed(away);
  act(() => lightAdded.emit({ id }));
  act(() => vi.advanceTimersByTime(60_000));
  listed(back);
  expect(turnOn).not.toHaveBeenCalled();
  vi.useRealTimers();
});

// The wish outlived it, and saving a layout weeks later lit the room.
it("gives way to an Off by hand after the press", () => {
  const view = mount(false);
  listed(opening);
  added();
  view.rerender({ off: true, asked: 1 });
  listed(bare);
  expect(turnOn).not.toHaveBeenCalled();
});

// A layout made for any other strip, or for this one weeks later, is no press.
it("does nothing for a strip nobody added now, or one that had its layout", () => {
  mount();
  listed(bare);
  listed(laidOut);
  added();
  expect(turnOn).not.toHaveBeenCalled();
  listed();
  listed(laidOut);
  expect(turnOn).not.toHaveBeenCalled();
});

// "Connect" gives a listed strip another controller. One with no layout counted as new, and the room came on after Off.
it.each([
  ["on", bare],
  ["switched off, and on again within the minute", stripRow("off", { id: "tv", layout: null })],
])("leaves the lights off when a strip that is %s only gets another controller", (_how, strip) => {
  mount();
  listed(strip);
  act(() => lightAdded.emit({ id: "tv", replaced: true }));
  listed(bare);
  expect(turnOn).not.toHaveBeenCalled();
});
