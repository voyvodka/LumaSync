import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { PickerList } from "../PickerList";

describe("PickerList", () => {
  it("moves the selection to the picked row first and hands the pick over after it lands", () => {
    vi.useFakeTimers();
    const onPick = vi.fn<(i: number) => void>();
    const anchor = createRef<HTMLButtonElement>();
    render(
      <>
        <button ref={anchor} type="button">anchor</button>
        <PickerList
          open
          onClose={() => {}}
          anchorRef={anchor}
          id="list"
          label="places"
          items={["Top-left", "Top-right", "Bottom-right"]}
          itemKey={(s) => s}
          renderItem={(s) => s}
          selectedIndex={0}
          onPick={onPick}
        />
      </>,
    );
    act(() => screen.getByRole("option", { name: "Bottom-right" }).click());

    expect(screen.getByRole("option", { name: "Bottom-right" })).toHaveAttribute("aria-selected", "true");
    expect(onPick).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(onPick).toHaveBeenCalledWith(2);
    vi.useRealTimers();
  });

  it("takes a pick back when the list is closed before it lands", () => {
    vi.useFakeTimers();
    const onPick = vi.fn<(i: number) => void>();
    const anchor = createRef<HTMLButtonElement>();
    const list = (open: boolean) => (
      <>
        <button ref={anchor} type="button">anchor</button>
        <PickerList
          open={open}
          onClose={() => {}}
          anchorRef={anchor}
          id="list"
          label="places"
          items={["Top-left", "Top-right"]}
          itemKey={(s) => s}
          renderItem={(s) => s}
          selectedIndex={0}
          onPick={onPick}
        />
      </>
    );
    const { rerender } = render(list(true));
    act(() => screen.getByRole("option", { name: "Top-right" }).click());
    rerender(list(false));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onPick).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("lists a disabled row but never hands it over", () => {
    vi.useFakeTimers();
    const onPick = vi.fn<(i: number) => void>();
    const anchor = createRef<HTMLButtonElement>();
    render(
      <>
        <button ref={anchor} type="button">anchor</button>
        <PickerList
          open
          onClose={() => {}}
          anchorRef={anchor}
          id="list"
          label="areas"
          items={["Free", "Held"]}
          itemKey={(s) => s}
          renderItem={(s) => s}
          selectedIndex={0}
          isDisabled={(s) => s === "Held"}
          onPick={onPick}
        />
      </>,
    );
    const held = screen.getByRole("option", { name: "Held" });
    expect(held).toHaveAttribute("aria-disabled", "true");
    act(() => held.click());
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onPick).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("puts focus on the current row when it opens", () => {
    const anchor = createRef<HTMLButtonElement>();
    render(
      <>
        <button ref={anchor} type="button">anchor</button>
        <PickerList
          open
          onClose={() => {}}
          anchorRef={anchor}
          id="list"
          label="places"
          items={["Top-left", "Top-right"]}
          itemKey={(s) => s}
          renderItem={(s) => s}
          selectedIndex={1}
          onPick={() => {}}
        />
      </>,
    );
    expect(screen.getByRole("option", { name: "Top-right" })).toHaveFocus();
  });

  it("ends in a row of its own where one is given: the arrows reach it, and it is none of the items", () => {
    const onPick = vi.fn<(i: number) => void>();
    const onNew = vi.fn<() => void>();
    const anchor = createRef<HTMLButtonElement>();
    render(
      <>
        <button ref={anchor} type="button">anchor</button>
        <PickerList
          open
          onClose={() => {}}
          anchorRef={anchor}
          id="list"
          label="areas"
          items={["TV"]}
          itemKey={(s) => s}
          renderItem={(s) => s}
          selectedIndex={0}
          onPick={onPick}
          last={{ label: "New area", onPick: onNew }}
        />
      </>,
    );
    fireEvent.keyDown(screen.getByRole("option", { name: "TV" }), { key: "ArrowDown" });
    const last = screen.getByRole("option", { name: "New area" });
    expect(last).toHaveFocus();
    fireEvent.click(last);
    expect(onNew).toHaveBeenCalledOnce();
    expect(onPick).not.toHaveBeenCalled();
  });
});
