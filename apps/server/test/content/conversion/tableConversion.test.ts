// @effect-diagnostics nodeBuiltinImport:off -- the conversion boundary uses an isolated temporary workspace.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { layerTestAdmission } from "../../host/admission/resourceAdmission.testkit.ts";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FormatConversionError } from "@exodus/contracts/content";
import {
  convertAuthorized,
  convertBytes,
} from "../../../src/content/conversion/FormatConversion.ts";
import {
  readXlsxWorkbook,
  rowsToXlsx,
  writeStoredZip,
} from "../../../src/content/conversion/spreadsheet.ts";
import { parseCsv, jsonToRows } from "../../../src/content/conversion/textFormats.ts";

const conversionLayer = Layer.merge(layerTestAdmission(), NodeServices.layer);

const workbook = () =>
  writeStoredZip([
    {
      name: "xl/workbook.xml",
      data: Buffer.from(
        '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="First" r:id="two"/><sheet name="Second" r:id="one"/></sheets></workbook>',
      ),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: Buffer.from(
        '<Relationships><Relationship Id="one" Type="office/worksheet" Target="worksheets/alternate.xml"/><Relationship Id="two" Type="office/worksheet" Target="worksheets/data.xml"/><Relationship Id="shared" Type="office/sharedStrings" Target="strings.xml"/></Relationships>',
      ),
    },
    {
      name: "xl/strings.xml",
      data: Buffer.from(
        "<sst><si><r><t>A&amp;</t></r><r><t>B</t></r></si><si><t>after</t></si></sst>",
      ),
    },
    {
      name: "xl/worksheets/data.xml",
      data: Buffer.from(
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="3"><c r="A3"><v>42.5</v></c><c r="C3" t="b"><v>1</v></c><c r="D3" t="inlineStr"><is><r><t>one</t></r><r><t>&#32;two</t></r></is></c></row></sheetData></worksheet>',
      ),
    },
    {
      name: "xl/worksheets/alternate.xml",
      data: Buffer.from(
        '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>name</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>second</t></is></c></row></sheetData></worksheet>',
      ),
    },
  ]);

it.effect(
  "reads worksheet relationships, sparse coordinates, shared rich text and cell types",
  () =>
    Effect.gen(function* () {
      const bounds = { maxRows: 10, maxColumns: 10 };
      const sheets = yield* Effect.promise(() => readXlsxWorkbook(workbook(), bounds));
      assert.deepEqual(
        sheets.map((sheet) => sheet.name),
        ["First", "Second"],
      );
      assert.deepEqual(sheets[0]!.rows, [["A&B", "", "after"], [], [42.5, "", true, "one two"]]);
      const reread = yield* Effect.promise(() =>
        readXlsxWorkbook(rowsToXlsx(sheets[0]!.rows), bounds),
      );
      assert.deepEqual(reread[0]!.rows, sheets[0]!.rows);
    }).pipe(Effect.provide(conversionLayer)),
);

it.effect("requires an explicit sheet and consent before dropping the other sheets or types", () =>
  Effect.gen(function* () {
    const input = { from: "xlsx" as const, to: "csv" as const, bytes: workbook() };
    const first = yield* convertBytes(input).pipe(Effect.flip);
    assert.equal(first.code, "LOSS_CONFIRMATION_REQUIRED");
    assert.deepEqual(first.sheets, ["First", "Second"]);
    const review = yield* convertBytes({ ...input, sheetName: "First" }).pipe(Effect.flip);
    assert.equal(review.code, "LOSS_CONFIRMATION_REQUIRED");
    assert.ok(review.losses?.some((loss) => loss.includes("Second")));
    assert.ok(review.losses?.some((loss) => loss.includes("Rich text")));
    assert.ok(review.losses?.some((loss) => loss.includes("CSV")));
    const result = yield* convertBytes({
      ...input,
      sheetName: "First",
      acceptedLosses: review.losses,
    });
    assert.equal(result.body.toString(), 'A&B,,after\n""\n42.5,,true,one two');
    const csvReadback = parseCsv(result.body.toString());
    assert.equal(csvReadback.length, 3);
    assert.deepEqual(csvReadback[1], [""]);
    assert.deepEqual(csvReadback[2], ["42.5", "", "true", "one two"]);
    const secondReview = yield* convertBytes({
      ...input,
      sheetName: "Second",
      acceptedLosses: review.losses,
    }).pipe(Effect.flip);
    assert.equal(secondReview.code, "LOSS_CONFIRMATION_REQUIRED");
    const second = yield* convertBytes({
      ...input,
      sheetName: "Second",
      acceptedLosses: secondReview.losses,
    });
    assert.equal(second.body.toString(), "name\nsecond");
  }).pipe(Effect.provide(conversionLayer)),
);

it.effect("retains number, boolean, null and empty string values through JSON and XLSX", () =>
  Effect.gen(function* () {
    const data = [{ name: "  Ada  ", count: 1.25, enabled: true, missing: null, empty: "" }];
    const converted = yield* convertBytes({
      from: "json",
      to: "xlsx",
      bytes: Buffer.from(JSON.stringify(data)),
    });
    const readback = yield* convertBytes({ from: "xlsx", to: "json", bytes: converted.body });
    assert.deepEqual(JSON.parse(readback.body.toString()), data);
    const csv = yield* convertBytes({ from: "xlsx", to: "csv", bytes: converted.body }).pipe(
      Effect.flip,
    );
    assert.equal(csv.code, "LOSS_CONFIRMATION_REQUIRED");
  }).pipe(Effect.provide(conversionLayer)),
);

