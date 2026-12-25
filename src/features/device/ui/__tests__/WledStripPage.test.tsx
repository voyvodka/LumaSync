import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSY_MIN_MS } from "@/shared/lib/useHeldFlag";

import { WLED_STATUS } from "@/shared/contracts/device";
import type * as lightsApi from "@/features/lights/lightsApi";
import type { LightRow } from "@/shared/contracts/lights";
import { lightsNow, stripRow, type LightWay } from "@/test/lights";

import type { LightAdding } from "../../state/useLightAdding";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/features/persistence/shellStore", () => ({
  // The colour row reads the store; it is not what these tests are about, so its read never lands.
  shellStore: { update: async () => ({}), load: () => new Promise(() => {}), onSaved: () => () => undefined },
}));
vi.mock("../../state/stripFlash", async (importActual) => ({
  ...(await importActual<typeof import("../../state/stripFlash")>()),
  flashStrip: async () => "lit" as const,
}));

const { retryLight, forgetLight } = vi.hoisted(() => ({
  retryLight: vi.fn<typeof lightsApi.retryLight>(),
  forgetLight: vi.fn<typeof lightsApi.forgetLight>(),
}));
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}), retryLight, forgetLight }));

import { markStripLit } from "../../state/stripFlash";
import { WledStripPage, type WledStripPageProps } from "../WledStripPage";

const IP = "192.168.1.42";

const strip = (way: LightWay = "ready", patch: Partial<LightRow> = {}): LightRow =>
  stripRow(way, { id: "strip-2", brand: "wled", address: IP, deviceZones: 120, ...patch });
const answer = <T extends string>(code: T) => ({ status: { code, message: "", details: null }, snapshot: lightsNow(strip()) });

const adding = (): LightAdding => ({
  busy: null,
  problems: {},
  add: vi.fn<LightAdding["add"]>(),
  move: vi.fn<LightAdding["move"]>(),
  addAt: vi.fn<LightAdding["addAt"]>(async (_address, id) => ({ kind: "added", id: id! })),
  forgetProblem: () => {},
  stayHere: () => {},
});

const onSwitch = vi.fn<WledStripPageProps["onSwitch"]>(async () => {});

function renderPage(props: Partial<WledStripPageProps> = {}) {
  return render(
    <WledStripPage
      isActive
      light={strip()}
      ip={IP}
      name="WLED 192.168.1.42"
      adding={adding()}
      onSwitch={onSwitch}
      onChangeDevice={() => {}}
      {...props}
    />,
  );
}

beforeEach(() => {
  markStripLit("strip-2", true);
  onSwitch.mockClear();
  retryLight.mockReset().mockImplementation(async () => answer("LIGHT_RETRYING"));
  forgetLight.mockReset().mockImplementation(async () => answer("LIGHT_FORGOTTEN"));
});
afterEach(() => {
  vi.useRealTimers();
});

/** A press holds its busy face for `BUSY_MIN_MS`, and the answer shows after it. The clock is
 *  stepped past it: waiting it out left a loaded run too little of the query's own time. */
async function pressAndSettle(testId: string) {
  vi.useFakeTimers();
  fireEvent.click(screen.getByTestId(testId));
  await act(() => vi.advanceTimersByTimeAsync(BUSY_MIN_MS));
  vi.useRealTimers();
}

