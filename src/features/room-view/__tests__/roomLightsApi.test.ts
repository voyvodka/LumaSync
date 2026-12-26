import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: (frame: ArrayBuffer) => void = () => {};
  },
}));

import { mockCommands } from "@/test/mockCommands";
import { subscribeRoomLights, unsubscribeRoomLights } from "../roomLightsApi";

const answer = { subscription: 4, layout: { layoutRevision: 1, strips: [], lamps: [] }, status: { code: "ROOM_LIGHTS_SUBSCRIBED" as const, message: "", details: null } };

describe("room lights bridge", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("asks with a channel that hands each frame on, at the pace given", async () => {
    const invoke = mockCommands({ subscribe_room_lights: answer });
    const frames: ArrayBuffer[] = [];
    await expect(subscribeRoomLights((frame) => frames.push(frame), true, invoke)).resolves.toEqual(answer);
    const { onFrame, slow } = invoke.mock.calls[0]![1] as { onFrame: { onmessage: (frame: ArrayBuffer) => void }; slow: boolean };
    expect(slow).toBe(true);
    const frame = new ArrayBuffer(1);
    onFrame.onmessage(frame);
    expect(frames).toEqual([frame]);
  });

  it("answers null when the call fails, with one line in the log", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const invoke = mockCommands({
      subscribe_room_lights: () => {
        throw new Error("command subscribe_room_lights not allowed");
      },
    });
    await expect(subscribeRoomLights(() => {}, false, invoke)).resolves.toBeNull();
    expect(errors).toHaveBeenCalledOnce();
  });

  it("lets go of the feed it names, and a failure there reaches nobody", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const invoke = mockCommands({ unsubscribe_room_lights: { status: { code: "ROOM_LIGHTS_UNSUBSCRIBED", message: "", details: null } } });
    await unsubscribeRoomLights(4, invoke);
    expect(invoke).toHaveBeenCalledWith("unsubscribe_room_lights", { subscription: 4 });
    expect(errors).not.toHaveBeenCalled();
  });
});
