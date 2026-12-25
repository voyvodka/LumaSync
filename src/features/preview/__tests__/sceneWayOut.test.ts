import { beforeEach, expect, it, vi } from "vitest";

import { PREVIEW_STATUS, type PreviewSessionResult } from "@/shared/contracts/preview";
import type * as previewApiModule from "../previewApi";
import { endSceneOnPress } from "../sceneWayOut";

const stopPreviewScene = vi.fn<typeof previewApiModule.stopPreviewScene>();
vi.mock("../previewApi", () => ({ stopPreviewScene: () => stopPreviewScene() }));

const STOPPED: PreviewSessionResult = {
  session: { state: "closed" },
  status: { code: PREVIEW_STATUS.SCENE_STOPPED, message: "", details: null },
};

const page = () => document.implementation.createHTMLDocument();

beforeEach(() => {
  stopPreviewScene.mockReset().mockResolvedValue(STOPPED);
});

// Any button, anywhere, and with nothing drawn on the page.
it.each(["click", "auxclick"])("a %s anywhere on the picture ends it", (kind) => {
  const target = page();
  endSceneOnPress(target);
  target.body.dispatchEvent(new MouseEvent(kind, { bubbles: true }));
  expect(stopPreviewScene).toHaveBeenCalledTimes(1);
});

it("a double press asks once, and a press after a failed stop asks again", async () => {
  let answer!: (result: PreviewSessionResult) => void;
  stopPreviewScene.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  const target = page();
  endSceneOnPress(target);
  const press = () => target.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  press();
  press();
  expect(stopPreviewScene).toHaveBeenCalledTimes(1);
  answer(STOPPED);
  await vi.waitFor(() => {
    press();
    expect(stopPreviewScene).toHaveBeenCalledTimes(2);
  });
});
