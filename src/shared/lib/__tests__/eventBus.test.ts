import { describe, expect, it, vi } from "vitest";

import { createEventBus } from "../eventBus";

describe("createEventBus", () => {
  it("reaches every listener when one unsubscribes itself or throws", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const bus = createEventBus<number>("testEvents");
    const seen: number[] = [];
    const off = bus.subscribe(() => off());
    bus.subscribe(() => {
      throw new Error("boom");
    });
    bus.subscribe((n) => seen.push(n));

    bus.emit(1);

    expect(seen).toEqual([1]);
    expect(error).toHaveBeenCalledWith("[LumaSync] testEvents listener threw:", expect.any(Error));
    error.mockRestore();
  });
});
