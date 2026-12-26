import { act, fireEvent, screen } from "@testing-library/react";
import { useMemo } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { hueState, noBridge } from "@/features/hue/ui/__tests__/hueFixture";
import type * as lightsApi from "@/features/lights/lightsApi";
import { lightsOf } from "@/features/lights/model/lights";
import { LightsProvider } from "@/features/lights/state/lights";
import { lightsStore, sameRows, useLightRows } from "@/features/lights/state/lightsStore";
import type { FoundLight, LightRow } from "@/shared/contracts/lights";
import { SECTION_IDS } from "@/shared/contracts/shell";
import { brandRow, foundWled, lightsFound } from "@/test/lights";
import { renderWithShellStores } from "@/test/shellProviders";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const api = vi.hoisted(() => ({
  addLight: vi.fn<typeof lightsApi.addLight>(),
  blinkLight: vi.fn<typeof lightsApi.blinkLight>(),
  findLightAt: vi.fn<typeof lightsApi.findLightAt>(),
  forgetLight: vi.fn<typeof lightsApi.forgetLight>(),
  getLightBrands: vi.fn<typeof lightsApi.getLightBrands>(),
  startLightSearch: vi.fn<typeof lightsApi.startLightSearch>(),
  stopLightSearch: vi.fn<typeof lightsApi.stopLightSearch>(),
}));
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}), ...api }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));
vi.mock("@/features/hue/useHueOnboarding", () => ({ useHueOnboarding: () => hueState({ ...noBridge, credentials: null, bridges: [], discover: async () => {} }) }));
vi.mock("@/features/device/useSerialPorts", () => ({ useSerialPorts: () => ({ ports: [] }) }));
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: { load: () => Promise.resolve({}), save: () => Promise.resolve(), onSaved: () => () => {} },
}));
vi.mock("@/features/shell/windowVisibilityApi", () => ({ getMainWindowVisibility: () => Promise.resolve({ visible: true }) }));
vi.mock("@/features/shell/windowVisibilityEventsApi", () => ({ listenMainWindowVisibility: () => Promise.resolve(() => {}) }));
vi.mock("@/features/lights/ui/LightsPage", () => ({ LightsPage: () => <p data-testid="lights-page" /> }));

import { SettingsLayout } from "../SettingsLayout";

const BOX = foundWled("10.0.0.9", { foundId: "ddp:1", brands: ["ddp"], deviceName: null });
const DARK = brandRow("ready", {
  id: "new",
  brand: "ddp",
  on: true,
  device: { called: "DDP", partKind: null, model: null, shape: "chain", sides: null, settings: {}, counts: [], countFrom: "user", hint: null, confirmed: false, colorOrder: null },
});

const everyRow = (rows: readonly LightRow[] | null) => rows;
/** The lights as the list has them, which the app hands to its layout. */
function Shell() {
  const rows = useLightRows(everyRow, sameRows);
  const lights = useMemo(() => lightsOf(rows ?? []), [rows]);
  return (
    <LightsProvider lights={lights}>
      <SettingsLayout />
    </LightsProvider>
  );
}

afterEach(() => vi.useRealTimers());

it("the first light that stayed dark leaves the list before its page asks again, with what was typed", async () => {
  let there: { found: FoundLight[]; lights: LightRow[] } = { found: [], lights: [] };
  const says = <T extends string>(code: T) => ({ status: { code, message: "", details: null }, snapshot: { ...lightsFound(there.found, there.lights), offered: ["ddp" as const] } });
  const now = () => says("").snapshot;
  api.getLightBrands.mockResolvedValue([{ brand: "ddp", offered: true, reachable: true, way: "address" }]);
  api.startLightSearch.mockImplementation(async () => now());
  api.stopLightSearch.mockImplementation(async () => now());
  api.blinkLight.mockImplementation(async () => says("LIGHT_BLINKED"));
  api.findLightAt.mockImplementation(async () => {
    there = { ...there, found: [BOX] };
    return { ...says("LIGHT_FOUND"), foundId: "ddp:1" };
  });
  api.addLight.mockImplementation(async () => {
    there = { ...there, lights: [DARK] };
    return { ...says("LIGHT_ADDED"), lightId: "new", reason: null };
  });
  let forget!: () => void;
  api.forgetLight.mockImplementation(
    () =>
      new Promise((resolve) => {
        forget = () => {
          there = { ...there, lights: [] };
          resolve(says("LIGHT_FORGOTTEN"));
        };
      }),
  );

  lightsStore.ingest(now());
  renderWithShellStores(<Shell />, { navigation: { uiMode: "full", activeSection: SECTION_IDS.LIGHTS } });
  const click = async (testId: string) => {
    fireEvent.click(screen.getByTestId(testId));
    await act(async () => {});
  };
  await screen.findByTestId("not-in-list");
  // Which brands there are is asked as the page opens.
  await act(async () => {});
  vi.useFakeTimers();
  await click("not-in-list");
  await click("brand-ddp");
  fireEvent.change(screen.getByTestId("details-address"), { target: { value: "10.0.0.9" } });
  fireEvent.change(screen.getByTestId("details-zones"), { target: { value: "60" } });
  await click("details-submit");
  // A row at work holds the page as well, for a moment longer than it takes.
  await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
  await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
  await click("seen-no");
  expect(screen.queryByTestId("lights-page")).toBeNull();
  await act(async () => forget());
  expect(screen.queryByTestId("lights-page")).toBeNull();
  expect(screen.getByTestId("details-address")).toHaveValue("10.0.0.9");
  expect(screen.getByTestId("details-zones")).toHaveValue("60");
});
