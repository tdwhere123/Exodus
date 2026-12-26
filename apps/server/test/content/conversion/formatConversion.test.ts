import { transferDocument } from "../../../src/content/conversion/documentTransfer.ts";
// @effect-diagnostics nodeBuiltinImport:off -- conversion tests stage files outside the Effect filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { FormatConversionError, type ConversionFormat } from "@exodus/contracts/content";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { vi } from "vite-plus/test";

import * as ExternalTools from "../../../src/content/conversion/externalTools.ts";
import { layerTestAdmission } from "../../host/admission/resourceAdmission.testkit.ts";

import {
  convertAuthorized,
  probeConverters,
} from "../../../src/content/conversion/FormatConversion.ts";
import { writeStoredZip } from "../../../src/content/conversion/spreadsheet.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as KnownWorkspaces from "../../../src/workspace/files/fs/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../../../src/workspace/files/fs/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../../src/workspace/files/fs/WorkspacePaths.ts";

const isFormatConversionError = Schema.is(FormatConversionError);
const UNKNOWN_WORKSPACE_PREFIX = "t3code-unknown-workspace-";

const layerFiles = WorkspaceFileSystem.layer.pipe(
  Layer.provide(
    Layer.mock(KnownWorkspaces.KnownWorkspaces)({
      assertContains: (cwd) =>
        cwd.includes(UNKNOWN_WORKSPACE_PREFIX)
          ? Effect.fail(new KnownWorkspaces.UnknownWorkspaceError({ cwd }))
          : Effect.void,
    }),
  ),
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
  Layer.provide(
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "be20-convert-files-" }),
  ),
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(layerTestAdmission()),
);

const boundedOpen = (files: WorkspaceFileSystem.WorkspaceFileSystem["Service"]) => {
  const isTooLarge = Schema.is(WorkspaceFileSystem.WorkspaceFileTooLargeError);
  const alreadyExists = Schema.is(WorkspaceFileSystem.WorkspaceFileAlreadyExistsError);
  return (workspaceRoot: string, relativePath: string) =>
    files.openBoundedBytes({ cwd: workspaceRoot, relativePath }).pipe(
      Effect.mapError(
        () =>
          new FormatConversionError({
            code: "PATH_DENIED" as const,
            detail: "The path is not inside an authorized project.",
          }),
      ),
      Effect.map((handle) => ({
        read: (maxBytes: number) =>
          handle.read(maxBytes).pipe(
            Effect.mapError((cause) =>
              isTooLarge(cause)
                ? new FormatConversionError({
                    code: "TOO_LARGE" as const,
                    detail: `The source is larger than ${cause.maxBytes} bytes.`,
                  })
                : new FormatConversionError({
                    code: "PATH_DENIED" as const,
                    detail: "The path is not inside an authorized project.",
                  }),
            ),
          ),
        create: (body: Uint8Array) =>
          handle.create(body).pipe(
            Effect.mapError((cause) =>
              alreadyExists(cause)
                ? new FormatConversionError({
                    code: "CONVERSION_FAILED" as const,
                    detail: "The output file already exists.",
                  })
                : new FormatConversionError({
                    code: "CONVERSION_FAILED" as const,
                    detail: "The converted file could not be written.",
                  }),
            ),
          ),
      })),
    );
};

