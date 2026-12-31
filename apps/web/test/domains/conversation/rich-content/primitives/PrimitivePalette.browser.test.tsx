import { RichComponentId } from "@exodus/contracts/content";
import { GTProvider } from "gt-react";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../../render";
import { swatchProps, type DeskColors, type Palette, type Scheme } from "~/appearance/deskPalette";
import { PrimitiveCard } from "~/domains/conversation/rich-content/primitives/LayoutAndDisplayPrimitives";
import { PrimitiveChart } from "~/domains/conversation/rich-content/primitives/PrimitiveChart";
import { PrimitiveTable } from "~/domains/conversation/rich-content/primitives/PrimitiveTable";
import "~/index.css";
import "~/shell/workspaceAppearance.css";
import "~/domains/conversation/rich-content/rich-content.css";

const id = RichComponentId.make;

function PaletteScene({
  scheme,
  palette,
  colors,
}: {
  scheme: Scheme;
  palette: Palette;
  colors?: DeskColors;
}) {
  const [filter, setFilter] = useState("");
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div {...swatchProps(scheme, palette, colors)}>
        <div data-testid="desk-overlay" data-slot="floating-details-card" />
        <PrimitiveCard component={{ id: id("palette-card"), title: "Reading notes" }}>
          <PrimitiveTable
            component={{
              id: id("palette-table"),
              columns: [{ key: "name", label: "Source" }],
              rows: [
                { rowId: "one", cells: { name: "Paper" } },
                { rowId: "two", cells: { name: "Forest" } },
              ],
              filterable: true,
              filterKey: "query",
            }}
            stateValues={{ query: filter }}
            onSetState={(_key, value) => setFilter(String(value))}
          />
        </PrimitiveCard>
      </div>
    </GTProvider>
  );
}

