import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Painted } from "@/shared/contracts/painting";
import { kelvinToRgb } from "@/shared/lib/color";
import { SolidStage } from "../SolidStage";
import { __forgetPaintingForTests, type SolidDraft } from "../useSolidColorDraft";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

function renderSwatch(incoming: { r: number; g: number; b: number }) {
  render(<SolidStage dense solid={{ ...incoming, brightness: 1 }} onCommit={() => {}} />);
}

// Compact shows the colour as a swatch and its hex; the picker opens from it.
describe("SolidStage hex readout", () => {
  it("shows the uppercase hex for an integer colour", () => {
    renderSwatch({ r: 168, g: 173, b: 76 });
    expect(screen.getByText("#A8AD4C")).toBeTruthy();
  });

  // Floored before the readout moved onto the shared helper, reading `#7F00FE`.
  it("rounds a fractional channel instead of flooring it", () => {
    renderSwatch({ r: 127.6, g: 0, b: 254.5 });
    expect(screen.getByText("#8000FF")).toBeTruthy();
  });
});

describe("SolidStage — Colour and White", () => {
  function renderWith(incoming: { r: number; g: number; b: number; brightness: number; kelvin?: number | null }) {
    vi.useFakeTimers();
    const onCommit = vi.fn<(draft: { r: number; g: number; b: number; brightness: number; kelvin?: number | null }) => void>();
    const view = render(<SolidStage solid={incoming} onCommit={onCommit} />);
    return { onCommit, view };
  }

  it("opens on White with its temperature when the running solid is a white", () => {
    renderWith({ r: 255, g: 206, b: 166, brightness: 1, kelvin: 4000 });
    expect(screen.getByTestId("solid-tone-white")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("solid-kelvin")).toHaveValue("4000");
  });

  // Rust resolves the colour from the temperature too; the RGB sent is what the swatch shows.
  it("White sends the temperature with the white it makes", () => {
    const { onCommit } = renderWith({ r: 10, g: 20, b: 30, brightness: 0.5 });
    fireEvent.click(screen.getByTestId("solid-tone-white"));
    vi.runAllTimers();
    expect(onCommit).toHaveBeenLastCalledWith({ ...kelvinToRgb(4000), brightness: 0.5, kelvin: 4000, painted: {} });
    vi.useRealTimers();
  });

  it("Colour brings back the colour it had before White", () => {
    const { onCommit, view } = renderWith({ r: 250, g: 20, b: 140, brightness: 1 });
    fireEvent.click(screen.getByTestId("solid-tone-white"));
    vi.runAllTimers();
    view.rerender(
      <SolidStage solid={{ ...kelvinToRgb(4000), brightness: 1, kelvin: 4000 }} onCommit={onCommit} />,
    );
    fireEvent.click(screen.getByTestId("solid-tone-colour"));
    vi.runAllTimers();
    expect(onCommit).toHaveBeenLastCalledWith({ r: 250, g: 20, b: 140, brightness: 1, painted: {} });
    vi.useRealTimers();
  });

  it("Colour on a solid first seen as White keeps the white it showed", () => {
    const { onCommit } = renderWith({ r: 255, g: 177, b: 110, brightness: 1, kelvin: 3000 });
    fireEvent.click(screen.getByTestId("solid-tone-colour"));
    vi.runAllTimers();
    expect(onCommit).toHaveBeenLastCalledWith({ r: 255, g: 177, b: 110, brightness: 1, painted: {} });
    vi.useRealTimers();
  });
});

describe("SolidStage — over lights in colours of their own", () => {
  const painted = { desk: [{ from: 0, to: 10_000, r: 0, g: 0, b: 255 }] };
  const solid = { r: 10, g: 20, b: 30, brightness: 0.5 };
  const dim = (value: string) => fireEvent.change(screen.getByTestId("solid-brightness"), { target: { value } });

  // A brightness that named the painting would bring one back that another window has changed since.
  it("leaves them at a turn of the brightness, and takes them back with a colour", () => {
    vi.useFakeTimers();
    const onCommit = vi.fn<(draft: SolidDraft) => void>();
    render(<SolidStage solid={{ ...solid, painted }} onCommit={onCommit} />);
    dim("40");
    act(() => void vi.runAllTimers());
    expect(onCommit).toHaveBeenLastCalledWith({ ...solid, brightness: 0.4 });
    fireEvent.click(screen.getByTestId("solid-tone-white"));
    act(() => void vi.runAllTimers());
    expect(onCommit).toHaveBeenLastCalledWith({ ...kelvinToRgb(4000), brightness: 0.4, kelvin: 4000, painted: {} });
    vi.useRealTimers();
  });

  it("still takes them back where a brightness follows before the colour is sent", () => {
    vi.useFakeTimers();
    const onCommit = vi.fn<(draft: SolidDraft) => void>();
    render(<SolidStage solid={{ ...solid, painted }} onCommit={onCommit} />);
    fireEvent.click(screen.getByTestId("solid-tone-white"));
    dim("40");
    dim("30");
    act(() => void vi.runAllTimers());
    expect(onCommit).toHaveBeenLastCalledWith({ ...kelvinToRgb(4000), brightness: 0.3, kelvin: 4000, painted: {} });
    vi.useRealTimers();
  });
});

