import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import { PREVIEW_INTENT_MS, TemplatesPopover } from "../TemplatesPopover";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

type Apply = (template: RoomMapConfig) => void;

function Harness(props: { onPreview: (template: RoomMapConfig | null) => void; onMoveOn?: () => void; onApply: Apply; onClose?: () => void; open?: boolean; full?: boolean }) {
  const anchor = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button ref={anchor} type="button">
        anchor
      </button>
      <TemplatesPopover open={props.open ?? true} onClose={props.onClose ?? (() => {})} anchorRef={anchor} id="t" onPreview={props.onPreview} onMoveOn={props.onMoveOn} onApply={props.onApply} full={props.full} />
    </>
  );
}

const card = (id: string) => screen.getByTestId(`template-${id}`);
const wait = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("TemplatesPopover", () => {
  it("shows the template the pointer rests on, not every one it crosses, and the room again once it leaves", () => {
    const onPreview = vi.fn<(template: RoomMapConfig | null) => void>();
    render(<Harness onPreview={onPreview} onApply={vi.fn<Apply>()} />);
    fireEvent.pointerMove(card("tv55"));
    wait(PREVIEW_INTENT_MS / 2);
    fireEvent.pointerMove(card("studio"));
    wait(PREVIEW_INTENT_MS);
    expect(onPreview).toHaveBeenCalledOnce();
    expect(onPreview.mock.calls[0]![0]!.dimensions.widthMeters).toBe(6);
    expect(card("studio")).toHaveAttribute("data-previewing");
    expect(card("tv55")).not.toHaveAttribute("data-previewing");
    fireEvent.pointerLeave(screen.getByTestId("templates-cards"));
    wait(PREVIEW_INTENT_MS);
    expect(onPreview).toHaveBeenLastCalledWith(null);
  });

  it("says nothing more as it closes under the pointer, which leaves the cards then", () => {
    const onMoveOn = vi.fn<() => void>();
    const drawer = (open: boolean) => <Harness open={open} onPreview={vi.fn<(template: RoomMapConfig | null) => void>()} onMoveOn={onMoveOn} onApply={vi.fn<Apply>()} />;
    const { rerender } = render(drawer(true));
    fireEvent.pointerMove(card("studio"));
    wait(PREVIEW_INTENT_MS);
    onMoveOn.mockClear();
    rerender(drawer(false));
    fireEvent.pointerLeave(screen.getByTestId("templates-cards"));
    expect(onMoveOn).not.toHaveBeenCalled();
  });

  it("waits for the pointer to rest on a card, and says at once that it went on", () => {
    const onPreview = vi.fn<(template: RoomMapConfig | null) => void>();
    const onMoveOn = vi.fn<() => void>();
    render(<Harness onPreview={onPreview} onMoveOn={onMoveOn} onApply={vi.fn<Apply>()} />);
    for (let x = 0; x < 100; x += 10) {
      fireEvent.pointerMove(card("tv55"), { clientX: x, clientY: 5 });
      wait(PREVIEW_INTENT_MS / 4);
    }
    expect(onPreview).not.toHaveBeenCalled();
    // A hand at rest is not quite still.
    fireEvent.pointerMove(card("tv55"), { clientX: 91, clientY: 6 });
    wait((PREVIEW_INTENT_MS * 3) / 4);
    expect(onPreview).toHaveBeenCalledOnce();
    onMoveOn.mockClear();
    fireEvent.pointerMove(card("tv55"), { clientX: 60, clientY: 6 });
    expect(onMoveOn).not.toHaveBeenCalled();
    fireEvent.pointerMove(card("studio"), { clientX: 200, clientY: 6 });
    expect(onMoveOn).toHaveBeenCalledOnce();
    expect(onPreview).toHaveBeenCalledOnce();
  });

  it("shows nothing for a card that opened under a still pointer", () => {
    const onPreview = vi.fn<(template: RoomMapConfig | null) => void>();
    render(<Harness onPreview={onPreview} onApply={vi.fn<Apply>()} />);
    fireEvent.pointerEnter(card("tv55"));
    wait(PREVIEW_INTENT_MS * 2);
    expect(onPreview).not.toHaveBeenCalled();
  });

  it("changes nothing on opening, previews from the keys, and applies the pressed template without a late preview", () => {
    const onPreview = vi.fn<(template: RoomMapConfig | null) => void>();
    const onApply = vi.fn<Apply>();
    render(<Harness onPreview={onPreview} onApply={onApply} />);
    expect(card("tv55")).toHaveFocus();
    wait(PREVIEW_INTENT_MS * 2);
    expect(onPreview).not.toHaveBeenCalled();
    fireEvent.keyDown(card("tv55"), { key: "ArrowRight" });
    expect(card("ldesk")).toHaveFocus();
    wait(PREVIEW_INTENT_MS);
    expect(onPreview).toHaveBeenLastCalledWith(expect.objectContaining({ dimensions: expect.objectContaining({ widthMeters: 3.2 }) }), { top: expect.any(Number), left: expect.any(Number), right: expect.any(Number) });
    onPreview.mockClear();
    fireEvent.keyDown(card("ldesk"), { key: "ArrowRight" });
    fireEvent.click(card("fullroom"));
    wait(PREVIEW_INTENT_MS * 2);
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ dimensions: expect.objectContaining({ widthMeters: 5.5 }), laidOut: { template: "fullroom" } }));
    expect(onPreview).not.toHaveBeenCalled();
  });

  // The editor leaves every key alone while a template is on show: Escape is the drawer's own.
  it("closes on Escape from a card", () => {
    const onClose = vi.fn<() => void>();
    render(<Harness onPreview={vi.fn<(template: RoomMapConfig | null) => void>()} onApply={vi.fn<Apply>()} onClose={onClose} />);
    fireEvent.keyDown(card("tv55"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes when Tab leaves it, handing focus back to its anchor", () => {
    const onClose = vi.fn<() => void>();
    render(<Harness onPreview={vi.fn<(template: RoomMapConfig | null) => void>()} onApply={vi.fn<Apply>()} onClose={onClose} />);
    fireEvent.blur(card("tv55"), { relatedTarget: null });
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "anchor" })).toHaveFocus();
  });

  // Its cards animate out under a still pointer, and leaving them then asked for the room back.
  it("previews nothing once closed, from a rest that was pending or a leave on the way out", () => {
    const onPreview = vi.fn<(template: RoomMapConfig | null) => void>();
    const onApply = vi.fn<Apply>();
    const { rerender } = render(<Harness onPreview={onPreview} onApply={onApply} />);
    fireEvent.pointerMove(card("tv55"));
    rerender(<Harness onPreview={onPreview} onApply={onApply} open={false} />);
    fireEvent.pointerLeave(screen.getByTestId("templates-cards"));
    wait(PREVIEW_INTENT_MS * 2);
    expect(onPreview).not.toHaveBeenCalled();
  });

  it("still shows the rooms in a full list, says why none opens, and does nothing on a press", () => {
    const onPreview = vi.fn<(template: RoomMapConfig | null) => void>();
    const onApply = vi.fn<Apply>();
    const { rerender } = render(<Harness onPreview={onPreview} onApply={onApply} full />);
    fireEvent.pointerMove(card("tv55"));
    wait(PREVIEW_INTENT_MS);
    expect(onPreview).toHaveBeenCalledOnce();
    fireEvent.click(card("tv55"));
    expect(onApply).not.toHaveBeenCalled();
    expect(card("tv55")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("templates-full")).toHaveTextContent("roomMap:rooms.full");
    rerender(<Harness onPreview={onPreview} onApply={onApply} />);
    expect(screen.queryByTestId("templates-full")).toBeNull();
    expect(card("tv55")).not.toHaveAttribute("aria-disabled");
  });
});
