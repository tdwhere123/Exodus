import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { jsonSchemaOf } from "../../../src/workflow/definition/workflow.ts";

it("publishes closed structured input with finite numeric values", () => {
  const schema = jsonSchemaOf(
    Schema.Struct({ measures: Schema.Array(Schema.Number), label: Schema.String }),
    true,
  );
  expect(schema).toMatchObject({
    type: "object",
    additionalProperties: false,
    properties: {
      measures: { type: "array", items: { type: "number" } },
      label: { type: "string" },
    },
  });
  expect(JSON.stringify(schema)).not.toContain("Infinity");
});