const convertIn = (input: {
  readonly workspaceRoot: string;
  readonly authorizedRoots?: ReadonlyArray<string> | undefined;
  readonly sourceRelativePath: string;
  readonly outputRelativePath?: string | undefined;
  readonly from: ConversionFormat;
  readonly to: ConversionFormat;
  readonly inline?: boolean | undefined;
  readonly homeDir: string;
}) =>
  Effect.gen(function* () {
    const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
    return yield* convertAuthorized({
      claimedRoot: input.workspaceRoot,
      authorizedRoots: input.authorizedRoots ?? [input.workspaceRoot],
      homeDir: input.homeDir,
      sourceRelativePath: input.sourceRelativePath,
      outputRelativePath: input.outputRelativePath,
      from: input.from,
      to: input.to,
      inline: input.inline,
      open: boundedOpen(files),
    });
  });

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
    const html = yield* convertIn({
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

    yield* Effect.promise(() =>
      workspaceFile(workspaceRoot, "notes/page.html", html.inlineText ?? ""),
    );
    const markdown = yield* convertIn({
      workspaceRoot,
      sourceRelativePath: "notes/page.html",
      from: "html",
      to: "markdown",
      homeDir,
    });
    assert.ok(markdown.inlineText?.includes("# Hello"));

    const original = '\uFEFFname,note\r\nAda,"hello, ""world""\r\n第二行"\r\nBo,plain\r\n';
    const expected = [
      { name: "Ada", note: 'hello, "world"\r\n第二行' },
      { name: "Bo", note: "plain" },
    ];
    yield* Effect.promise(() => workspaceFile(workspaceRoot, "table.csv", original));
    const json = yield* convertIn({
      workspaceRoot,
      sourceRelativePath: "table.csv",
      from: "csv",
      to: "json",
      homeDir,
    });
    assert.deepEqual(JSON.parse(json.inlineText ?? ""), expected);
    const xlsx = yield* convertIn({
      workspaceRoot,
      sourceRelativePath: "table.csv",
      outputRelativePath: "table.xlsx",
      from: "csv",
      to: "xlsx",
      inline: false,
      homeDir,
    });
    assert.equal(xlsx.outputRelativePath, "table.xlsx");
    const csv = yield* convertIn({
      workspaceRoot,
      sourceRelativePath: "table.xlsx",
      from: "xlsx",
      to: "csv",
      homeDir,
    });
    assert.ok(csv.inlineText?.includes("Ada"));
    assert.ok(csv.inlineText?.includes('"hello, ""world""\r\n第二行"'));
    const workbookJson = yield* convertIn({
      workspaceRoot,
      sourceRelativePath: "table.xlsx",
      from: "xlsx",
      to: "json",
      homeDir,
    });
    assert.deepEqual(JSON.parse(workbookJson.inlineText ?? ""), expected);
  }).pipe(Effect.provide(layerFiles)),
);

it.effect("refuses to save JSON when the CSV cannot be represented without losing data", () =>
  Effect.gen(function* () {
    const homeDir = yield* Effect.promise(home);
    const workspaceRoot = NodePath.join(homeDir, "project");
    for (const [filename, contents] of [
      ["duplicate", "name,note,note\nAda,left,right\n"],
      ["unterminated", 'name,note\nAda,"partial\n'],
      ["extra-cell", "name,note\nAda,left,right\n"],
    ] as const) {
      yield* Effect.promise(() => workspaceFile(workspaceRoot, `${filename}.csv`, contents));
      const error = yield* Effect.flip(
        convertIn({
          workspaceRoot,
          sourceRelativePath: `${filename}.csv`,
          outputRelativePath: `${filename}.json`,
          inline: false,
          from: "csv",
          to: "json",
          homeDir,
        }),
      );
      assert.equal(error.code, "CONVERSION_FAILED");
      assert.isFalse(
        yield* Effect.promise(() =>
          NodeFSP.access(NodePath.join(workspaceRoot, `${filename}.json`)).then(
            () => true,
            () => false,
          ),
        ),
      );
    }
  }).pipe(Effect.provide(layerFiles)),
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
      convertIn({
        workspaceRoot,
        sourceRelativePath: "../outside.md",
        from: "markdown",
        to: "text",
        homeDir,
      }),
    );
    assert.equal(isFormatConversionError(escaped), true);
    assert.equal(escaped.code, "PATH_DENIED");
    const protectedHome = yield* Effect.flip(
      convertIn({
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
  }).pipe(Effect.provide(layerFiles)),
);

it.effect("returns UNSUPPORTED_IN_ENV when pandoc and libreoffice are absent", () =>
  Effect.gen(function* () {
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        vi.spyOn(ExternalTools, "probeExternalTools").mockImplementation(() =>
          Effect.succeed({
            pandoc: undefined,
            ffmpeg: undefined,
            libreoffice: undefined,
            chrome: undefined,
          }),
        ),
      ),
      (stub) => Effect.sync(() => stub.mockRestore()),
    );
    const homeDir = yield* Effect.promise(home);
    const workspaceRoot = NodePath.join(homeDir, "project");
    yield* Effect.promise(() => workspaceFile(workspaceRoot, "note.rst", "Hello\n"));
    for (const [format, tool] of [
      ["pdf", "chrome"],
      ["docx", "pandoc"],
    ] as const) {
      const plan = yield* transferDocument({
        action: "export",
        format,
        document: { version: 1, markdown: "Hello", resources: [], views: [] },
      });
      assert.deepEqual(plan, { kind: "preflight", missing: [], degraded: [], required: [tool] });
    }
    const missing = yield* Effect.flip(
      convertIn({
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
      convertIn({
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
  }).pipe(Effect.scoped, Effect.provide(layerFiles)),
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
    const extracted = yield* convertIn({
      workspaceRoot,
      sourceRelativePath: "hello.docx",
      from: "docx",
      to: "markdown",
      homeDir,
    });
    assert.equal(extracted.engine, "document-worker");
    assert.ok(extracted.inlineText?.includes("Hello document"));
    const pdfText = yield* convertIn({
      workspaceRoot,
      sourceRelativePath: "hello.pdf",
      from: "pdf",
      to: "text",
      homeDir,
    });
    assert.equal(pdfText.engine, "pdf-text");
    assert.ok(pdfText.inlineText?.includes("Hello PDF"));
  }).pipe(Effect.provide(layerFiles)),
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
      const printed = yield* convertIn(request);
      assert.equal(printed.engine, "chrome");
      const bytes = yield* Effect.promise(() =>
        NodeFSP.readFile(NodePath.join(workspaceRoot, "page.pdf")),
      );
      assert.equal(bytes.subarray(0, 5).toString("utf8"), "%PDF-");
    } else {
      const missing = yield* Effect.flip(convertIn(request));
      assert.equal(missing.code, "UNSUPPORTED_IN_ENV");
    }
  }).pipe(Effect.provide(layerFiles)),
);

