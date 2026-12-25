import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { __resetLivePaceForTests, stepLivePaceDown, useLivePace } from "../livePace";

describe("livePace", () => {
  beforeEach(() => __resetLivePaceForTests());

  it("goes to 5 a second and then to the still picture, saying each once, and stays there", () => {
    const said = vi.spyOn(console, "info").mockImplementation(() => {});
    const { result } = renderHook(() => useLivePace());
    const seen = [result.current];
    for (let i = 0; i < 3; i++) {
      act(() => stepLivePaceDown());
      seen.push(result.current);
    }
    expect(seen).toEqual(["full", "slow", "still", "still"]);
    expect(said).toHaveBeenCalledTimes(2);
    said.mockRestore();
  });
});
