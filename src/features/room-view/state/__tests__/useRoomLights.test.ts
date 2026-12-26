import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LIGHT_FRAME } from "@/shared/contracts/roomLights";
import type { RoomLightsLayout, RoomLightsSubscribeResult } from "@/shared/contracts/roomLights";
import type { RoomColours } from "../../model/roomLightsFrame";
import type * as api from "../../roomLightsApi";
import type * as events from "../../roomLightsEventsApi";

const rust = vi.hoisted(() => ({
  frame: (_: ArrayBuffer): void => {},
  layout: (_: unknown): void => {},
}));
const subscribe = vi.fn<typeof api.subscribeRoomLights>();
const unsubscribe = vi.fn<typeof api.unsubscribeRoomLights>(() => Promise.resolve());
const unlisten = vi.fn<() => void>();
vi.mock("../../roomLightsApi", () => ({
  subscribeRoomLights: (...args: Parameters<typeof subscribe>) => subscribe(...args),
  unsubscribeRoomLights: (...args: Parameters<typeof unsubscribe>) => unsubscribe(...args),
}));
vi.mock("../../roomLightsEventsApi", () => ({
  listenRoomLightsLayout: ((handler) => {
    rust.layout = handler as (layout: unknown) => void;
    return Promise.resolve(unlisten);
  }) satisfies typeof events.listenRoomLightsLayout,
}));

import { __resetLivePaceForTests, stepLivePaceDown } from "../livePace";
import { useRoomLights } from "../useRoomLights";

const layout = (layoutRevision: number, ...ids: (string | null)[]): RoomLightsLayout => ({ layoutRevision, strips: ids.map((id) => ({ id, leds: 1 })), lamps: [] });
const answer = (of: RoomLightsLayout | null, subscription = 1): RoomLightsSubscribeResult => ({
  subscription,
  layout: of,
  status: { code: "ROOM_LIGHTS_SUBSCRIBED", message: "", details: null },
});

function frame(revision: number, ...leds: number[]): ArrayBuffer {
  const buffer = new ArrayBuffer(LIGHT_FRAME.HEADER_BYTES + leds.length * 3);
  const view = new DataView(buffer);
  view.setUint32(LIGHT_FRAME.REVISION_OFFSET, revision, true);
  view.setUint32(LIGHT_FRAME.LED_COUNT_OFFSET, leds.length, true);
  new Uint8Array(buffer, LIGHT_FRAME.HEADER_BYTES).set(leds.flatMap((led) => [led, led, led]));
  return buffer;
}

/** The first byte of each strip in each picture handed on, `null` for "none follow". */
function open(on = true) {
  const drawn: (Record<string, number> | null)[] = [];
  const said = (colours: RoomColours | null) => drawn.push(colours && Object.fromEntries([...colours.strips].map(([id, leds]) => [id, leds[0]!])));
  const hook = renderHook(({ on }) => useRoomLights(on), { initialProps: { on } });
  hook.result.current.listen(said);
  return { ...hook, drawn };
}

