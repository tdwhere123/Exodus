// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import { BotId, ProjectId } from "@exodus/contracts/protocol/identity";
import {
  DraftProposalRejectedError,
  type DraftProposal,
  type DraftProposalReviewInput,
  type DraftProposalSnapshot,
  type DraftProposalSubmitInput,
  type DraftTaskReview,
  type DraftTaskReviewView,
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
import {
  insertPendingDraftRow,
  makeDraftTaskReviews,
  type DraftTaskReviewChange,
  type DraftTaskReviewScope,
} from "./draftTaskReviewStore.ts";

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
  readonly claimDigest?: string | null;
  readonly claimRevision: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const isDraftProposalRejectedError = Schema.is(DraftProposalRejectedError);

const splitFile = (
  source: string,
): { readonly lines: string[]; readonly trailingNewline: boolean } => {
  if (source.length === 0) return { lines: [], trailingNewline: false };
  const trailingNewline = source.endsWith("\n");
  const body = trailingNewline ? source.slice(0, -1) : source;
  return { lines: body.split("\n"), trailingNewline };
};

const joinFile = (lines: ReadonlyArray<string>, trailingNewline: boolean): string =>
  lines.length === 0
    ? trailingNewline
      ? "\n"
      : ""
    : `${lines.join("\n")}${trailingNewline ? "\n" : ""}`;

interface PatchLine {
  readonly kind: " " | "+" | "-";
  readonly text: string;
  noNewline: boolean;
}

interface PatchHunk {
  readonly start: number;
  readonly lines: ReadonlyArray<PatchLine>;
}

const countOf = (value: string | undefined): number => (value === undefined ? 1 : Number(value));

/** One file's hunks, or undefined for a multi-file, miscounted, or malformed patch. */
const parseUnifiedPatch = (patch: string): ReadonlyArray<PatchHunk> | undefined => {
  const patchLines = patch.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  if (patchLines.at(-1) === "") patchLines.pop();
  const hunks: PatchHunk[] = [];
  let index = 0;
  let diffFiles = 0;
  let minusFiles = 0;
  while (index < patchLines.length) {
    const header = patchLines[index] ?? "";
    if (header.startsWith("diff ")) {
      diffFiles += 1;
      if (diffFiles > 1) return undefined;
      index += 1;
      continue;
    }
    if (header.startsWith("--- ")) {
      minusFiles += 1;
      if (minusFiles > 1) return undefined;
      index += 1;
      continue;
    }
    if (!header.startsWith("@@")) {
      index += 1;
      continue;
    }
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header);
    if (match === null || match[1] === undefined || match[3] === undefined) return undefined;
    const oldStart = Number(match[1]);
    const oldCount = countOf(match[2]);
    const newCount = countOf(match[4]);
    const lines: PatchLine[] = [];
    let oldSeen = 0;
    let newSeen = 0;
    index += 1;
    while (index < patchLines.length) {
      const body = patchLines[index] ?? "";
      if (body.startsWith("\\")) {
        const previous = lines.at(-1);
        if (previous === undefined) return undefined;
        previous.noNewline = true;
        index += 1;
        continue;
      }
      if (oldSeen >= oldCount && newSeen >= newCount) break;
      const prefix = body[0];
      if (prefix !== " " && prefix !== "+" && prefix !== "-") return undefined;
      const text = body.slice(1);
      lines.push({ kind: prefix, text, noNewline: false });
      if (prefix !== "+") oldSeen += 1;
      if (prefix !== "-") newSeen += 1;
      index += 1;
    }
    if (oldSeen !== oldCount || newSeen !== newCount) return undefined;
    // A zero-length old span inserts after the named old line. `@@ -0,0` is the
    // start of the file; `@@ -3,0` is after line 3, not before it.
    const start = oldCount === 0 ? oldStart : oldStart === 0 ? 0 : oldStart - 1;
    hunks.push({ start, lines });
  }
  return hunks.length === 0 ? undefined : hunks;
};