describe("SolidStage — the line for lights in colours of their own", () => {
  const painted = { desk: [{ from: 0, to: 10_000, r: 0, g: 0, b: 255 }] };
  const solid = { r: 10, g: 20, b: 30, brightness: 0.5 };
  const countOf = (of: Painted | null | undefined) => Object.keys(of ?? {}).length;

  it("leads to them, and once a colour for all took them back brings them again", () => {
    vi.useFakeTimers();
    __forgetPaintingForTests();
    const onCommit = vi.fn<(draft: SolidDraft) => void>();
    const onOpen = vi.fn<() => void>();
    render(<SolidStage solid={{ ...solid, painted }} onCommit={onCommit} own={{ countOf, onOpen }} />);
    fireEvent.click(screen.getByTestId("solid-own-colours"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("solid-tone-white"));
    act(() => void vi.runAllTimers());
    fireEvent.click(screen.getByTestId("solid-previous-colours"));
    act(() => void vi.runAllTimers());
    expect(onCommit).toHaveBeenLastCalledWith({ ...solid, painted });
    expect(screen.getByTestId("solid-own-colours")).toBeInTheDocument();
    vi.useRealTimers();
  });

  it("is not there with nothing painted, nor in the small stage", () => {
    __forgetPaintingForTests();
    render(<SolidStage solid={solid} onCommit={() => {}} own={{ countOf, onOpen: () => {} }} />);
    render(<SolidStage dense solid={{ ...solid, painted }} onCommit={() => {}} own={{ countOf, onOpen: () => {} }} />);
    expect(screen.queryByTestId("solid-own-colours")).toBeNull();
    expect(screen.queryByTestId("solid-previous-colours")).toBeNull();
  });
});

describe("SolidStage — the hex field beside the wheel", () => {
  it("sends the colour typed, and the wheel's recent colours hold it", () => {
    vi.useFakeTimers();
    window.localStorage.clear();
    const onCommit = vi.fn<(draft: { r: number; g: number; b: number }) => void>();
    render(<SolidStage solid={{ r: 255, g: 0, b: 0, brightness: 1 }} onCommit={onCommit} />);
    const field = screen.getByLabelText("common:ui.colorPicker.hexLabel");
    expect(field).toHaveValue("FF0000");

    fireEvent.change(field, { target: { value: "1a2b3c" } });
    fireEvent.keyDown(field, { key: "Enter" });
    vi.runAllTimers();
    expect(onCommit).toHaveBeenLastCalledWith(expect.objectContaining({ r: 0x1a, g: 0x2b, b: 0x3c }));
    expect(screen.getByTitle("#1A2B3C")).toBeInTheDocument();
    vi.useRealTimers();
  });

  it("is there for a colour only", () => {
    render(<SolidStage solid={{ r: 255, g: 206, b: 166, brightness: 1, kelvin: 4000 }} onCommit={() => {}} />);
    expect(screen.queryByLabelText("common:ui.colorPicker.hexLabel")).toBeNull();
  });
});

// Third in the compact window and under the wheel in the full one, it moved with every change of mode.
describe("SolidStage — brightness", () => {
  it.each([true, false])("comes before the colour, dense %s", (dense) => {
    for (const kelvin of [undefined, 4000]) {
      const view = render(<SolidStage dense={dense} solid={{ r: 255, g: 0, b: 0, brightness: 1, kelvin }} onCommit={() => {}} />);
      const after = screen.getByTestId("solid-brightness").compareDocumentPosition(screen.getByTestId("solid-tone-colour"));
      expect(after).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(screen.getAllByRole("slider")[0]).toBe(screen.getByTestId("solid-brightness"));
      view.unmount();
    }
  });
});

describe("SolidStage — switching between Colour and White", () => {
  it.each([true, false])("keeps the choice under the keyboard, dense %s", (dense) => {
    render(<SolidStage dense={dense} solid={{ r: 255, g: 0, b: 0, brightness: 1 }} onCommit={() => {}} />);
    const colour = screen.getByTestId("solid-tone-colour");
    colour.focus();
    fireEvent.keyDown(colour, { key: "ArrowRight" });
    expect(screen.getByTestId("solid-kelvin")).toBeInTheDocument();
    expect(screen.getByTestId("solid-tone-white")).toHaveFocus();
  });

  it("fades the new control in, and nothing arrives when the stage opens", () => {
    render(<SolidStage solid={{ r: 255, g: 0, b: 0, brightness: 1 }} onCommit={() => {}} />);
    const panel = () => screen.getByTestId("solid-tone-body");
    expect(panel()).not.toHaveAttribute("data-entering");

    fireEvent.click(screen.getByTestId("solid-tone-white"));
    expect(screen.getByTestId("solid-kelvin")).toBeInTheDocument();
    expect(panel()).toHaveAttribute("data-entering");
    fireEvent.animationEnd(panel());
    expect(panel()).not.toHaveAttribute("data-entering");
  });
});
