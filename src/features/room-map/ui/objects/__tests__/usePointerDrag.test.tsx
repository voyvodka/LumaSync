import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { type PointerDragHandlers, usePointerDrag } from "../usePointerDrag";

function Handle(handlers: PointerDragHandlers<string>) {
  const drag = usePointerDrag<string>(handlers);
  return <div data-testid="handle" onPointerDown={(e) => drag.start(e, "sofa")} {...drag.bind} />;
}

// Undo or another window can take the object away with the pointer still down.
describe("usePointerDrag — the object goes away mid-drag", () => {
  it("cancels the carry once, and a late release writes nothing", () => {
    const handlers = {
      move: vi.fn<PointerDragHandlers<string>["move"]>(),
      drop: vi.fn<PointerDragHandlers<string>["drop"]>(),
      cancel: vi.fn<PointerDragHandlers<string>["cancel"]>(),
    };
    const { unmount } = render(<Handle {...handlers} />);
    const handle = screen.getByTestId("handle");
    fireEvent.pointerDown(handle, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 60, clientY: 10, pointerId: 1 });

    unmount();
    fireEvent.pointerUp(handle, { clientX: 60, clientY: 10, pointerId: 1 });

    expect(handlers.cancel).toHaveBeenCalledTimes(1);
    expect(handlers.cancel).toHaveBeenCalledWith("sofa", true);
    expect(handlers.drop).not.toHaveBeenCalled();
  });
});