/** Apply one unified diff. Undefined when the patch is unsupported or does not match. */
const applyUnifiedPatch = (source: string, patch: string): string | undefined => {
  const hunks = parseUnifiedPatch(patch);
  if (hunks === undefined) return undefined;
  const file = splitFile(source);
  const output: string[] = [];
  let cursor = 0;
  let trailingNewline = file.trailingNewline;
  for (const hunk of hunks) {
    if (hunk.start < cursor || hunk.start > file.lines.length) return undefined;
    output.push(...file.lines.slice(cursor, hunk.start));
    let at = hunk.start;
    let sawResult = false;
    let resultNoNewline = false;
    for (const line of hunk.lines) {
      if (line.kind === "+") {
        output.push(line.text);
        sawResult = true;
        resultNoNewline = line.noNewline;
        continue;
      }
      if (file.lines[at] !== line.text) return undefined;
      at += 1;
      if (line.kind === " ") {
        output.push(line.text);
        sawResult = true;
        resultNoNewline = line.noNewline;
      }
    }
    cursor = at;
    if (cursor === file.lines.length) {
      trailingNewline = sawResult ? !resultNoNewline : output.length > 0 && trailingNewline;
    }
  }
  output.push(...file.lines.slice(cursor));
  return joinFile(output, trailingNewline);
};

const contentDigest = (contents: string): string =>
  NodeCrypto.createHash("sha256").update(contents).digest("hex");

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
    readonly submitTaskReviewInTx: (
      scope: DraftTaskReviewScope,
      changes: readonly DraftTaskReviewChange[],
    ) => Effect.Effect<
      { readonly review: DraftTaskReview; readonly reused: boolean },
      DraftProposalRejectedError
    >;
    readonly publishTaskReviewSnapshot: () => Effect.Effect<void, DraftProposalRejectedError>;
    readonly readTaskReview: (
      reviewId: string,
    ) => Effect.Effect<DraftTaskReviewView, DraftProposalRejectedError>;
    readonly review: (
      input: DraftProposalReviewInput,
    ) => Effect.Effect<DraftProposal, DraftProposalRejectedError>;
  }
>()("@exodus/server/workspace/files/leases/draftProposalStore") {}

