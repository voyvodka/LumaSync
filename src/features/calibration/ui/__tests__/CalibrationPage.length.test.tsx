// The strip's own length in LED Setup: asked for in LEDs or metres, shown in the dock, and what of it
// does not fit round the screen set aside. Whoever sets nothing aside edits and saves as before.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as modeApiModule from "@/features/mode/modeApi";
import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import { DISPLAY_OVERLAY_STATUS, type DisplayInfo, type DisplayOverlayCommandResult } from "@/shared/contracts/display";
import type { LightChange, LightRow } from "@/shared/contracts/lights";
import { LED_TEST_STATUS } from "@/shared/contracts/preview";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { StripTape } from "@/shared/contracts/strips";
import { displaySnapshot } from "@/test/displays";
import { lightsNow, stripRow } from "@/test/lights";
import { invokeFromCommands } from "@/test/mockCommands";

import { __resetLedSetupSourceForTests } from "../../state/ledSetupSource";
import { CalibrationPage } from "../CalibrationPage";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key) }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn<typeof invoke>() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ setFocus: () => Promise.resolve() }) }));

let room: RoomMapConfig | undefined;
vi.mock("@/features/persistence/shellStore", () => ({ shellStore: { load: () => Promise.resolve({ roomMap: room }), onSaved: () => () => {} } }));
vi.mock("@/features/mode/modeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/mode/modeApi")>()),
  acquireHueForTest: vi.fn<typeof modeApiModule.acquireHueForTest>(),
  releaseHueAfterTest: vi.fn<typeof modeApiModule.releaseHueAfterTest>(),
}));

const DISPLAY: DisplayInfo = { id: "display-1", label: "Display 1", builtIn: false, width: 2560, height: 1440, x: 0, y: 0, scaleFactor: 1, isPrimary: true };
const OVERLAY: DisplayOverlayCommandResult = { ok: true, code: DISPLAY_OVERLAY_STATUS.OPENED, message: "" };
const layoutOf = (top: number, right: number, bottom = top, left = right): LedCalibrationConfig => ({
  counts: { top, right, bottom, left },
  bottomMissing: 0,
  cornerOwnership: "horizontal",
  visualPreset: "vivid",
  startAnchor: "top-start",
  direction: "cw",
  totalLeds: top + right + bottom + left,
});
/** 180 LEDs shared out over a 16:9 screen, as LED Setup shares them. */
const LONG = layoutOf(58, 32);
/** 27 inches. */
const ROOM: RoomMapConfig = { ...DEFAULT_ROOM_MAP, tvAnchor: { x: 1, y: 0, width: 0.5977, height: 0.05 }, usbStrips: [] };

let strip: LightRow;
let changes: { id: string; change: LightChange }[];
let tests: { layout: LedCalibrationConfig | undefined; tape: StripTape | undefined }[];

beforeEach(() => {
  __resetLedSetupSourceForTests();
  room = ROOM;
  strip = stripRow("lit", { id: "desk", layout: LONG });
  changes = [];
  tests = [];
  vi.mocked(invoke).mockImplementation(
    invokeFromCommands({
      get_displays: displaySnapshot([DISPLAY]),
      get_lights: () => lightsNow(strip),
      update_light: ({ id, change }) => {
        changes.push({ id, change });
        return { status: { code: "LIGHT_UPDATED", message: "", details: null }, snapshot: lightsNow(strip) };
      },
      open_display_overlay: OVERLAY,
      close_display_overlay: { ...OVERLAY, code: DISPLAY_OVERLAY_STATUS.CLOSED },
      update_display_overlay_preview: { ...OVERLAY, code: DISPLAY_OVERLAY_STATUS.PREVIEW_SYNCED },
      start_led_test_pattern: ({ payload }) => {
        tests.push({ layout: payload.ledCalibration ?? undefined, tape: payload.tape });
        return { active: true, previewOnly: false, runId: 1, status: { code: LED_TEST_STATUS.PATTERN_STARTED, message: "", details: null } };
      },
      stop_led_test_pattern: { active: false, previewOnly: false, runId: null, status: { code: LED_TEST_STATUS.PATTERN_STOPPED, message: "", details: null } },
    }),
  );
});

