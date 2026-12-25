import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP, ROOM_MAP_BACKGROUND_ERROR } from "@/shared/contracts/roomMap";
import { useRoomMapImageLayers } from "../useRoomMapImageLayers";
import type * as roomMapApiModule from "../../roomMapApi";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockOpen = vi.fn();
const mockCopyBackgroundImage = vi.fn<typeof roomMapApiModule.copyBackgroundImage>();

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: (options: unknown) => mockOpen(options),
}));

vi.mock("../../roomMapApi", () => ({
  copyBackgroundImage: (source: string) => mockCopyBackgroundImage(source),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function renderImageLayers() {
  const apply = vi.fn();
  const select = vi.fn();
  const hook = renderHook(({ roomSeq }) => useRoomMapImageLayers({ apply, select, roomSeq }), { initialProps: { roomSeq: 0 } });
  return { ...hook, apply, select };
}

// ---------------------------------------------------------------------------
// handleAddImage — failure reporting
// ---------------------------------------------------------------------------

describe("useRoomMapImageLayers.handleAddImage", () => {
  beforeEach(() => {
    mockOpen.mockReset();
    mockCopyBackgroundImage.mockReset();
  });

  it("reports a rejected file dialog instead of swallowing it", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockOpen.mockRejectedValue(new Error("dialog unavailable"));

    const { result } = renderImageLayers();

    await act(async () => {
      await result.current.handleAddImage();
    });

    await waitFor(() => expect(result.current.imageError).toBe("dialog unavailable"));
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining("[LumaSync] Room map image import failed: dialog unavailable"),
    );
    consoleError.mockRestore();
  });

  it("reports a failed image copy instead of silently doing nothing", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockOpen.mockResolvedValue("/tmp/plan.png");
    mockCopyBackgroundImage.mockRejectedValue(new Error("copy failed"));

    const { result, apply, select } = renderImageLayers();

    await act(async () => {
      await result.current.handleAddImage();
    });

    await waitFor(() => expect(result.current.imageError).toBe("copy failed"));
    expect(result.current.imageErrorCode).toBeNull();
    expect(apply).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining("[LumaSync] Room map image import failed: copy failed"),
    );
    consoleError.mockRestore();
  });

  it("lets the failure go with the room it was about", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockOpen.mockResolvedValue("/tmp/huge.png");
    mockCopyBackgroundImage.mockRejectedValue(`${ROOM_MAP_BACKGROUND_ERROR.TOO_LARGE}: too large`);
    const { result, rerender } = renderImageLayers();
    await act(async () => {
      await result.current.handleAddImage();
    });
    rerender({ roomSeq: 0 });
    expect(result.current.imageErrorCode).toBe(ROOM_MAP_BACKGROUND_ERROR.TOO_LARGE);
    rerender({ roomSeq: 1 });
    expect([result.current.imageError, result.current.imageErrorCode]).toEqual([null, null]);
    consoleError.mockRestore();
  });

  it("carries the too-large code so the editor can name the limit", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockOpen.mockResolvedValue("/tmp/huge.png");
    mockCopyBackgroundImage.mockRejectedValue(
      `${ROOM_MAP_BACKGROUND_ERROR.TOO_LARGE}: 31457280 bytes exceeds the 20971520 byte limit`,
    );

    const { result, apply } = renderImageLayers();

    await act(async () => {
      await result.current.handleAddImage();
    });

    await waitFor(() => expect(result.current.imageErrorCode).toBe(ROOM_MAP_BACKGROUND_ERROR.TOO_LARGE));
    expect(apply).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  // The copy is named by a random id, and a Windows path has no forward slash: the layer read as its whole path.
  it.each([
    ["Windows", "C:\\Users\\Deniz\\Plans\\Ground floor.v2.png", "C:\\Users\\Deniz\\AppData\\Roaming\\com.lumasync.app\\room-map-backgrounds\\6f1c9d1e-0b7a-4f57-9d7e-2a4f4c1f8a10.png"],
    ["macOS", "/Users/deniz/Plans/Ground floor.v2.png", "/Users/deniz/Library/room-map-backgrounds/6f1c9d1e-0b7a-4f57-9d7e-2a4f4c1f8a10.png"],
  ])("names the layer after the file picked on %s, not its copy", async (_os, picked, copied) => {
    mockOpen.mockResolvedValue(picked);
    mockCopyBackgroundImage.mockResolvedValue(copied);
    const { result, apply } = renderImageLayers();
    await act(async () => {
      await result.current.handleAddImage();
    });
    expect(apply.mock.calls[0][0](DEFAULT_ROOM_MAP).imageLayers).toEqual([expect.objectContaining({ path: copied, label: "Ground floor.v2" })]);
  });

  it("clears a previous failure and adds the layer on a successful import", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockOpen.mockRejectedValueOnce(new Error("dialog unavailable"));
    mockOpen.mockResolvedValue("/tmp/plan.png");
    mockCopyBackgroundImage.mockResolvedValue("/data/plan.png");

    const { result, apply, select } = renderImageLayers();

    await act(async () => {
      await result.current.handleAddImage();
    });
    await waitFor(() => expect(result.current.imageError).toBe("dialog unavailable"));

    await act(async () => {
      await result.current.handleAddImage();
    });

    await waitFor(() => expect(result.current.imageError).toBeNull());
    consoleError.mockRestore();
    expect(apply).toHaveBeenCalledTimes(1);
    // An updater: the dialog stayed open for as long as the user liked, so the
    // layer lands on the map as it is when it closes.
    const patch = apply.mock.calls[0][0];
    expect(patch({ ...DEFAULT_ROOM_MAP, imageLayers: [] })).toEqual({
      imageLayers: [expect.objectContaining({ path: "/data/plan.png", label: "plan" })],
    });
    expect(select).toHaveBeenCalled();
  });
});
