import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import type { ListedLight } from "../../model/lightList";
import { useLightPick } from "../useLightPick";

const LISTED = [
  { id: "hue-0", group: "hue" },
  { id: "usb-s1", group: "strips" },
  { id: "light-hall", group: "apart" },
] as unknown as ListedLight[];

function open() {
  const { result } = renderHook(() => {
    const [selectedId, select] = useState<string | null>(null);
    return { selectedId, select, ...useLightPick({ listed: LISTED, shownId: selectedId, selectedId, select }) };
  });
  const picked = () => result.current.picked.map(({ id }) => id);
  return { result, picked };
}

describe("useLightPick", () => {
  it("makes one light of the room the selection both faces share", () => {
    const { result, picked } = open();
    act(() => result.current.pick("hue-0"));
    expect([picked(), result.current.selectedId]).toEqual([["hue-0"], "hue-0"]);
    act(() => result.current.select("usb-s1"));
    expect(picked()).toEqual(["usb-s1"]);
  });

  it("keeps a light with no place in the room, which selects nothing there, until something else is selected", () => {
    const { result, picked } = open();
    act(() => result.current.pick("hue-0"));
    act(() => result.current.pick("light-hall"));
    expect([picked(), result.current.selectedId]).toEqual([["light-hall"], null]);
    act(() => result.current.select("hue-0"));
    expect(picked()).toEqual(["hue-0"]);
  });

  it("adds one and takes it away, down to one light that is the selection again", () => {
    const { result, picked } = open();
    act(() => result.current.pick("hue-0"));
    act(() => result.current.pick("usb-s1", true));
    act(() => result.current.pick("light-hall", true));
    expect([picked(), result.current.selectedId]).toEqual([["hue-0", "usb-s1", "light-hall"], "usb-s1"]);
    act(() => result.current.pick("usb-s1", true));
    act(() => result.current.pick("light-hall", true));
    expect([picked(), result.current.selectedId]).toEqual([["hue-0"], "hue-0"]);
    act(() => result.current.pickAll([]));
    expect([picked(), result.current.selectedId]).toEqual([[], null]);
  });
});