async function open(over: Partial<LightRow> = {}) {
  strip = { ...strip, ...over };
  const onSaved = vi.fn<(config: LedCalibrationConfig, tape: StripTape) => void>();
  render(<CalibrationPage stripId="desk" initialConfig={strip.layout ?? undefined} initialTape={strip.tape} onNavigateBack={() => {}} onSaved={onSaved} />);
  await screen.findByText("Display 1");
  return { onSaved, user: userEvent.setup() };
}

type User = ReturnType<typeof userEvent.setup>;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const edges = () => screen.queryAllByRole("button", { name: /aria\.countInput/ }).map((chip) => Number(chip.textContent));
const total = () => Number(/"n":(\d+)/.exec(button(/setup\.editTotal/).getAttribute("aria-label")!)![1]);
const offer = () => screen.queryByTestId("strip-spare-offer");
const spare = () => screen.queryByTestId("strip-spare");
const fold = () => document.querySelector("[data-spare]")?.getAttribute("data-spare") ?? null;
const save = (user: User) => user.click(button("calibration:overlay.save"));

async function typeTotal(user: User, leds: string) {
  await user.click(button(/setup\.editTotal/));
  const field = screen.getByRole("textbox", { name: "calibration:setup.totalField" });
  await user.clear(field);
  await user.type(field, `${leds}{Enter}`);
}

async function typeEdge(user: User, index: number, leds: string) {
  await user.click(screen.getAllByRole("button", { name: /aria\.countInput/ })[index]!);
  const field = screen.getByRole("textbox", { name: /aria\.countInput/ });
  await user.clear(field);
  await user.type(field, `${leds}{Enter}`);
}

const lengthFields = async (user: User) => {
  await user.click(screen.getByTestId("strip-length"));
  return within(await screen.findByRole("dialog", { name: "calibration:setup.lengthLabel" }));
};

describe("a strip of which nothing was set aside", () => {
  it("is edited and saved by its edges alone", async () => {
    const { user, onSaved } = await open({ layout: layoutOf(20, 10) });
    await user.click(screen.getAllByRole("button", { name: "calibration:setup.keepEqual" })[0]!);
    await typeEdge(user, 0, "18");
    expect([total(), spare(), fold()]).toEqual([58, null, null]);
    await save(user);
    expect(changes).toEqual([{ id: "desk", change: { layout: expect.objectContaining({ totalLeds: 58 }) } }]);
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ totalLeds: 58 }), {});
    await typeTotal(user, "80");
    expect(edges().reduce((sum, n) => sum + n, 0)).toBe(80);
  });

  it("is offered nothing without a density, a screen in the room, or the display's shape there", async () => {
    await open();
    expect(offer()).toBeNull();
  });

  it.each([
    ["no screen", { ...ROOM, tvAnchor: undefined }],
    ["another shape", { ...ROOM, tvAnchor: { ...ROOM.tvAnchor!, screenAspect: "21:9" as const } }],
    ["a screen it fits", { ...ROOM, tvAnchor: { ...ROOM.tvAnchor!, width: 1.03 } }],
  ])("is offered nothing with %s", async (_name, map) => {
    room = map;
    await open({ tape: { ledsPerMeter: 60 } });
    expect(screen.getByTestId("strip-length")).toHaveTextContent('60/m · 3.0 m');
    expect(offer()).toBeNull();
  });
});

