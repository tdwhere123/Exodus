// @effect-diagnostics nodeBuiltinImport:off -- the isolated parser process is an external runtime boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HostProcess from "@exodus/shared/HostProcess";
import type { DocumentPageQuery } from "./documentPage.ts";
import { writeManagedAttachmentText } from "./managedAttachment.ts";

const extensions = new Set(["docx", "xlsx", "pptx", "odt", "ods", "odp", "rtf", "epub", "ipynb"]);

class DocumentTextError extends Schema.TaggedError<DocumentTextError>()("DocumentTextError", {
  operation: Schema.Literals(["extract", "read"]),
  path: Schema.optionalKey(Schema.String),
  extension: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Failed to ${this.operation} ${this.extension} document text.`;
  }
}

export const resolveExtractedTextPath = Effect.fn("DocumentText.resolveExtractedTextPath")(
  function* (path: string) {
    const extension = path.split(".").at(-1)?.toLowerCase();
    if (!extension || !extensions.has(extension)) return;
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.exists(path + ".txt").pipe(
      Effect.map((exists) => (exists ? path + ".txt" : undefined)),
      Effect.orElseSucceed(() => undefined),
    );
  },
);

export class DocumentText extends Context.Service<
  DocumentText,
  {
    readonly readPage: (
      bytes: Uint8Array,
      extension: string,
      query: DocumentPageQuery,
    ) => Effect.Effect<string | undefined>;
    readonly ensure: (path: string) => Effect.Effect<string | undefined>;
  }
>()("@exodus/server/content/attachment/DocumentText") {}

/** The parser is part of the Host installation. Never resolve a binary or script from a project. */
export const documentWorkerInvocation = Effect.gen(function* () {
  const command = yield* HostProcess.ExecutablePath;
  if (yield* HostProcess.IsExecutable) return { command, entrypoint: undefined };
  // In a bundle import.meta.url is bin.mjs; development and tests use this source module.
  const entry = NodeURL.fileURLToPath(
    new URL(
      import.meta.url.endsWith(".ts") ? "../../composition/startup/bin.ts" : "./bin.mjs",
      import.meta.url,
    ),
  );
  return { command, entrypoint: entry };
});

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const worker = yield* documentWorkerInvocation;
  const environment = yield* HostProcess.Environment;
  const clock = yield* Clock.Clock;
  // A large DOCX worker peaks near 270 MiB RSS, so two slots bound parser memory near 540 MiB.
  const lock = yield* Semaphore.make(2);
  const failed = new Map<string, number>();
  const extract = Effect.fn("DocumentText.extract")(function* (path: string) {
    const extension = path.split(".").at(-1)!.toLowerCase();
    const sidecar = `${path}.txt`;
    if (yield* fs.exists(sidecar)) return sidecar;
    if ((failed.get(path) ?? 0) > clock.currentTimeMillisUnsafe()) return;
    const info = yield* fs.stat(path);
    if (Number(info.size) > 16 * 1024 * 1024) return;
    const content = yield* Effect.tryPromise({
      try: (signal) =>
        new Promise<string>((resolve, reject) => {
          NodeChildProcess.execFile(
            worker.command,
            [
              ...(worker.entrypoint ? [worker.entrypoint] : []),
              "__document-text",
              path,
              `.${extension}`,
            ],
            {
              signal,
              timeout: 15_000,
              maxBuffer: 4 * 1024 * 1024 + 1024,
              encoding: "utf8",
              windowsHide: true,
              env: {
                ...environment,
                ELECTRON_RUN_AS_NODE: "1",
                NODE_OPTIONS: `${environment.NODE_OPTIONS ?? ""} --max-old-space-size=192`,
              },
            },
            (error, stdout) => (error ? reject(error) : resolve(stdout)),
          );
        }),
      catch: (cause) => new DocumentTextError({ operation: "extract", path, extension, cause }),
    }).pipe(
      Effect.tapError(({ cause }) => {
        if (failed.size >= 1024) failed.delete(failed.keys().next().value!);
        failed.set(
          path,
          cause instanceof Error && "code" in cause && cause.code === 2
            ? Infinity
            : clock.currentTimeMillisUnsafe() + 1_000,
        );
        return Effect.logWarning("Document text extraction failed.", { extension });
      }),
    );
    yield* writeManagedAttachmentText(fs, paths, sidecar, content);
    return sidecar;
  }, lock.withPermits(1));
  const extracting = yield* Cache.make({ capacity: Infinity, timeToLive: 0, lookup: extract });
  const ensure = Effect.fn("DocumentText.ensure")(
    function* (path: string) {
      const extension = path.split(".").at(-1)?.toLowerCase();
      if (!extension || !extensions.has(extension)) return;
      const sidecar = `${path}.txt`;
      if (yield* fs.exists(sidecar)) return sidecar;
      return yield* Cache.get(extracting, path);
    },
    Effect.orElseSucceed(() => undefined),
  );
  const readPage: DocumentText["Service"]["readPage"] = Effect.fn("DocumentText.readPage")(
    function* (bytes: Uint8Array, extension: string, query: DocumentPageQuery) {
      if (bytes.length > 16 * 1024 * 1024 || !extensions.has(extension.slice(1))) return;
      return yield* Effect.tryPromise({
        try: (signal) =>
          new Promise<string>((resolve, reject) => {
            const child = NodeChildProcess.execFile(
              worker.command,
              [
                ...(worker.entrypoint ? [worker.entrypoint] : []),
                "__read-document-page",
                extension,
                JSON.stringify(query),
              ],
              {
                signal,
                encoding: "utf8",
                windowsHide: true,
                timeout: 15_000,
                killSignal: "SIGKILL",
                maxBuffer: 40 * 1024,
                cwd: paths.dirname(worker.entrypoint ?? worker.command),
                env: {
                  ELECTRON_RUN_AS_NODE: "1",
                  NODE_OPTIONS: "--max-old-space-size=192",
                  ...(environment.SystemRoot ? { SystemRoot: environment.SystemRoot } : {}),
                },
              },
              (error, stdout) => (error ? reject(error) : resolve(stdout)),
            );
            child.stdin!.on("error", () => {}).end(bytes);
          }),
        catch: (cause) => new DocumentTextError({ operation: "read", extension, cause }),
      }).pipe(Effect.orElseSucceed(() => undefined));
    },
    lock.withPermits(1),
  );
  return DocumentText.of({ ensure, readPage });
});

export const layer = Layer.effect(DocumentText, make);
