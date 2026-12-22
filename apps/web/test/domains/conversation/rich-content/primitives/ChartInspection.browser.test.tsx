import { RichComponentId } from "@exodus/contracts/content";
import { GTProvider } from "gt-react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../../render";
import { PrimitiveChart } from "~/domains/conversation/rich-content/primitives/PrimitiveChart";
import "~/index.css";
import "~/domains/conversation/rich-content/rich-content.css";

function scene(chartType: "line" | "area" | "bar", labels = ["Monday", "Tuesday", "Wednesday"]) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ width: "340px" }}>
        <PrimitiveChart
          component={{
            id: RichComponentId.make("inspection-chart"),
            title: "Latency",
            chartType,
            labels,
            unit: "ms",
            series: [
              { seriesId: "read", name: "Read", values: [2.34567, null, 7] },
              { seriesId: "write", name: "Write", values: [8, 12, 0] },
            ],
          }}
        />
      </div>
    </GTProvider>
  );
}

describe("chart data inspection", () => {
  it.each(["line", "area", "bar"] as const)(
    "inspects %s values via plot hover/click with inline header readout and no native select",
    async (chartType) => {
      await using screen = await render(scene(chartType));
      expect(screen.container.querySelector("select")).toBeNull();
      expect(screen.container.querySelector('[data-slot="rich-chart-header-readout"]')).toBeNull();

      const target = (index: number) =>
        page.elementLocator(screen.container.querySelector(`[data-point-index="${index}"]`)!);

      await target(0).hover();
      await expect
        .poll(() => screen.getByRole("status").element().textContent)
        .toContain("Monday Read · 2.34567 ms Write · 8 ms");
      await expect
        .poll(
          () =>
            screen.container.querySelector('[data-slot="rich-chart-header-readout"]')?.textContent,
        )
        .toContain("2.34567 ms");

      await target(1).click();
      await expect
        .poll(() => screen.getByRole("status").element().textContent)
        .toContain("Tuesday Read · No data Write · 12 ms");

      // Moving pointer away after click keeps the pinned selection
      await screen.getByRole("heading", { name: "Latency" }).hover();
      expect(screen.getByRole("status").element().textContent).toContain("Tuesday");

      await target(2).click();
      await expect
        .poll(() => screen.getByRole("status").element().textContent)
        .toContain("Write · 0 ms");
    },
  );

  it("supports keyboard arrow/Home/End/Escape navigation, duplicate labels, and hides disabled series from readout", async () => {
    await using screen = await render(scene("line", ["Day", "Day", "Day"]));
    const plot = screen.container.querySelector<HTMLElement>('[data-slot="rich-chart-plot"]')!;
    expect(plot.getAttribute("tabindex")).toBe("0");

    plot.focus();
    await userEvent.keyboard("{Home}");
    await expect
      .poll(() => screen.getByRole("status").element().textContent)
      .toContain("2.34567 ms");

    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(() => screen.getByRole("status").element().textContent).toContain("No data");

    await userEvent.keyboard("{ArrowLeft}");
    await expect
      .poll(() => screen.getByRole("status").element().textContent)
      .toContain("2.34567 ms");

    await userEvent.keyboard("{End}");
    await expect
      .poll(() => screen.getByRole("status").element().textContent)
      .toContain("Write · 0 ms");

    await userEvent.keyboard("{Escape}");
    await expect
      .poll(() => screen.getByRole("status").element().textContent)
      .toContain("Use arrow keys to inspect data points.");
    expect(screen.container.querySelector('[data-slot="rich-chart-header-readout"]')).toBeNull();

    await screen.getByRole("button", { name: "Read", exact: true }).click();
    plot.focus();
    await userEvent.keyboard("{End}");
    await expect
      .poll(() => screen.getByRole("status").element().textContent)
      .toContain("Write · 0 ms");
    expect(screen.getByRole("status").element().textContent).not.toContain("Read");

    await screen.rerender(scene("line", ["Day"]));
    await expect
      .poll(() => screen.getByRole("status").element().textContent)
      .toContain("Use arrow keys to inspect data points.");
  });

  it("supports bidirectional hover/focus between donut legend rows and center readout", async () => {
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <div style={{ width: "360px" }}>
          <PrimitiveChart
            component={{
              id: RichComponentId.make("donut-chart"),
              title: "Quota",
              chartType: "donut",
              labels: ["Docs", "Code"],
              unit: "GB",
              series: [{ name: "Usage", values: [12, 8] }],
            }}
          />
        </div>
      </GTProvider>,
    );
    const svg = () => screen.container.querySelector('[data-slot="rich-donut-svg"]')!;
    expect(svg().textContent).toContain("20 GB");
    expect(svg().textContent).toContain("Total");

    const docsRow = screen.getByRole("button", { name: /Docs/ });
    (docsRow.element() as HTMLButtonElement).focus();
    await expect.poll(() => svg().textContent).toContain("12 GB");
    await expect.poll(() => svg().textContent).toContain("Docs");
    await expect.element(docsRow).toHaveAttribute("data-active", "true");
  });
});
