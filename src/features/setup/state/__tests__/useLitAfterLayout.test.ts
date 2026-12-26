import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { lightAdded } from "@/features/lights/state/lightAdded";
import { lightsStore } from "@/features/lights/state/lightsStore";
import { LAYOUT, lightsNow, stripRow } from "@/test/lights";

import { useLitAfterLayout } from "../useLitAfterLayout";

vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));

const bare = stripRow("noLeds", { id: "tv", layout: null });
const laidOut = { ...bare, layout: LAYOUT };
const listed = (...rows: Parameters<typeof lightsNow>) => act(() => void lightsStore.ingest(lightsNow(...rows)));
const added = () => act(() => lightAdded.emit({ id: "tv" }));
const turnOn = vi.fn<() => void>();
const mount = (lightsOff = true) => renderHook((off: boolean) => useLitAfterLayout({ lightsOff: off, turnOn }), { initialProps: lightsOff });

beforeEach(() => {
  turnOn.mockClear();
  listed();
});

it("answers the press on a strip once its LEDs are set up, and once", () => {
  mount();
  listed(bare);
  added();
  expect(turnOn).not.toHaveBeenCalled();
  listed(laidOut);
  expect(turnOn).toHaveBeenCalledTimes(1);
  listed({ ...laidOut, name: "TV" });
  expect(turnOn).toHaveBeenCalledTimes(1);
});

it("leaves a running mode, which the strip joins by itself", () => {
  mount(false);
  listed(bare);
  added();
  listed(laidOut);
  expect(turnOn).not.toHaveBeenCalled();
});

// The wish outlived it, and saving a layout weeks later lit the room.
it("gives way to an Off by hand after the press", () => {
  const view = mount(false);
  listed(bare);
  added();
  view.rerender(true);
  listed(laidOut);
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
