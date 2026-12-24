import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Popover } from "../Popover";

function setup(open: boolean, onClose = vi.fn<() => void>()) {
  const anchor = createRef<HTMLButtonElement>();
  const view = render(
    <>
      <button ref={anchor} type="button">anchor</button>
      <Popover open={open} onClose={onClose} anchorRef={anchor} role="listbox" label="places">
        <span>inside</span>
      </Popover>
    </>,
  );
  return { anchor, onClose, view };
}

afterEach(() => document.documentElement.removeAttribute("data-reduced-motion"));

describe("Popover", () => {
  it("closes on Esc and on a press outside, not on a press inside", () => {
    const { onClose } = setup(true);
    fireEvent.pointerDown(screen.getByText("inside"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  // A field that saves on leaving never leaves when it is unmounted: React reports no blur for it.
  it("lets a field in it save before a press outside closes it, with no exit to wait through", () => {
    document.documentElement.setAttribute("data-reduced-motion", "");
    const onSave = vi.fn<(value: string) => void>();
    function Host() {
      const anchor = useRef<HTMLButtonElement | null>(null);
      const [open, setOpen] = useState(true);
      return (
        <>
          <button ref={anchor} type="button">anchor</button>
          <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchor} role="dialog" label="sheet">
            <input defaultValue="1" onBlur={(event) => onSave(event.currentTarget.value)} />
          </Popover>
        </>
      );
    }
    render(<Host />);
    const input = screen.getByRole("textbox");
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "2.5" } });
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onSave).toHaveBeenCalledExactlyOnceWith("2.5");
  });

  it("stays for its exit after closing, then goes (animationend or the fallback)", () => {
    vi.useFakeTimers();
    const anchor = createRef<HTMLButtonElement>();
    const onClose = vi.fn<() => void>();
    const ui = (open: boolean) => (
      <>
        <button ref={anchor} type="button">anchor</button>
        <Popover open={open} onClose={onClose} anchorRef={anchor} role="listbox" label="places">
          <span>inside</span>
        </Popover>
      </>
    );
    const { rerender } = render(ui(true));
    rerender(ui(false));
    expect(screen.getByRole("listbox", { hidden: true })).toHaveAttribute("aria-hidden", "true");
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.queryByRole("listbox", { hidden: true })).toBeNull();
    vi.useRealTimers();
  });

  // A list opened below a control near the window's foot would run off it: it opens above instead,
  // and below again where it fits.
  it.each([
    { anchorTop: 560, placed: /above/ },
    { anchorTop: 100, placed: /below/ },
  ])("opens below unless it would run off the window (anchor at $anchorTop)", ({ anchorTop, placed }) => {
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
    vi.stubGlobal("innerHeight", 620);
    const anchor = createRef<HTMLButtonElement>();
    render(
      <>
        <button ref={anchor} type="button">anchor</button>
        <Popover open onClose={() => {}} anchorRef={anchor} side="below" role="listbox" label="places">
          <span>inside</span>
        </Popover>
      </>,
    );
    vi.spyOn(anchor.current!, "getBoundingClientRect").mockReturnValue(
      { top: anchorTop, bottom: anchorTop + 30, left: 100, right: 160, width: 60, height: 30, x: 100, y: anchorTop } as DOMRect,
    );
    // Placement is measured on open; reopen with the anchor where the test put it.
    height.mockClear();
    const view = render(
      <Popover open onClose={() => {}} anchorRef={anchor} side="below" role="dialog" label="again">
        <span>again</span>
      </Popover>,
    );
    expect(screen.getByRole("dialog").className).toMatch(placed);
    view.unmount();
    height.mockRestore();
    vi.unstubAllGlobals();
  });

  // A long list in a short window — the effect list in the preview popup — fits on neither side:
  // it opens on the roomier one, no taller than the room there, and scrolls inside.
  it("caps a popover that fits on neither side to the roomier one", () => {
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(700);
    vi.stubGlobal("innerHeight", 540);
    const anchor = createRef<HTMLButtonElement>();
    render(<button ref={anchor} type="button">anchor</button>);
    vi.spyOn(anchor.current!, "getBoundingClientRect").mockReturnValue(
      { top: 300, bottom: 330, left: 100, right: 160, width: 60, height: 30, x: 100, y: 300 } as DOMRect,
    );
    const view = render(
      <Popover open onClose={() => {}} anchorRef={anchor} side="below" role="dialog" label="long">
        <span>long</span>
      </Popover>,
    );

    const pop = screen.getByRole("dialog");
    expect(pop.className).toMatch(/above/);
    // Above the anchor: 300 - 10 of gap - 8 of margin.
    expect(pop.style.maxHeight).toBe("282px");
    expect(pop.style.top).toBe("8px");
    view.unmount();
    height.mockRestore();
    vi.unstubAllGlobals();
  });

  it("leaves the scrolling to a child that scrolls itself", () => {
    const anchor = createRef<HTMLButtonElement>();
    const ui = (childScrolls: boolean) => (
      <>
        <button ref={anchor} type="button">anchor</button>
        <Popover open onClose={() => {}} anchorRef={anchor} role="dialog" label="list" childScrolls={childScrolls}>
          <span>row</span>
        </Popover>
      </>
    );
    const { rerender } = render(ui(false));
    expect(screen.getByText("row").parentElement!.className).not.toMatch(/childScrolls/);

    rerender(ui(true));
    expect(screen.getByText("row").parentElement!.className).toMatch(/childScrolls/);
  });

  // Room settings gains its shape rows after it opens; placed only once, it ran off the window.
  it("places itself again when its content grows", () => {
    let fire: () => void = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          fire = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    let h = 100;
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => h);
    vi.stubGlobal("innerHeight", 620);
    const anchor = createRef<HTMLButtonElement>();
    render(<button ref={anchor} type="button">anchor</button>);
    vi.spyOn(anchor.current!, "getBoundingClientRect").mockReturnValue(
      { top: 400, bottom: 430, left: 100, right: 160, width: 60, height: 30, x: 100, y: 400 } as DOMRect,
    );
    const view = render(
      <Popover open onClose={() => {}} anchorRef={anchor} side="above" role="dialog" label="grows">
        <span>grows</span>
      </Popover>,
    );
    const pop = screen.getByRole("dialog");
    expect(pop.style.top).toBe("290px");

    h = 300;
    act(() => fire());
    expect(pop.style.top).toBe("90px");
    view.unmount();
    height.mockRestore();
    vi.unstubAllGlobals();
  });

  // The room's lights popover holds the effect list: a choice in the list closed both.
  it("keeps an outer popover open for a press or Esc in one opened inside it", () => {
    const outerClose = vi.fn<() => void>();
    function Nested() {
      const outerAnchor = useRef<HTMLButtonElement | null>(null);
      const innerAnchor = useRef<HTMLButtonElement | null>(null);
      const [inner, setInner] = useState(true);
      return (
        <>
          <button ref={outerAnchor} type="button">outer anchor</button>
          <Popover open onClose={outerClose} anchorRef={outerAnchor} role="dialog" label="outer">
            <button ref={innerAnchor} type="button">field</button>
            <Popover open={inner} onClose={() => setInner(false)} anchorRef={innerAnchor} role="listbox" label="inner">
              <span>choice</span>
            </Popover>
          </Popover>
        </>
      );
    }
    render(<Nested />);
    fireEvent.pointerDown(screen.getByText("choice"));
    expect(outerClose).not.toHaveBeenCalled();
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(outerClose).not.toHaveBeenCalled();
    expect(screen.getByRole("listbox", { hidden: true })).toHaveAttribute("aria-hidden", "true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(outerClose).toHaveBeenCalledOnce();
  });
});
