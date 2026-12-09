import {
  CONVERSION_TOOLS,
  ConversionTool,
  FormatConversionResult,
} from "@exodus/contracts/content";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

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
