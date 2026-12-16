import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DocumentTransfer, DocumentTransferResult } from "@exodus/contracts/content";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { transferDocument } from "../../../src/content/conversion/documentTransfer.ts";

const document = {
  version: 1,
  markdown: "# Weekly\n[Data](assets/report.csv)\n<script>alert(1)</script>",
  resources: [{ name: "assets/report.csv", base64: "MSwy" }],
  views: [
    { kind: "table", values: [1, 2] },
    { kind: "bars", values: [4, 7] },
  ],
} as const;
const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeTransfer = Schema.decodeEffect(DocumentTransfer);
const isResult = Schema.is(DocumentTransferResult);

it.effect(
  "round trips passive views and attachments and exports relative Markdown and inert HTML",
  () =>
    Effect.gen(function* () {
      for (const format of ["package", "markdown", "html"] as const) {
        const input = yield* decodeTransfer({
          action: "export",
          format,
          document,
        });
        const result = yield* transferDocument(input);
        expect(isResult(result)).toBe(true);
        if (result.kind !== "exported") return yield* Effect.die(result);
        const body = Buffer.from(result.files[0]!.base64, "base64").toString();
        if (format === "package") {
          expect(yield* transferDocument({ action: "unpack", json: body })).toEqual({
            kind: "unpacked",
            document,
          });
        } else {
          expect(result.files[1]).toEqual(document.resources[0]);
          expect(result.degraded).toContain("static_views");
          expect(body).toContain("assets/report.csv");
          expect(body).toContain("█");
          if (format === "html") expect(body).not.toContain("<script>");
        }
      }
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "rejects execution, unsafe names and grants and reports missing resources before export",
  () =>
    Effect.gen(function* () {
      for (const value of [
        { ...document, grants: ["read"] },
        { ...document, views: [{ kind: "table", values: [1], script: "run()" }] },
        { ...document, resources: [{ name: "assets/../../key.txt", base64: "YQ==" }] },
        { ...document, resources: [...document.resources, ...document.resources] },
      ]) {
        expect(yield* transferDocument({ action: "unpack", json: json(value) })).toEqual({
          kind: "invalid",
        });
      }
      expect(
        yield* transferDocument({
          action: "export",
          format: "markdown",
          document: { ...document, resources: [] },
        }),
      ).toMatchObject({ kind: "preflight", missing: ["assets/report.csv"] });
    }).pipe(Effect.provide(NodeServices.layer)),
);
