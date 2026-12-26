import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import type * as addLight from "../addLight";

const addFound = vi.hoisted(() => vi.fn<typeof addLight.addFound>());
vi.mock("../addLight", () => ({ addFound, addAt: vi.fn<typeof addLight.addAt>(), moveOnto: vi.fn<typeof addLight.moveOnto>() }));

import { useLightAdding } from "../useLightAdding";

it.each(["stays", "leaves"])("opens what was added for a user who %s", async (what) => {
  let answer!: (outcome: addLight.AddOutcome) => void;
  addFound.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  const onDone = vi.fn<(id: string) => void>();
  const { result, unmount } = renderHook(() => useLightAdding(onDone));
  act(() => void result.current.add("usb:COM4"));
  if (what === "leaves") unmount();
  await act(async () => answer({ kind: "added", id: "strip-2" }));
  expect(onDone).toHaveBeenCalledTimes(what === "stays" ? 1 : 0);
});