const make = Effect.fn("DraftProposalStore.make")(function* (ownedStartup: boolean) {
  const sql = yield* SqlClient.SqlClient;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
  const environmentId = yield* environment.getEnvironmentId;
  const changes = yield* PubSub.unbounded<DraftProposalSnapshot>();
  const taskReviews = makeDraftTaskReviews(sql, files, environmentId);
  const liveClaims = new Set<string>();

  const loadAll = Effect.gen(function* () {
    const rows = yield* sql<DraftRow>`
      SELECT proposal_id AS proposalId, resource_kind AS resourceKind, project_id AS projectId,
        relative_path AS relativePath, cwd, document_id AS documentId, base_digest AS baseDigest,
        patch, content, author_kind AS authorKind, author_bot_id AS authorBotId,
        author_label AS authorLabel, status, claim_revision AS claimRevision, created_at AS createdAt,
        updated_at AS updatedAt
      FROM exodus_draft_proposals
      WHERE environment_id = ${environmentId} AND task_review_id IS NULL
      ORDER BY created_at ASC
    `;
    return {
      proposals: rows.map(proposalFromRow),
      ...(yield* taskReviews.loadRecent()),
    } satisfies DraftProposalSnapshot;
  });

  const publish = loadAll.pipe(Effect.tap((snapshot) => PubSub.publish(changes, snapshot)));

  const reject = (proposalId: string | undefined, reason: DraftProposalRejectedError["reason"]) =>
    new DraftProposalRejectedError({ ...(proposalId === undefined ? {} : { proposalId }), reason });

  const saved = <A, E>(effect: Effect.Effect<A, E>, proposalId?: string) =>
    effect.pipe(
      Effect.mapError((cause) =>
        isDraftProposalRejectedError(cause) ? cause : reject(proposalId, "write_failed"),
      ),
    );

  const contain = (cwd: string, relativePath: string, proposalId?: string) =>
    files
      .containWriteTarget({ cwd, relativePath })
      .pipe(Effect.mapError(() => reject(proposalId, "write_failed")));

  const transition = Effect.fn("DraftProposalStore.transition")(function* (
    proposalId: string,
    from: DraftRow["status"],
    to: DraftRow["status"],
    claimDigest: string | null,
    expectedClaimRevision: string | null,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const claimRevision = `${now}#${NodeCrypto.randomUUID()}`;
    const rows = yield* sql<{ proposalId: string }>`
      UPDATE exodus_draft_proposals
      SET status = ${to}, claim_digest = ${claimDigest}, claim_revision = ${claimRevision}, updated_at = ${now}
      WHERE proposal_id = ${proposalId} AND environment_id = ${environmentId} AND status = ${from}
        AND task_review_id IS NULL
        AND claim_revision IS ${expectedClaimRevision}
      RETURNING proposal_id AS proposalId
    `;
    return rows.length > 0 ? claimRevision : undefined;
  });

  const observedDigest = Effect.fn("DraftProposalStore.observedDigest")(function* (
    cwd: string,
    relativePath: string,
  ) {
    const contained = yield* files.containWriteTarget({ cwd, relativePath }).pipe(Effect.option);
    if (Option.isNone(contained)) return undefined;
    const revision = yield* Effect.tryPromise({
      try: () => readContentRevision(contained.value.realTargetPath),
      catch: (cause) => new ContentRevisionReadError({ cause }),
    }).pipe(Effect.option);
    if (Option.isNone(revision)) return undefined;
    return revision.value?.digest;
  });

  const reconcileClaim = Effect.fn("DraftProposalStore.reconcileClaim")(function* (row: DraftRow) {
    if (
      row.status !== "applying" ||
      row.claimDigest == null ||
      row.cwd === null ||
      row.relativePath === null
    ) {
      return row;
    }
    const observedRevision = row.claimRevision;
    const digest = yield* observedDigest(row.cwd, row.relativePath);
    if (digest === undefined) return row;
    const next: DraftRow["status"] =
      digest === row.claimDigest ? "applied" : digest === row.baseDigest ? "pending" : "stale";
    const moved = yield* transition(row.proposalId, "applying", next, null, observedRevision).pipe(
      Effect.option,
    );
    if (Option.isNone(moved) || moved.value === undefined) return row;
    return { ...row, status: next, claimDigest: null, claimRevision: moved.value };
  });

  const recoverApplying = Effect.fn("DraftProposalStore.recoverApplying")(function* () {
    const rows = yield* sql<DraftRow>`
      SELECT proposal_id AS proposalId, resource_kind AS resourceKind, project_id AS projectId,
        relative_path AS relativePath, cwd, document_id AS documentId, base_digest AS baseDigest,
        patch, content, author_kind AS authorKind, author_bot_id AS authorBotId,
        author_label AS authorLabel, status, claim_digest AS claimDigest, claim_revision AS claimRevision,
        created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_draft_proposals
      WHERE environment_id = ${environmentId} AND status = 'applying' AND task_review_id IS NULL
    `;
    for (const row of rows) yield* reconcileClaim(row);
  });

  yield* saved(recoverApplying());
  if (ownedStartup) yield* saved(taskReviews.recoverInterruptedOnOwnedStartup());

  const finish = Effect.fn("DraftProposalStore.finish")(function* (proposalId: string) {
    const snapshot = yield* saved(publish, proposalId);
    const proposal = snapshot.proposals.find((item) => item.proposalId === proposalId);
    if (proposal === undefined) return yield* reject(proposalId, "not_found");
    return proposal;
  });

  const submit = Effect.fn("DraftProposalStore.submit")(function* (
    input: DraftProposalSubmitInput,
  ) {
    if (input.patch === undefined && input.content === undefined) {
      return yield* reject(undefined, "missing_body");
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    const proposalId = NodeCrypto.randomUUID();
    const resource =
      input.resource.kind === "workspace_file"
        ? {
            ...input.resource,
            relativePath: (yield* contain(input.resource.cwd, input.resource.relativePath))
              .relativePath,
          }
        : input.resource;
    yield* saved(
      insertPendingDraftRow(sql, {
        resource,
        baseDigest: input.baseDigest,
        ...(input.patch === undefined ? {} : { patch: input.patch }),
        ...(input.content === undefined ? {} : { content: input.content }),
        authorKind: input.authorKind,
        ...(input.authorBotId === undefined ? {} : { authorBotId: input.authorBotId }),
        authorLabel: input.authorLabel,
        proposalId,
        environmentId,
        now,
      }),
      proposalId,
    );
    return yield* finish(proposalId);
  });

  const loadProposal = Effect.fn("DraftProposalStore.loadProposal")(function* (proposalId: string) {
    const [row] = yield* sql<DraftRow>`
      SELECT proposal_id AS proposalId, resource_kind AS resourceKind, project_id AS projectId,
        relative_path AS relativePath, cwd, document_id AS documentId, base_digest AS baseDigest,
        patch, content, author_kind AS authorKind, author_bot_id AS authorBotId,
        author_label AS authorLabel, status, claim_digest AS claimDigest, claim_revision AS claimRevision,
        created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_draft_proposals
      WHERE proposal_id = ${proposalId} AND environment_id = ${environmentId} AND task_review_id IS NULL
    `;
    return row;
  });

  const markStale = Effect.fn("DraftProposalStore.markStale")(function* (
    row: Pick<DraftRow, "proposalId" | "status" | "claimRevision">,
  ) {
    const marked = yield* saved(
      transition(row.proposalId, row.status, "stale", null, row.claimRevision),
      row.proposalId,
    );
    if (!marked) return yield* reject(row.proposalId, "not_pending");
    yield* saved(publish, row.proposalId);
    return yield* reject(row.proposalId, "stale");
  });

  const applyPending = Effect.fn("DraftProposalStore.applyPending")(function* (row: DraftRow) {
    const proposalId = row.proposalId;
    if (row.resourceKind !== "workspace_file" || row.cwd === null || row.relativePath === null) {
      return yield* reject(proposalId, "unsupported");
    }
    const { cwd, relativePath } = row;
    const contained = yield* contain(cwd, relativePath, proposalId);
    const current = Option.getOrUndefined(
      yield* Effect.tryPromise({
        try: () => readContentRevision(contained.realTargetPath),
        catch: (cause) => new ContentRevisionReadError({ cause }),
      }).pipe(Effect.option),
    );
    if (current === undefined || current.digest !== row.baseDigest) {
      return yield* markStale(row);
    }
    const previous = yield* files
      .readFile({ cwd, relativePath: contained.relativePath })
      .pipe(Effect.mapError(() => reject(proposalId, "write_failed")));
    if (previous.truncated || previous.contents === undefined) {
      return yield* reject(proposalId, "write_failed");
    }
    if (contentDigest(previous.contents) !== row.baseDigest) return yield* markStale(row);
    const nextContents =
      row.content ??
      (row.patch === null ? undefined : applyUnifiedPatch(previous.contents, row.patch));
    if (nextContents === undefined) return yield* reject(proposalId, "write_failed");
    const claimDigest = contentDigest(nextContents);
    // Reserve before the database claim yields so same-store recovery cannot reopen it.
    if (liveClaims.has(proposalId)) return yield* reject(proposalId, "not_pending");
    liveClaims.add(proposalId);
    return yield* Effect.gen(function* () {
      const claimedRevision = yield* saved(
        transition(proposalId, "pending", "applying", claimDigest, row.claimRevision),
        proposalId,
      );
      if (claimedRevision === undefined) return yield* reject(proposalId, "not_pending");
      const claimedRow: DraftRow = {
        ...row,
        status: "applying",
        claimDigest,
        claimRevision: claimedRevision,
      };
      const written = yield* files
        .writeFile({
          cwd,
          relativePath: contained.relativePath,
          contents: nextContents,
          expectedDigest: row.baseDigest,
          origin: "managed",
        })
        .pipe(
          Effect.as("written" as const),
          Effect.catchTags({
            WorkspaceFileConflictError: () => Effect.succeed("conflict" as const),
          }),
          Effect.orElseSucceed(() => "failed" as const),
        );
      // CAS explicitly says we did not write. Matching bytes from another writer
      // do not prove this proposal was applied. Digest-based recovery is only for
      // an uncertain write or an ambiguous status commit.
      if (written === "conflict") return yield* markStale(claimedRow);
      if (written === "failed") {
        const settled = yield* reconcileClaim(claimedRow);
        if (settled.status === "applied") return yield* finish(proposalId);
        yield* saved(publish, proposalId);
        if (settled.status === "stale") return yield* reject(proposalId, "stale");
        return yield* reject(proposalId, "write_failed");
      }
      const committed = yield* transition(
        proposalId,
        "applying",
        "applied",
        null,
        claimedRow.claimRevision,
      ).pipe(Effect.exit);
      if (Exit.isSuccess(committed) && committed.value) return yield* finish(proposalId);
      const settled = yield* reconcileClaim(claimedRow);
      if (settled.status === "applied") return yield* finish(proposalId);
      yield* saved(publish, proposalId);
      if (settled.status === "stale") return yield* reject(proposalId, "stale");
      if (Exit.isSuccess(committed) && !committed.value && settled.status === "applying") {
        return yield* reject(proposalId, "not_pending");
      }
      return yield* reject(proposalId, "write_failed");
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          liveClaims.delete(proposalId);
        }),
      ),
    );
  });

  const review = Effect.fn("DraftProposalStore.review")(function* (
    input: DraftProposalReviewInput,
  ) {
    let row = yield* saved(loadProposal(input.proposalId), input.proposalId);
    if (row === undefined) return yield* reject(input.proposalId, "not_found");
    if (row.status === "applying") {
      if (liveClaims.has(input.proposalId)) return yield* reject(input.proposalId, "not_pending");
      row = yield* reconcileClaim(row);
      if (row.status === "applied") return yield* finish(input.proposalId);
      yield* saved(publish, input.proposalId);
      if (row.status === "stale" && input.decision === "apply") {
        return yield* reject(input.proposalId, "stale");
      }
      if (row.status === "applying") return yield* reject(input.proposalId, "write_failed");
    }
    if (input.decision === "reject" && (row.status === "pending" || row.status === "stale")) {
      const rejected = yield* saved(
        transition(input.proposalId, row.status, "rejected", null, row.claimRevision),
        input.proposalId,
      );
      if (!rejected) return yield* reject(input.proposalId, "not_pending");
      return yield* finish(input.proposalId);
    }
    if (row.status !== "pending") return yield* reject(input.proposalId, "not_pending");
    return yield* applyPending(row);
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
    submitTaskReviewInTx: Effect.fn("DraftProposalStore.submitTaskReviewInTx")((scope, changes) =>
      saved(taskReviews.submitInTx(scope, changes)),
    ),
    publishTaskReviewSnapshot: Effect.fn("DraftProposalStore.publishTaskReviewSnapshot")(() =>
      saved(publish).pipe(Effect.asVoid),
    ),
    readTaskReview: Effect.fn("DraftProposalStore.readTaskReview")(function* (reviewId: string) {
      const review = yield* saved(taskReviews.readById(reviewId), reviewId);
      if (!review) return yield* reject(reviewId, "not_found");
      return review;
    }),
    review,
  });
});

export const layer = Layer.effect(DraftProposalStore, make(false));

// Only the real Host startup composition, after acquiring lifetime ownership.
export const layerOwnedStartup = Layer.effect(DraftProposalStore, make(true));
