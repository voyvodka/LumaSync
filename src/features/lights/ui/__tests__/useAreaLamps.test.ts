import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { useAreaLamps } from "../useAreaLamps";

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: async () => ({
      lastHueAreaId: "here",
      roomMap: {
        hueChannels: [
          { channelIndex: 0, entertainmentAreaId: "here", lightKey: "strip:0" },
          { channelIndex: 1, entertainmentAreaId: "here", lightKey: "strip:1" },
          { channelIndex: 2, entertainmentAreaId: "there", lightKey: "bed:0" },
          { channelIndex: 3, entertainmentAreaId: "here" },
        ],
      },
    }),
  },
}));

it("knows the lamps of the area on show, each once, and none of another", async () => {
  const { result } = renderHook(() => useAreaLamps());
  await waitFor(() => expect([...result.current]).toEqual(["hue:strip"]));
});
