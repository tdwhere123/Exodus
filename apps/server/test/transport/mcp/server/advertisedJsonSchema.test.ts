import { expect, it } from "@effect/vitest";
import { RICH_UI_COMPONENT_KINDS } from "@exodus/contracts/content";
import { Tool } from "effect/ai";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { ExodusUiToolName } from "../../../../src/content/rich/richContentService.ts";
import { ExodusToolkit } from "../../../../src/transport/mcp/toolkits/communication/collaboration/tools.ts";
import { advertisedJsonSchema } from "../../../../src/transport/mcp/server/advertisedJsonSchema.ts";
import { decodeAsAdvertised } from "../../../../src/transport/mcp/transport/specialTools.ts";
import { ThemeToolkit } from "../../../../src/transport/mcp/toolkits/environment/theme/tools.ts";

it("drops JSON noise, merges tagged unions, and keeps null where it is required", () => {
  const Every = Schema.Struct({ ms: Schema.Int });
  const tool = Tool.make("example", {
    parameters: Schema.Struct({
      threadId: Schema.optional(Schema.NullOr(Schema.String)),
      beforeRunId: Schema.NullOr(Schema.String),
      limit: Schema.optional(Schema.Int),
      every: Schema.Union([Every, Schema.fromJsonString(Every)]),
      target: Schema.optional(
        Schema.NullOr(
          Schema.Union([
            Schema.Struct({ kind: Schema.Literal("url"), url: Schema.String }),
            Schema.Struct({ kind: Schema.Literal("number"), number: Schema.Int }),
          ]),
        ),
      ),
    }),
  });

  expect(advertisedJsonSchema(tool)).toEqual({
    type: "object",
    properties: {
      threadId: { type: "string" },
      beforeRunId: { anyOf: [{ type: "string" }, { type: "null" }] },
      limit: { type: "integer" },
      every: { type: "object", properties: { ms: { type: "integer" } }, required: ["ms"] },
      target: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["url", "number"] },
          url: { type: "string" },
          number: { type: "integer" },
        },
        required: ["kind"],
      },
    },
    required: ["beforeRunId", "every"],
  });
});

it("keeps exodus_ui advertised MCP schema <= 2.5 KB using compact Tuple-JSON AST parameters", () => {
  const tool = ExodusToolkit.tools[ExodusUiToolName];
  const schema = advertisedJsonSchema(tool) as {
    type: string;
    properties: Record<string, { type?: string; description?: string; items?: unknown }>;
    required?: ReadonlyArray<string>;
    anyOf?: unknown;
    oneOf?: unknown;
  };
  const serializedBytes = Buffer.byteLength(JSON.stringify(schema), "utf8");
  expect(serializedBytes).toBeLessThanOrEqual(2_560);
  expect(schema.type).toBe("object");
  expect(schema.anyOf).toBeUndefined();
  expect(schema.oneOf).toBeUndefined();
  expect(schema.required).toEqual(["nodes"]);
  expect(Object.keys(schema.properties).sort()).toEqual([
    "nodes",
    "pinned",
    "reusable",
    "savedName",
    "state",
    "title",
  ]);
  for (const kind of RICH_UI_COMPONENT_KINDS) {
    expect(tool.description).toContain(kind);
    expect(schema.properties.nodes?.description).toContain(kind);
  }
  expect(tool.description).toContain("@Set");
  expect(tool.description).toContain("@Reset");
  expect(tool.description).toContain("@Submit");
  expect(Buffer.byteLength(tool.description ?? "", "utf8")).toBeLessThanOrEqual(10_000);

  const decoded = decodeAsAdvertised(ExodusToolkit);
  const parameters = decoded.tools[ExodusUiToolName].parametersSchema;
  expect(
    Result.isSuccess(
      Schema.decodeResult(parameters)({
        title: "Compact view",
        state: { filter: "" },
        nodes: [["text", { text: "Hello" }]],
        savedName: "Quick View",
        pinned: true,
        reusable: true,
      }),
    ),
  ).toBe(true);
  expect(
    Result.isFailure(
      Schema.decodeUnknownResult(parameters)({
        nodes: [{ kind: "table" }],
      }),
    ),
  ).toBe(true);
  expect(
    Result.isFailure(
      Schema.decodeUnknownResult(parameters)({
        nodes: [["text", { text: "Hello" }]],
        unknownArg: true,
      }),
    ),
  ).toBe(true);
});

it("advertises only string enum values, which Gemini requires", () => {
  const enumValues: Array<unknown> = [];
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(collect);
    if (typeof node !== "object" || node === null) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "enum" && Array.isArray(value)) enumValues.push(...value);
      else collect(value);
    }
  };
  collect(advertisedJsonSchema(ThemeToolkit.tools.exodus_theme_set));

  expect(enumValues.filter((value) => typeof value !== "string")).toEqual([]);
});
