import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { FormatConversionError } from "@exodus/contracts/content";
import * as Effect from "effect/Effect";

import { convertFormat, probeConverters } from "../../../src/content/conversion/FormatConversion.ts";
import { writeStoredZip } from "../../../src/content/conversion/spreadsheet.ts";

const home = () => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "be20-convert-home-"));

const workspaceFile = async (root: string, relativePath: string, contents: string | Buffer) => {
  const file = NodePath.join(root, relativePath);
  await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
  await NodeFSP.writeFile(file, contents);
};

it.effect("converts built-in text and tables inside a granted workspace", () =>
  Effect.gen(function* () {
    const homeDir = yield* Effect.promise(home);
    const workspaceRoot = NodePath.join(homeDir, "project");
    yield* Effect.promise(() =>
      workspaceFile(workspaceRoot, "notes/page.md", "# Hello\n\n- one\n\n```\ncode\n```\n"),
    );
    const html = yield* convertFormat({
      workspaceRoot,
      sourceRelativePath: "notes/page.md",
      from: "markdown",
      to: "html",
      homeDir,
    });
    assert.equal(html.engine, "builtin");
    assert.ok(html.inlineText?.includes("<h1>Hello</h1>"));
    assert.ok(html.inlineText?.includes("<li>one</li>"));
    assert.ok(html.inlineText?.includes("<code>code</code>"));

    yield* Effect.promise(() => workspaceFile(workspaceRoot, "notes/page.html", html.inlineText ?? ""));
    const markdown = yield* convertFormat({
      workspaceRoot,
      sourceRelativePath: "notes/page.html",
      from: "html",
      to: "markdown",
      homeDir,
    });
    assert.ok(markdown.inlineText?.includes("# Hello"));

    yield* Effect.promise(() => workspaceFile(workspaceRoot, "table.csv", 'name,note\nAda,"hello, world"\n'));
    const json = yield* convertFormat({
      workspaceRoot,
      sourceRelativePath: "table.csv",
      from: "csv",
      to: "json",
      homeDir,
    });
    assert.deepEqual(JSON.parse(json.inlineText ?? ""), [{ name: "Ada", note: "hello, world" }]);
    const xlsx = yield* convertFormat({
      workspaceRoot,
      sourceRelativePath: "table.csv",
      outputRelativePath: "table.xlsx",
      from: "csv",
      to: "xlsx",
      inline: false,
      homeDir,
    });
    assert.equal(xlsx.outputRelativePath, "table.xlsx");
    const csv = yield* convertFormat({
      workspaceRoot,
      sourceRelativePath: "table.xlsx",
      from: "xlsx",
      to: "csv",
      homeDir,
    });
    assert.ok(csv.inlineText?.includes("Ada"));
    assert.ok(csv.inlineText?.includes("hello, world"));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rejects paths outside the granted workspace and protected homes", () =>
  Effect.gen(function* () {
    const homeDir = yield* Effect.promise(home);
    const workspaceRoot = NodePath.join(homeDir, "project");
    const outside = NodePath.join(homeDir, "outside.md");
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(workspaceRoot, { recursive: true });
      await workspaceFile(workspaceRoot, "ok.md", "hello");
      await NodeFSP.writeFile(outside, "secret");
      await NodeFSP.mkdir(NodePath.join(homeDir, ".pi"), { recursive: true });
      await NodeFSP.writeFile(NodePath.join(homeDir, ".pi", "auth.json"), "do-not-touch");
    });
    const escaped = yield* Effect.flip(
      convertFormat({
        workspaceRoot,
        sourceRelativePath: "../outside.md",
        from: "markdown",
        to: "text",
        homeDir,
      }),
    );
    assert.ok(escaped instanceof FormatConversionError);
    assert.equal(escaped.code, "PATH_DENIED");
    const protectedHome = yield* Effect.flip(
      convertFormat({
        workspaceRoot: NodePath.join(homeDir, ".pi"),
        sourceRelativePath: "auth.json",
        from: "text",
        to: "text",
        homeDir,
      }),
    );
    assert.equal(protectedHome.code, "PATH_DENIED");
    const sentinel = yield* Effect.promise(() =>
      NodeFSP.readFile(NodePath.join(homeDir, ".pi", "auth.json"), "utf8"),
    );
    assert.equal(sentinel, "do-not-touch");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("returns UNSUPPORTED_IN_ENV when pandoc and libreoffice are absent", () =>
  Effect.gen(function* () {
    const homeDir = yield* Effect.promise(home);
    const workspaceRoot = NodePath.join(homeDir, "project");
    yield* Effect.promise(() => workspaceFile(workspaceRoot, "note.rst", "Hello\n"));
    const missing = yield* Effect.flip(
      convertFormat({
        workspaceRoot,
        sourceRelativePath: "note.rst",
        from: "rst",
        to: "markdown",
        homeDir,
      }),
    );
    assert.equal(missing.code, "UNSUPPORTED_IN_ENV");
    assert.equal(missing.tool, "pandoc");
    assert.ok(missing.detail.includes("does not bundle pandoc"));
    yield* Effect.promise(() => workspaceFile(workspaceRoot, "legacy.doc", "not a real doc"));
    const office = yield* Effect.flip(
      convertFormat({
        workspaceRoot,
        sourceRelativePath: "legacy.doc",
        from: "doc",
        to: "docx",
        homeDir,
      }),
    );
    assert.equal(office.code, "UNSUPPORTED_IN_ENV");
    assert.equal(office.tool, "libreoffice");
    const probed = yield* probeConverters();
    assert.equal(probed.tools.find((tool) => tool.tool === "pandoc")?.available, false);
    assert.equal(probed.tools.find((tool) => tool.tool === "libreoffice")?.available, false);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("extracts docx text with the isolated document worker and literal PDF text", () =>
  Effect.gen(function* () {
    const homeDir = yield* Effect.promise(home);
    const workspaceRoot = NodePath.join(homeDir, "project");
    const docx = writeStoredZip([
      {
        name: "word/document.xml",
        data: Buffer.from(
          `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello document</w:t></w:r></w:p></w:body></w:document>`,
        ),
      },
    ]);
    const pdf = Buffer.from(
      `%PDF-1.1
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >> endobj
4 0 obj << /Length 44 >> stream
BT /F1 12 Tf 10 100 Td (Hello PDF) Tj ET
endstream
endobj
trailer << /Root 1 0 R >>
%%EOF
`,
      "utf8",
    );
    yield* Effect.promise(async () => {
      await workspaceFile(workspaceRoot, "hello.docx", docx);
      await workspaceFile(workspaceRoot, "hello.pdf", pdf);
    });
    const extracted = yield* convertFormat({
      workspaceRoot,
      sourceRelativePath: "hello.docx",
      from: "docx",
      to: "markdown",
      homeDir,
    });
    assert.equal(extracted.engine, "document-worker");
    assert.ok(extracted.inlineText?.includes("Hello document"));
    const pdfText = yield* convertFormat({
      workspaceRoot,
      sourceRelativePath: "hello.pdf",
      from: "pdf",
      to: "text",
      homeDir,
    });
    assert.equal(pdfText.engine, "pdf-text");
    assert.ok(pdfText.inlineText?.includes("Hello PDF"));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("prints markdown to PDF with Chrome or reports that Chrome is unavailable", () =>
  Effect.gen(function* () {
    const homeDir = yield* Effect.promise(home);
    const workspaceRoot = NodePath.join(homeDir, "project");
    yield* Effect.promise(() => workspaceFile(workspaceRoot, "page.md", "# Printed"));
    const probed = yield* probeConverters();
    const chrome = probed.tools.find((tool) => tool.tool === "chrome");
    const request = {
      workspaceRoot,
      sourceRelativePath: "page.md",
      outputRelativePath: "page.pdf",
      from: "markdown" as const,
      to: "pdf" as const,
      inline: false,
      homeDir,
    };
    if (chrome?.available) {
      const printed = yield* convertFormat(request);
      assert.equal(printed.engine, "chrome");
      const bytes = yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(workspaceRoot, "page.pdf")));
      assert.equal(bytes.subarray(0, 5).toString("utf8"), "%PDF-");
    } else {
      const missing = yield* Effect.flip(convertFormat(request));
      assert.equal(missing.code, "UNSUPPORTED_IN_ENV");
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);
