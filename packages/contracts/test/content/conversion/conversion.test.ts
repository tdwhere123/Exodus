import {
  CONVERSION_TOOLS,
  ConversionTool,
  FormatConversionResult,
  FormatConversionRequest,
  FormatConversionError,
} from "@exodus/contracts/content";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

const isRequest = Schema.is(FormatConversionRequest);
const isError = Schema.is(FormatConversionError);

it("accepts each advertised converter in a result without advertising the built-in engine as a tool", () => {
  const isTool = Schema.is(ConversionTool);
  const isResult = Schema.is(FormatConversionResult);
  const result = { from: "markdown", to: "html", bytes: 4 };
  for (const engine of CONVERSION_TOOLS) {
    expect(isTool(engine)).toBe(true);
    expect(isResult({ ...result, engine })).toBe(true);
  }
  expect(isResult({ ...result, engine: "builtin" })).toBe(true);
  expect(isTool("builtin")).toBe(false);
  expect(isResult({ ...result, engine: "unknown" })).toBe(false);
});

it("carries worksheet selection and loss consent through the conversion wire schema", () => {
  const request = {
    workspaceRoot: "/project",
    sourceRelativePath: "book.xlsx",
    from: "xlsx",
    to: "csv",
    sheetName: "Second",
    acceptedLosses: ["First is omitted."],
  };
  expect(isRequest(request)).toBe(true);
  expect(
    isError(
      new FormatConversionError({
        code: "LOSS_CONFIRMATION_REQUIRED",
        detail: "Review losses.",
        losses: ["First is omitted."],
        sheets: ["First", "Second"],
      }),
    ),
  ).toBe(true);
});