it.effect("keeps nested JSON as JSON text only after the user accepts that loss", () =>
  Effect.gen(function* () {
    const source = [{ name: "Ada", meta: { tags: [1, true, null] } }];
    const input = {
      from: "json" as const,
      to: "xlsx" as const,
      bytes: Buffer.from(JSON.stringify(source)),
    };
    const review = yield* convertBytes(input).pipe(Effect.flip);
    assert.equal(review.code, "LOSS_CONFIRMATION_REQUIRED");
    assert.ok(review.losses?.some((loss) => loss.includes("Nested JSON")));
    const result = yield* convertBytes({ ...input, acceptedLosses: review.losses });
    const readback = yield* convertBytes({ from: "xlsx", to: "json", bytes: result.body });
    const data = JSON.parse(readback.body.toString());
    assert.deepEqual(JSON.parse(data[0].meta), source[0]!.meta);
    assert.equal(data[0].name, "Ada");
    const unsafe = yield* convertBytes({
      ...input,
      bytes: Buffer.from('[{"n":9007199254740993}]'),
    }).pipe(Effect.flip);
    assert.equal(unsafe.code, "LOSS_CONFIRMATION_REQUIRED");
    const safeCopy = yield* convertBytes({
      ...input,
      bytes: Buffer.from('[{"n":9007199254740993}]'),
      acceptedLosses: unsafe.losses,
    });
    const numericReadback = yield* convertBytes({ from: "xlsx", to: "json", bytes: safeCopy.body });
    assert.deepEqual(JSON.parse(numericReadback.body.toString()), [{ n: "9007199254740993" }]);
    const precise = yield* convertBytes({
      ...input,
      bytes: Buffer.from('[{"n":0.1234567890123456789}]'),
    }).pipe(Effect.flip);
    assert.equal(precise.code, "LOSS_CONFIRMATION_REQUIRED");
  }).pipe(Effect.provide(conversionLayer)),
);

it.effect(
  "does not create output before loss consent and preserves the source when consent is given",
  () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-conversion-")),
      );
      try {
        const bytes = workbook();
        yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(root, "source.xlsx"), bytes));
        const input = {
          claimedRoot: root,
          authorizedRoots: [root],
          homeDir: NodePath.join(root, "home"),
          sourceRelativePath: "source.xlsx",
          outputRelativePath: "copy.csv",
          from: "xlsx" as const,
          to: "csv" as const,
          sheetName: "Second",
          open: (_root: string, relative: string) =>
            Effect.succeed({
              read: () =>
                Effect.tryPromise({
                  try: () => NodeFSP.readFile(NodePath.join(root, relative)),
                  catch: () =>
                    new FormatConversionError({ code: "CONVERSION_FAILED", detail: "read failed" }),
                }),
              create: (body: Uint8Array) =>
                Effect.tryPromise({
                  try: () => NodeFSP.writeFile(NodePath.join(root, relative), body, { flag: "wx" }),
                  catch: () =>
                    new FormatConversionError({
                      code: "CONVERSION_FAILED",
                      detail: "create failed",
                    }),
                }),
            }),
        };
        const denied = yield* convertAuthorized(input).pipe(Effect.flip);
        assert.equal(denied.code, "LOSS_CONFIRMATION_REQUIRED");
        const absent = yield* Effect.promise(() =>
          NodeFSP.access(NodePath.join(root, "copy.csv")).then(
            () => false,
            () => true,
          ),
        );
        assert.equal(absent, true);
        yield* convertAuthorized({ ...input, acceptedLosses: denied.losses });
        const saved = yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(root, "copy.csv"), "utf8"),
        );
        assert.equal(saved, "name\nsecond");
        assert.deepEqual(
          yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(root, "source.xlsx"))),
          bytes,
        );
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }).pipe(Effect.provide(conversionLayer)),
);

it.effect(
  "round trips a trailing empty record and requires consent before discarding a header-only table",
  () =>
    Effect.gen(function* () {
      const csv = yield* convertBytes({
        from: "json",
        to: "csv",
        bytes: Buffer.from('[{"a":""}]'),
      });
      assert.equal(csv.body.toString(), 'a\n""');
      const back = yield* convertBytes({ from: "csv", to: "json", bytes: csv.body });
      assert.deepEqual(JSON.parse(back.body.toString()), [{ a: "" }]);
      for (const input of [
        { from: "csv" as const, bytes: Buffer.from("name,age\n") },
        { from: "xlsx" as const, bytes: rowsToXlsx([["name", "age"]]) },
      ]) {
        const review = yield* convertBytes({ ...input, to: "json" }).pipe(Effect.flip);
        assert.equal(review.code, "LOSS_CONFIRMATION_REQUIRED");
        const accepted = yield* convertBytes({
          ...input,
          to: "json",
          acceptedLosses: review.losses,
        });
        assert.equal(accepted.body.toString(), "[]");
      }
    }).pipe(Effect.provide(conversionLayer)),
);

it.effect(
  "treats inherited keys as absent and bounds object matrices before expanding missing cells",
  () =>
    Effect.gen(function* () {
      const input = {
        from: "json" as const,
        to: "csv" as const,
        bytes: Buffer.from('[{"toString":"A"},{}]'),
      };
      const review = yield* convertBytes(input).pipe(Effect.flip);
      assert.equal(review.code, "LOSS_CONFIRMATION_REQUIRED");
      const result = yield* convertBytes({ ...input, acceptedLosses: review.losses });
      assert.equal(result.body.toString(), 'toString\nA\n""');
      const losses: string[] = [];
      assert.throws(
        () => jsonToRows('[{"a":1},{"b":2}]', losses, { maxRows: 10, maxColumns: 1 }),
        /too many columns/,
      );
      assert.deepEqual(losses, []);
      assert.throws(
        () => jsonToRows("[{},{}]", losses, { maxRows: 2, maxColumns: 10 }),
        /too many rows/,
      );
    }).pipe(Effect.provide(conversionLayer)),
);