describe("WledStripPage", () => {
  it("a bound device reads Connected, with the LED count it reported", () => {
    renderPage();
    expect(screen.getByTestId("strip-state")).toHaveTextContent("device:strip.state.connected");
    expect(screen.getByTestId("strip-flash")).toBeInTheDocument();
    expect(screen.getByTestId("strip-led-count")).toHaveTextContent("device:strip.ledCountValue");
    // WLED owns its chip and order: no hardware rows.
    expect(screen.queryByTestId("strip-chip")).toBeNull();
    expect(screen.queryByTestId("strip-color-order")).toBeNull();
  });

  it("tries a device the launch gave up once more, with what it answered under it", async () => {
    renderPage({ light: strip("unreachable", { state: "blocked", detail: WLED_STATUS.PROTOCOL_MISMATCH }) });
    expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.unreachable");
    // It did answer: "it doesn't answer" would be wrong.
    expect(screen.getByTestId("strip-why")).toHaveTextContent("device:page.wled.status.protocolMismatch");
    await pressAndSettle("strip-connect");
    expect(retryLight).toHaveBeenCalledExactlyOnceWith("strip-2");
  });

  // One device is held at a time: `retry_light` refuses the other, and the press did nothing.
  it("puts one that is on beside the device that is bound in its place, by its switch", async () => {
    renderPage({ light: strip("off", { on: true }) });
    expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.notConnected");
    await pressAndSettle("strip-connect");
    expect(retryLight).not.toHaveBeenCalled();
    expect(onSwitch).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("offers nothing but its switch on one that is off", () => {
    renderPage({ light: strip("off") });
    expect(screen.getByTestId("strip-state")).toHaveTextContent("lights:state.off");
    for (const id of ["strip-flash", "strip-connect", "strip-why"]) expect(screen.queryByTestId(id)).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "WLED 192.168.1.42" }));
    expect(onSwitch).toHaveBeenLastCalledWith(true);
  });

  // A router hands out new addresses; without a place to type one, the only way on was to forget it. UDP
  // never fails the binding either, so one that moved while the app runs stays bound to its old address.
  it.each([
    ["the launch gave up", strip("unreachable", { state: "blocked" })],
    ["stopped answering", strip("unreachable", { reason: null })],
  ])("a device that %s can be given its new address, and keeps its strip", async (_when, light) => {
    const work = adding();
    const view = renderPage({ adding: work });
    expect(screen.queryByTestId("wled-address")).toBeNull();
    view.unmount();

    renderPage({ light, adding: work });
    const row = screen.getByTestId("wled-address");
    expect(row).toHaveTextContent("device:strip.add.newAddress");
    fireEvent.change(within(row).getByTestId("wled-address-input"), { target: { value: "192.168.1.77" } });
    fireEvent.click(within(row).getByTestId("wled-address-add"));
    // Its own, whichever strip comes first: the address was saved on that one.
    await waitFor(() => expect(work.addAt).toHaveBeenCalledExactlyOnceWith("192.168.1.77", "strip-2"));
  });

  it("Forget asks first, beside the menu, and a refusal is told", async () => {
    forgetLight.mockImplementation(async () => answer("LIGHT_NOT_SAVED"));
    renderPage();

    fireEvent.click(screen.getByTestId("strip-more"));
    fireEvent.click(await screen.findByRole("button", { name: "device:strip.action.forget" }));
    expect(forgetLight).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId("strip-forget-confirm-yes"));

    await waitFor(() => expect(forgetLight).toHaveBeenCalledWith("strip-2"));
    expect(await screen.findByTestId("strip-forget-failed")).toBeInTheDocument();
  });

  it("a strip just added flashes and asks on its own", async () => {
    const onAutoFlashDone = vi.fn<() => void>();
    renderPage({ autoFlash: true, onAutoFlashDone });
    expect(await screen.findByTestId("strip-flash-question")).toBeInTheDocument();
    expect(onAutoFlashDone).toHaveBeenCalledTimes(1);
  });

  it("Forget is the last thing in the menu, as on the Hue page", async () => {
    renderPage({ onNavigateToRoomMap: () => {} });
    fireEvent.click(screen.getByTestId("strip-more"));
    await screen.findByRole("button", { name: "device:strip.action.forget" });
    const items = screen.getAllByRole("button").filter((button) => button.closest("[role=dialog]") !== null);
    expect(items[items.length - 1]).toHaveAccessibleName("device:strip.action.forget");
  });
});

