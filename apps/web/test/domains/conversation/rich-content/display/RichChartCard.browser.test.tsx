import { RichComponentId, type RichChartComponent } from "@exodus/contracts/content";
import { GTProvider } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { RichChartCard } from "~/domains/conversation/rich-content/display/RichChartCard";
import { render } from "../../../../render";

const chart: RichChartComponent = {
  kind: "chart",
  componentId: RichComponentId.make("signed-hbar-geometry"),
  chartType: "horizontal_bar",
  title: "Monthly changes",
  labels: ["Loss", "Flat", "Gain", "No reading"],
  series: [
    { label: "Current", values: [-10, 0, 30, null] },
    { label: "Previous", values: [90, 0, null, null] },
  ],
};

function expectGeometry(row: HTMLElement, start: number, end: number) {
  const track = row.querySelector('[data-slot="rich-chart-hbar-track"]')!;
  const fill = track.querySelector('[data-slot="rich-chart-hbar-fill"]')!;
  const trackRect = track.getBoundingClientRect();
  const fillRect = fill.getBoundingClientRect();
  expect(trackRect.width).toBeGreaterThan(10);
  // Layout rounds fractional pixels; each expected end should be within a CSS pixel.
  expect(Math.abs(fillRect.left - (trackRect.left + start * trackRect.width))).toBeLessThan(1);
  expect(Math.abs(fillRect.right - (trackRect.left + end * trackRect.width))).toBeLessThan(1);

  const axis = getComputedStyle(track, "::after");
  expect(axis.content).toBe('""');
  expect(axis.inlineSize).toBe("1px");
  return trackRect.left + Number.parseFloat(axis.insetInlineStart);
}

describe("RichChartCard signed horizontal bars", () => {
  it("draws both signs in opposite directions and rescales together when hiding a series", async () => {
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <div style={{ width: "min(420px, 100%)" }}>
          <RichChartCard component={chart} />
        </div>
      </GTProvider>,
    );
    const region = screen.getByRole("region", { name: "Monthly changes" }).element();
    const currentRows = [
      ...region.querySelectorAll<HTMLElement>(
        '[data-slot="rich-chart-hbar-group"] [data-slot="rich-chart-hbar-subrow"]:first-child',
      ),
    ];
    expect(currentRows).toHaveLength(4);
    const mixedAxis = expectGeometry(currentRows[0]!, 0, 0.1);
    expect(Math.abs(expectGeometry(currentRows[1]!, 0.1, 0.1) - mixedAxis)).toBeLessThan(1);
    expect(Math.abs(expectGeometry(currentRows[2]!, 0.1, 0.4) - mixedAxis)).toBeLessThan(1);
    expect(currentRows[3]!.querySelector('[data-slot="rich-chart-hbar-fill"]')).toBeNull();

    const previous = screen.getByRole("button", { name: "Previous" });
    await previous.click();
    await expect.element(previous).toHaveAttribute("aria-pressed", "false");
    const visibleRows = [
      ...region.querySelectorAll<HTMLElement>('[data-slot="rich-chart-hbar-row"]'),
    ];
    expect(visibleRows).toHaveLength(4);
    const soloAxis = expectGeometry(visibleRows[0]!, 0, 0.25);
    expect(Math.abs(expectGeometry(visibleRows[1]!, 0.25, 0.25) - soloAxis)).toBeLessThan(1);
    expect(Math.abs(expectGeometry(visibleRows[2]!, 0.25, 1) - soloAxis)).toBeLessThan(1);
    expect(visibleRows[3]!.querySelector('[data-slot="rich-chart-hbar-fill"]')).toBeNull();
  });
});
