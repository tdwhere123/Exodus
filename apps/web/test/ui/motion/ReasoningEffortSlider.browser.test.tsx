import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../render";
import { ReasoningEffortSlider, type ReasoningEffortStop } from "~/ui/motion/ReasoningEffortSlider";

const LEVELS: readonly ReasoningEffortStop[] = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium", shortLabel: "Med" },
  { id: "high", label: "High" },
  { id: "max", label: "Max" },
];

it("updates optimistically without snapping back while awaiting async parent confirmation", async () => {
  const committed = vi.fn();

  function AsyncHarness({ delayCommit }: { readonly delayCommit: boolean }) {
    const [value, setValue] = useState("low");
    return (
      <div style={{ width: 280 }}>
        <ReasoningEffortSlider
          levels={LEVELS}
          value={value}
          onValueChange={(next) => {
            committed(next);
            if (!delayCommit) setValue(next);
          }}
          title="Effort"
          ariaLabel="Effort"
          sliderTestId="effort-slider"
          stopTestId={(id) => `stop-${id}`}
        />
      </div>
    );
  }

  await using screen = await render(<AsyncHarness delayCommit={true} />);
  const slider = screen.getByTestId("effort-slider");
  await expect.element(slider).toHaveAttribute("aria-valuenow", "0");

  // Click "High" while parent hasn't echoed the new value yet (simulating async RPC round-trip).
  await screen.getByTestId("stop-high").click();
  expect(committed).toHaveBeenCalledWith("high");
  // Slider must hold the chosen stop immediately without recoiling back to "low".
  await expect.element(slider).toHaveAttribute("aria-valuenow", "2");
  await expect.element(slider).toHaveAttribute("aria-valuetext", "High");
  await expect.element(screen.getByTestId("stop-high")).toHaveAttribute("data-active", "true");

  // Thumb moves via GPU transform rather than animating layout `left` percentage.
  const thumb = screen.container.querySelector<HTMLElement>('[data-slot="effort-slider-thumb"]');
  expect(thumb).not.toBeNull();
  expect(thumb!.style.left).toBe("0px");
  await expect.poll(() => thumb!.style.transform).toContain("translateX");
});
