/**
 * LedTwinOverlay — what reaches the canvas, and when.
 *
 * The canvas is faked with a context that records each paint's colours, so a
 * test can say a frame was drawn, was not redrawn when nothing changed, and
 * was refused when it belongs to a layout the twin no longer draws.
 */

import { render, act, waitFor } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TWIN_FRAME, type TwinLayout } from "@/shared/contracts/preview";
import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import type * as previewApiModule from "../../previewApi";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

let onFrame: ((frame: ArrayBuffer) => void) | null = null;
let answeredLayout: TwinLayout | null = null;
/** Frames Rust sends while the subscribe is still being answered. */
let framesDuringSubscribe: ArrayBuffer[] = [];
const subscribeTwinFrames = vi.fn<typeof previewApiModule.subscribeTwinFrames>((handler) => {
  onFrame = handler;
  for (const frame of framesDuringSubscribe) handler(frame);
  return Promise.resolve({
    layout: answeredLayout,
    status: { code: "PREVIEW_TWIN_SUBSCRIBED", message: "", details: null },
  });
});
vi.mock("../../previewApi", () => ({
  subscribeTwinFrames: (...args: Parameters<typeof subscribeTwinFrames>) => subscribeTwinFrames(...args),
}));

import { listen } from "@tauri-apps/api/event";
import { LedTwinOverlay } from "../LedTwinOverlay";
import { TwinErrorBoundary } from "../TwinErrorBoundary";

type ListenCallback = (event: { payload: TwinLayout }) => void;

/** Every dot paint, as each dot's fill colour, per canvas paint. */
let dotPaints: string[][] = [];
/** How often something was filled in on the band's canvas. */
let bandFills = 0;

function fakeContext() {
  let current: string[] | null = null;
  return {
    setTransform: () => {},
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    clearRect(this: { canvas: HTMLCanvasElement }) {
      current = [];
      if (this.canvas.dataset.testid === "twin-dots") dotPaints.push(current);
    },
    fillRect(this: { canvas: HTMLCanvasElement }) {
      if (this.canvas.dataset.testid === "twin-band") bandFills += 1;
    },
    beginPath: () => {},
    arc: () => {},
    createRadialGradient: () => ({ addColorStop: () => {} }),
    fill(this: { canvas: HTMLCanvasElement; fillStyle: string }) {
      if (this.canvas.dataset.testid === "twin-dots") current?.push(this.fillStyle);
    },
  };
}

const CALIBRATION: LedCalibrationConfig = {
  counts: { top: 10, right: 6, bottom: 8, left: 6 },
  bottomMissing: 0,
  cornerOwnership: "horizontal",
  visualPreset: "vivid",
  startAnchor: "top-start",
  direction: "cw",
  totalLeds: 30,
};

const LAYOUT: TwinLayout = { displayId: "display-1", layoutRevision: 1, leds: CALIBRATION, lamps: [] };

function makeLeds(colour: [number, number, number] = [110, 120, 130]) {
  return Array.from({ length: CALIBRATION.totalLeds }, () => colour);
}

function makeFrame(
  leds: Array<[number, number, number]>,
  seq: number,
  revision = 1,
  lamps: Array<[number, number, number]> = [],
): ArrayBuffer {
  const buffer = new ArrayBuffer(TWIN_FRAME.HEADER_BYTES + (leds.length + lamps.length) * 3);
  const view = new DataView(buffer);
  view.setUint32(TWIN_FRAME.SEQ_OFFSET, seq, true);
  view.setUint32(TWIN_FRAME.REVISION_OFFSET, revision, true);
  view.setUint32(TWIN_FRAME.LED_COUNT_OFFSET, leds.length, true);
  view.setUint32(TWIN_FRAME.LAMP_COUNT_OFFSET, lamps.length, true);
  new Uint8Array(buffer, TWIN_FRAME.HEADER_BYTES).set([...leds, ...lamps].flat());
  return buffer;
}

const lastPaint = () => dotPaints[dotPaints.length - 1] ?? [];

