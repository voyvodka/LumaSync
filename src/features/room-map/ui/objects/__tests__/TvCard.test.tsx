// Mount height is optional on purpose: absent ⇒ the worker resolves 40% of the
// room height at runtime, so a room-height edit moves it. The field must never
// write that default into storage, only an explicit value or `undefined`.
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setPreference } from "@/features/persistence/preferences";
import type { FurniturePlacement, TvAnchorPlacement, UsbStripPlacement } from "@/shared/contracts/roomMap";

import { field, openMore, renderCard, ROOM } from "../../dock/__tests__/renderCard";

vi.mock("@/features/persistence/preferences", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/persistence/preferences")>();
  return {
    ...actual,
    usePreference: ((key: never) => {
      const stored = actual.usePreference(key);
      return key === "roomMapScreenUnit" ? unit.shown : stored;
    }) as typeof actual.usePreference,
    setPreference: vi.fn<typeof actual.setPreference>(),
  };
});
const unit = vi.hoisted(() => ({ shown: "inch" as "inch" | "cm" }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

const baseTv: TvAnchorPlacement = { x: 1.5, y: 0, width: 1.2, height: 0.1 };

function show(
  tv: TvAnchorPlacement = baseTv,
  roomHeightMeters = 2.5,
  sizeUnit: "inch" | "cm" = "inch",
  strips: readonly UsbStripPlacement[] = [],
  furniture: FurniturePlacement[] = [],
) {
  unit.shown = sizeUnit;
  const config = { ...ROOM, dimensions: { ...ROOM.dimensions, heightMeters: roomHeightMeters }, tvAnchor: tv, usbStrips: [...strips], furniture };
  const { actions } = renderCard({ kind: "tv", tv }, { config });
  return { onUpdate: actions.onUpdateTvAnchor, onDelete: actions.onDelete, mount: field("roomMap:inspector.heightLabel") };
}

function commit(input: HTMLInputElement, value: string) {
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
}

beforeEach(cleanup);

describe("TvCard — mount height", () => {
  it("shows the computed default as a placeholder, not a value", () => {
    const { mount } = show(baseTv, 2.5);
    expect(mount.value).toBe("");
    expect(mount.placeholder).toBe("1.00");
  });

  it("recomputes the placeholder from the room height, and says so in its description", () => {
    const { mount } = show(baseTv, 3);
    expect(mount.placeholder).toBe("1.20");
    expect(mount).toHaveAccessibleDescription('roomMap:inspector.tvMountHeightHint {"metres":"1.20"}');
  });

  it("follows the slider as one change while it is dragged", () => {
    const { onUpdate } = show();
    const slider = screen.getByRole("slider");
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: "1.21" } });
    fireEvent.change(slider, { target: { value: "1.31" } });
    expect(onUpdate.mock.calls.map(([, held]) => held)).toEqual([false, true]);
    fireEvent.pointerUp(slider);
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: "1.41" } });
    expect(onUpdate.mock.lastCall?.[1]).toBe(false);
  });

  it("writes an explicit mount height on commit", () => {
    const { onUpdate, mount } = show();
    commit(mount, "1.35");
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith({ mountHeightMeters: 1.35 }, false);
  });

  it("never writes the default when an empty field is focused and left", () => {
    const { onUpdate, mount } = show();
    fireEvent.focus(mount);
    fireEvent.blur(mount);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("clearing writes undefined so the default is resolved at runtime again", () => {
    const { onUpdate, mount } = show({ ...baseTv, mountHeightMeters: 1.1 });
    expect(mount.value).toBe("1.10");
    commit(mount, "");
    expect(onUpdate).toHaveBeenCalledWith({ mountHeightMeters: undefined }, undefined);
  });

  // Out of range puts the old value back rather than writing the nearest bound (design-language.md).
  it("puts the old value back for a height above the room", () => {
    const { onUpdate, mount } = show(baseTv, 2.5);
    commit(mount, "4");
    expect(onUpdate).not.toHaveBeenCalled();
    expect(mount.value).toBe("");
  });

  it("puts the old value back for a height at or below the floor", () => {
    const { onUpdate, mount } = show({ ...baseTv, mountHeightMeters: 1.1 }, 2.5);
    commit(mount, "-1");
    expect(onUpdate).not.toHaveBeenCalled();
    expect(mount.value).toBe("1.10");
  });

  it("takes the top of the range as typed", () => {
    const { onUpdate, mount } = show(baseTv, 2.5);
    commit(mount, "2,5");
    expect(onUpdate).toHaveBeenCalledWith({ mountHeightMeters: 2.5 }, false);
  });

  it("does not rewrite an unchanged explicit value", () => {
    const { onUpdate, mount } = show({ ...baseTv, mountHeightMeters: 1.1 });
    fireEvent.focus(mount);
    fireEvent.blur(mount);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("warns in a word when a room-height edit left the mount above the ceiling, the reason as its tooltip", () => {
    show({ ...baseTv, mountHeightMeters: 2.8 }, 2.5);
    const note = screen.getByText("roomMap:inspector.tvAboveCeilingShort");
    expect(note.closest("[title]")).toHaveAttribute("title", "roomMap:inspector.tvMountHeightAboveCeiling");
  });

  it("deletes from the row's end, but not while the TV is locked", () => {
    const { onDelete } = show();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:objectPanel.delete" }));
    expect(onDelete).toHaveBeenCalledWith("tv");
    cleanup();
    show({ ...baseTv, locked: true });
    expect(screen.getByRole("button", { name: "roomMap:objectPanel.delete" })).toBeDisabled();
  });

});

describe("TvCard — a monitor on its desk", () => {
  // Its top at 0.755 m, a 60 cm wide 16:9 panel 33.75 cm tall: on its stand its middle is at 1.02 m,
  // and with its foot on the top at 0.94.
  const desk = { id: "desk", type: "table" as const, variant: "desk" as const, x: 1, y: 0, width: 1.6, height: 0.7 };
  const monitor = { ...baseTv, x: 1.5, y: 0.2, width: 0.6 };
  const open = (tv: TvAnchorPlacement) => {
    unit.shown = "inch";
    renderCard({ kind: "tv", tv }, { config: { ...ROOM, tvAnchor: tv, furniture: [desk] } });
    return field("roomMap:inspector.heightLabel");
  };

  it("offers the height it stands at, not the wall's, while it has none of its own", () => {
    const mount = open(monitor);
    expect(mount.placeholder).toBe("1.02");
    expect(mount).toHaveAccessibleDescription('roomMap:inspector.tvMountHeightDeskHint {"metres":"1.02"}');
  });

  it("goes no lower than the desk lets it be drawn", () => {
    expect(open({ ...monitor, mountHeightMeters: 0.3 }).value).toBe("0.94");
    expect(Number((screen.getByRole("slider") as HTMLInputElement).min)).toBeCloseTo(0.94375, 5);
  });

  it("is a TV like any other once it is picked as one", () => {
    expect(open({ ...monitor, screenKind: "tv" }).placeholder).toBe("1.00");
  });
});

describe("TvCard — screen size", () => {
  beforeEach(() => {
    cleanup();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  const size = () => screen.getByTestId("tv-size") as HTMLInputElement;

  // The footprint's depth moved the screen off its wall and read as the screen's size.
  it("asks for the diagonal, not the footprint", () => {
    show();
    expect(size().value).toBe("54");
    expect(size()).toHaveAccessibleName("roomMap:inspector.screenSizeLabel");
    expect(screen.getByText("1.20 × 0.68 m")).toBeInTheDocument();
  });

  // No place with it: the middle it keeps is `tvEdited`'s, told from where a drag across the field began.
  it("writes the width a typed diagonal makes, and that alone", () => {
    const { onUpdate } = show();
    commit(size(), "65");
    const patch = onUpdate.mock.lastCall![0];
    expect(patch).toEqual({ width: expect.closeTo(1.439, 3) });
  });

  it("shows centimetres where they were chosen, and its unit switches between the two", () => {
    show(baseTv, 2.5, "cm");
    expect(size().value).toBe("138");
    const unit = screen.getByRole("button", { name: "roomMap:inspector.screenSizeToInch" });
    fireEvent.pointerDown(unit, { button: 0 });
    fireEvent.pointerUp(unit, { button: 0 });
    fireEvent.click(unit);
    expect(setPreference).toHaveBeenLastCalledWith("roomMapScreenUnit", "inch");
    expect(size()).not.toHaveFocus();
  });

  it("switches the unit of a locked screen too, a view choice that writes nothing", () => {
    const { onUpdate } = show({ ...baseTv, locked: true });
    fireEvent.click(screen.getByRole("button", { name: "roomMap:inspector.screenSizeToCm" }));
    expect(setPreference).toHaveBeenLastCalledWith("roomMapScreenUnit", "cm");
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("keeps the diagonal across a new shape, and stores 16:9 as nothing", () => {
    const { onUpdate } = show();
    fireEvent.click(screen.getByRole("button", { name: /^roomMap:inspector\.screenAspectLabel: / }));
    fireEvent.click(screen.getByRole("option", { name: "21:9" }));
    act(() => {
      vi.advanceTimersByTime(200);
    });
    const patch = onUpdate.mock.lastCall![0];
    expect(patch.screenAspect).toBe("21:9");
    expect(patch.width! * Math.hypot(1, 9 / 21)).toBeCloseTo(baseTv.width * Math.hypot(1, 9 / 16), 3);
    cleanup();
    const again = show({ ...baseTv, screenAspect: "21:9" });
    fireEvent.click(screen.getByRole("button", { name: /^roomMap:inspector\.screenAspectLabel: / }));
    fireEvent.click(screen.getByRole("option", { name: "16:9" }));
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(again.onUpdate.mock.lastCall![0]).toHaveProperty("screenAspect", undefined);
  });
});

describe("TvCard — screen kind", () => {
  beforeEach(() => {
    cleanup();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  const picker = () => screen.getByRole("button", { name: /^roomMap:inspector\.screenKindLabel: / });
  /** A pick lands after the list's short exit. */
  const choose = (name: string | RegExp) => {
    openMore();
    fireEvent.click(picker());
    fireEvent.click(screen.getByRole("option", { name }));
    act(() => {
      vi.advanceTimersByTime(200);
    });
  };

  it("names what Auto reads as and stores a pick", () => {
    const { onUpdate } = show();
    expect(screen.getByTestId("dock-card-name")).toHaveTextContent("roomMap:inspector.screenKind.tv");
    choose("roomMap:inspector.screenKind.monitor");
    expect(onUpdate).toHaveBeenLastCalledWith({ screenKind: "monitor" });
  });

  it("clears the pick back to Auto", () => {
    const { onUpdate } = show({ ...baseTv, screenKind: "monitor" });
    choose(/roomMap:inspector\.screenKindAuto/);
    expect(onUpdate).toHaveBeenLastCalledWith({ screenKind: undefined });
  });
});

describe("TvCard — backlight", () => {
  beforeEach(() => {
    cleanup();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  // Behind the screen (its middle within a metre of the screen's), and one across the room.
  const behind: UsbStripPlacement = { stripId: "bl", startX: 1.5, startY: 0.1, endX: 2.7, endY: 0.1, ledCount: 40, portName: "COM3" };
  const across: UsbStripPlacement = { stripId: "far", startX: 0, startY: 3, endX: 1, endY: 3, ledCount: 60 };
  const picker = () => screen.getByTestId("tv-backlight");
  const choose = (name: string | RegExp) => {
    fireEvent.click(picker());
    fireEvent.click(screen.getByRole("option", { name }));
    act(() => {
      vi.advanceTimersByTime(200);
    });
  };

  it("names the strip Auto picks, by its LEDs and port, and binds another", () => {
    const { onUpdate } = show(baseTv, 2.5, "inch", [behind, across]);
    expect(picker().textContent).toContain('roomMap:inspector.backlightAuto {"name":"roomMap:objectPanel.ledLabel {\\"count\\":\\"40\\"} · COM3"}');
    choose('roomMap:objectPanel.ledLabel {"count":"60"}');
    expect(onUpdate).toHaveBeenLastCalledWith({ backlightStripId: "far" });
  });

  it("stores None as null and Auto as no binding", () => {
    const { onUpdate } = show({ ...baseTv, backlightStripId: "far" }, 2.5, "inch", [behind, across]);
    choose("roomMap:inspector.backlightNone");
    expect(onUpdate).toHaveBeenLastCalledWith({ backlightStripId: null });
    choose(/roomMap:inspector\.backlightAuto/);
    expect(onUpdate).toHaveBeenLastCalledWith({ backlightStripId: undefined });
  });

  it("names a port by its device, and counts the strips Auto takes when there are several", () => {
    const usb = { ...behind, portName: "/dev/cu.usbserial-110" };
    const beside = { ...behind, stripId: "bl2", portName: "COM4" };
    show(baseTv, 2.5, "inch", [usb, beside]);
    fireEvent.click(picker());
    expect(screen.getByRole("option", { name: 'roomMap:objectPanel.ledLabel {"count":"40"} · cu.usbserial-110' })).toBeTruthy();
    expect(screen.getByRole("option", { name: 'roomMap:inspector.backlightAutoMany {"count":2}' })).toBeTruthy();
  });

  it("reads a binding to a strip that is gone as Auto", () => {
    show({ ...baseTv, backlightStripId: "deleted" }, 2.5, "inch", [behind, across]);
    expect(picker().textContent).toContain("roomMap:inspector.backlightAuto");
  });

  it("is not offered in a room with no strips", () => {
    show();
    expect(screen.queryByTestId("tv-backlight")).toBeNull();
  });
});

describe("TvCard — its style", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const pick = (option: HTMLElement) => {
    fireEvent.click(option);
    // The list hands its pick on once it has closed.
    act(() => void vi.advanceTimersByTime(200));
  };
  const styles = () => {
    openMore();
    fireEvent.click(screen.getByTestId("tv-style"));
    return screen.getAllByRole("option");
  };

  it("offers the three of the kind the screen reads as, its own stored as nothing", () => {
    const first = show();
    const options = styles();
    expect(options.map((option) => option.textContent)).toEqual(["feet", "plate", "frame"].map((s) => `roomMap:inspector.screenStyle.${s}`));
    pick(options[2]!);
    expect(first.onUpdate).toHaveBeenLastCalledWith({ screenStyle: "frame" });
    cleanup();
    const framed = show({ ...baseTv, screenStyle: "frame" });
    pick(styles()[0]!);
    expect(framed.onUpdate).toHaveBeenLastCalledWith({ screenStyle: undefined });
  });

  it("offers a monitor its own three", () => {
    show({ ...baseTv, screenKind: "monitor" });
    expect(styles().map((option) => option.textContent)).toEqual(["column", "disc", "arm"].map((s) => `roomMap:inspector.screenStyle.${s}`));
  });

  const note = (tv: Partial<TvAnchorPlacement>, furniture: FurniturePlacement[] = []) => {
    cleanup();
    show({ ...baseTv, ...tv }, undefined, undefined, undefined, furniture);
    openMore();
    return screen.queryByText(/screenStyleUnseen/)?.textContent;
  };

  it("says what a picked style waits for only where the room cannot show it", () => {
    expect(note({ screenStyle: "plate", mountHeightMeters: 0.95 })).toBeUndefined();
    expect(note({ screenStyle: "plate", mountHeightMeters: 1.7 })).toBe("roomMap:inspector.screenStyleUnseen.lower");
    expect(note({ mountHeightMeters: 1.7 })).toBeUndefined();
    expect(note({ screenKind: "monitor", screenStyle: "arm" })).toBe("roomMap:inspector.screenStyleUnseen.desk");
  });

  // Told to lower it, a TV already under its dresser's top only went further from showing.
  it("says which way to move it: up from under the top it is over, down to a desk it has", () => {
    const dresser: FurniturePlacement = { id: "d", type: "storage", variant: "dresser", x: 1.5, y: 0, width: 1.2, height: 0.5 };
    expect(note({ screenStyle: "plate", mountHeightMeters: 1.2 }, [dresser])).toBe("roomMap:inspector.screenStyleUnseen.raise");
    const desk: FurniturePlacement = { id: "k", type: "table", variant: "desk", x: 1.4, y: 0, width: 1.4, height: 0.7 };
    const monitor = { screenKind: "monitor", width: 0.7, x: 1.7, screenStyle: "disc" } as const;
    expect(note({ ...monitor, mountHeightMeters: 1.8 }, [desk])).toBe("roomMap:inspector.screenStyleUnseen.lower");
    expect(note({ ...monitor, mountHeightMeters: 1.8 })).toBe("roomMap:inspector.screenStyleUnseen.desk");
  });
});

describe("TvCard — with another monitor in the room", () => {
  const desk: FurniturePlacement = { id: "d", type: "table", variant: "desk", x: 1, y: 0, width: 1.8, height: 0.7 };
  const second: FurniturePlacement = { id: "m", type: "other", variant: "monitor", x: 2.1, y: 0.1, width: 0.6, height: 0.2, rotation: 180 };
  const monitor: TvAnchorPlacement = { x: 1.3, y: 0.1, width: 0.6, height: 0.05, screenKind: "monitor" };

  it("says that the lights follow this one, and nothing of it while it is the only one", () => {
    show(monitor, 2.5, "inch", [], [desk, second]);
    expect(screen.getByText("roomMap:inspector.screenFollowed")).toBeInTheDocument();
    cleanup();
    show(monitor, 2.5, "inch", [], [desk]);
    expect(screen.queryByText("roomMap:inspector.screenFollowed")).toBeNull();
  });

  it("is called by its own name, and takes another", () => {
    const config = { ...ROOM, tvAnchor: { ...monitor, label: "Film" }, furniture: [desk, second] };
    const { actions } = renderCard({ kind: "tv", tv: config.tvAnchor }, { config });
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "roomMap:inspector.furnitureNameLabel" });
    expect(input.value).toBe("Film");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "Main" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(actions.onRename).toHaveBeenCalledWith("tv", "Main");
  });
});
