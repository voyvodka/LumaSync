import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { lightsStore } from "@/features/lights/state/lightsStore";
import { lightsNow, stripRow } from "@/test/lights";

import { useLightNames } from "../useLightNames";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: async () => () => {} }));

it("calls a strip after the first light that is saved on its port, as its switch does", () => {
  act(() => lightsStore.ingest(lightsNow(stripRow("lit", { id: "a", name: "Desk" }), stripRow("lit", { id: "b", name: "Shelf" }))));
  const { result } = renderHook(() => useLightNames(new Map()));
  expect(result.current.lightOf({ portName: "COM3" })).toBe("Desk");
  expect(result.current.lightOf({ lightId: "b", portName: "COM3" })).toBe("Shelf");
});
