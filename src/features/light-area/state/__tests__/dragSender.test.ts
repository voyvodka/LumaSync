import { expect, it } from "vitest";

import type { SetOnScreenLookPayload } from "@/shared/contracts/onScreen";

import { createDragSender } from "../dragSender";

const look = (id: number, dx: number, keep = false): SetOnScreenLookPayload => ({ channelIds: [id], lookAt: { dx, dy: 0 }, keep });

it("sends one at a time, the newest of a drag, and every one that is to be saved", async () => {
  const sent: SetOnScreenLookPayload[] = [];
  let answer = () => {};
  const { push, settled } = createDragSender<SetOnScreenLookPayload>((next) => {
    sent.push(next);
    return new Promise((resolve) => {
      answer = resolve;
    });
  }, ({ channelIds }) => channelIds.join());
  for (const dx of [0.1, 0.2, 0.3]) push(look(1, dx));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(sent).toEqual([look(1, 0.3)]);

  // Let go while that one is on its way, taken hold of again, and the next lamp dragged at once.
  push(look(1, 0.4));
  push(look(1, 0.5, true));
  push(look(1, 0.6));
  push(look(2, 0.1));
  push(look(2, 0.2));
  const all = settled();
  let isDone = false;
  void all.then(() => (isDone = true));
  while (!isDone) {
    answer();
    await new Promise((resolve) => setTimeout(resolve));
  }
  expect(sent).toEqual([look(1, 0.3), look(1, 0.5, true), look(1, 0.6), look(2, 0.2)]);
});
