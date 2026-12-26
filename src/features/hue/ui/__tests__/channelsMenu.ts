import { fireEvent, screen } from "@testing-library/react";

/** Save and pull sit behind the channels' "…": opens it when it is closed, and hands back the item. */
export function bridgeAction(which: "save" | "pull"): HTMLElement {
  const name = which === "save" ? /saveToBridgeMenu$/ : /pullFromBridge$/;
  const item = screen.queryByRole("button", { name });
  if (item) return item;
  fireEvent.click(screen.getByRole("button", { name: /channelMap\.more/ }));
  return screen.getByRole("button", { name });
}

/** How the places stand against the bridge's, under its "…"; what the row itself says while it has a word. */
export function channelsValue(): string {
  const value = screen.queryByTestId("hue-channels-value");
  if (value) return value.textContent ?? "";
  return bridgeAction("save").parentElement?.querySelector("p")?.textContent ?? "";
}
