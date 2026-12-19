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
    "inspects %s values through the full plot region and keeps the last selection",
    async (chartType) => {
      await using screen = await render(scene(chartType));
      const target = (index: number) =>
        page.elementLocator(screen.container.querySelector(`[data-point-index="${index}"]`)!);
      await target(0).hover();
      await expect
        .poll(() => screen.getByRole("status").element().textContent)
        .toContain("MondayRead · 2.34567 msWrite · 8 ms");
      await target(1).click();
      await expect
        .poll(() => screen.getByRole("status").element().textContent)
        .toContain("TuesdayRead · No dataWrite · 12 ms");
      await screen.getByRole("heading", { name: "Latency" }).hover();
      expect(screen.getByRole("status").element().textContent).toContain("Tuesday");
      await target(2).click();
      await expect
        .poll(() => screen.getByRole("status").element().textContent)
        .toContain("Write · 0 ms");
      await expect
        .element(screen.getByRole("combobox", { name: "Inspect data point" }))
        .toHaveValue("2");
    },
  );

  it("supports keyboard inspection, duplicate labels, and hides disabled series from the readout", async () => {
    await using screen = await render(scene("line", ["Day", "Day", "Day"]));
    const select = screen.getByRole("combobox", { name: "Inspect data point" });
    (select.element() as HTMLSelectElement).focus();
    await userEvent.keyboard("{Home}");
    await expect.element(select).toHaveValue("0");
    await expect
      .poll(() => screen.getByRole("status").element().textContent)
      .toContain("2.34567 ms");
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(select).toHaveValue("1");
    await expect.poll(() => screen.getByRole("status").element().textContent).toContain("No data");
    await screen.getByRole("button", { name: "Read", exact: true }).click();
    await select.selectOptions("2");
    await expect
      .poll(() => screen.getByRole("status").element().textContent)
      .toContain("Write · 0 ms");
    expect(screen.getByRole("status").element().textContent).not.toContain("Read");
    await screen.rerender(scene("line", ["Day"]));
    await expect.element(select).toHaveValue("");
    await expect
      .poll(() => screen.getByRole("status").element().textContent)
      .toContain("Hover, tap, or select");
  });
});
