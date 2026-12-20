import type { WorkbenchDocumentCommand } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

type RevisionCommand = Extract<WorkbenchDocumentCommand, { action: "revise" | "undo" }>;

// Keep line endings byte-for-byte. Never search for a similar paragraph elsewhere.
const split = (text: string) => text.split(/(\r\n|\r|\n)/u);

export const planDocumentRevision = Effect.fn("Workbench.planRevision")(function* (
  input: RevisionCommand,
  current: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const baseDigest = input.action === "revise" ? input.baseDigest : input.afterDigest;
  const [base] = yield* sql<{
    contents: string;
  }>`SELECT contents FROM exodus_workbench_versions WHERE document_id=${input.documentId} AND digest=${baseDigest}`;
  if (!base) return { kind: "missing" } as const;
  const previous = split(base.contents);
  const target = input.mode.kind === "preview" ? input.mode.draft : current;
  const next = split(target);
  if (previous.length !== next.length) return { kind: "conflict" } as const;
  const changes = new Map<number, string>();
  if (input.action === "undo") {
    const [before] = yield* sql<{
      contents: string;
    }>`SELECT contents FROM exodus_workbench_versions WHERE document_id=${input.documentId} AND digest=${input.beforeDigest}`;
    if (!before) return { kind: "missing" } as const;
    // An exact whole-version undo also restores separators and the final newline.
    if (input.line === undefined && !input.protectedLines.length && target === base.contents)
      return { kind: "preview", contents: before.contents, conflicts: [] } as const;
    const original = split(before.contents);
    if (original.length !== previous.length) return { kind: "conflict" } as const;
    for (let i = 0; i < original.length; i += 2) {
      const line = i / 2 + 1;
      if ((input.line === undefined || input.line === line) && original[i] !== previous[i])
        changes.set(line, original[i]!);
    }
  } else {
    for (const { line, text } of input.changes) {
      if (changes.has(line) || line > (previous.length + 1) / 2)
        return { kind: "invalid" } as const;
      changes.set(line, text);
    }
  }
  if (!changes.size) return { kind: "invalid" } as const;
  const protectedLines = new Set(input.protectedLines);
  const conflicts: number[] = [];
  for (const [line, text] of changes) {
    const index = 2 * (line - 1);
    if (protectedLines.has(line) || previous[index] !== next[index]) conflicts.push(line);
    else next[index] = text;
  }
  return { kind: "preview", contents: next.join(""), conflicts } as const;
});
