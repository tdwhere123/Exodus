import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../render";
import { FormatConversionDialog } from "~/domains/editing/conversion/FormatConversionDialog";
import type { ProjectFileConversionIo } from "~/domains/editing/editingTypes";
import "~/index.css";

it("requires sheet selection and explicit loss consent before writing an exported copy", async () => {
  const convert = vi.fn<ProjectFileConversionIo["convert"]>(async (input) => {
    if (!input.sheetName)
      throw {
        code: "LOSS_CONFIRMATION_REQUIRED",
        detail: "Choose a worksheet.",
        sheets: ["First", "Second"],
        losses: [],
      };
    if (!input.acceptedLosses?.length)
      throw {
        code: "LOSS_CONFIRMATION_REQUIRED",
        detail: "Review losses.",
        sheets: ["First", "Second"],
        losses: ["First will not be exported."],
      };
    return { from: "xlsx", to: "csv", engine: "builtin", bytes: 4, outputRelativePath: "book.csv" };
  });
  const onProjectSaved = vi.fn();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <FormatConversionDialog
        open
        onOpenChange={() => undefined}
        relativePath="book.xlsx"
        cwd="/project"
        onProjectSaved={onProjectSaved}
        conversion={{
          convert,
          probeConverters: async () => ({ tools: [] }),
          readOutput: async () => ({
            relativePath: "book.csv",
            contents: "",
            byteLength: 0,
            exists: false,
            truncated: false,
          }),
        }}
      />
    </GTProvider>,
  );
  const action = screen.getByRole("button", { name: "Convert", exact: true });
  await action.click();
  await expect.element(action).toBeDisabled();
  expect(onProjectSaved).not.toHaveBeenCalled();
  await screen.getByRole("radio", { name: "Second", exact: true }).click();
  await action.click();
  await expect.element(action).toBeDisabled();
  await expect
    .element(screen.getByText("First will not be exported.", { exact: true }))
    .toBeVisible();
  await screen
    .getByRole("checkbox", { name: "I accept these losses in the exported copy." })
    .click();
  await action.click();
  expect(convert).toHaveBeenLastCalledWith(
    expect.objectContaining({
      sheetName: "Second",
      acceptedLosses: ["First will not be exported."],
      outputRelativePath: "book.csv",
    }),
  );
  expect(onProjectSaved).toHaveBeenCalledOnce();
});

it("rejects conversion over the source even when an overwrite writer exists", async () => {
  const convert = vi.fn<ProjectFileConversionIo["convert"]>();
  const writeOutput = vi.fn();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <FormatConversionDialog
        open
        onOpenChange={() => undefined}
        relativePath="book.json"
        cwd="/project"
        conversion={{
          convert,
          writeOutput,
          probeConverters: async () => ({ tools: [] }),
        }}
      />
    </GTProvider>,
  );
  await screen.getByRole("textbox", { name: "Output path" }).fill("book.json");
  await screen.getByRole("button", { name: "Convert", exact: true }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("PATH_DENIED Choose a different output path to keep the original file.");
  expect(convert).not.toHaveBeenCalled();
  expect(writeOutput).not.toHaveBeenCalled();
});
