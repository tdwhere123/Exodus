import { expect, it } from "@effect/vitest";
import { Tool } from "effect/ai";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { ExodusUiToolName } from "../../../../src/content/rich/richContentService.ts";
import { advertisedJsonSchema } from "../../../../src/transport/mcp/server/advertisedJsonSchema.ts";
import { ExodusToolkit } from "../../../../src/transport/mcp/exodus/tools.ts";
import { decodeAsAdvertised } from "../../../../src/transport/mcp/transport/specialTools.ts";
import { ThemeToolkit } from "../../../../src/transport/mcp/toolkits/environment/theme/tools.ts";

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const taggedBranch = (node: unknown, tag: string, value: string) => {
  const record = asRecord(node);
  const branches = Array.isArray(record?.anyOf) ? record.anyOf : undefined;
  if (branches === undefined) return undefined;
  return branches.find((branch) => {
    const properties = asRecord(asRecord(branch)?.properties);
    const tagSchema = asRecord(properties?.[tag]);
    const values = tagSchema?.enum;
    return (
      tagSchema?.const === value ||
      (Array.isArray(values) && values.length === 1 && values[0] === value)
    );
  }) as { required?: Array<string>; properties?: Record<string, unknown> } | undefined;
};

const kindBranch = (items: unknown, kind: string) => taggedBranch(items, "kind", kind);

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

it("advertises option_compare and table as separate required-field contracts", () => {
  const tool = ExodusToolkit.tools[ExodusUiToolName];
  const schema = advertisedJsonSchema(tool) as {
    properties: {
      components: {
        description?: string;
        items: unknown;
        examples?: Array<unknown>;
      };
    };
  };
  const components = schema.properties.components;
  expect(components.description).toContain("option_compare requires options");
  expect(components.description).toContain("optionId");
  expect(components.description).toContain("table requires columns");
  expect(components.description).toContain("compare-main");
  expect(components.description).toContain("not stored as degraded placeholders");
  expect(tool.description).toContain("Use exodus_ui whenever");
  expect(tool.description).not.toContain("option_compare requires options");
  expect(tool.description).not.toContain("degrades independently");
  expect(JSON.stringify(components.examples)).toContain("table-main");

  const optionCompare = kindBranch(components.items, "option_compare");
  expect(optionCompare?.properties?.kind).toMatchObject({ const: "option_compare" });
  const table = kindBranch(components.items, "table");
  expect(optionCompare?.required).toEqual(
    expect.arrayContaining(["kind", "componentId", "options"]),
  );
  expect(table?.required).toEqual(
    expect.arrayContaining(["kind", "componentId", "columns", "rows"]),
  );
  expect(optionCompare?.required).not.toEqual(["kind", "componentId"]);

  const decoded = decodeAsAdvertised(ExodusToolkit);
  const parameters = decoded.tools[ExodusUiToolName].parametersSchema;
  const missingOptions = Schema.decodeUnknownResult(parameters)({
    components: [{ kind: "option_compare", componentId: "oc1" }],
  });
  const missingColumns = Schema.decodeUnknownResult(parameters)({
    components: [{ kind: "table", componentId: "t1" }],
  });
  expect(Result.isFailure(missingOptions)).toBe(true);
  expect(Result.isFailure(missingColumns)).toBe(true);
  if (Result.isFailure(missingOptions)) {
    expect(missingOptions.failure.message).toContain("options");
    expect(missingOptions.failure.message).toContain("optionId");
    expect(missingOptions.failure.message).not.toContain("invalid_schema");
    expect(missingOptions.failure.message).not.toContain("no_renderable_component");
  }
  if (Result.isFailure(missingColumns)) {
    expect(missingColumns.failure.message).toContain("columns");
    expect(missingColumns.failure.message).toContain("key");
    expect(missingColumns.failure.message).not.toContain("invalid_schema");
  }
});

it("advertises select options and range min/max instead of only name, label, and fieldKind", () => {
  const tool = ExodusToolkit.tools[ExodusUiToolName];
  const schema = advertisedJsonSchema(tool) as {
    properties: {
      components: {
        description?: string;
        items: unknown;
        examples?: Array<unknown>;
      };
    };
  };
  const components = schema.properties.components;
  expect(components.description).toContain("select requires non-empty options");
  expect(components.description).toContain("range requires numeric min and max");
  expect(components.description).toContain("min < max");
  expect(components.description).toContain("form-main");
  expect(components.description).toContain("option_compare requires options");
  expect(components.description).toContain("table requires columns");
  expect(JSON.stringify(components.examples)).toContain("form-main");
  expect(JSON.stringify(components.examples)).toContain("table-main");

  const form = kindBranch(components.items, "form");
  const fields = asRecord(asRecord(form?.properties)?.fields);
  const select = taggedBranch(fields?.items, "fieldKind", "select");
  const range = taggedBranch(fields?.items, "fieldKind", "range");
  expect(select?.properties?.fieldKind).toMatchObject({ const: "select" });
  expect(range?.properties?.fieldKind).toMatchObject({ const: "range" });
  expect(select?.required).toEqual(
    expect.arrayContaining(["name", "label", "fieldKind", "options"]),
  );
  expect(range?.required).toEqual(
    expect.arrayContaining(["name", "label", "fieldKind", "min", "max"]),
  );
  expect(select?.required).not.toEqual(["fieldKind", "name", "label"]);
  expect(range?.required).not.toEqual(["fieldKind", "name", "label"]);
  expect(asRecord(fields?.items)?.anyOf).toBeDefined();

  const optionCompare = kindBranch(components.items, "option_compare");
  const table = kindBranch(components.items, "table");
  expect(optionCompare?.required).toEqual(
    expect.arrayContaining(["kind", "componentId", "options"]),
  );
  expect(table?.required).toEqual(
    expect.arrayContaining(["kind", "componentId", "columns", "rows"]),
  );

  const decoded = decodeAsAdvertised(ExodusToolkit);
  const parameters = decoded.tools[ExodusUiToolName].parametersSchema;
  const missingOptions = Schema.decodeUnknownResult(parameters)({
    components: [
      {
        kind: "form",
        componentId: "f-select",
        fields: [{ name: "choice", label: "Choice", fieldKind: "select" }],
      },
    ],
  });
  const missingBounds = Schema.decodeUnknownResult(parameters)({
    components: [
      {
        kind: "form",
        componentId: "f-range",
        fields: [{ name: "amount", label: "Amount", fieldKind: "range" }],
      },
    ],
  });
  expect(Result.isFailure(missingOptions)).toBe(true);
  expect(Result.isFailure(missingBounds)).toBe(true);
  if (Result.isFailure(missingOptions)) {
    expect(missingOptions.failure.message).toContain("options");
    expect(missingOptions.failure.message).toContain("value");
  }
  if (Result.isFailure(missingBounds)) {
    expect(missingBounds.failure.message).toContain("min");
    expect(missingBounds.failure.message).toContain("max");
  }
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
