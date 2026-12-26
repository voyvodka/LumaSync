import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StandingSpot } from "@/features/room-view/ui/standingSpot";

import type { FollowSpot } from "../../../state/useStandingSpot";
import type { HeightChange, StickField } from "../card";
import { HeightStick } from "../HeightStick";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const SPOT: StandingSpot = { id: "hue-0", left: 400, right: 460, top: 200, bottom: 260, floorY: 450, ceilingY: 150, stageWidth: 1000, stageHeight: 700 };

const onChange = vi.fn<(metres: number, change: HeightChange) => void>();
const onRelease = vi.fn<() => void>();
const onLeave = vi.fn<() => void>();
const onCancel = vi.fn<() => boolean>();
let place: (spot: StandingSpot | null) => void = () => {};
let renders = 0;
const unfollow = vi.fn<() => void>();
const follow: FollowSpot = (next) => {
  place = next;
  next(SPOT);
  return unfollow;
};

/** A 2.5 m room, whose stick is 300 px long: 1 cm is 1.2 px. */
function Harness({ from = 1, disabled = false, stop, onRestore, min = 0, max = 2.5, under }: { disabled?: boolean; under?: { name: string; at: number }; onRestore?: (held?: boolean) => void; from?: number; stop?: StickField["stop"]; min?: number; max?: number }) {
  renders++;
  const [value, setValue] = useState(from);
  // With `onRestore`, the app's own height until one is given.
  const [unset, setUnset] = useState(true);
  const field: StickField = {
    key: "height",
    label: "Height",
    kind: "height",
    hint: "What it is measured to",
    disabled,
    value,
    min,
    max,
    stop,
    fallback: onRestore && {
      inUse: unset,
      onRestore: (held) => {
        onRestore(held);
        setUnset(true);
        setValue(from);
      },
    },
    onChange: (metres, change) => {
      onChange(metres, change);
      setValue(metres);
      setUnset(false);
    },
    onRelease,
    onCancel,
  };
  return <HeightStick id="hue-0" field={field} ceiling={2.5} follow={follow} under={under} onLeave={onLeave} />;
}

const slider = () => screen.getByRole("slider");
const stick = () => screen.getByTestId("height-stick");
const number = () => screen.getByRole("spinbutton", { name: "Height" });
const last = () => onChange.mock.lastCall!;

beforeEach(() => {
  for (const spy of [onChange, onRelease, onLeave, onCancel, unfollow]) spy.mockReset();
  renders = 0;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 150, 32, 300));
});

