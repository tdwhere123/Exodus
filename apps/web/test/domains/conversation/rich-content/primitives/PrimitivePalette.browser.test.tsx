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
        <div data-testid="surrounding-paper" style={{ background: "var(--ex-canvas)" }} />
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
    "matches the surrounding %s canvas across palettes without resetting local input",
    async (scheme) => {
      await using screen = await render(<PaletteScene scheme={scheme} palette="grove" />);
      const search = screen.getByRole("searchbox", { name: "Filter rows" });
      await search.fill("Paper");
      for (const palette of ["grove", "ember", "ocean"] as const) {
        await screen.rerender(<PaletteScene scheme={scheme} palette={palette} />);
        const canvas = getComputedStyle(
          screen.getByTestId("surrounding-paper").element(),
        ).backgroundColor;
        for (const card of screen.container.querySelectorAll(
          '[data-slot="rich-card"], [data-slot="rich-table-card"]',
        )) {
          expect(getComputedStyle(card).backgroundColor).toBe(canvas);
        }
        await expect.element(search).toHaveValue("Paper");
        await expect.element(screen.getByRole("status")).toHaveTextContent("1 of 2 rows");
      }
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
      await screen.getByRole("searchbox", { name: "Filter rows" }).fill("Forest");
      await screen.rerender(scene("#786c90"));
      expect(getComputedStyle(card()).backgroundColor).not.toBe(before);
      expect(getComputedStyle(card()).backgroundColor).toBe(
        getComputedStyle(screen.getByTestId("surrounding-paper").element()).backgroundColor,
      );
      await expect
        .element(screen.getByRole("searchbox", { name: "Filter rows" }))
        .toHaveValue("Forest");
    },
  );

  it("uses an inherited background change immediately instead of retaining the generic surface color", async () => {
    await using screen = await render(<PaletteScene scheme="light" palette="grove" />);
    const shell = screen.container.querySelector<HTMLElement>("[data-exodus-shell]")!;
    const card = shell.querySelector<HTMLElement>('[data-component-id="palette-card"]')!;
    const paper = screen.getByTestId("surrounding-paper").element();
    const before = getComputedStyle(card).backgroundColor;
    shell.style.setProperty("--ex-canvas", "var(--ex-accent)");
    await expect.poll(() => getComputedStyle(card).backgroundColor).not.toBe(before);
    expect(getComputedStyle(card).backgroundColor).toBe(getComputedStyle(paper).backgroundColor);
    shell.style.setProperty("--ex-canvas", "var(--ex-rail)");
    expect(getComputedStyle(card).backgroundColor).toBe(getComputedStyle(paper).backgroundColor);
  });

  it("announces empty filtering and restores all rows locally when the query is cleared", async () => {
    await using screen = await render(<PaletteScene scheme="light" palette="grove" />);
    const search = screen.getByRole("searchbox", { name: "Filter rows" });
    await search.fill("missing");
    await expect.element(screen.getByRole("status")).toHaveTextContent("0 of 2 rows");
    await expect.element(screen.getByRole("cell", { name: "No matching rows." })).toBeVisible();
    await search.fill("");
    await expect.element(screen.getByRole("status")).toHaveTextContent("2 of 2 rows");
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
