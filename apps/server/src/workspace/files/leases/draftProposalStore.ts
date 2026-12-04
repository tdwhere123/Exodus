// @effect-diagnostics nodeBuiltinImport:off
import { randomUUID } from "node:crypto";

import { BotId, ProjectId } from "@exodus/contracts/protocol/identity";
import {
  DraftProposalRejectedError,
  type DraftProposal,
  type DraftProposalReviewInput,
  type DraftProposalSnapshot,
  type DraftProposalSubmitInput,
} from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../../../platform/identity/ServerEnvironmentTag.ts";
import * as WorkspaceFileSystem from "../fs/WorkspaceFileSystem.ts";
import { ContentRevisionReadError, readContentRevision } from "../fs/fileContentRevision.ts";

interface DraftRow {
  readonly proposalId: string;
  readonly resourceKind: "workspace_file" | "managed_document";
  readonly projectId: string | null;
  readonly relativePath: string | null;
  readonly cwd: string | null;
  readonly documentId: string | null;
  readonly baseDigest: string;
  readonly patch: string | null;
  readonly content: string | null;
  readonly authorKind: "bot" | "user";
  readonly authorBotId: string | null;
  readonly authorLabel: string;
  readonly status: DraftProposal["status"];
  readonly createdAt: string;
  readonly updatedAt: string;
}

const splitFile = (source: string): { readonly lines: string[]; readonly trailingNewline: boolean } => {
  if (source.length === 0) return { lines: [], trailingNewline: false };
  const trailingNewline = source.endsWith("\n");
  const body = trailingNewline ? source.slice(0, -1) : source;
  return { lines: body.split("\n"), trailingNewline };
};

const joinFile = (lines: ReadonlyArray<string>, trailingNewline: boolean): string =>
  lines.length === 0 ? (trailingNewline ? "\n" : "") : `${lines.join("\n")}${trailingNewline ? "\n" : ""}`;

/** Apply one unified diff. Undefined when the hunk context does not match the file. */
const applyUnifiedPatch = (source: string, patch: string): string | undefined => {
  const patchLines = patch.replaceAll("\r\n", "\n").split("\n");
  const hunks: Array<{ readonly start: number; readonly lines: ReadonlyArray<string> }> = [];
  let index = 0;
  while (index < patchLines.length) {
    const header = patchLines[index] ?? "";
    if (!header.startsWith("@@")) {
      index += 1;
      continue;
    }
    const match = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(header);
    if (match === null) return undefined;
    const lines: string[] = [];
    index += 1;
    while (index < patchLines.length && !(patchLines[index] ?? "").startsWith("@@")) {
      const line = patchLines[index] ?? "";
      index += 1;
      if (line.length === 0) continue;
      if (line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("diff ")) break;
      lines.push(line);
    }
    hunks.push({ start: Math.max(Number(match[1]) - 1, 0), lines });
  }
  if (hunks.length === 0) return undefined;

  const file = splitFile(source);
  const output: string[] = [];
  let cursor = 0;
  let trailingNewline = file.trailingNewline;
  for (const hunk of hunks) {
    if (hunk.start < cursor) return undefined;
    output.push(...file.lines.slice(cursor, hunk.start));
    let at = hunk.start;
    for (const raw of hunk.lines) {
      if (raw.startsWith("\\")) {
        trailingNewline = false;
        continue;
      }
      const prefix = raw[0];
      const text = raw.slice(1);
      if (prefix === "+") {
        output.push(text);
        continue;
      }
      if (prefix !== "-" && prefix !== " ") return undefined;
      if (file.lines[at] !== text) return undefined;
      if (prefix === " ") output.push(text);
      at += 1;
    }
    cursor = at;
  }
  output.push(...file.lines.slice(cursor));
  return joinFile(output, trailingNewline);
};

