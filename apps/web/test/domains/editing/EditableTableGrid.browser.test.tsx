import { GTProvider } from "gt-react";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../render";
import { TableStructureEditor } from "~/domains/editing/structuredEditors";
import "~/domains/editing/editing.css";

const rowCount = 6_000;
const columnCount = 8;
const source = Array.from({ length: rowCount }, (_, row) =>
  Array.from({ length: columnCount }, (_, column) => `R${row}C${column}`).join(","),
).join("\r\n");

function Fixture(props: {
  readonly initialCell?: { readonly row: number; readonly column: number };
  readonly onChange: (contents: string) => void;
}) {
  const [contents, setContents] = useState(source);
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ display: "flex", flexDirection: "column", height: 400, width: 950 }}>
        <TableStructureEditor
          contents={contents}
          delimiter=","
          readOnly={false}
          {...(props.initialCell ? { initialCell: props.initialCell } : {})}
          onChange={(next) => {
            props.onChange(next);
            setContents(next);
          }}
        />
      </div>
      <button type="button">After table</button>
    </GTProvider>
  );
}

it("bounds large table DOM and preserves Tab, arrow, and last-row focus", async () => {
  await using screen = await render(<Fixture onChange={vi.fn()} />);
  const grid = screen.getByRole("grid", { name: "Table", exact: true });
  const cell = (name: string) => grid.getByRole("gridcell", { name, exact: true });
  await expect.element(grid).toHaveAttribute("aria-rowcount", String(rowCount));
  await expect.element(grid).toHaveAttribute("aria-colcount", String(columnCount));
  await expect.element(cell("R0C0")).toBeVisible();
  const mounted = document.querySelectorAll(
    '[data-slot="table-structure-scroll"] [role="gridcell"]',
  );
  expect(mounted.length).toBeLessThan(500);

  await cell("R0C0").click();
  await expect.element(cell("R0C0")).toHaveFocus();
  await userEvent.keyboard("{Control>}{End}{/Control}");
  await expect.element(cell("R5999C7")).toHaveFocus();
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(cell("R5998C7")).toHaveFocus();
  await userEvent.keyboard("{Tab}");
  await expect.element(cell("R5999C0")).toHaveFocus();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(cell("R5998C7")).toHaveFocus();
  await userEvent.keyboard("{Control>}{Home}{/Control}");
  await expect.element(cell("R0C0")).toHaveFocus();
  await userEvent.keyboard("{End}");
  await expect.element(cell("R0C7")).toHaveFocus();
  const viewport = document.querySelector<HTMLElement>('[data-slot="table-structure-scroll"]');
  expect(viewport).not.toBeNull();
  if (!viewport) return;
  viewport.scrollTop = viewport.scrollHeight;
  viewport.dispatchEvent(new Event("scroll"));
  await expect.element(cell("R5999C7")).toBeVisible();
  await expect.element(cell("R1C0")).not.toBeInTheDocument();
  await userEvent.keyboard("{Tab}");
  await expect.element(cell("R1C0")).toHaveFocus();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(cell("R0C7")).toHaveFocus();
  await userEvent.keyboard("{Control>}{End}{/Control}{Tab}");
  await expect.element(screen.getByRole("button", { name: "After table" })).toHaveFocus();
});

it("keeps an offscreen draft mounted and cancels it without a phantom write", async () => {
  const onChange = vi.fn();
  await using screen = await render(
    <Fixture onChange={onChange} initialCell={{ row: rowCount - 1, column: columnCount - 1 }} />,
  );
  const grid = screen.getByRole("grid", { name: "Table", exact: true });
  const editor = grid.getByRole("gridcell", { name: "Row 6000, column 8", exact: true });
  await editor.fill("temporary");
  const viewport = document.querySelector<HTMLElement>('[data-slot="table-structure-scroll"]');
  expect(viewport).not.toBeNull();
  if (!viewport) return;
  // LegendList applies initialScrollIndex over several frames and scrolls back to the
  // initial row while that bootstrap is still pending, so a single programmatic scroll
  // can be undone. Wait for the initial scroll to land, then keep scrolling to the top
  // until it sticks.
  await expect.poll(() => viewport.scrollTop).toBeGreaterThan(0);
  let stableFrames = 0;
  await expect
    .poll(async () => {
      if (viewport.scrollTop !== 0) {
        stableFrames = 0;
        viewport.scrollTop = 0;
        viewport.dispatchEvent(new Event("scroll"));
        return stableFrames;
      }
      // Require the top position to survive a frame, so a late restore is caught.
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
      stableFrames = viewport.scrollTop === 0 ? stableFrames + 1 : 0;
      return stableFrames;
    })
    .toBeGreaterThanOrEqual(3);
  await expect.element(grid.getByRole("gridcell", { name: "R0C0", exact: true })).toBeVisible();
  await expect.element(editor).toHaveValue("temporary");
  await expect.element(editor).toHaveFocus();
  expect(onChange).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  const tail = grid.getByRole("gridcell", { name: "R5999C7", exact: true });
  await expect.element(tail).toHaveFocus();
  expect(onChange).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  await editor.fill("committed");
  await userEvent.keyboard("{Enter}");
  await expect
    .element(grid.getByRole("gridcell", { name: "committed", exact: true }))
    .toHaveFocus();
  expect(onChange).toHaveBeenCalledExactlyOnceWith(source.replace(/R5999C7$/u, "committed"));
});
