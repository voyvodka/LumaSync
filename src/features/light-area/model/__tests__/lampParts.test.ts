import { expect, it } from "vitest";

import { lampsOf } from "../lampParts";

it("a lamp of several colours is one, and channels the bridge names no light of are each their own", () => {
  const channels = [["strip"], ["bulb"], ["strip"], [], [], ["bulb", "spot"]].map((lightIds, channelId) => ({ channelId, lightIds }));
  expect(lampsOf(channels).map((lamp) => lamp.map((one) => one.channelId))).toEqual([[0, 2], [1], [3], [4], [5]]);
});