describe("LedTwinOverlay", () => {
  let layoutListener: ListenCallback | null;
  const send = (frame: ArrayBuffer) => onFrame?.(frame);

  beforeEach(() => {
    dotPaints = [];
  bandFills = 0;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      return Object.assign(fakeContext(), { canvas: this }) as unknown as CanvasRenderingContext2D;
    });
    layoutListener = null;
    onFrame = null;
    answeredLayout = LAYOUT;
    framesDuringSubscribe = [];
    (listen as ReturnType<typeof vi.fn>).mockImplementation((_event: string, callback: ListenCallback) => {
      layoutListener = callback;
      return Promise.resolve(vi.fn());
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function mountWithFirstFrame() {
    const view = render(<LedTwinOverlay />);
    await waitFor(() => expect(lastPaint()).toHaveLength(CALIBRATION.totalLeds));
    await act(async () => {
      send(makeFrame(makeLeds(), 1));
    });
    await waitFor(() => expect(lastPaint()[0]).toBe("rgb(110, 120, 130)"));
    return view;
  }

  it("opts its window out of the app's dark color-scheme so it stays clear", async () => {
    document.documentElement.style.colorScheme = "";
    await mountWithFirstFrame();

    expect(document.documentElement.style.background).toBe("transparent");
    expect(document.documentElement.style.colorScheme).toBe("normal");
    document.documentElement.style.cssText = "";
    document.body.style.cssText = "";
  });

  it("does not repaint for a frame with the same colours", async () => {
    await mountWithFirstFrame();
    const paints = dotPaints.length;

    await act(async () => {
      send(makeFrame(makeLeds(), 2));
    });

    expect(dotPaints).toHaveLength(paints);
  });

  it("repaints with the new colour when one LED changes", async () => {
    await mountWithFirstFrame();
    const leds = makeLeds();
    leds[7] = [200, 100, 50];

    await act(async () => {
      send(makeFrame(leds, 3));
    });

    expect(lastPaint().filter((colour) => colour === "rgb(200, 100, 50)")).toHaveLength(1);
  });

  // Where the room map places a lamp is where the twin draws it.
  it("draws each Hue lamp where the layout places it", async () => {
    answeredLayout = {
      ...LAYOUT,
      lamps: [
        { id: 3, x: 0.1, y: 0.4, name: null },
        { id: 5, x: 0.85, y: 0.6, name: null },
      ],
    };
    const view = render(<LedTwinOverlay />);
    await waitFor(() => expect(lastPaint()).toHaveLength(CALIBRATION.totalLeds));

    await act(async () => {
      send(makeFrame(makeLeds(), 1, 1, [[255, 0, 0], [0, 0, 255]]));
    });

    const lamps = await view.findAllByTestId("twin-lamp");
    expect(
      lamps.map((lamp: HTMLElement) => [
        lamp.style.getPropertyValue("--lamp-x"),
        lamp.style.getPropertyValue("--lamp-y"),
      ]),
    ).toEqual([
      ["10%", "40%"],
      ["85%", "60%"],
    ]);
  });

  // A user with Hue alone has no strip to frame the screen with.
  it("names the lamps where there is no strip, and draws no band", async () => {
    answeredLayout = {
      ...LAYOUT,
      leds: null,
      lamps: [
        { id: 3, x: 0.1, y: 0.4, name: "Sofa" },
        { id: 5, x: 0.85, y: 0.6, name: null },
      ],
    };
    const view = render(<LedTwinOverlay />);
    await waitFor(() => expect(onFrame).not.toBeNull());
    await act(async () => {
      send(makeFrame([], 1, 1, [[255, 0, 0], [0, 0, 255]]));
    });

    const lamps = await view.findAllByTestId("twin-lamp");
    expect(lamps.map((lamp: HTMLElement) => lamp.textContent)).toEqual(["Sofa", ""]);
    expect(lastPaint()).toHaveLength(0);
    expect(bandFills).toBe(0);
  });

  // A frame used to be React state: up to 60 renders a second beside whatever plays on the screen.
  it("draws a hundred frames without rendering once", async () => {
    answeredLayout = { ...LAYOUT, lamps: [{ id: 3, x: 0.1, y: 0.4, name: null }] };
    const onRender = vi.fn<() => void>();
    const view = render(
      <Profiler id="twin" onRender={onRender}>
        <LedTwinOverlay />
      </Profiler>,
    );
    await waitFor(() => expect(lastPaint()).toHaveLength(CALIBRATION.totalLeds));
    await act(async () => {
      send(makeFrame(makeLeds([1, 200, 0]), 1, 1, [[1, 0, 0]]));
    });
    const lamp = await view.findByTestId("twin-lamp");
    expect(lamp.style.background).toBe("rgb(1, 0, 0)");
    onRender.mockClear();
    const paints = dotPaints.length;

    for (let i = 2; i <= 101; i++) send(makeFrame(makeLeds([i, 200, 0]), i, 1, [[i, 0, 0]]));

    expect(dotPaints).toHaveLength(paints + 100);
    expect(lastPaint()[0]).toBe("rgb(101, 200, 0)");
    expect(lamp.style.background).toBe("rgb(101, 0, 0)");
    await act(async () => {});
    expect(onRender).not.toHaveBeenCalled();
  });

  it("paints the same colours again where the screen changed its size", async () => {
    await mountWithFirstFrame();
    const paints = dotPaints.length;

    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    expect(dotPaints).toHaveLength(paints + 1);
    expect(lastPaint()[0]).toBe("rgb(110, 120, 130)");
  });

  // Painting happens outside a render, where no boundary would hear it and every frame would throw.
  it("goes invisible when painting fails, and is told once", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const view = render(
      <TwinErrorBoundary>
        <LedTwinOverlay />
      </TwinErrorBoundary>,
    );
    await waitFor(() => expect(lastPaint()).toHaveLength(CALIBRATION.totalLeds));
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(() => {
      throw new Error("no canvas");
    });

    await act(async () => {
      send(makeFrame(makeLeds([9, 9, 9]), 1));
    });
    const told = logged.mock.calls.length;
    await act(async () => {
      send(makeFrame(makeLeds([8, 8, 8]), 2));
    });

    expect(view.container).toBeEmptyDOMElement();
    expect(told).toBeGreaterThan(0);
    expect(logged).toHaveBeenCalledTimes(told);
  });

  it("draws no lamp from a frame cut for another set of lamps", async () => {
    answeredLayout = { ...LAYOUT, lamps: [{ id: 3, x: 0.1, y: 0.4, name: null }] };
    const view = render(<LedTwinOverlay />);
    await waitFor(() => expect(lastPaint()).toHaveLength(CALIBRATION.totalLeds));

    await act(async () => {
      send(makeFrame(makeLeds([101, 102, 103]), 1, 1, [[255, 0, 0], [0, 0, 255]]));
    });

    await waitFor(() => expect(lastPaint()[0]).toBe("rgb(101, 102, 103)"));
    expect(view.queryAllByTestId("twin-lamp")).toHaveLength(0);
  });

  it("draws the frame Rust sent while the subscribe was being answered", async () => {
    framesDuringSubscribe = [makeFrame(makeLeds([109, 109, 109]), 1)];
    render(<LedTwinOverlay />);

    await waitFor(() => expect(lastPaint()[0]).toBe("rgb(109, 109, 109)"));
  });

  it("ignores a frame cut for a layout it no longer draws", async () => {
    await mountWithFirstFrame();

    await act(async () => {
      layoutListener?.({ payload: { ...LAYOUT, layoutRevision: 2 } });
    });
    await act(async () => {
      send(makeFrame(makeLeds([107, 107, 107]), 5, 1));
    });
    expect(lastPaint()).not.toContain("rgb(107, 107, 107)");

    await act(async () => {
      send(makeFrame(makeLeds([107, 107, 107]), 6, 2));
    });
    expect(lastPaint()[0]).toBe("rgb(107, 107, 107)");
  });
});
