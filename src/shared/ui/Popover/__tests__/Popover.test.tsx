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

  // The rounded width was half a pixel under what the longest row needs, and that row wrapped.
  it("is as wide as its content to the last part of a pixel", () => {
    const styleOf = window.getComputedStyle.bind(window);
    const measured = vi
      .spyOn(window, "getComputedStyle")
      .mockImplementation((element) => new Proxy(styleOf(element), { get: (style, key) => (key === "width" ? "227.4px" : Reflect.get(style, key, style)) }));
    const anchor = createRef<HTMLButtonElement>();
    render(
      <>
        <button ref={anchor} type="button">anchor</button>
        <Popover open onClose={() => {}} anchorRef={anchor} width="fit" role="listbox" label="areas">
          <span>inside</span>
        </Popover>
      </>,
    );
    expect(screen.getByRole("listbox").style.width).toBe("228px");
    measured.mockRestore();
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

  // The box and its own scroll height both shrink with the cap, so the next look found that it fitted, let
  // go, found that it did not: twelve rooms ran under the status bar and back.
  it.each([false, true])("stays capped when it looks again (child scrolls: %s)", (childScrolls) => {
    let fire: () => void = () => {};
    vi.stubGlobal("ResizeObserver", class {
      constructor(cb: () => void) {
        fire = cb;
      }
      observe() {}
      disconnect() {}
    });
    vi.stubGlobal("innerHeight", 540);
    const capOf = (node: HTMLElement) => Number.parseFloat(node.closest<HTMLElement>('[role="dialog"]')?.style.maxHeight || "700");
    const scroller = (node: HTMLElement) => node.dataset.list !== undefined || (!childScrolls && node.querySelector(":scope > * > [data-list]") !== null);
    const box = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return Math.min(700, capOf(this)); });
    const client = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) { return Math.min(700, capOf(this)); });
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) { return scroller(this) ? 700 : Math.min(700, capOf(this)); });
    const anchor = createRef<HTMLButtonElement>();
    render(<button ref={anchor} type="button">anchor</button>);
    vi.spyOn(anchor.current!, "getBoundingClientRect").mockReturnValue(
      { top: 40, bottom: 70, left: 100, right: 160, width: 60, height: 30, x: 100, y: 40 } as DOMRect,
    );
    const view = render(
      <Popover open onClose={() => {}} anchorRef={anchor} side="below" role="dialog" label="long" childScrolls={childScrolls}>
        <div data-list="">long</div>
      </Popover>,
    );
    const pop = screen.getByRole("dialog");
    const capped = pop.style.maxHeight;
    expect(capped).not.toBe("");
    act(() => fire());
    expect(pop.style.maxHeight).toBe(capped);
    view.unmount();
    for (const spy of [box, client, scroll]) spy.mockRestore();
    vi.unstubAllGlobals();
  });

  // Counted whole, a long list that stops at 320 px stood far over its button.
  it("stands on its button when its list keeps to a height of its own", () => {
    const heights = { offsetHeight: 330, clientHeight: 320, scrollHeight: 700 } as const;
    const spies = (Object.keys(heights) as (keyof typeof heights)[]).map((key) =>
      vi.spyOn(HTMLElement.prototype, key, "get").mockImplementation(function (this: HTMLElement) { return this.dataset.list === undefined ? 330 : heights[key]; }),
    );
    vi.stubGlobal("innerHeight", 800);
    const anchor = createRef<HTMLButtonElement>();
    render(<button ref={anchor} type="button">anchor</button>);
    vi.spyOn(anchor.current!, "getBoundingClientRect").mockReturnValue({ top: 730, bottom: 770, left: 100, right: 160, width: 60, height: 40, x: 100, y: 730 } as DOMRect);
    render(
      <Popover open onClose={() => {}} anchorRef={anchor} role="dialog" label="own" childScrolls>
        <div data-list="" style={{ maxHeight: "320px" }}>long</div>
      </Popover>,
    );
    expect(screen.getByRole("dialog").style.top).toBe("390px");
    expect(screen.getByRole("dialog").style.maxHeight).toBe("");
    for (const spy of spies) spy.mockRestore();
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

  // Fixed in place, it stayed where it opened: the notch pointed at another row, and a question ended
  // up beside the wrong setting.
  describe("when what it is anchored to moves", () => {
    const rect = (top: number, height: number) =>
      ({ top, bottom: top + height, left: 100, right: 160, width: 60, height, x: 100, y: top }) as DOMRect;

    function openInScroller() {
      const onClose = vi.fn<() => void>();
      const anchor = createRef<HTMLButtonElement>();
      const view = (open: boolean) => (
        <>
          <div data-testid="page" style={{ overflowY: "auto" }}>
            <button ref={anchor} type="button">anchor</button>
            <Popover open={open} onClose={onClose} anchorRef={anchor} side="below" role="dialog" label="tip">
              <div data-testid="list">long list</div>
            </Popover>
          </div>
          <div data-testid="elsewhere" />
        </>
      );
      const { rerender } = render(view(false));
      let top = 100;
      vi.spyOn(anchor.current!, "getBoundingClientRect").mockImplementation(() => rect(top, 30));
      vi.spyOn(screen.getByTestId("page"), "getBoundingClientRect").mockReturnValue(rect(40, 500));
      rerender(view(true));
      const moveTo = (next: number, moved: "scroll" | "resize", target: Element | Window) => {
        top = next;
        act(() => {
          target.dispatchEvent(new Event(moved));
        });
      };
      return { onClose, moveTo, pop: screen.getByRole("dialog") };
    }

    it("follows it while the page scrolls or the window is resized", () => {
      const { onClose, moveTo, pop } = openInScroller();
      expect(pop.style.top).toBe("140px");

      moveTo(60, "scroll", screen.getByTestId("page"));
      expect(pop.style.top).toBe("100px");

      moveTo(200, "resize", window);
      expect(pop.style.top).toBe("240px");
      expect(onClose).not.toHaveBeenCalled();
    });

    it("closes once it has left its scroller", () => {
      const { onClose, moveTo } = openInScroller();
      moveTo(0, "scroll", screen.getByTestId("page"));
      expect(onClose).toHaveBeenCalledOnce();
    });

    it("pays no heed to its own list scrolling, or a scroller elsewhere", () => {
      const { onClose, moveTo, pop } = openInScroller();
      moveTo(0, "scroll", screen.getByTestId("list"));
      moveTo(0, "scroll", screen.getByTestId("elsewhere"));
      expect(onClose).not.toHaveBeenCalled();
      expect(pop.style.top).toBe("140px");
    });
  });
});