describe("useRoomLights", () => {
  beforeEach(() => {
    __resetLivePaceForTests();
    vi.clearAllMocks();
    subscribe.mockImplementation((onFrame) => {
      rust.frame = onFrame;
      return Promise.resolve(answer(layout(1, "desk")));
    });
  });

  it("asks while it is on and lets go of the feed it was given", async () => {
    const { result, rerender, drawn } = open(false);
    expect(subscribe).not.toHaveBeenCalled();
    expect(result.current.driven).toBeNull();

    rerender({ on: true });
    await waitFor(() => expect([...(result.current.driven ?? [])]).toEqual(["desk"]));
    act(() => rust.frame(frame(1, 7)));
    expect(drawn).toEqual([{ desk: 7 }]);

    rerender({ on: false });
    expect(drawn[drawn.length - 1]).toBeNull();
    expect(result.current.driven).toBeNull();
    expect(unlisten).toHaveBeenCalled();
    await waitFor(() => expect(unsubscribe).toHaveBeenCalledExactlyOnceWith(1));
    // One was on its way.
    rust.frame(frame(1, 9));
    expect(drawn[drawn.length - 1]).toBeNull();
  });

  // Solid has no worker: its only frame comes while the answer that brings the layout is still under way.
  it("keeps a frame that comes ahead of its layout and draws it with it", async () => {
    let settle = (_: RoomLightsSubscribeResult): void => {};
    subscribe.mockImplementation((onFrame) => {
      onFrame(frame(3, 200));
      return new Promise((resolve) => {
        settle = resolve;
      });
    });
    const { drawn } = open();
    await waitFor(() => expect(subscribe).toHaveBeenCalled());
    expect(drawn).toEqual([]);
    await act(async () => settle(answer(layout(3, "desk"))));
    expect(drawn).toEqual([{ desk: 200 }]);
  });

  it("drops a frame of a layout that went, and waits with one of a layout to come", async () => {
    const { result, drawn } = open();
    await waitFor(() => expect(result.current.driven).not.toBeNull());
    act(() => rust.frame(frame(2, 5)));
    expect(drawn).toEqual([]);
    act(() => rust.layout(layout(2, "shelf")));
    expect(drawn).toEqual([{ shelf: 5 }]);
    expect([...result.current.driven!]).toEqual(["shelf"]);
    act(() => rust.frame(frame(1, 6)));
    act(() => rust.layout(layout(1, "desk")));
    expect(drawn).toHaveLength(1);
  });

  // Hue switched off beside a light of another brand: no frame comes to say so.
  it("lets go of the last picture with a layout that names nothing", async () => {
    const { result, drawn } = open();
    await waitFor(() => expect(result.current.driven).not.toBeNull());
    act(() => rust.frame(frame(1, 7)));
    act(() => rust.layout(layout(2)));
    expect(drawn).toEqual([{ desk: 7 }, null]);
    const late = vi.fn<(colours: RoomColours | null) => void>();
    result.current.listen(late);
    expect(late).not.toHaveBeenCalled();
  });

  // The stream of the lamps is away, and no strip runs beside them.
  it("hands on a frame with colours for nothing as none", async () => {
    const { result, drawn } = open();
    await waitFor(() => expect(result.current.driven).not.toBeNull());
    act(() => rust.frame(frame(1, 7)));
    act(() => rust.layout({ ...layout(2), lamps: [4] }));
    expect(drawn).toEqual([{ desk: 7 }]);
    act(() => rust.frame(frame(2)));
    expect(drawn).toEqual([{ desk: 7 }, null]);
  });

  // The room builds a lighter view over a still picture, which sends no other frame.
  it("hands whoever listens later the last picture at once", async () => {
    const { result } = open();
    await waitFor(() => expect(result.current.driven).not.toBeNull());
    act(() => rust.frame(frame(1, 7)));
    const late = vi.fn<(colours: RoomColours | null) => void>();
    result.current.listen(late);
    expect(late).toHaveBeenCalledOnce();
  });

  it("stays with the still picture when the call fails", async () => {
    subscribe.mockResolvedValue(null);
    const { result, rerender, drawn } = open();
    await act(async () => {});
    expect(result.current.driven).toBeNull();
    expect(drawn).toEqual([]);
    rerender({ on: false });
    await act(async () => {});
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it("asks anew at 5 a second for a computer found slow, the colours staying up, and then no more", async () => {
    const { result, drawn } = open();
    await waitFor(() => expect(result.current.driven).not.toBeNull());
    expect(subscribe).toHaveBeenLastCalledWith(expect.any(Function), false);
    act(() => rust.frame(frame(1, 7)));

    subscribe.mockImplementation(() => Promise.resolve(answer(layout(1, "desk"), 2)));
    act(() => stepLivePaceDown());
    await waitFor(() => expect(subscribe).toHaveBeenLastCalledWith(expect.any(Function), true));
    expect(unsubscribe).toHaveBeenCalledExactlyOnceWith(1);
    expect(drawn).toEqual([{ desk: 7 }]);

    act(() => stepLivePaceDown());
    expect(drawn[drawn.length - 1]).toBeNull();
    await waitFor(() => expect(unsubscribe).toHaveBeenLastCalledWith(2));
    expect(subscribe).toHaveBeenCalledTimes(2);
  });

  it("never asks when it is let go of before the listener is up", async () => {
    const { unmount } = open();
    unmount();
    await act(async () => {});
    expect(subscribe).not.toHaveBeenCalled();
    expect(unlisten).toHaveBeenCalled();
  });
});
