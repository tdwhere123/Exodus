// @effect-diagnostics nodeBuiltinImport:off
import { randomUUID } from "node:crypto";
import * as NodePath from "node:path";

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

  const submit = Effect.fn("DraftProposalStore.submit")(function* (input: DraftProposalSubmitInput) {
    if (input.patch === undefined && input.content === undefined) {
      return yield* reject(undefined, "missing_body");
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    const proposalId = randomUUID();
    const resource = input.resource;
    yield* saved(sql`
      INSERT INTO exodus_draft_proposals (
        proposal_id, environment_id, resource_kind, project_id, relative_path, cwd, document_id,
        base_digest, patch, content, author_kind, author_bot_id, author_label, status, created_at, updated_at
      ) VALUES (
        ${proposalId}, ${environmentId}, ${resource.kind},
        ${resource.kind === "workspace_file" ? resource.projectId : null},
        ${resource.kind === "workspace_file" ? resource.relativePath : null},
        ${resource.kind === "workspace_file" ? resource.cwd : null},
        ${resource.kind === "managed_document" ? resource.documentId : null},
        ${input.baseDigest}, ${input.patch ?? null}, ${input.content ?? null}, ${input.authorKind},
        ${input.authorBotId ?? null}, ${input.authorLabel}, 'pending', ${now}, ${now}
      )
    `, proposalId);
    yield* saved(publish, proposalId);
    const snapshot = yield* saved(loadAll, proposalId);
    const proposal = snapshot.proposals.find((item) => item.proposalId === proposalId);
    if (proposal === undefined) return yield* reject(proposalId, "not_found");
    return proposal;
  });

  const review = Effect.fn("DraftProposalStore.review")(function* (input: DraftProposalReviewInput) {
    const outcome = yield* saved(sql.withTransaction(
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
        const now = DateTime.formatIso(yield* DateTime.now);
        const mark = (status: DraftProposal["status"]) => sql`
          UPDATE exodus_draft_proposals SET status = ${status}, updated_at = ${now}
          WHERE proposal_id = ${input.proposalId}
        `;
        if (input.decision === "reject") {
          yield* mark("rejected");
          return { _tag: "ok" as const };
        }
        const cwd = row.cwd;
        const relativePath = row.relativePath;
        if (row.resourceKind !== "workspace_file" || cwd === null || relativePath === null) {
          return { _tag: "fail" as const, error: reject(input.proposalId, "unsupported") };
        }
        const current = Option.getOrUndefined(
          yield* Effect.tryPromise({
            try: () => readContentRevision(NodePath.resolve(cwd, relativePath)),
            catch: (cause) => new ContentRevisionReadError({ cause }),
          }).pipe(Effect.option),
        );
        if (current === undefined || current.digest !== row.baseDigest) {
          yield* mark("stale");
          return { _tag: "fail" as const, error: reject(input.proposalId, "stale") };
        }
        if (row.content === null) {
          return { _tag: "fail" as const, error: reject(input.proposalId, "patch_only") };
        }
        const written = yield* files
          .writeFile({
            cwd,
            relativePath,
            contents: row.content,
            expectedDigest: row.baseDigest,
            origin: "managed",
          })
          .pipe(
            Effect.map(() => "applied" as const),
            Effect.catchTag("WorkspaceFileConflictError", () => Effect.succeed("stale" as const)),
            Effect.mapError(() => reject(input.proposalId, "write_failed")),
          );
        if (written === "stale") {
          yield* mark("stale");
          return { _tag: "fail" as const, error: reject(input.proposalId, "stale") };
        }
        yield* mark("applied");
        return { _tag: "ok" as const };
      }),
    ), input.proposalId);
    yield* saved(publish, input.proposalId);
    if (outcome._tag === "fail") return yield* outcome.error;
    const snapshot = yield* saved(loadAll, input.proposalId);
    const proposal = snapshot.proposals.find((item) => item.proposalId === input.proposalId);
    if (proposal === undefined) return yield* reject(input.proposalId, "not_found");
    return proposal;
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