describe("what does not fit round the screen", () => {
  it("is offered, set aside, drawn, saved with the layout, and spread again", async () => {
    const { user, onSaved } = await open({ tape: { ledsPerMeter: 60 } });
    expect(offer()).toHaveTextContent('{"size":"27″","fits":104,"spare":76}');
    expect(fold()).toBeNull();

    await user.click(button("calibration:setup.setAside"));
    expect(offer()).toBeNull();
    expect(spare()).toHaveTextContent('{"lit":104,"spare":76}');
    expect([edges(), total(), fold()]).toEqual([[33, 19, 19, 33], 180, "76"]);
    await save(user);
    expect(changes[0]!.change).toEqual({ layout: expect.objectContaining({ totalLeds: 104 }), tape: { leds: 180, ledsPerMeter: 60 } });
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ totalLeds: 104 }), { leds: 180, ledsPerMeter: 60 });

    await user.click(button("calibration:setup.spread"));
    expect([edges(), total(), fold()]).toEqual([[58, 32, 32, 58], 180, null]);
    await save(user);
    expect(changes[1]!.change).toEqual({ layout: expect.objectContaining({ totalLeds: 180 }), tape: { leds: null, ledsPerMeter: 60 } });
  });

  it("takes an edge's change and the strip's own number", async () => {
    const { user } = await open({ layout: layoutOf(33, 19), tape: { leds: 180, ledsPerMeter: 60 } });
    expect([total(), fold()]).toEqual([180, "76"]);
    await typeEdge(user, 1, "15");
    expect([total(), fold()]).toEqual([180, "84"]);
    await typeTotal(user, "300");
    expect([edges(), total(), fold()]).toEqual([[33, 15, 15, 33], 300, "204"]);
    await typeTotal(user, "90");
    expect([total(), fold()]).toEqual([90, null]);
    expect(edges().reduce((sum, n) => sum + n, 0)).toBe(90);
  });

  it("is a change of its own: unsaved, put back, and one restart of a running test", async () => {
    const { user } = await open({ layout: layoutOf(33, 19), tape: { leds: 180, ledsPerMeter: 60 } });
    await user.click(button("calibration:setup.test"));
    await screen.findByRole("button", { name: "calibration:setup.stop" });
    expect(tests).toEqual([{ layout: expect.objectContaining({ totalLeds: 104 }), tape: { leds: 180, ledsPerMeter: 60 } }]);

    await typeTotal(user, "200");
    expect(button("calibration:overlay.save")).toHaveAttribute("title", "calibration:setup.unsaved");
    await waitFor(() => expect(tests).toHaveLength(2), { timeout: 2000 });
    expect(tests[1]!.tape).toEqual({ leds: 200, ledsPerMeter: 60 });

    await user.click(button("calibration:setup.revert"));
    expect([total(), fold()]).toEqual([180, "76"]);
    expect(screen.queryByRole("button", { name: "calibration:overlay.save" })).toBeNull();
    await waitFor(() => expect(tests).toHaveLength(3), { timeout: 2000 });
    // A density is no light.
    const fields = await lengthFields(user);
    await user.click(fields.getByRole("radio", { name: "30" }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(tests).toHaveLength(3);
  });

  it("does not offer a WLED device's own count again", async () => {
    const { user } = await open({ brand: "wled", address: "192.168.1.40", deviceZones: 180, layout: layoutOf(33, 19), tape: { leds: 180, ledsPerMeter: 60 } });
    await user.click(button(/setup\.editTotal/));
    expect(screen.queryByRole("button", { name: /wledTotal/ })).toBeNull();
    expect(offer()).toBeNull();
  });
});

