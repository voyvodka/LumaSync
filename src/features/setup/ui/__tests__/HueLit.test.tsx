import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import type { HueAreaEditor } from "@/features/hue/state/useHueAreaEditor";
import { hueState } from "@/features/hue/ui/__tests__/hueFixture";
import type * as lightCommands from "@/features/lights/state/lightCommands";
import { lightAdded } from "@/features/lights/state/lightAdded";
import { lightsStore } from "@/features/lights/state/lightsStore";
import type { LightingControlActions } from "@/features/mode/state/lightingControl";
import { hueRow, lightsNow } from "@/test/lights";
import { renderWithShellStores } from "@/test/shellProviders";

import type { HueSetup } from "../../state/useHueSetup";
import { useLitOnceReady } from "../../state/useLitOnceReady";
import { HueLit } from "../HueLit";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));
vi.mock("@/features/calibration/state/useCapturedDisplays", () => ({ useCapturedDisplays: () => null }));
vi.mock("@/features/settings/ui/rows/GeneralRows", () => ({ LaunchAtLoginRow: () => <p data-testid="launch-row" /> }));
const retryOneLight = vi.hoisted(() => vi.fn<typeof lightCommands.retryOneLight>(async () => "LIGHT_RETRYING"));
vi.mock("@/features/lights/state/lightCommands", () => ({ retryOneLight }));

const place = vi.fn<HueSetup["place"]>();
const onChange = vi.fn<() => void>();
const onDone = vi.fn<() => void>();
const switchLight = vi.fn<LightingControlActions["switchLight"]>(async () => {});
const turnOn = vi.fn<() => void>();
const FLOOR = { serviceId: "floor", name: "Floor lamp", spot: "frontMiddle" } as const;

function Page({ editor = {}, ...setup }: Partial<Omit<HueSetup, "editor">> & { editor?: Partial<HueAreaEditor> }) {
  useLitOnceReady({ lightsOff: true, turnOn, lastOutcome: null });
  const given = { guessed: [], spots: {}, place, ...setup, editor: { message: null, busy: null, ...editor } } as unknown as HueSetup;
  return <HueLit hue={hueState()} setup={given} isFirst={false} onChange={onChange} onDone={onDone} />;
}
const listed = (row: ReturnType<typeof hueRow>) => act(() => void lightsStore.ingest(lightsNow(row)));
const show = (kind: "ambilight" | "solid" | "off", setup: Parameters<typeof Page>[0] = {}) =>
  renderWithShellStores(<Page {...setup} />, { lighting: { lightingMode: { kind } }, lightingActions: { switchLight } });
const says = () => screen.getByTestId("hue-lit-says");

beforeEach(() => vi.clearAllMocks());

it.each([
  ["ambilight", "setup:lit.screen"],
  ["solid", "setup:lit.on"],
] as const)("says what a lit Hue does in %s", (kind, words) => {
  listed(hueRow("lit"));
  show(kind);
  expect(says()).toHaveTextContent(words);
  expect(screen.queryByTestId("hue-lit-again")).toBeNull();
});

// "Off" stood under "Light it" until Rust had saved the area.
it("says that it is on its way right after the press, and how it is after that", () => {
  listed(hueRow("noLights"));
  show("off");
  act(() => lightAdded.emit({ id: "hue" }));
  expect(says()).toHaveTextContent("setup:opening");
  listed(hueRow("usedElsewhere"));
  expect(says()).toHaveTextContent("lights:state.usedElsewhere");
  fireEvent.click(screen.getByTestId("hue-lit-again"));
  expect(retryOneLight).toHaveBeenCalledExactlyOnceWith("hue");
});

it("lights one that rests, and switches on one that is off", () => {
  listed(hueRow("ready"));
  show("off");
  fireEvent.click(screen.getByTestId("hue-lit-again"));
  expect(turnOn).toHaveBeenCalledTimes(1);
  listed(hueRow("off"));
  fireEvent.click(screen.getByTestId("hue-lit-again"));
  expect(switchLight).toHaveBeenCalledExactlyOnceWith({ id: "hue" }, true);
});

it("asks about a guessed lamp in four words, and shows where it stands", () => {
  listed(hueRow("lit"));
  show("ambilight", { guessed: [FLOOR] });
  expect(screen.getByTestId("lamp-side-front")).toHaveAttribute("aria-checked", "true");
  fireEvent.click(screen.getByTestId("lamp-side-behind"));
  expect(place).toHaveBeenCalledExactlyOnceWith(FLOOR, "backMiddle");
});

it("keeps the room as it is while an answer is saved, and says what went wrong", () => {
  listed(hueRow("lit"));
  show("ambilight", { editor: { busy: "save", message: { text: "hue:areaEdit.says.notReached" } } });
  expect(screen.getByTestId("rooms-say")).toHaveTextContent("hue:areaEdit.says.notReached");
  fireEvent.click(screen.getByTestId("hue-lit-change"));
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("hue-lit-done"));
  expect(onDone).toHaveBeenCalledTimes(1);
});