it.effect("denies a parent or sibling claim even when that directory contains the file", () =>
  Effect.gen(function* () {
    const homeDir = yield* Effect.promise(home);
    const project = NodePath.join(homeDir, "project");
    const sibling = NodePath.join(homeDir, "sibling");
    yield* Effect.promise(async () => {
      await workspaceFile(project, "note.md", "project-note");
      await workspaceFile(sibling, "note.md", "sibling-note");
      await NodeFSP.writeFile(NodePath.join(homeDir, "loose.md"), "loose");
    });
    const parent = yield* Effect.flip(
      convertIn({
        workspaceRoot: homeDir,
        authorizedRoots: [project],
        sourceRelativePath: "project/note.md",
        from: "markdown",
        to: "text",
        homeDir,
      }),
    );
    assert.equal(parent.code, "PATH_DENIED");
    const other = yield* Effect.flip(
      convertIn({
        workspaceRoot: sibling,
        authorizedRoots: [project],
        sourceRelativePath: "note.md",
        from: "markdown",
        to: "text",
        homeDir,
      }),
    );
    assert.equal(other.code, "PATH_DENIED");
    assert.equal(
      yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(sibling, "note.md"), "utf8")),
      "sibling-note",
    );
    assert.equal(
      yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(homeDir, "loose.md"), "utf8")),
      "loose",
    );
    const tracked = yield* convertIn({
      workspaceRoot: sibling,
      authorizedRoots: [project, sibling],
      sourceRelativePath: "note.md",
      from: "markdown",
      to: "text",
      homeDir,
    });
    assert.ok(tracked.inlineText?.includes("sibling-note"));
  }).pipe(Effect.provide(layerFiles)),
);

it.effect("reads through the workspace file service and rejects an unknown workspace", () =>
  Effect.gen(function* () {
    const homeDir = yield* Effect.promise(home);
    const project = NodePath.join(homeDir, "project");
    const unknown = NodePath.join(homeDir, `${UNKNOWN_WORKSPACE_PREFIX}other`);
    yield* Effect.promise(async () => {
      await workspaceFile(project, "note.md", "known project");
      await workspaceFile(unknown, "note.md", "unknown project");
    });
    const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
    const open = boundedOpen(files);
    const known = yield* convertAuthorized({
      claimedRoot: project,
      authorizedRoots: [project],
      homeDir,
      sourceRelativePath: "note.md",
      from: "markdown",
      to: "text",
      open,
    });
    assert.ok(known.inlineText?.includes("known project"));
    const denied = yield* Effect.flip(
      convertAuthorized({
        claimedRoot: unknown,
        authorizedRoots: [unknown],
        homeDir,
        sourceRelativePath: "note.md",
        from: "markdown",
        to: "text",
        open,
      }),
    );
    assert.equal(denied.code, "PATH_DENIED");
    assert.equal(
      yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(unknown, "note.md"), "utf8")),
      "unknown project",
    );
  }).pipe(Effect.provide(layerFiles)),
);

