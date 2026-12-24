import { render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";

import { RoomView3DHost } from "../RoomView3DHost";

vi.mock("@/features/shell/windowVisibility", () => ({ useWindowPresence: () => "visible" }));
vi.mock("../RoomView3D", () => {
  throw new Error("chunk not found");
});

// It reached the window's error boundary, which takes the whole page away.
it("tells the map when the 3D room's code cannot be loaded", async () => {
  const onFail = vi.fn<(error: unknown) => void>();
  render(<RoomView3DHost config={DEFAULT_ROOM_MAP} label="Room" onFail={onFail} />);
  await waitFor(() => expect(onFail).toHaveBeenCalledWith(expect.any(Error)));
});
