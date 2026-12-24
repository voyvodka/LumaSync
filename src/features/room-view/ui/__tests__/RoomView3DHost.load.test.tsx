import { render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";

import { RoomView3DHost } from "../RoomView3DHost";

const chunk = vi.hoisted(() => ({ missing: true }));

vi.mock("@/features/shell/windowVisibility", () => ({ useWindowPresence: () => "visible" }));
vi.mock("../RoomView3D", () => {
  if (chunk.missing) throw new Error("chunk not found");
  return { default: () => <div data-testid="room" />, parkedViewReady: () => false };
});

// It reached the window's error boundary, which takes the whole page away; and React keeps what a lazy
// component resolved to, so every later try was the first failure again.
it("tells the map when the 3D room's code cannot be loaded, and loads it again on the next try", async () => {
  const onFail = vi.fn<(error: unknown) => void>();
  const first = render(<RoomView3DHost config={DEFAULT_ROOM_MAP} label="Room" onFail={onFail} />);
  await waitFor(() => expect(onFail).toHaveBeenCalledWith(expect.any(Error)));
  first.unmount();

  chunk.missing = false;
  onFail.mockClear();
  render(<RoomView3DHost config={DEFAULT_ROOM_MAP} label="Room" onFail={onFail} />);
  await screen.findByTestId("room");
  expect(onFail).not.toHaveBeenCalled();
});
