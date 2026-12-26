import type {
  WorkbenchDocumentCommand,
  WorkbenchDocumentResult,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import { transferDocument } from "../../content/conversion/documentTransfer.ts";
import { convertBytes } from "../../content/conversion/FormatConversion.ts";

// Only the authorized, pinned read supplies bytes. Neither the source nor the
// output accepts a path, and conversion never installs a second managed document.
export const exportWorkbenchDocument = Effect.fn("Workbench.exportDocument")(function* (
  input: Extract<WorkbenchDocumentCommand, { action: "exportDocument" }>,
  read: WorkbenchDocumentResult,
) {
  if (read.kind !== "read") return read;
  if (read.document.projectId !== null || read.document.recoveryRequired)
    return { kind: "denied" } as const;
  if (read.contents === undefined || read.digest !== input.digest || read.mtimeNs !== input.mtimeNs)
    return { kind: "conflict" } as const;
  const extension = read.document.title.split(".").at(-1)?.toLowerCase();
  const from =
    extension === "md" || extension === "markdown" || extension === "mdx"
      ? "markdown"
      : extension === "txt"
        ? "text"
        : extension;
  const to = input.format;
  if (from === "markdown" && (to === "package" || to === "html" || to === "pdf" || to === "docx")) {
    const result = yield* transferDocument({
      action: "export",
      format: to,
      document: { version: 1, markdown: read.contents, views: [], resources: [] },
    });
    return { kind: "transfer", result } as const;
  }
  if (
    !(
      ((from === "text" || from === "markdown" || from === "html") &&
        (to === "text" || to === "markdown" || to === "html")) ||
      ((from === "json" || from === "csv") && (to === "json" || to === "csv" || to === "xlsx"))
    )
  )
    return { kind: "invalid" } as const;
  const converted = yield* Effect.result(
    convertBytes({
      from,
      to,
      bytes: Buffer.from(read.contents),
      acceptedLosses: input.acceptedLosses,
    }),
  );
  if (converted._tag === "Failure")
    return converted.failure.code === "LOSS_CONFIRMATION_REQUIRED"
      ? ({ kind: "losses", losses: converted.failure.losses ?? [] } as const)
      : ({ kind: "failed" } as const);
  const name = "document." + (to === "text" ? "txt" : to === "markdown" ? "md" : to);
  return {
    kind: "transfer",
    result: {
      kind: "exported",
      missing: [],
      required: [],
      degraded: [],
      files: [{ name, base64: converted.success.body.toString("base64") }],
    },
  } as const;
});
