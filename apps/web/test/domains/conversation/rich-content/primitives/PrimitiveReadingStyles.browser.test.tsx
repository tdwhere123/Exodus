import { RichComponentId } from "@exodus/contracts/content";
import { GTProvider } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../../render";
import {
  PrimitiveCard,
  PrimitiveGrid,
  PrimitiveMetric,
  PrimitiveText,
} from "~/domains/conversation/rich-content/primitives/LayoutAndDisplayPrimitives";
import { PrimitiveTable } from "~/domains/conversation/rich-content/primitives/PrimitiveTable";
import "~/index.css";
import "~/domains/conversation/rich-content/rich-content.css";

const id = RichComponentId.make;
const longText = "阅读记录 Reading notes / " + "LongSourceReference".repeat(12);

function ReadingFixture({ theme, width }: { theme: string; width: number }) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div
        data-testid="rich-reading-fixture"
        data-exodus-shell=""
        data-exodus-theme={theme}
        style={{ width }}
      >
        <span data-testid="swatch-diff-add" style={{ color: "var(--ex-diff-add)" }} />
        <span data-testid="swatch-diff-del" style={{ color: "var(--ex-diff-del)" }} />
        <PrimitiveCard
          component={{ id: id("reading"), title: longText, subtitle: "Source notes 来源笔记" }}
        >
          <PrimitiveGrid component={{ id: id("metrics") }}>
            <PrimitiveMetric
              component={{
                id: id("up"),
                label: "Latency 延迟",
                value: 24,
                delta: "+4",
                trend: "up",
              }}
            />
            <PrimitiveMetric
              component={{
                id: id("down"),
                label: "Cost 用量",
                value: 12,
                delta: "−2",
                trend: "down",
              }}
            />
          </PrimitiveGrid>
          <PrimitiveCard component={{ id: id("nested"), title: "Details 详情" }}>
            <PrimitiveText
              component={{ id: id("reference"), text: longText, copyable: true }}
              stateValues={{}}
            />
          </PrimitiveCard>
          <PrimitiveTable
            component={{
              id: id("table"),
              columns: [{ key: "name", label: "Source" }],
              rows: [{ rowId: "one", cells: { name: null } }],
              filterable: true,
            }}
            stateValues={{}}
            onSetState={() => {}}
          />
        </PrimitiveCard>
      </div>
    </GTProvider>
  );
}

describe("rich reading surfaces", () => {
  it.each(
    ["ember", "grove", "ocean", "dark"].flatMap((theme) =>
      [240, 640].map((width) => ({ theme, width })),
    ),
  )(
    "keeps reading hierarchy, de-nested surfaces, and semantic metric trends contained in $theme at $width px",
    async ({ theme, width }) => {
      await using screen = await render(<ReadingFixture theme={theme} width={width} />);
      const root = screen.container.querySelector<HTMLElement>("[data-exodus-shell]")!;
      const card = root.querySelector<HTMLElement>('[data-component-id="reading"]')!;
      const nested = root.querySelector<HTMLElement>('[data-component-id="nested"]')!;
      const nestedTable = root.querySelector<HTMLElement>('[data-component-id="table"]')!;
      const header = card.querySelector<HTMLElement>('[data-slot="rich-card-header"]')!;
      const metricValue = root.querySelector<HTMLElement>('[data-slot="rich-metric-value"]')!;
      const deltaUp = root.querySelector<HTMLElement>(
        '[data-slot="rich-metric-delta"][data-trend="up"]',
      )!;
      const deltaDown = root.querySelector<HTMLElement>(
        '[data-slot="rich-metric-delta"][data-trend="down"]',
      )!;
      const diffAddColor = getComputedStyle(screen.getByTestId("swatch-diff-add").element()).color;
      const diffDelColor = getComputedStyle(screen.getByTestId("swatch-diff-del").element()).color;

      expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth);
      expect(getComputedStyle(header).flexDirection).toBe("column");
      expect(getComputedStyle(card).boxShadow).not.toBe("none");
      expect(getComputedStyle(nested).boxShadow).toBe("none");
      expect(getComputedStyle(nestedTable).boxShadow).toBe("none");
      expect(getComputedStyle(nestedTable).backgroundColor).toBe("rgba(0, 0, 0, 0)");
      expect(parseFloat(getComputedStyle(nested).borderRadius)).toBeLessThan(
        parseFloat(getComputedStyle(card).borderRadius),
      );
      expect(parseFloat(getComputedStyle(metricValue).fontSize)).toBeGreaterThanOrEqual(22);
      expect(getComputedStyle(deltaUp).color).toBe(diffAddColor);
      expect(getComputedStyle(deltaDown).color).toBe(diffDelColor);
      expect(root.querySelector('[data-unknown="true"]')?.textContent).toBe("—");
      await expect.element(screen.getByRole("button", { name: "Copy value" })).toBeVisible();
      if (import.meta.env.VITE_EXODUS_RICH_CAPTURE === "1") {
        await document.fonts.ready;
        await screen.getByTestId("rich-reading-fixture").screenshot({
          path: `.exodus/rich-capture/${theme}-${width}.png`,
          animations: "disabled",
        });
      }
    },
  );

  it("shows focus around the table filter without a resting border", async () => {
    await using screen = await render(<ReadingFixture theme="ember" width={320} />);
    const input = screen.getByRole("searchbox", { name: "Filter rows" });
    const filter = screen.container.querySelector<HTMLElement>('[data-slot="rich-table-filter"]')!;
    expect(getComputedStyle(filter).outlineStyle).toBe("none");
    (input.element() as HTMLInputElement).focus();
    await expect.poll(() => getComputedStyle(filter).outlineStyle).toBe("solid");
  });
});
