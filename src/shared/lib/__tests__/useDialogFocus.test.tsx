import { act, render, screen } from "@testing-library/react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useModalOpen } from "@/shared/lib/modalOpen";
import { useDialogFocus } from "@/shared/lib/useDialogFocus";

function Dialog({ open, onClose }: { open: boolean; onClose?: () => void }) {
  const { containerRef, handleKeyDown } = useDialogFocus(open, { onClose });
  if (!open) return null;
  return (
    <div ref={containerRef} onKeyDown={handleKeyDown} tabIndex={-1} role="dialog" aria-modal="true">
      <button type="button">first</button>
      <button type="button">second</button>
    </div>
  );
}

function Harness({ open, onClose }: { open: boolean; onClose?: () => void }) {
  return (
    <>
      <button type="button">opener</button>
      <Dialog open={open} onClose={onClose} />
    </>
  );
}

describe("useDialogFocus", () => {
  it("moves focus into the dialog when it opens", () => {
    const { rerender } = render(<Harness open={false} />);
    screen.getByText("opener").focus();

    rerender(<Harness open />);

    expect(document.activeElement).toBe(screen.getByText("first"));
  });

  it("returns focus to whatever opened it", () => {
    const { rerender } = render(<Harness open={false} />);
    const opener = screen.getByText("opener");
    opener.focus();

    rerender(<Harness open />);
    rerender(<Harness open={false} />);

    expect(document.activeElement).toBe(opener);
  });

  it("wraps Tab from the last control back to the first", async () => {
    const user = userEvent.setup();
    render(<Harness open />);
    screen.getByText("second").focus();

    await user.tab();

    expect(document.activeElement).toBe(screen.getByText("first"));
  });

  it("wraps Shift+Tab from the first control to the last", async () => {
    const user = userEvent.setup();
    render(<Harness open />);
    screen.getByText("first").focus();

    await user.tab({ shift: true });

    expect(document.activeElement).toBe(screen.getByText("second"));
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness open onClose={onClose} />);

    await user.keyboard("{Escape}");

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ignores Escape for a dialog that must be answered", async () => {
    const user = userEvent.setup();
    render(<Harness open />);

    await user.keyboard("{Escape}");

    expect(document.activeElement).toBe(screen.getByText("first"));
  });

  describe("with an opener that is inert while a dialog is up", () => {
    function LockedHarness({ open, other = false }: { open: boolean; other?: boolean }) {
      const locked = useModalOpen();
      return (
        <>
          <div inert={locked}>
            <button type="button">opener</button>
          </div>
          <button type="button">elsewhere</button>
          <Dialog open={open} />
          {other && <OtherDialog />}
        </>
      );
    }

    function OtherDialog() {
      const { containerRef } = useDialogFocus(true);
      return (
        <div ref={containerRef} tabIndex={-1}>
          <button type="button">other</button>
        </div>
      );
    }

    beforeEach(() => {
      const focus = HTMLElement.prototype.focus;
      // A browser ignores focus() inside an inert subtree; the test DOM does not.
      vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement) {
        if (this.closest("[inert]") === null) focus.call(this);
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    async function openedFromOpener() {
      const view = render(<LockedHarness open={false} />);
      screen.getByText("opener").focus();
      view.rerender(<LockedHarness open />);
      expect(screen.getByText("first")).toHaveFocus();
      return view;
    }

    it("returns focus to it once it can take focus", async () => {
      const { rerender } = await openedFromOpener();

      rerender(<LockedHarness open={false} />);
      await act(async () => {});

      expect(screen.getByText("opener")).toHaveFocus();
    });

    // `act` flushes React's work itself, so the order is checked on React's own schedule as well.
    it.each([
      ["a key press", (close: () => void) => flushSync(close)],
      ["an update of its own", (close: () => void) => close()],
    ])("returns focus to it when %s closes the dialog outside act", async (_name, commit) => {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
      const host = document.body.appendChild(document.createElement("div"));
      const root = createRoot(host);
      try {
        root.render(<LockedHarness open={false} />);
        await vi.waitFor(() => screen.getByText("opener"));
        screen.getByText("opener").focus();
        flushSync(() => root.render(<LockedHarness open />));
        await vi.waitFor(() => expect(screen.getByText("opener").closest("[inert]")).not.toBeNull());
        expect(screen.getByText("first")).toHaveFocus();

        commit(() => root.render(<LockedHarness open={false} />));

        await vi.waitFor(() => expect(screen.getByText("opener")).toHaveFocus());
      } finally {
        flushSync(() => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
      }
    });

    it("leaves focus where something else has put it meanwhile", async () => {
      const { rerender } = await openedFromOpener();

      rerender(<LockedHarness open={false} />);
      screen.getByText("elsewhere").focus();
      await act(async () => {});

      expect(screen.getByText("elsewhere")).toHaveFocus();
    });

    it("leaves focus in a dialog that opens as this one closes", async () => {
      const { rerender } = await openedFromOpener();

      rerender(<LockedHarness open={false} other />);
      await act(async () => {});

      expect(screen.getByText("other")).toHaveFocus();
    });
  });
});
