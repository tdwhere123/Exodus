// @effect-diagnostics nodeBuiltinImport:off -- document worker entry resolution and PDF stream decompression.
import * as HostProcess from "@exodus/shared/HostProcess";
import * as ProcessRunner from "../../platform/process/processRunner.ts";
import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";

import { FormatConversionError } from "@exodus/contracts/content";
import * as Effect from "effect/Effect";

const WORKER_TIMEOUT_MS = 45_000;
const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;

const workerEntry = () =>
  NodeURL.fileURLToPath(
    new URL(
      import.meta.url.endsWith(".ts") ? "../../composition/startup/bin.ts" : "./bin.mjs",
      import.meta.url,
    ),
  );

const extensionFor = (format: "docx" | "odt" | "epub") => `.${format}`;

export const extractWithDocumentWorker = Effect.fn("FormatConversion.extractWithDocumentWorker")(
  function* (filePath: string, format: "docx" | "odt" | "epub") {
    const failure = () =>
      new FormatConversionError({
        code: "CONVERSION_FAILED",
        detail: `Could not extract text from the ${format} document.`,
      });
    const runner = yield* ProcessRunner.make();
    const result = yield* runner
      .run({
        command: process.execPath,
        args: [
          ...(import.meta.url.endsWith(".ts") ? ["--experimental-strip-types"] : []),
          workerEntry(),
          "__document-text",
          filePath,
          extensionFor(format),
        ],
        env: {
          ELECTRON_RUN_AS_NODE: "1",
          NODE_OPTIONS: `${(yield* HostProcess.Environment).NODE_OPTIONS ?? ""} --max-old-space-size=192`,
        },
        maxOutputBytes: MAX_DOCUMENT_BYTES,
        timeout: WORKER_TIMEOUT_MS,
      })
      .pipe(Effect.mapError(failure));
    if (result.code !== 0) return yield* failure();
    return result.stdout;
  },
);

const unescapePdf = (value: string) =>
  value.replaceAll(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, token: string) => {
    if (token === "n") return "\n";
    if (token === "r") return "\r";
    if (token === "t") return "\t";
    if (token === "b") return "";
    if (token === "f") return "";
    if (token === "(" || token === ")" || token === "\\") return token;
    return String.fromCharCode(Number.parseInt(token, 8));
  });

const literalStrings = (source: string) => {
  const parts: string[] = [];
  for (const match of source.matchAll(/\((?:\\.|[^\\)])*\)/g)) {
    parts.push(unescapePdf(match[0]!.slice(1, -1)));
  }
  return parts;
};

const inflateStream = (body: Buffer) => {
  try {
    return NodeZlib.inflateSync(body).toString("latin1");
  } catch {
    try {
      return NodeZlib.inflateRawSync(body).toString("latin1");
    } catch {
      return body.toString("latin1");
    }
  }
};

/** Literal and Flate text only. Full PDF layout and scanned pages stay NOT_VERIFIED. */
export const extractPdfText = (bytes: Buffer) => {
  const raw = bytes.toString("latin1");
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)endstream/g)].map((match) =>
    inflateStream(Buffer.from(match[1] ?? "", "latin1")),
  );
  const parts = literalStrings(streams.length === 0 ? raw : streams.join("\n"));
  return parts.join(" ").replaceAll(/\s+/g, " ").trim();
};
