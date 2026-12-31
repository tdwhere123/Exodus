import { expect, it } from "@effect/vitest";
import { readDocumentPage } from "../../../src/content/attachment/documentPage.ts";
import { rowsToXlsx } from "../../../src/content/conversion/spreadsheet.ts";

it("keeps typed values, dimensions, absolute row numbers and resumable row/column bounds", async () => {
  const bytes = rowsToXlsx([
    ["指标", "支出", true, "", ...Array.from({ length: 16 }, () => "wide")],
    ["品牌", 12.5, false],
    ["增长", 0, "线".repeat(210)],
  ]);
  const page = JSON.parse(
    await readDocumentPage(bytes, ".xlsx", { offset: 2, limit: 1, sheet: "Sheet1" }),
  );
  expect(page.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(page).toMatchObject({
    sheets: [{ name: "Sheet1", rows: 3, columns: 20 }],
    nextOffset: 3,
    nextColumn: 17,
    clippedCells: false,
    rows: [{ row: 2, cells: ["品牌", 12.5, false] }],
  });
  expect(JSON.parse(await readDocumentPage(bytes, ".xlsx", { offset: 3 })).clippedCells).toBe(true);
  expect(
    JSON.parse(await readDocumentPage(bytes, ".xlsx", { column: 17, limit: 1 })).rows[0].cells,
  ).toEqual(["wide", "wide", "wide", "wide"]);
  await expect(readDocumentPage(bytes, ".xlsx", { sheet: "missing" })).rejects.toThrow(
    "Unknown worksheet",
  );
  await expect(readDocumentPage(bytes, ".xlsx", { offset: 0 })).rejects.toThrow();
  await expect(readDocumentPage(bytes, ".xlsx", { column: 513 })).rejects.toThrow();
});

it("keeps each page bounded, reports truncation and reuses the isolated text extractor", async () => {
  const bytes = rowsToXlsx(
    Array.from({ length: 150 }, () => Array.from({ length: 20 }, () => "厚".repeat(320))),
  );
  const text = await readDocumentPage(bytes, ".xlsx", { limit: 100 });
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(32 * 1024);
  expect(JSON.parse(text).nextOffset).toBeGreaterThan(1);
  expect(
    JSON.parse(await readDocumentPage(Buffer.from("{\\rtf1 Trial report}"), ".rtf", {})).lines,
  ).toEqual(["Trial report"]);
  await expect(readDocumentPage(Buffer.alloc(16 * 1024 * 1024 + 1), ".xlsx", {})).rejects.toThrow(
    "16 MiB",
  );
  await expect(readDocumentPage(Buffer.from("not a ZIP"), ".xlsx", {})).rejects.toThrow();
  await expect(readDocumentPage(Buffer.from("script"), ".js", {})).rejects.toThrow();
});