const proposalFromRow = (row: DraftRow): DraftProposal => ({
  proposalId: row.proposalId,
  resource:
    row.resourceKind === "workspace_file"
      ? {
          kind: "workspace_file",
          projectId: ProjectId.make(row.projectId ?? ""),
          relativePath: row.relativePath ?? "",
          cwd: row.cwd ?? "",
        }
      : { kind: "managed_document", documentId: row.documentId ?? "" },
  baseDigest: row.baseDigest,
  ...(row.patch === null ? {} : { patch: row.patch }),
  ...(row.content === null ? {} : { content: row.content }),
  authorKind: row.authorKind,
  ...(row.authorBotId === null ? {} : { authorBotId: BotId.make(row.authorBotId) }),
  authorLabel: row.authorLabel,
  status: row.status,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export class DraftProposalStore extends Context.Service<
  DraftProposalStore,
  {
    readonly subscribe: () => Stream.Stream<DraftProposalSnapshot>;
    readonly submit: (
      input: DraftProposalSubmitInput,
    ) => Effect.Effect<DraftProposal, DraftProposalRejectedError>;
    readonly review: (
      input: DraftProposalReviewInput,
    ) => Effect.Effect<DraftProposal, DraftProposalRejectedError>;
  }
>()("@exodus/server/workspace/files/leases/draftProposalStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
  const environmentId = yield* environment.getEnvironmentId;
  const changes = yield* PubSub.unbounded<DraftProposalSnapshot>();

  const loadAll = Effect.gen(function* () {
    const rows = yield* sql<DraftRow>`
      SELECT proposal_id AS proposalId, resource_kind AS resourceKind, project_id AS projectId,
        relative_path AS relativePath, cwd, document_id AS documentId, base_digest AS baseDigest,
        patch, content, author_kind AS authorKind, author_bot_id AS authorBotId,
        author_label AS authorLabel, status, created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_draft_proposals
      WHERE environment_id = ${environmentId}
      ORDER BY created_at ASC
    `;
    return { proposals: rows.map(proposalFromRow) } satisfies DraftProposalSnapshot;
  });

  const publish = loadAll.pipe(
    Effect.flatMap((snapshot) => PubSub.publish(changes, snapshot)),
    Effect.asVoid,
  );

  const reject = (proposalId: string | undefined, reason: DraftProposalRejectedError["reason"]) =>
    new DraftProposalRejectedError({ ...(proposalId === undefined ? {} : { proposalId }), reason });

  const saved = <A, E>(effect: Effect.Effect<A, E>, proposalId?: string) =>
    effect.pipe(
      Effect.mapError((cause) =>
        Schema.is(DraftProposalRejectedError)(cause)
          ? cause
          : reject(proposalId, "write_failed"),
      ),
    );

  const contain = (cwd: string, relativePath: string, proposalId?: string) =>
    files.containWriteTarget({ cwd, relativePath }).pipe(
      Effect.mapError(() => reject(proposalId, "write_failed")),
    );

  const finish = Effect.fn("DraftProposalStore.finish")(function* (proposalId: string) {
    yield* saved(publish, proposalId);
    const snapshot = yield* saved(loadAll, proposalId);
    const proposal = snapshot.proposals.find((item) => item.proposalId === proposalId);
    if (proposal === undefined) return yield* reject(proposalId, "not_found");
    return proposal;
  });

  const submit = Effect.fn("DraftProposalStore.submit")(function* (input: DraftProposalSubmitInput) {
    if (input.patch === undefined && input.content === undefined) {
      return yield* reject(undefined, "missing_body");
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    const proposalId = randomUUID();
    const resource = input.resource;
    const contained =
      resource.kind === "workspace_file"
        ? yield* contain(resource.cwd, resource.relativePath)
        : undefined;
    yield* saved(sql`
      INSERT INTO exodus_draft_proposals (
        proposal_id, environment_id, resource_kind, project_id, relative_path, cwd, document_id,
        base_digest, patch, content, author_kind, author_bot_id, author_label, status, created_at, updated_at
      ) VALUES (
        ${proposalId}, ${environmentId}, ${resource.kind},
        ${resource.kind === "workspace_file" ? resource.projectId : null},
        ${contained?.relativePath ?? null},
        ${resource.kind === "workspace_file" ? resource.cwd : null},
        ${resource.kind === "managed_document" ? resource.documentId : null},
        ${input.baseDigest}, ${input.patch ?? null}, ${input.content ?? null}, ${input.authorKind},
        ${input.authorBotId ?? null}, ${input.authorLabel}, 'pending', ${now}, ${now}
      )
    `, proposalId);
    return yield* finish(proposalId);
  });

  const review = Effect.fn("DraftProposalStore.review")(function* (input: DraftProposalReviewInput) {
    const loaded = yield* saved(sql.withTransaction(
      Effect.gen(function* () {
        const [row] = yield* sql<DraftRow>`
          SELECT proposal_id AS proposalId, resource_kind AS resourceKind, project_id AS projectId,
            relative_path AS relativePath, cwd, document_id AS documentId, base_digest AS baseDigest,
            patch, content, author_kind AS authorKind, author_bot_id AS authorBotId,
            author_label AS authorLabel, status, created_at AS createdAt, updated_at AS updatedAt
          FROM exodus_draft_proposals
          WHERE proposal_id = ${input.proposalId} AND environment_id = ${environmentId}
        `;
        if (row === undefined) return { _tag: "fail" as const, error: reject(input.proposalId, "not_found") };
        if (row.status !== "pending") {
          return { _tag: "fail" as const, error: reject(input.proposalId, "not_pending") };
        }
        if (input.decision === "reject") {
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE exodus_draft_proposals SET status = 'rejected', updated_at = ${now}
            WHERE proposal_id = ${input.proposalId} AND status = 'pending'
          `;
          return { _tag: "rejected" as const };
        }
        if (row.resourceKind !== "workspace_file" || row.cwd === null || row.relativePath === null) {
          return { _tag: "fail" as const, error: reject(input.proposalId, "unsupported") };
        }
        return { _tag: "apply" as const, row };
      }),
    ), input.proposalId);
    if (loaded._tag === "fail") return yield* loaded.error;
    if (loaded._tag === "rejected") return yield* finish(input.proposalId);

    const row = loaded.row;
    const cwd = row.cwd ?? "";
    const storedPath = row.relativePath ?? "";
    const contained = yield* contain(cwd, storedPath, input.proposalId);
    const current = Option.getOrUndefined(
      yield* Effect.tryPromise({
        try: () => readContentRevision(contained.realTargetPath),
        catch: (cause) => new ContentRevisionReadError({ cause }),
      }).pipe(Effect.option),
    );
    const mark = (status: DraftProposal["status"]) =>
      saved(sql.withTransaction(
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE exodus_draft_proposals SET status = ${status}, updated_at = ${now}
            WHERE proposal_id = ${input.proposalId} AND status = 'pending'
          `;
        }),
      ), input.proposalId);
    if (current === undefined || current.digest !== row.baseDigest) {
      yield* mark("stale");
      yield* saved(publish, input.proposalId);
      return yield* reject(input.proposalId, "stale");
    }
    const previous = yield* files.readFile({ cwd, relativePath: contained.relativePath }).pipe(
      Effect.mapError(() => reject(input.proposalId, "write_failed")),
    );
    if (previous.truncated || previous.contents === undefined) {
      return yield* reject(input.proposalId, "write_failed");
    }
    const nextContents =
      row.content ??
      (row.patch === null ? undefined : applyUnifiedPatch(previous.contents, row.patch));
    if (nextContents === undefined) return yield* reject(input.proposalId, "write_failed");
    const written = yield* files
      .writeFile({
        cwd,
        relativePath: contained.relativePath,
        contents: nextContents,
        expectedDigest: row.baseDigest,
        origin: "managed",
      })
      .pipe(
        Effect.map((result) => ({ _tag: "applied" as const, digest: result.digest })),
        Effect.catchTag("WorkspaceFileConflictError", () => Effect.succeed({ _tag: "stale" as const })),
        Effect.mapError(() => reject(input.proposalId, "write_failed")),
      );
    if (written._tag === "stale") {
      yield* mark("stale");
      yield* saved(publish, input.proposalId);
      return yield* reject(input.proposalId, "stale");
    }
    const marked = yield* sql.withTransaction(
      Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now);
        const rows = yield* sql<{ proposalId: string }>`
          UPDATE exodus_draft_proposals SET status = 'applied', updated_at = ${now}
          WHERE proposal_id = ${input.proposalId} AND environment_id = ${environmentId}
            AND status = 'pending'
          RETURNING proposal_id AS proposalId
        `;
        if (rows.length === 0) return "lost" as const;
        return "applied" as const;
      }),
    ).pipe(Effect.exit);
    if (Exit.isFailure(marked) || (Exit.isSuccess(marked) && marked.value === "lost")) {
      const nextDigest =
        written.digest ??
        Option.getOrUndefined(
          yield* Effect.tryPromise({
            try: () => readContentRevision(contained.realTargetPath),
            catch: (cause) => new ContentRevisionReadError({ cause }),
          }).pipe(Effect.option),
        )?.digest;
      if (nextDigest !== undefined) {
        yield* files
          .writeFile({
            cwd,
            relativePath: contained.relativePath,
            contents: previous.contents,
            expectedDigest: nextDigest,
            origin: "managed",
          })
          .pipe(Effect.mapError(() => reject(input.proposalId, "write_failed")));
      }
      return yield* reject(
        input.proposalId,
        Exit.isSuccess(marked) ? "not_pending" : "write_failed",
      );
    }
    return yield* finish(input.proposalId);
  });

  return DraftProposalStore.of({
    subscribe: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          return Stream.concat(
            Stream.make(yield* Effect.orDie(loadAll)),
            Stream.fromSubscription(subscription),
          );
        }),
      ).pipe(Stream.scoped),
    submit,
    review,
  });
});

export const layer = Layer.effect(DraftProposalStore, make);