describe("HeightStick", () => {
  it("is a vertical slider a reader hears in metres", () => {
    render(<Harness />);
    expect(slider()).toHaveAttribute("aria-orientation", "vertical");
    expect(slider()).toHaveAttribute("aria-valuemax", "2.5");
    expect(slider()).toHaveAttribute("aria-valuetext", "1.00 m");
    expect(slider()).toHaveAccessibleName("roomMap:inspector.hueHeightAriaLabel");
  });

  // The name is the user's own and may be long; the number beside it must not be the part that is cut.
  it("keeps the number apart from the name of what the light stands on", () => {
    render(<Harness stop={{ label: "Corner sofa, left", title: "On the sofa", at: 1, on: true, onPress: () => {} }} />);
    expect(number()).toHaveValue("1.00");
    expect(screen.getByText("· Corner sofa, left")).toBeInTheDocument();
  });

  it("says from straight above that it is seen so, and names the piece under the light", () => {
    render(<Harness under={{ name: "Side table", at: 0.5 }} />);
    expect(stick()).not.toHaveAttribute("data-above");
    act(() => place({ ...SPOT, above: true }));
    expect(stick()).toHaveAttribute("data-above");
    expect(screen.getByText("Side table")).toBeInTheDocument();
    expect(stick().style.getPropertyValue("--under")).toBe("0.2");
  });

  describe("by its number", () => {
    const type = (value: string) => {
      fireEvent.focus(number());
      fireEvent.change(number(), { target: { value } });
      fireEvent.keyDown(number(), { key: "Enter" });
    };

    it("takes a height typed whole, to the centimetre and off a stop beside it", () => {
      render(<Harness stop={{ label: "To ceiling", title: "Hang", at: 1.75, on: false, onPress: () => {} }} />);
      type("1.74");
      expect(last()).toEqual([1.74, { stop: false, held: false, typed: true }]);
      expect(number()).toHaveValue("1.74");
      expect(slider()).toHaveAttribute("aria-valuenow", "1.74");
      onChange.mockReset();
      type("9");
      expect(onChange).not.toHaveBeenCalled();
      expect(number()).toHaveValue("1.74");
    });

    it("goes back to the app's own height where it is cleared", () => {
      const onRestore = vi.fn<(held?: boolean) => void>();
      render(<Harness onRestore={onRestore} />);
      expect(number()).toHaveValue("");
      expect(number()).toHaveAttribute("placeholder", "1.00");
      type("2");
      expect(number()).toHaveValue("2.00");
      type("");
      expect(onRestore).toHaveBeenCalledTimes(1);
    });

    it("is one Enter from the slider, and says what is measured on both", () => {
      render(<Harness />);
      fireEvent.keyDown(slider(), { key: "Enter" });
      expect(number()).toHaveFocus();
      for (const each of [slider(), number()]) expect(each).toHaveAccessibleDescription("What it is measured to");
    });
  });

  it("offers its stop to the keys as well, which stay on the stick once that has gone", () => {
    const onPress = vi.fn<() => void>();
    render(<Harness stop={{ label: "To ceiling", title: "Hang at the ceiling", at: 2.5, on: false, onPress }} />);
    const button = screen.getByRole("button", { name: "Hang at the ceiling" });
    act(() => button.focus());
    fireEvent.click(button, { detail: 0 });
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(slider()).toHaveFocus();
  });

  it("still says how high a locked one is, and holds it", () => {
    render(<Harness disabled stop={{ label: "To ceiling", title: "Hang", at: 2.5, on: false, onPress: () => {} }} />);
    expect(number()).toBeDisabled();
    expect(number()).toHaveValue("1.00");
    expect(slider()).toHaveAttribute("aria-disabled", "true");
    fireEvent.pointerDown(slider(), { button: 0, pointerId: 1, clientY: 200 });
    fireEvent.keyDown(slider(), { key: "ArrowUp" });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("button")).toBeNull();
  });

  describe("by keyboard", () => {
    const press = (key: string, more = {}) => fireEvent.keyDown(slider(), { key, ...more });

    it("steps 5 cm, half a metre with ⇧ or a page, and goes to the floor and the ceiling", () => {
      render(<Harness />);
      press("ArrowUp");
      expect(last()[0]).toBe(1.05);
      press("ArrowDown", { shiftKey: true });
      expect(last()[0]).toBe(0.55);
      press("PageUp");
      expect(last()[0]).toBe(1.05);
      press("End");
      expect(last()[0]).toBe(2.5);
      press("Home");
      expect(last()[0]).toBe(0);
    });

    it("lets go with the key, a held one being one change", () => {
      render(<Harness />);
      press("ArrowUp");
      press("ArrowUp", { repeat: true });
      expect(onChange.mock.calls.map(([, change]) => change.held)).toEqual([false, true]);
      expect(onRelease).not.toHaveBeenCalled();
      fireEvent.keyUp(slider(), { key: "ArrowUp" });
      expect(onRelease).toHaveBeenCalledTimes(1);
    });

    it("steps off a stop it stands on instead of being taken back to it", () => {
      const stop = { label: "To ceiling", title: "Hang", at: 1, on: true, onPress: vi.fn<() => void>() };
      render(<Harness stop={{ ...stop, at: 1.02 }} />);
      press("ArrowUp");
      expect(last()).toEqual([1.05, expect.objectContaining({ stop: false })]);
    });

    it("keeps its keys from the editor, whose arrows move the light, and leaves the rest to it", () => {
      const onEditorKey = vi.fn<(event: React.KeyboardEvent) => void>();
      render(
        <div onKeyDown={onEditorKey}>
          <Harness />
        </div>,
      );
      press("ArrowUp");
      expect(onEditorKey).not.toHaveBeenCalled();
      fireEvent.keyUp(slider(), { key: "ArrowUp" });
      press("z", { ctrlKey: true });
      expect(onEditorKey).toHaveBeenCalledTimes(1);
      press("Escape");
      expect(onLeave).toHaveBeenCalledTimes(1);
      expect(onEditorKey).toHaveBeenCalledTimes(1);
    });
  });

  describe("by pointer", () => {
    const at = (clientY: number) => ({ button: 0, pointerId: 1, clientY });

    it("moves to where it is pressed and follows until let go", () => {
      render(<Harness />);
      // 60 px from the top of 300: four fifths of 2.5 m.
      fireEvent.pointerDown(slider(), at(210));
      expect(last()[0]).toBe(2);
      fireEvent.pointerMove(slider(), at(270));
      expect(last()).toEqual([1.5, { stop: false, held: true, typed: false }]);
      fireEvent.pointerUp(slider(), at(270));
      expect(onRelease).toHaveBeenCalledTimes(1);
      fireEvent.pointerMove(slider(), at(300));
      expect(onChange).toHaveBeenCalledTimes(2);
    });

    it("takes hold of the thumb where it is caught, without a jump", () => {
      render(<Harness />);
      // The thumb is at 330 px; caught 10 px under its middle.
      fireEvent.pointerDown(slider(), at(340));
      expect(onChange).not.toHaveBeenCalled();
      fireEvent.pointerMove(slider(), at(328));
      expect(last()[0]).toBeCloseTo(1.1, 2);
    });

    it("reads against the room's own height where a zone holds the light to a part of it", () => {
      render(<Harness max={1} />);
      // The light stands at 1 m, 180 px down the 300; the top of its reach is not the ceiling.
      fireEvent.pointerDown(slider(), at(330));
      expect(onChange).not.toHaveBeenCalled();
      fireEvent.pointerMove(slider(), at(390));
      expect(last()[0]).toBe(0.5);
      fireEvent.pointerMove(slider(), at(200));
      expect(last()[0]).toBe(1);
    });

    it("keeps the room's scale where the dock cuts it short, and a drag goes on past its end", () => {
      render(<Harness />);
      // 2.5 m from 150 px to 750, of which the dock leaves what is above 612.
      act(() => place({ ...SPOT, floorY: 750 }));
      vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(new DOMRect(0, 150, 32, 462));
      fireEvent.pointerDown(slider(), at(510));
      expect(onChange).not.toHaveBeenCalled();
      fireEvent.pointerMove(slider(), at(630));
      expect(last()[0]).toBe(0.5);
      fireEvent.pointerMove(slider(), at(900));
      expect(last()[0]).toBe(0);
    });

    it("stops where the light hangs or stands", () => {
      render(<Harness stop={{ label: "To ceiling", title: "Hang", at: 1.75, on: false, onPress: () => {} }} />);
      fireEvent.pointerDown(slider(), at(243));
      expect(last()).toEqual([1.75, { stop: true, held: false, typed: false }]);
    });
  });

  describe("a change given up", () => {
    const from = (clientY: number) => {
      fireEvent.pointerDown(slider(), { button: 0, pointerId: 1, clientY: 330 });
      fireEvent.pointerMove(slider(), { pointerId: 1, clientY });
    };

    it.each([
      { by: "Escape", giveUp: () => fireEvent.keyDown(slider(), { key: "Escape" }) },
      { by: "a pointer the system took", giveUp: () => fireEvent.pointerCancel(slider(), { pointerId: 1 }) },
    ])("goes back to where the drag began on $by, and stays with the stick", ({ giveUp }) => {
      render(<Harness />);
      from(210);
      expect(last()[0]).toBe(2);
      giveUp();
      expect(slider()).toHaveAttribute("aria-valuenow", "1");
      expect(last()).toEqual([1, { stop: false, held: true, typed: false }]);
      expect(onLeave).not.toHaveBeenCalled();
      fireEvent.pointerMove(slider(), { pointerId: 1, clientY: 240 });
      expect(slider()).toHaveAttribute("aria-valuenow", "1");
      // With nothing held any more, Escape is the way out.
      fireEvent.keyDown(slider(), { key: "Escape" });
      expect(onLeave).toHaveBeenCalledTimes(1);
    });

    it("is dropped by a card that only showed it, with nothing saved", () => {
      onCancel.mockReturnValue(true);
      render(<Harness />);
      from(210);
      fireEvent.keyDown(slider(), { key: "Escape" });
      fireEvent.pointerUp(slider(), { pointerId: 1 });
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onRelease).not.toHaveBeenCalled();
    });

    it("goes back on Escape while a key is held too", () => {
      render(<Harness />);
      fireEvent.keyDown(slider(), { key: "ArrowUp" });
      fireEvent.keyDown(slider(), { key: "ArrowUp", repeat: true });
      expect(slider()).toHaveAttribute("aria-valuenow", "1.1");
      fireEvent.keyDown(slider(), { key: "Escape" });
      expect(slider()).toHaveAttribute("aria-valuenow", "1");
      expect(onLeave).not.toHaveBeenCalled();
    });

    // The 3D room can go away under the hand, and the card stays with what it held.
    it("is dropped when the stick goes away under the hand, its saved steps left as they are", () => {
      onCancel.mockReturnValue(false);
      const { unmount } = render(<Harness />);
      from(210);
      unmount();
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onRelease).not.toHaveBeenCalled();
    });

    it("asks for nothing when the stick goes away at rest", () => {
      const { unmount } = render(<Harness />);
      unmount();
      expect(onCancel).not.toHaveBeenCalled();
      expect(onLeave).not.toHaveBeenCalled();
    });

    it("is no height again where the app picked it itself", () => {
      const onRestore = vi.fn<(held?: boolean) => void>();
      render(<Harness onRestore={onRestore} />);
      from(210);
      fireEvent.keyDown(slider(), { key: "Escape" });
      expect(onRestore).toHaveBeenCalledExactlyOnceWith(true);
      expect(slider()).toHaveAttribute("aria-valuenow", "1");
    });
  });

  describe("beside the light", () => {
    it("is placed by the view, without a render of its own", () => {
      render(<Harness />);
      const drawn = renders;
      expect(stick().style.height).toBe("300px");
      expect(stick().style.transform).toBe("translate(474px, 150px)");
      act(() => place({ ...SPOT, right: 560 }));
      expect(stick().style.transform).toBe("translate(574px, 150px)");
      expect(renders).toBe(drawn);
    });

    it("is away while the light is in the hand, or is not the one it is for", () => {
      render(<Harness />);
      expect(stick()).not.toHaveAttribute("data-away");
      for (const away of [null, { ...SPOT, id: "hue-1" }]) {
        act(() => place(away));
        expect(stick()).toHaveAttribute("data-away");
        act(() => place(SPOT));
        expect(stick()).not.toHaveAttribute("data-away");
      }
    });

    it("stops following once it goes", () => {
      const { unmount } = render(<Harness />);
      unmount();
      expect(unfollow).toHaveBeenCalledTimes(1);
    });
  });
});
