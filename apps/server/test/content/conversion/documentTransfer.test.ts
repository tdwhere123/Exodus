import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DocumentTransfer, DocumentTransferResult } from "@exodus/contracts/content";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { convertBytes } from "../../../src/content/conversion/FormatConversion.ts";
import { transferDocument } from "../../../src/content/conversion/documentTransfer.ts";
import * as ProcessRunner from "../../../src/platform/process/processRunner.ts";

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
          if (format === "html") {
            expect(body).not.toContain("<script>");
            expect(body).toContain("<tr><td>2</td><td>2</td></tr>");
            expect(body).toMatch(/<pre>█+ 4\n█+ 7<\/pre>/u);
          }
        }
      }
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("reads back text and static views from real PDF and DOCX exports", (ctx) =>
  Effect.gen(function* () {
    if ((yield* HostProcess.Environment).EXODUS_TEST_DOCUMENT_EXPORT !== "1")
      return ctx.skip("Set EXODUS_TEST_DOCUMENT_EXPORT=1 to require real document tools.");
    for (const format of ["pdf", "docx"] as const) {
      const input = yield* decodeTransfer({
        action: "export",
        format,
        document: {
          ...document,
          markdown: "# Weekly\n\nRevisionAlpha\n\n[Data](assets/report.csv)",
          views: [
            { kind: "table", values: [13579] },
            { kind: "bars", values: [24680] },
          ],
        },
      });
      const result = yield* transferDocument(input);
      expect(isResult(result)).toBe(true);
      if (result.kind !== "exported") return yield* Effect.die(result);
      expect(result.degraded).toEqual(["static_views", "separate_resources"]);
      expect(result.files[1]).toEqual(document.resources[0]);
      const file = result.files[0]!;
      expect(file.name).toBe(`document.${format}`);
      const bytes = Buffer.from(file.base64, "base64");
      let text: string;
      if (format === "pdf") {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-readback-" });
        yield* fs.writeFile(path.join(cwd, file.name), bytes);
        const runner = yield* ProcessRunner.make();
        const read = yield* runner.run({
          command: "pdftotext",
          args: [file.name, "-"],
          cwd,
          timeout: "10 seconds",
        });
        expect(read.code).toBe(0);
        text = read.stdout;
      } else {
        const read = yield* convertBytes({ from: format, to: "text", bytes });
        expect(read.engine).toBe("document-worker");
        text = read.body.toString("utf8");
      }
      for (const token of ["Weekly", "RevisionAlpha", "Value", "13579", "24680"])
        expect(text).toContain(token);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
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
