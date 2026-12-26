import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RoomPicker, type RoomPickerProps } from "../RoomPicker";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key) }),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const ROOMS = [
  { id: "a", name: "Salon", typed: "Salon" },
  { id: "b", name: "Room 2" },
];

function renderPicker(patch: Partial<RoomPickerProps> = {}) {
  const props: RoomPickerProps = {
    rooms: ROOMS,
    activeId: "a",
    busy: false,
    failed: false,
    onSwitch: vi.fn<(id: string) => void>(),
    onRename: vi.fn<(id: string, name: string) => void>(),
    onDelete: vi.fn<(id: string) => void>(),
    onCopy: vi.fn<() => void>(),
    onFromTemplate: vi.fn<() => void>(),
    ...patch,
  };
  const { rerender } = render(<RoomPicker {...props} />);
  const update = (next: Partial<RoomPickerProps>) => rerender(<RoomPicker {...props} {...next} />);
  const openList = () => act(() => fireEvent.click(screen.getByTestId("room-picker")));
  return { props, openList, update };
}

describe("RoomPicker", () => {
  it("names the room the lights follow at rest, and opens on it", () => {
    const { openList } = renderPicker();
    expect(screen.getByTestId("room-picker")).toHaveTextContent("Salon");
    expect(screen.queryByTestId("room-picker-list")).toBeNull();
    openList();
    expect(screen.getByTestId("room-switch-a")).toHaveAttribute("aria-current", "true");
    expect(screen.getByTestId("room-switch-a")).toHaveFocus();
  });

  it("switches on a press of another room, closes and goes back to the trigger", () => {
    const { props, openList } = renderPicker();
    openList();
    fireEvent.click(screen.getByTestId("room-switch-b"));
    expect(props.onSwitch).toHaveBeenCalledWith("b");
    expect(screen.getByTestId("room-picker")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("room-picker")).toHaveFocus();
  });

  it("waits while a write is in flight", () => {
    const { props, openList } = renderPicker({ busy: true });
    openList();
    fireEvent.click(screen.getByTestId("room-switch-b"));
    expect(props.onSwitch).not.toHaveBeenCalled();
    // Not `disabled`, which drops the keys to the page.
    for (const id of ["room-copy", "room-from-template"]) {
      const button = screen.getByTestId(id);
      act(() => button.focus());
      expect(button).toHaveFocus();
      expect(button).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(button);
    }
    expect(props.onCopy).not.toHaveBeenCalled();
    expect(props.onFromTemplate).not.toHaveBeenCalled();
    expect(screen.getByTestId("room-picker-list")).toBeInTheDocument();
  });

  it("renames on Enter, puts the name back on Escape without closing the list", () => {
    const { props, openList } = renderPicker();
    openList();
    fireEvent.click(screen.getByTestId("room-rename-b"));
    const input = screen.getByTestId("room-name-input-b");
    // An unnamed room's field opens empty, its default as the hint.
    expect(input).toHaveValue("");
    fireEvent.change(input, { target: { value: "Ofis" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(props.onRename).toHaveBeenCalledWith("b", "Ofis");

    fireEvent.click(screen.getByTestId("room-rename-a"));
    const again = screen.getByTestId("room-name-input-a");
    expect(again).toHaveValue("Salon");
    fireEvent.change(again, { target: { value: "x" } });
    fireEvent.keyDown(again, { key: "Escape" });
    expect(props.onRename).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("room-picker-list")).toBeInTheDocument();
  });

  it("keeps whole characters of a name that is too long, and shows what it keeps", () => {
    const { props, openList } = renderPicker();
    openList();
    fireEvent.click(screen.getByTestId("room-rename-b"));
    const input = screen.getByTestId("room-name-input-b");
    fireEvent.change(input, { target: { value: `a${"😀".repeat(60)}` } });
    expect(input).toHaveValue(`a${"😀".repeat(39)}`);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(props.onRename).toHaveBeenCalledWith("b", `a${"😀".repeat(39)}`);
  });

  it("saves a name once when the field it closes on Enter blurs as it goes", () => {
    const { props, openList } = renderPicker();
    openList();
    fireEvent.click(screen.getByTestId("room-rename-b"));
    const input = screen.getByTestId("room-name-input-b");
    fireEvent.change(input, { target: { value: "Ofis" } });
    act(() => {
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.blur(input);
    });
    expect(props.onRename).toHaveBeenCalledTimes(1);
  });

  it.each(["a", "b"])("deletes room %s, the open one or another, on a second press, and never the last one", (id) => {
    const { props, openList, update } = renderPicker();
    openList();
    const remove = screen.getByTestId(`room-remove-${id}`);
    fireEvent.click(remove);
    expect(props.onDelete).not.toHaveBeenCalled();
    fireEvent.click(remove);
    expect(props.onDelete).toHaveBeenCalledWith(id);

    update({ rooms: ROOMS.slice(0, 1) });
    const last = screen.getByTestId("room-remove-a");
    expect(last).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(last);
    fireEvent.click(last);
    expect(props.onDelete).toHaveBeenCalledTimes(1);
  });

  it("keeps the keys in the list when the room deleted takes its button with it", () => {
    const { openList, update } = renderPicker();
    openList();
    act(() => screen.getByTestId("room-remove-a").focus());
    update({ rooms: ROOMS.slice(1), activeId: "b" });
    expect(screen.getByTestId("room-switch-b")).toHaveFocus();
  });

  it("puts a numbered name's own text in its field", () => {
    const { props, openList } = renderPicker({ rooms: [...ROOMS, { id: "c", name: "Salon 2", typed: "Salon" }] });
    openList();
    fireEvent.click(screen.getByTestId("room-rename-c"));
    const input = screen.getByTestId("room-name-input-c");
    expect(input).toHaveValue("Salon");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(props.onRename).not.toHaveBeenCalled();
  });

  it("closes a deleted room's row where it stood, out of reach, then drops it", () => {
    vi.useFakeTimers();
    const { openList, update } = renderPicker();
    openList();
    update({ rooms: ROOMS.slice(0, 1) });
    expect(screen.getByTestId("room-row-b").closest("[inert]")).not.toBeNull();
    act(() => vi.advanceTimersByTime(500));
    expect(screen.queryByTestId("room-row-b")).toBeNull();
  });

  it("disarms a delete left alone", () => {
    vi.useFakeTimers();
    const { props, openList } = renderPicker();
    openList();
    fireEvent.click(screen.getByTestId("room-remove-b"));
    act(() => vi.advanceTimersByTime(3100));
    fireEvent.click(screen.getByTestId("room-remove-b"));
    expect(props.onDelete).not.toHaveBeenCalled();
  });

  it("adds a copy or a room from a template, until the limit", () => {
    const { props, openList } = renderPicker();
    openList();
    fireEvent.click(screen.getByTestId("room-copy"));
    expect(props.onCopy).toHaveBeenCalledOnce();
    openList();
    fireEvent.click(screen.getByTestId("room-from-template"));
    expect(props.onFromTemplate).toHaveBeenCalledOnce();
    cleanup();

    const many = Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, name: `R${i}` }));
    const full = renderPicker({ rooms: many, activeId: "r0" });
    full.openList();
    expect(screen.getByTestId("room-copy")).toBeDisabled();
    expect(screen.getByTestId("room-picker-full")).toBeInTheDocument();
  });

  it("says when a change of rooms could not be saved", () => {
    const { openList } = renderPicker({ failed: true });
    openList();
    expect(screen.getByTestId("room-picker-failed")).toHaveTextContent("roomMap:rooms.changeFailed");
  });
});