describe("the strip's length in the dock", () => {
  it("opens on its three numbers, each working out the others", async () => {
    const { user } = await open({ layout: layoutOf(20, 10) });
    expect(screen.getByTestId("strip-length")).toHaveTextContent("calibration:setup.lengthNone");
    let fields = await lengthFields(user);
    await user.click(fields.getByRole("radio", { name: "60" }));
    expect(screen.getByTestId("strip-length")).toHaveTextContent('60/m · 1.0 m');
    expect(edges()).toEqual([20, 10, 10, 20]);
    fields = within(screen.getByRole("dialog", { name: "calibration:setup.lengthLabel" }));
    const metres = fields.getByRole("textbox", { name: "calibration:setup.metresField" });
    await user.clear(metres);
    await user.type(metres, "2,5{Enter}");
    expect(total()).toBe(150);
    await user.type(within(screen.getByRole("dialog")).getByRole("textbox", { name: "calibration:setup.densityOther" }), "74{Enter}");
    expect(screen.getByTestId("strip-length")).toHaveTextContent('74/m · 2.03 m');
    await user.keyboard("{Escape}");
    await save(user);
    expect(changes[0]!.change).toEqual({ layout: expect.objectContaining({ totalLeds: 150 }), tape: { leds: null, ledsPerMeter: 74 } });
  });

  it.each(["45", ""])("leaves the density as it was for an Escape in its own field, with %j typed", async (typed) => {
    const { user } = await open({ layout: layoutOf(20, 10), tape: { ledsPerMeter: 74 } });
    const other = (await lengthFields(user)).getByRole<HTMLInputElement>("textbox", { name: "calibration:setup.densityOther" });
    await user.clear(other);
    if (typed) await user.type(other, typed);
    await user.keyboard("{Escape}");
    fireEvent.blur(other);
    expect(other.value).toBe("74");
    expect(screen.getByTestId("strip-length")).toHaveTextContent("74/m");
  });

  it("takes a number left for a density, and the density with the same press", async () => {
    const { user } = await open({ layout: layoutOf(20, 10), tape: { ledsPerMeter: 60 } });
    const fields = await lengthFields(user);
    const chip = fields.getByRole("radio", { name: "30" });
    const leds = fields.getByRole("textbox", { name: "calibration:setup.totalField" });
    await user.clear(leds);
    await user.type(leds, "90");
    await user.click(chip);
    expect(total()).toBe(90);
    expect(screen.getByTestId("strip-length")).toHaveTextContent("30/m · 3.0 m");
  });

  it("puts a length the edges cannot hold back, and forgets one that is given up", async () => {
    const { user } = await open({ layout: layoutOf(20, 10), tape: { ledsPerMeter: 60 } });
    const fields = await lengthFields(user);
    const leds = () => fields.getByRole("textbox", { name: "calibration:setup.totalField" });
    await user.clear(leds());
    await user.type(leds(), "2{Enter}");
    expect([leds()].map((field) => (field as HTMLInputElement).value)).toEqual(["60"]);
    await user.clear(leds());
    await user.type(leds(), "90{Escape}");
    expect(total()).toBe(60);
  });
});

describe("the first card", () => {
  const question = () => screen.getByLabelText("calibration:page.totalStep.question");
  const metres = () => screen.getByRole("textbox", { name: "calibration:setup.metresField" });
  const place = () => button("calibration:setup.distribute");

  it("takes metres with a density, and saves the density with the layout", async () => {
    const { user } = await open({ layout: null });
    await user.type(metres(), "3");
    expect(place()).toBeDisabled();
    expect(screen.getByText("calibration:setup.needsDensity")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "60" }));
    expect(question()).toHaveValue("180");
    await user.click(place());
    expect(edges()).toEqual([58, 32, 32, 58]);
    // The room's screen is known and so is the density: said at once.
    expect(offer()).not.toBeNull();
    await save(user);
    expect(changes[0]!.change.tape).toEqual({ leds: null, ledsPerMeter: 60 });
  });

  it("takes LEDs alone, and saves nothing else then", async () => {
    const { user } = await open({ layout: null });
    await user.type(question(), "120{Enter}");
    await save(user);
    expect(changes[0]!.change).toEqual({ layout: expect.objectContaining({ totalLeds: 120 }) });
  });

  it("is filled in with a density typed in the room for this strip, and with a device's count", async () => {
    room = { ...ROOM, usbStrips: [{ stripId: "s", portName: "COM3", startX: 0, startY: 0, endX: 1, endY: 0, ledCount: 9, ledsPerMeter: 60 }] };
    const { user } = await open({ layout: null });
    expect(screen.getByRole("radio", { name: "60" })).toBeChecked();
    await user.type(metres(), "2");
    expect(question()).toHaveValue("120");
  });

  it("knows nothing of a strip whose port two places in the room share", async () => {
    const piece = { portName: "COM3", startX: 0, startY: 0, endX: 1, endY: 0, ledCount: 9, ledsPerMeter: 60 };
    room = { ...ROOM, usbStrips: [{ ...piece, stripId: "a" }, { ...piece, stripId: "b" }] };
    await open({ layout: null });
    expect(screen.getByRole("radio", { name: "60" })).not.toBeChecked();
  });
});