it.effect("default conversion creates a new file and preserves existing output bytes", () =>
  Effect.gen(function* () {
    const homeDir = yield* Effect.promise(home);
    const workspaceRoot = NodePath.join(homeDir, "project");
    const output = NodePath.join(workspaceRoot, "notes", "page.html");
    yield* Effect.promise(() => workspaceFile(workspaceRoot, "notes/page.md", "# Hello\n"));
    const absent = yield* Effect.promise(() =>
      NodeFSP.access(output).then(
        () => false,
        () => true,
      ),
    );
    assert.equal(absent, true);
    const kept = "<p>kept</p>";
    yield* Effect.promise(() => workspaceFile(workspaceRoot, "notes/page.html", kept));
    const denied = yield* Effect.flip(
      convertIn({
        workspaceRoot,
        sourceRelativePath: "notes/page.md",
        outputRelativePath: "notes/page.html",
        from: "markdown",
        to: "html",
        homeDir,
      }),
    );
    assert.equal(denied.code, "CONVERSION_FAILED");
    assert.equal(denied.detail, "The output file already exists.");
    assert.equal(yield* Effect.promise(() => NodeFSP.readFile(output, "utf8")), kept);

    const created = yield* convertIn({
      workspaceRoot,
      sourceRelativePath: "notes/page.md",
      outputRelativePath: "notes/fresh.html",
      from: "markdown",
      to: "html",
      homeDir,
    });
    assert.equal(created.outputRelativePath, "notes/fresh.html");
    assert.ok(
      (yield* Effect.promise(() =>
        NodeFSP.readFile(NodePath.join(workspaceRoot, "notes", "fresh.html"), "utf8"),
      )).includes("<h1>Hello</h1>"),
    );
  }).pipe(Effect.provide(layerFiles)),
);

it.effect("inline conversion replaces a file only through a confirmed current version", () =>
  Effect.gen(function* () {
    const homeDir = yield* Effect.promise(home);
    const cwd = NodePath.join(homeDir, "project");
    const relativePath = "notes/page.html";
    const absolutePath = NodePath.join(cwd, relativePath);
    const readOutput = () => NodeFSP.readFile(absolutePath, "utf8");
    yield* Effect.promise(async () => {
      await workspaceFile(cwd, "notes/page.md", "# Converted\n");
      await workspaceFile(cwd, relativePath, "<p>keep</p>");
    });
    const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
    const previous = yield* files.readFile({ cwd, relativePath });
    const converted = yield* convertIn({
      workspaceRoot: cwd,
      sourceRelativePath: "notes/page.md",
      from: "markdown",
      to: "html",
      inline: true,
      homeDir,
    });
    const contents = converted.inlineText;
    if (contents === undefined) throw new Error("expected inline HTML");
    assert.equal(yield* Effect.promise(readOutput), "<p>keep</p>");

    const writeConfirmed = (version: typeof previous) => {
      if (!version.digest || !version.mtimeNs) throw new Error("expected output version");
      return files.writeFile({
        cwd,
        relativePath,
        contents,
        expectedDigest: version.digest,
        expectedMtimeNs: version.mtimeNs,
      });
    };
    yield* Effect.promise(() => NodeFSP.writeFile(absolutePath, "<p>new revision</p>"));
    const stale = yield* Effect.flip(writeConfirmed(previous));
    assert.equal(stale._tag, "WorkspaceFileConflictError");
    assert.equal(yield* Effect.promise(readOutput), "<p>new revision</p>");

    const current = yield* files.readFile({ cwd, relativePath });
    yield* writeConfirmed(current);
    assert.equal(yield* Effect.promise(readOutput), contents);
    assert.include(contents, "<h1>Converted</h1>");
  }).pipe(Effect.provide(layerFiles)),
);

it.effect("reads and creates only through the bounded handle", () =>
  Effect.gen(function* () {
    const homeDir = yield* Effect.promise(home);
    const project = NodePath.join(homeDir, "project");
    yield* Effect.promise(() => workspaceFile(project, "note.md", "on disk"));
    const files = new Map<string, Uint8Array>([["note.md", Buffer.from("# from handle\n")]]);
    const converted = yield* convertAuthorized({
      claimedRoot: project,
      authorizedRoots: [project],
      homeDir,
      sourceRelativePath: "note.md",
      outputRelativePath: "note.html",
      from: "markdown",
      to: "html",
      open: (_workspaceRoot, relativePath) =>
        Effect.succeed({
          read: () => {
            const body = files.get(relativePath);
            return body === undefined
              ? Effect.fail(
                  new FormatConversionError({
                    code: "PATH_DENIED",
                    detail: "The source path is not granted.",
                  }),
                )
              : Effect.succeed(body);
          },
          create: (body) =>
            files.has(relativePath)
              ? Effect.fail(
                  new FormatConversionError({
                    code: "CONVERSION_FAILED",
                    detail: "The output file already exists.",
                  }),
                )
              : Effect.sync(() => {
                  files.set(relativePath, body);
                }),
        }),
    });
    assert.ok(converted.inlineText?.includes("from handle"));
    assert.equal(
      yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(project, "note.md"), "utf8")),
      "on disk",
    );
    assert.equal(
      yield* Effect.promise(() =>
        NodeFSP.access(NodePath.join(project, "note.html")).then(
          () => true,
          () => false,
        ),
      ),
      false,
    );
    assert.ok((files.get("note.html")?.byteLength ?? 0) > 0);
  }).pipe(Effect.provide(NodeServices.layer)),
);
