import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { __resetPreferencesForTests } from "@/features/persistence/preferences";

import { EDIT_STAGES, type EditStage } from "../../model/editStage";
import { CornerControls, type CornerHistoryControls } from "../CornerControls";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const saves = vi.hoisted(() => [] as object[]);
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: () => Promise.resolve({}),
    save: (partial: object) => {
      saves.push(partial);
      return Promise.resolve();
    },
    onSaved: () => () => {},
  },
}));
beforeEach(() => {
  saves.length = 0;
  __resetPreferencesForTests();
});

const past = (overrides: Partial<CornerHistoryControls> = {}): CornerHistoryControls => ({ canUndo: false, canRedo: false, onUndo: vi.fn<() => void>(), onRedo: vi.fn<() => void>(), ...overrides });

describe("CornerControls", () => {
  it("keeps undo and redo reachable but inert while there is nothing to undo or redo", () => {
    const controls = past();
    render(<CornerControls roomAware={null} history={controls} />);
    const undo = screen.getByRole("button", { name: "roomMap:toolbar.undo" });
    const redo = screen.getByRole("button", { name: "roomMap:toolbar.redo" });
    expect(undo).toHaveAttribute("aria-disabled", "true");
    expect(redo).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(undo);
    expect(controls.onUndo).not.toHaveBeenCalled();
  });

  it("undoes and redoes when there is history", () => {
    const controls = past({ canUndo: true, canRedo: true });
    render(<CornerControls roomAware={null} history={controls} />);
    fireEvent.click(screen.getByRole("button", { name: "roomMap:toolbar.undo" }));
    fireEvent.click(screen.getByRole("button", { name: "roomMap:toolbar.redo" }));
    expect(controls.onUndo).toHaveBeenCalledTimes(1);
    expect(controls.onRedo).toHaveBeenCalledTimes(1);
  });

  it("switches snapping by the magnet over an edited room, on as it comes, and saves it", async () => {
    render(<CornerControls roomAware={null} history={past()} />);
    const magnet = screen.getByRole("button", { name: "roomMap:settings.snapToObjects" });
    expect(magnet).toHaveAttribute("aria-pressed", "true");
    await act(async () => fireEvent.click(magnet));
    expect(magnet).toHaveAttribute("aria-pressed", "false");
    expect(saves).toEqual([{ roomMapSnapToObjects: false }]);
  });

  it("shows only the room-aware pill over the 3D room, and nothing when room-aware is off", () => {
    const { rerender, container } = render(<CornerControls roomAware={{ state: "active" }} />);
    expect(screen.getByRole("button", { name: "roomMap:roomAware.ariaLabel" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "roomMap:toolbar.undo" })).not.toBeInTheDocument();

    rerender(<CornerControls roomAware={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("reads paused, with the Hue reason, when Hue cannot stream", () => {
    render(<CornerControls roomAware={{ state: "paused", reason: "keyRejected" }} history={past()} />);
    expect(screen.queryByRole("button", { name: "roomMap:roomAware.ariaLabel" })).not.toBeInTheDocument();
    const chip = screen.getByRole("button", { name: "roomMap:roomAware.pausedAriaLabel" });
    expect(chip).toHaveTextContent("roomMap:roomAware.pausedLabel");
    fireEvent.click(chip);
    const panel = document.getElementById(chip.getAttribute("aria-controls") ?? "");
    expect(panel).toHaveTextContent("roomMap:roomAware.paused.keyRejected");
    expect(panel).toHaveTextContent("roomMap:roomAware.pausedWhy");
    expect(panel).not.toHaveTextContent("roomMap:roomAware.why");
  });

  // A disclosure rather than a hover tooltip, so the explanation is reachable
  // from the keyboard; Escape must close it without reaching the editor's own
  // Escape (deselect).
  it("discloses the room-aware explanation and closes it on Escape", () => {
    const onEditorKey = vi.fn();
    render(
      <div onKeyDown={onEditorKey}>
        <CornerControls roomAware={{ state: "active" }} history={past()} />
      </div>,
    );
    const chip = screen.getByRole("button", { name: "roomMap:roomAware.ariaLabel" });
    expect(chip).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("roomMap:roomAware.body")).toBeNull();

    fireEvent.click(chip);
    expect(chip).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(chip.getAttribute("aria-controls") ?? "")).toBeVisible();

    fireEvent.keyDown(chip, { key: "Escape" });
    expect(chip).toHaveAttribute("aria-expanded", "false");
    expect(onEditorKey).not.toHaveBeenCalled();
  });

  it("lists the editor's keys behind one button, without the retired panel toggle", () => {
    render(<CornerControls roomAware={null} history={past()} />);
    const help = screen.getByRole("button", { name: "roomMap:shortcuts.title" });
    fireEvent.click(help);
    const dialog = screen.getByRole("dialog", { name: "roomMap:shortcuts.title" });
    expect(dialog).toHaveTextContent("roomMap:shortcuts.undo");
    expect(Array.from(dialog.querySelectorAll("kbd"), (key) => key.textContent)).not.toContain("F");
  });

  it("says what the camera's button does, and in View no key, since none works there", () => {
    render(<CornerControls roomAware={null} view={{ onZoomIn: vi.fn<() => void>(), onZoomOut: vi.fn<() => void>(), onReset: vi.fn<() => void>() }} />);
    expect(screen.getByRole("button", { name: "roomMap:view.resetCamera" })).toHaveAttribute("title", "roomMap:view.resetCamera")
    fireEvent.click(screen.getByRole("button", { name: "roomMap:shortcuts.title" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("roomMap:shortcuts.zoomOrCloser");
  });

  it("offers the stage, the camera and the history in one capsule while the room is edited", () => {
    const onChange = vi.fn<(stage: EditStage, pressed: boolean) => void>();
    const onUndo = vi.fn<() => void>();
    render(
      <CornerControls
        roomAware={null}
        stage={{ value: EDIT_STAGES.ROOM, flat: false, onChange }}
        view={{ onZoomIn: vi.fn<() => void>(), onZoomOut: vi.fn<() => void>(), onReset: vi.fn<() => void>(), carries: true }}
        history={{ canUndo: true, canRedo: false, onUndo, onRedo: vi.fn<() => void>() }}
      />,
    );
    expect(screen.getByRole("radio", { name: "roomMap:stage.room" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("radio", { name: "roomMap:stage.flat" })).toBeNull();
    // Told apart from a key's choice: after a press the keys go to the room.
    const top = screen.getByRole("radio", { name: "roomMap:stage.above" });
    expect(top).toHaveAttribute("title", "roomMap:stage.aboveHint");
    fireEvent.pointerDown(top);
    fireEvent.click(top);
    expect(onChange).toHaveBeenLastCalledWith(EDIT_STAGES.ABOVE, true);
    fireEvent.keyDown(top, { key: "ArrowRight" });
    expect(onChange.mock.calls[onChange.mock.calls.length - 1]![1]).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "roomMap:toolbar.undo" }));
    expect(onUndo).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "roomMap:view.resetCamera" })).toHaveAttribute("title", "roomMap:view.resetCamera (common:keys.ctrl+0)");
    expect(screen.getByRole("button", { name: "roomMap:toolbar.undo" }).parentElement).toContainElement(
      screen.getByRole("button", { name: "roomMap:view.resetCamera" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "roomMap:shortcuts.title" }));
    const keys = screen.getByRole("dialog", { name: "roomMap:shortcuts.title" });
    expect(keys).toHaveTextContent("roomMap:view.resetCamera");
    expect(keys).not.toHaveTextContent("roomMap:shortcuts.boxSelect");
    expect(keys).not.toHaveTextContent("roomMap:shortcuts.pan");
  });

  // The row is held at its right end: anything before what both faces have may differ, nothing after it.
  it("ends in the camera, the daylight and the room-aware pill in either face, and from above too", () => {
    const view = { onZoomIn: vi.fn<() => void>(), onZoomOut: vi.fn<() => void>(), onReset: vi.fn<() => void>() };
    /** What the row holds from the camera on, each by the first thing in it. */
    const shown = () => {
      const row = [...document.querySelector("[data-room-corner]")!.children];
      return row.slice(-3).map((each) => (each.querySelector('[data-testid="view-reset-camera"]') ? "camera" : each.textContent));
    };
    const { rerender } = render(<CornerControls roomAware={{ state: "active" }} view={view} lights daylight />);
    const both = ["camera", "roomMap:settings.daylightReadout", "roomMap:roomAware.label"];
    expect(shown()).toEqual(both);
    const stage = { value: EDIT_STAGES.ROOM, flat: false, onChange: vi.fn<(stage: EditStage, pressed: boolean) => void>() };
    rerender(<CornerControls roomAware={{ state: "active" }} view={view} stage={stage} history={past()} daylight />);
    expect(shown()).toEqual(both);
    rerender(<CornerControls roomAware={{ state: "active" }} view={view} stage={{ ...stage, value: EDIT_STAGES.ABOVE }} history={past()} daylight="full" />);
    expect(shown()).toEqual(both);
    expect(screen.queryByTestId("room-daylight")).toBeNull();
  });

  it("offers the flat picture beside them where it is one of the ways", () => {
    const onChange = vi.fn<(stage: EditStage, pressed: boolean) => void>();
    render(<CornerControls roomAware={null} stage={{ value: EDIT_STAGES.ROOM, flat: true, onChange }} />);
    const flat = screen.getByRole("radio", { name: "roomMap:stage.flat" });
    expect(flat).toHaveAttribute("title", "roomMap:stage.flatHint");
    fireEvent.click(flat);
    expect(onChange).toHaveBeenCalledWith(EDIT_STAGES.FLAT, false);
  });
});