describe("rich content follows the current global palette", () => {
  it.each(["light", "dark"] as const)(
    "matches the shared %s material across palettes and de-nests inner table cards without resetting input",
    async (scheme) => {
      await using screen = await render(<PaletteScene scheme={scheme} palette="grove" />);
      expect(screen.container.querySelector('[data-slot="rich-table-results"]')).toBeNull();
      const search = screen.getByRole("searchbox", { name: "Filter rows" });
      await search.fill("Paper");
      const stocks = new Set<string>();
      for (const palette of ["grove", "ember", "ocean", "cloud", "mist", "wisteria"] as const) {
        await screen.rerender(<PaletteScene scheme={scheme} palette={palette} />);
        const overlay = getComputedStyle(screen.getByTestId("desk-overlay").element());
        const card = screen.container.querySelector('[data-slot="rich-card"]')!;
        const nestedTable = screen.container.querySelector('[data-slot="rich-table-card"]')!;
        const material = getComputedStyle(card);
        expect(material.backgroundColor).toBe(overlay.backgroundColor);
        expect(material.backgroundImage).toBe(overlay.backgroundImage);
        expect(material.backgroundImage).toContain(
          scheme === "light" ? "paper-fiber" : "linear-gradient",
        );
        stocks.add(material.backgroundColor);
        expect(getComputedStyle(nestedTable).backgroundImage).toBe("none");
        expect(getComputedStyle(nestedTable).backgroundColor).toBe("rgba(0, 0, 0, 0)");
        expect(getComputedStyle(nestedTable).boxShadow).toBe("none");
        await expect.element(search).toHaveValue("Paper");
        await expect.element(screen.getByRole("status")).toHaveTextContent("1 of 2 matching");
      }
      expect(stocks.size).toBe(6);
    },
  );

  it.each(["light", "dark"] as const)(
    "updates %s cards when the active custom palette is edited",
    async (scheme) => {
      const scene = (tint: string) => (
        <PaletteScene scheme={scheme} palette="custom-notes" colors={{ tint, accent: "#706080" }} />
      );
      await using screen = await render(scene("#687c72"));
      const card = () =>
        screen.container.querySelector<HTMLElement>('[data-component-id="palette-card"]')!;
      const before = getComputedStyle(card()).backgroundColor;
      const sheenBefore = getComputedStyle(card()).backgroundImage;
      await screen.getByRole("searchbox", { name: "Filter rows" }).fill("Forest");
      await screen.rerender(scene("#786c90"));
      expect(getComputedStyle(card()).backgroundColor).not.toBe(before);
      if (scheme === "light") {
        expect(getComputedStyle(card()).backgroundImage).not.toBe(sheenBefore);
      }
      const overlay = getComputedStyle(screen.getByTestId("desk-overlay").element());
      expect(getComputedStyle(card()).backgroundColor).toBe(overlay.backgroundColor);
      expect(getComputedStyle(card()).backgroundImage).toBe(overlay.backgroundImage);
      await expect
        .element(screen.getByRole("searchbox", { name: "Filter rows" }))
        .toHaveValue("Forest");
    },
  );

  it("uses an inherited material change immediately instead of retaining a static color", async () => {
    await using screen = await render(<PaletteScene scheme="light" palette="grove" />);
    const shell = screen.container.querySelector<HTMLElement>("[data-exodus-shell]")!;
    const card = shell.querySelector<HTMLElement>('[data-component-id="palette-card"]')!;
    const surface = screen.getByTestId("desk-overlay").element();
    const before = getComputedStyle(card).backgroundColor;
    shell.style.setProperty("--ex-overlay-stock", "var(--ex-accent)");
    await expect.poll(() => getComputedStyle(card).backgroundColor).not.toBe(before);
    expect(getComputedStyle(card).backgroundColor).toBe(getComputedStyle(surface).backgroundColor);
    shell.style.setProperty("--ex-overlay-stock", "var(--ex-rail)");
    expect(getComputedStyle(card).backgroundColor).toBe(getComputedStyle(surface).backgroundColor);
  });

  it("announces matching count only while filtering and hides it when the query is cleared", async () => {
    await using screen = await render(<PaletteScene scheme="light" palette="grove" />);
    expect(screen.container.querySelector('[data-slot="rich-table-results"]')).toBeNull();
    const search = screen.getByRole("searchbox", { name: "Filter rows" });
    await search.fill("missing");
    await expect.element(screen.getByRole("status")).toHaveTextContent("0 of 2 matching");
    await expect.element(screen.getByRole("cell", { name: "No matching rows." })).toBeVisible();
    await search.fill("");
    expect(screen.container.querySelector('[data-slot="rich-table-results"]')).toBeNull();
    await expect.element(screen.getByRole("cell", { name: "Forest" })).toBeVisible();
  });

  it.each(["line", "bar", "area"] as const)(
    "keeps duplicate names and suffix-like IDs independent in %s legends",
    async (chartType) => {
      await using screen = await render(
        <GTProvider locale="en" translations={{ en: {} }}>
          <PrimitiveChart
            component={{
              id: id("distinct-series"),
              chartType,
              labels: ["Mon", "Tue"],
              series: [
                { name: "Read", values: [2, 4] },
                { name: "Read", values: [8, 12] },
                { seriesId: "Read#1", name: "Write", values: [3, 6] },
              ],
            }}
          />
        </GTProvider>,
      );
      const geometry = () => screen.container.querySelectorAll("[data-series-id]");
      const originalCount = geometry().length;
      const write = screen.getByRole("button", { name: "Write", exact: true });
      await write.click();
      expect(geometry().length).toBe((originalCount * 2) / 3);
      for (const button of screen.container.querySelectorAll("button")) {
        expect(button.getAttribute("aria-pressed")).toBe(
          button.textContent === "Write" ? "false" : "true",
        );
      }
      await write.click();
      expect(geometry().length).toBe(originalCount);
    },
  );

  it.each(["line", "sparkline"] as const)(
    "shows hidden data after a revision removes %s legend controls",
    async (chartType) => {
      const scene = (showLegend: boolean, nextType: "line" | "sparkline" = "line") => (
        <GTProvider locale="en" translations={{ en: {} }}>
          <PrimitiveChart
            component={{
              id: id("revised-chart"),
              chartType: nextType,
              showLegend,
              labels: ["Mon", "Tue"],
              series: [
                { seriesId: "read", name: "Read", values: [2, 4] },
                { seriesId: "write", name: "Write", values: [8, 12] },
              ],
            }}
          />
        </GTProvider>
      );
      await using screen = await render(scene(true));
      await screen.getByRole("button", { name: "Read", exact: true }).click();
      await screen.getByRole("button", { name: "Write", exact: true }).click();
      expect(screen.container.querySelector("[data-series-id]")).toBeNull();
      await screen.rerender(scene(chartType === "sparkline", chartType));
      expect(
        screen.container.querySelector(`[data-series-id='${JSON.stringify(["read", 0])}']`),
      ).not.toBeNull();
      expect(
        screen.container.querySelector(`[data-series-id='${JSON.stringify(["write", 0])}']`),
      ).not.toBeNull();
      expect(screen.container.querySelector("[aria-pressed]")).toBeNull();
    },
  );

  it.each(["line", "bar", "area"] as const)(
    "toggles %s series with keyboard controls locally and preserves their colors",
    async (chartType) => {
      const submit = vi.fn();
      await using screen = await render(
        <GTProvider locale="en" translations={{ en: {} }}>
          <div data-exodus-shell="" data-exodus-theme="grove" onSubmit={submit}>
            <PrimitiveChart
              component={{
                id: id("palette-chart"),
                title: "Latency",
                chartType,
                labels: ["Mon", "Tue"],
                series: [
                  { seriesId: "read", name: "Read", values: [2, 4] },
                  { seriesId: "write", name: "Write", values: [8, 12] },
                ],
              }}
            />
          </div>
        </GTProvider>,
      );
      const read = screen.getByRole("button", { name: "Read", exact: true });
      const write = screen.getByRole("button", { name: "Write", exact: true });
      const geometry = (name: string) =>
        screen.container.querySelector(`[data-series-id='${JSON.stringify([name, 0])}']`);
      const color = () =>
        getComputedStyle(
          geometry("write")!.querySelector("path[stroke]") ?? geometry("write")!,
        ).getPropertyValue(chartType === "bar" ? "fill" : "stroke");
      const original = color();
      await expect.element(read).toHaveAttribute("aria-pressed", "true");
      await read.click();
      expect(geometry("read")).toBeNull();
      expect(color()).toBe(original);
      await expect.element(read).toHaveAttribute("aria-pressed", "false");
      await write.click();
      expect(geometry("write")).toBeNull();
      await expect
        .element(screen.getByRole("status"))
        .toHaveTextContent("Select a series to display.");
      (read.element() as HTMLButtonElement).focus();
      await userEvent.keyboard("{Enter}");
      expect(geometry("read")).not.toBeNull();
      expect(geometry("write")).toBeNull();
      expect(submit).not.toHaveBeenCalled();
    },
  );
});
