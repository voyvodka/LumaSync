import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useRoomNotice } from "../useRoomNotice";

type Followed = Parameters<typeof useRoomNotice>[0];
const REST: Followed = { editSeq: 0, selectedId: null, activeHueZoneId: null };

function open(initial: Partial<Followed> = {}) {
  return renderHook((props: Partial<Followed>) => useRoomNotice({ ...REST, ...props }), { initialProps: initial });
}

describe("useRoomNotice", () => {
  it("shows the newer line in place of the one before", () => {
    const { result } = open();
    act(() => result.current.show({ text: "first" }));
    act(() => result.current.show({ text: "second" }));
    expect(result.current.line?.text).toBe("second");
  });

  it.each<[string, Partial<Followed>]>([
    ["an edit, an undo or a redo", { editSeq: 1 }],
    ["a pick", { selectedId: "furniture-a" }],
    ["a zone picked", { activeHueZoneId: "z" }],
  ])("goes at %s", (_what, after) => {
    const { result, rerender } = open();
    act(() => result.current.show({ text: "line" }));
    rerender({});
    expect(result.current.line?.text).toBe("line");
    rerender(after);
    expect(result.current.line).toBeNull();
  });

  it("outlives the edit it is about, and a selection let go", () => {
    const { result, rerender } = open({ selectedId: "tv-anchor" });
    act(() => {
      result.current.show({ text: "line" });
      rerender({ selectedId: "tv-anchor", editSeq: 1 });
    });
    rerender({ editSeq: 1 });
    expect(result.current.line?.text).toBe("line");
  });

  it("goes when it is cleared", () => {
    const { result } = open();
    act(() => result.current.show({ text: "line" }));
    act(() => result.current.clear());
    expect(result.current.line).toBeNull();
  });
});
