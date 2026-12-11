import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { LabPage } from "~/gallery/lab/LabPage";
import { STREAM_SCHEDULES } from "~/gallery/lab/streaming/streamingScript";

import { render } from "../../render";

async function openLab(timeMs: number) {
  await page.viewport(1440, 900);
  return render(<LabPage initial={{ locale: "zh", layout: "single", timeMs }} />, {
    router: false,
  });
}

describe("design lab", () => {
  it("renders a paused moment reproducibly and switches variants from the keyboard", async () => {
    const { durationMs } = STREAM_SCHEDULES.zh;
    const midStream = Math.round(durationMs / 2);
    await using screen = await openLab(midStream);
    await expect.element(screen.getByTestId("lab-frame-follow")).toBeVisible();
    await expect.element(screen.getByTestId("lab-play")).toHaveAccessibleName("播放");
    const position = ((Math.round(midStream / 50) * 50) / 1000).toFixed(2);
    await expect
      .element(screen.getByTestId("lab-time"))
      .toHaveTextContent(`${position}s / ${(durationMs / 1000).toFixed(1)}s`);

    await userEvent.keyboard("3");
    await expect.element(screen.getByTestId("lab-frame-anchor")).toBeVisible();
    expect(screen.getByTestId("lab-hypothesis").element().textContent).toContain(
      "提问停在视口顶部",
    );

    // The anchored variant rests the sent prompt near the top of its viewport.
    const viewport = screen.container.querySelector<HTMLElement>("[data-lab-chat-viewport]")!;
    const prompt = screen.container.querySelector<HTMLElement>(
      "[data-lab-live-turn] [data-lab-turn='user']",
    )!;
    const offset = prompt.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(offset).toBeLessThan(64);

    await userEvent.click(screen.getByTestId("lab-option-split"));
    for (const id of ["follow", "glide", "anchor"]) {
      await expect.element(screen.getByTestId(`lab-frame-${id}`)).toBeVisible();
    }
  });
});
