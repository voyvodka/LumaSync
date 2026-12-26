// Rows used to read "#0 · 1 light": nothing said which lamp a channel was.
// They now carry the Hue app's names, and a Blink button blinks the channel's
// lights, while Hue streams too.

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { HueAreaChannelInfo } from "@/features/hue/hueOnboardingApi";
import { HUE_AREA_CHANNELS_STATUS, HUE_IDENTIFY_SIGNAL_MS, type HueIdentifyStatus } from "@/shared/contracts/hue";
import { HueChannels } from "../HueChannels";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn<typeof import("@tauri-apps/api/core").invoke>() }));

function channel(index: number, channelId: number, lightIds: string[]): HueAreaChannelInfo {
  return {
    index,
    channelId,
    lightIds,
    positionX: 0,
    positionY: 0,
    positionZ: null,
    lightCount: lightIds.length,
    autoRegion: "center",
  };
}

const channels = [
  channel(0, 0, ["light-a"]),
  channel(1, 3, ["light-b", "light-c", "light-d"]),
  channel(2, 4, ["light-e"]),
];

const names = { "light-a": "Sofa lamp", "light-b": "Play left", "light-c": "Play right", "light-d": "Bar" };

const status = (code: HueIdentifyStatus["code"]): HueIdentifyStatus => ({ code, message: "", details: null });

function renderPanel(props: Partial<Parameters<typeof HueChannels>[0]> = {}) {
  return render(
    <HueChannels
      channels={channels}
      isLoading={false}
      channelsStatus={HUE_AREA_CHANNELS_STATUS.OK}
      placements={[]}
      bridgeIp="192.168.1.10"
      username=""
      areaId="area-1"
      isStreaming={false}
      lightNames={names}
      {...props}
    />,
  );
}

const row = (channelId: number) =>
  screen.getByRole("group", { name: (name) => name.endsWith(`hue:channelMap.channelRowAriaLabel {"index":"#${channelId}"}`) });

describe("HueChannels — light names and Identify", () => {
  it("names each channel's lights, and falls back to the count for an unnamed one", () => {
    renderPanel();

    expect(row(0)).toHaveTextContent("Sofa lamp");
    expect(row(0)).toHaveAccessibleName('Sofa lamp, hue:channelMap.channelRowAriaLabel {"index":"#0"}');
    expect(row(3)).toHaveTextContent('hue:channelMap.moreLights {"names":"Play left, Play right","count":1}');
    expect(row(4)).toHaveTextContent("hue:channelMap.oneLight");
    expect(row(4)).not.toHaveTextContent("light-e");
  });

  // The bridge answers at once and the light blinks for seconds after: the label flicked back to
  // "Identify" before anything could be seen.
  it("blinks the row's lights, and says it is blinking for as long as they do", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const onIdentify = vi.fn(async () => status("HUE_IDENTIFY_OK"));
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      renderPanel({ onIdentify });

      await user.click(screen.getByTestId("hue-chmap-identify-3"));

      expect(onIdentify).toHaveBeenCalledWith(["light-b", "light-c", "light-d"]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(HUE_IDENTIFY_SIGNAL_MS - 500);
      });
      expect(screen.getByTestId("hue-chmap-identify-3")).toHaveAttribute("aria-busy", "true");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      await waitFor(() => expect(screen.getByTestId("hue-chmap-identify-3")).toBeEnabled());
      expect(screen.getByTestId("hue-chmap-identify-3")).not.toHaveAttribute("aria-busy");
      expect(screen.queryByText(/hue:channelMap\.identify(Failed|Partial|Blocked)/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("blinks a light while Hue streams, and says nothing about positions beside it", async () => {
    const onIdentify = vi.fn(async () => status("HUE_IDENTIFY_BLOCKED_STREAMING"));
    const user = userEvent.setup();
    renderPanel({ onIdentify, isStreaming: true });

    const button = screen.getByTestId("hue-chmap-identify-0");
    expect(button).toBeEnabled();
    expect(screen.queryByText("hue:channelMap.streamingNote")).toBeNull();
    expect(button).not.toHaveAttribute("aria-describedby");

    await user.click(button);
    expect(onIdentify).toHaveBeenCalledWith(["light-a"]);
  });

  // The rest of them do blink, so the button says so, beside the line about the ones that do not.
  it("holds the button while some of the lights blink", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      renderPanel({ onIdentify: vi.fn(async () => status("HUE_IDENTIFY_PARTIAL")) });

      await user.click(screen.getByTestId("hue-chmap-identify-3"));
      await waitFor(() => expect(screen.getByText("hue:channelMap.identifyPartial")).toBeInTheDocument());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(HUE_IDENTIFY_SIGNAL_MS - 500);
      });
      expect(screen.getByTestId("hue-chmap-identify-3")).toHaveAttribute("aria-busy", "true");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      await waitFor(() => expect(screen.getByTestId("hue-chmap-identify-3")).toBeEnabled());
    } finally {
      vi.useRealTimers();
    }
  });

  // A press on another light waits out the pulse that runs, so the answer can be a second late.
  it("counts the blink from the answer, not from the press", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const late = () => new Promise<HueIdentifyStatus>((resolve) => setTimeout(() => resolve(status("HUE_IDENTIFY_OK")), 1300));
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      renderPanel({ onIdentify: vi.fn(late) });

      await user.click(screen.getByTestId("hue-chmap-identify-0"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(HUE_IDENTIFY_SIGNAL_MS + 500);
      });
      expect(screen.getByTestId("hue-chmap-identify-0")).toHaveAttribute("aria-busy", "true");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1300);
      });
      await waitFor(() => expect(screen.getByTestId("hue-chmap-identify-0")).toBeEnabled());
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["HUE_IDENTIFY_BLOCKED_STREAMING", "hue:channelMap.identifyBlocked"],
    ["HUE_IDENTIFY_PARTIAL", "hue:channelMap.identifyPartial"],
    ["HUE_IDENTIFY_FAILED", "hue:channelMap.identifyFailed"],
  ] as const)("says so when the blink answers %s", async (code, copy) => {
    const user = userEvent.setup();
    renderPanel({ onIdentify: vi.fn(async () => status(code)) });

    await user.click(screen.getByTestId("hue-chmap-identify-0"));

    await waitFor(() => expect(screen.getByText(copy)).toBeInTheDocument());
  });

  it("offers the re-pair when the bridge refuses the key", async () => {
    const onRepair = vi.fn<() => void>();
    const user = userEvent.setup();
    renderPanel({ onIdentify: vi.fn(async () => status("AUTH_INVALID_RE_PAIR_REQUIRED")), onRepair });

    await user.click(screen.getByTestId("hue-chmap-identify-0"));
    await user.click(await screen.findByRole("button", { name: "hue:runtime.actions.repair" }));

    expect(onRepair).toHaveBeenCalledTimes(1);
  });

  it("offers no Identify without a pairing to send it with", () => {
    renderPanel({ onIdentify: vi.fn(async () => status("HUE_IDENTIFY_OK")), username: undefined });

    expect(screen.queryByTestId("hue-chmap-identify-0")).toBeNull();
  });
});
