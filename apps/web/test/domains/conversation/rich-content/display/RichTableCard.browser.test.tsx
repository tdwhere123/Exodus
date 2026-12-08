import { RichComponentId, RichViewId, type RichTableComponent } from "@exodus/contracts/content";
import { GTProvider } from "gt-react";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { RichTableCard } from "~/domains/conversation/rich-content/display/RichTableCard";
import { render } from "../../../../render";

const viewId = RichViewId.make("filter-focus-test");

function tableFixture(rowCount: number): RichTableComponent {
  return {
    kind: "table",
    componentId: RichComponentId.make("schedule"),
    title: "Schedule",
    columns: [{ key: "task", label: "Task" }],
    rows: Array.from({ length: rowCount }, (_, index) => ({
      cells: { task: index === 0 ? "Planning" : `Review ${index}` },
    })),
  };
}

function renderTable(rowCount: number) {
  return render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <button type="button">Before table</button>
      <RichTableCard component={tableFixture(rowCount)} viewId={viewId} />
      <button type="button">After table</button>
    </GTProvider>,
  );
}

describe("RichTableCard filter focus", () => {
  it("returns focus to the compact filter trigger on Escape and empty clear", async () => {
    await using screen = await renderTable(3);
    const toggle = screen.getByRole("button", { name: "Filter table rows" });
    const search = screen.getByRole("searchbox", { name: "Filter table rows" });

    await screen.getByRole("button", { name: "Before table" }).click();
    await userEvent.tab();
    await expect.element(toggle).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(search).toHaveFocus();
    await search.fill("Planning");
    await expect.element(screen.getByRole("cell", { name: "Review 1" })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect.element(search).not.toBeInTheDocument();
    await expect.element(toggle).toHaveFocus();
    await expect.element(screen.getByRole("cell", { name: "Review 1" })).toBeVisible();

    await userEvent.keyboard("{Enter}");
    await expect.element(search).toHaveFocus();
    await userEvent.tab();
    await expect.element(screen.getByRole("button", { name: "Clear filter" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(search).not.toBeInTheDocument();
    await expect.element(toggle).toHaveFocus();
  });

  it("returns to the trigger from an empty-result clear without stealing unrelated pointer focus", async () => {
    await using screen = await renderTable(3);
    const toggle = screen.getByRole("button", { name: "Filter table rows" });
    const search = screen.getByRole("searchbox", { name: "Filter table rows" });
    const after = screen.getByRole("button", { name: "After table" });
    await toggle.click();
    await search.fill("Weekend");
    await expect.element(screen.getByText("No rows match Weekend.")).toBeVisible();

    await after.click();
    await expect.element(after).toHaveFocus();
    await expect.element(search).toHaveValue("Weekend");

    await screen.getByText("Clear filter", { exact: true }).click();
    await expect.element(screen.getByRole("cell", { name: "Planning" })).toBeVisible();
    await expect.element(toggle).toHaveFocus();
  });

  it("leaves the persistent large-table search focused when Escape clears its query", async () => {
    await using screen = await renderTable(6);
    const search = screen.getByRole("searchbox", { name: "Filter table rows" });
    await search.fill("Planning");
    const originalSearch = search.element();
    await userEvent.keyboard("{Escape}");
    await expect.element(search).toHaveFocus();
    await expect.element(search).toHaveValue("");
    await expect.element(screen.getByRole("cell", { name: "Review 5" })).toBeVisible();
    expect(search.element()).toBe(originalSearch);
    await expect
      .element(screen.getByRole("button", { name: "Filter table rows" }))
      .not.toBeInTheDocument();
  });
});
