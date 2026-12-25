import { afterEach, describe, expect, it, vi } from "vitest";

import type { LaunchContext } from "@/shared/contracts/shell";
import { mockCommands } from "@/test/mockCommands";
import { readLaunchPlace } from "../launchApi";

// `undefined` is off the contract on purpose: it is what an older or mocked
// backend answers, and the read must survive it.
function invokerReturning(value: LaunchContext | undefined) {
  return mockCommands({ get_launch_context: value as LaunchContext });
}

const failing = mockCommands({
  get_launch_context: () => Promise.reject(new Error("no such command")),
});

describe("readLaunchPlace", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("follows the backend's answer", async () => {
    await expect(readLaunchPlace(invokerReturning({ startHidden: true, startMinimized: false }))).resolves.toBe("tray");
    await expect(readLaunchPlace(invokerReturning({ startHidden: false, startMinimized: true }))).resolves.toBe(
      "minimized",
    );
    await expect(readLaunchPlace(invokerReturning({ startHidden: false, startMinimized: false }))).resolves.toBe("window");
  });

  it("shows the window when the answer is missing", async () => {
    await expect(readLaunchPlace(invokerReturning(undefined))).resolves.toBe("window");
  });

  it("shows the window, and says why, when the read fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(readLaunchPlace(failing)).resolves.toBe("window");
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("[LumaSync] [startup]"),
      expect.any(Error),
    );
  });
});
