// @effect-diagnostics nodeBuiltinImport:off -- synthetic immutable file-review metadata fixture.
import * as NodeCrypto from "node:crypto";
import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";
import { makeDraftTaskReviews } from "../../../../src/workspace/files/leases/draftTaskReviewStore.ts";
import { WorkspaceFileSystem } from "../../../../src/workspace/files/fs/WorkspaceFileSystem.ts";

const at = "2027-01-01T00:00:00.000Z";
const decidedAt = "2027-01-01T00:01:00.000Z";
const attemptedAt = "2027-01-01T00:01:01.000Z";
const finishedAt = "2027-01-01T00:01:02.000Z";
const digest = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");

// No actual workspace access or writer is used: only previously frozen bounded rows.
const layer = Layer.mergeAll(
  NodeSqliteClient.layer({ filename: ":memory:" }),
  Layer.mock(WorkspaceFileSystem)({}),
);
const seedReview = Effect.fn("DraftTaskReviewTest.seedReview")(function* (
  environmentId: EnvironmentId,
  reviewId: string,
  createdAt = at,
) {
  const sql = yield* SqlClient.SqlClient;
  const files = ["one", "two"].map((name) => {
    const baseContents = "base";
    const content = `${reviewId} ${name} proposed`;
    return {
      proposalId: reviewId + "-" + name,
      relativePath: name + ".txt",
      baseDigest: digest(baseContents),
      resultDigest: digest(content),
      baseContents,
      content,
    };
  });
  const manifest = {
    reviewId,
    environmentId,
    runId: reviewId + "-run",
    threadId: "review-thread",
    bindingId: "review-binding",
    bindingGeneration: 1,
    conversationId: "review-conversation",
    botId: "review-bot",
    authorLabel: "Fixture Bot",
    projectId: "review-project",
    cwd: "/fixture",
    rootIdentity: { device: "fixture-device", inode: "fixture-inode", birthtime: null },
    grantRevision: 1,
    createdAt,
    status: "proposed",
    files: files.map(({ content: _content, ...file }) => file),
  };
  const manifestJson = JSON.stringify(manifest);
  const manifestDigest = digest(manifestJson);
  yield* sql`INSERT INTO exodus_file_task_reviews
    (review_id,environment_id,origin_run_id,manifest_json,manifest_digest,created_at)
    VALUES(${reviewId},${environmentId},${manifest.runId},${manifestJson},${manifestDigest},${createdAt})`;
  for (const file of files) {
    yield* sql`INSERT INTO exodus_draft_proposals
      (proposal_id,environment_id,resource_kind,project_id,relative_path,cwd,base_digest,content,author_kind,author_bot_id,author_label,status,created_at,updated_at,task_review_id)
      VALUES(${file.proposalId},${environmentId},'workspace_file',${manifest.projectId},${file.relativePath},${manifest.cwd},${file.baseDigest},${file.content},'bot',${manifest.botId},${manifest.authorLabel},'pending',${createdAt},${createdAt},${reviewId})`;
  }
  return { reviewId, manifestDigest, files };
});

type SeedReview = Effect.Success<ReturnType<typeof seedReview>>;

const insertReceipt = Effect.fn("DraftTaskReviewTest.insertReceipt")(function* (
  review: SeedReview,
  receipt: {
    readonly decision: "apply" | "reject";
    readonly state: "processing" | "settled";
    readonly stopReason: string | null;
    readonly outcomes: ReadonlyArray<unknown>;
  },
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO exodus_file_task_review_decisions
    (review_id,request_id,manifest_digest,decision,human_session_id,human_subject,decided_at,state,progress_version,outcomes_json,stop_reason,updated_at)
    VALUES(${review.reviewId},${review.reviewId + "-request"},${review.manifestDigest},${receipt.decision},
      'fixture-private-session','fixture-private-subject',${decidedAt},${receipt.state},1,
      ${JSON.stringify(receipt.outcomes)},${receipt.stopReason},${finishedAt})`;
});

const untouched = (file: SeedReview["files"][number]) => ({
  proposalId: file.proposalId,
  status: "not_attempted",
});
const applied = (file: SeedReview["files"][number]) => ({
  proposalId: file.proposalId,
  status: "applied",
  attemptedAt,
  finishedAt,
  writtenRevision: {
    digest: file.resultDigest,
    mtimeNs: "123",
    byteSize: new TextEncoder().encode(file.content).byteLength,
  },
});

it.effect("reads one omitted review without broadening the selected environment", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    const files = yield* WorkspaceFileSystem;
    const environmentId = EnvironmentId.make("review-local");
    const reviews = makeDraftTaskReviews(sql, files, environmentId);
    const old = yield* seedReview(environmentId, "old-review");
    for (const index of [1, 2, 3, 4])
      yield* seedReview(environmentId, "new-" + index, at.replace(".000Z", ".00" + index + "Z"));
    const foreign = yield* seedReview(EnvironmentId.make("review-other"), "other-review");
    const recent = yield* reviews.loadRecent();
    expect(recent.taskReviews).toHaveLength(4);
    expect(recent.taskReviewOmittedCount).toBe(1);
    expect(recent.taskReviews?.map((review) => review.reviewId)).not.toContain(old.reviewId);
    const selected = yield* reviews.readById(old.reviewId);
    expect(selected).toMatchObject({ reviewId: old.reviewId, files: old.files, receipt: null });
    expect(yield* reviews.readById(foreign.reviewId)).toBeUndefined();
    expect(yield* reviews.readById("absent-review")).toBeUndefined();
  }).pipe(Effect.provide(layer)),
);

it.effect("projects only consistent exact ordered receipt outcomes, including uncertainty", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    const files = yield* WorkspaceFileSystem;
    const environmentId = EnvironmentId.make("review-local");
    const reviews = makeDraftTaskReviews(sql, files, environmentId);

    const rejected = yield* seedReview(environmentId, "rejected");
    yield* insertReceipt(rejected, {
      decision: "reject",
      state: "settled",
      stopReason: null,
      outcomes: rejected.files.map(untouched),
    });
    expect((yield* reviews.readById(rejected.reviewId))?.receipt).toMatchObject({
      decision: "reject",
      state: "settled",
      outcomes: rejected.files.map(untouched),
      stopReason: null,
    });

    const preflight = yield* seedReview(environmentId, "preflight-stopped");
    yield* insertReceipt(preflight, {
      decision: "apply",
      state: "settled",
      stopReason: "preflight_stale",
      outcomes: preflight.files.map(untouched),
    });
    expect((yield* reviews.readById(preflight.reviewId))?.receipt).toMatchObject({
      stopReason: "preflight_stale",
      outcomes: preflight.files.map(untouched),
    });

    const complete = yield* seedReview(environmentId, "complete-receipt");
    yield* insertReceipt(complete, {
      decision: "apply",
      state: "settled",
      stopReason: null,
      outcomes: complete.files.map(applied),
    });
    expect((yield* reviews.readById(complete.reviewId))?.receipt).toMatchObject({
      state: "settled",
      stopReason: null,
      outcomes: complete.files.map(applied),
    });

    const active = yield* seedReview(environmentId, "active");
    yield* insertReceipt(active, {
      decision: "apply",
      state: "processing",
      stopReason: null,
      outcomes: [
        { proposalId: active.files[0]!.proposalId, status: "applying", attemptedAt },
        untouched(active.files[1]!),
      ],
    });
    expect((yield* reviews.readById(active.reviewId))?.receipt).toMatchObject({
      state: "processing",
      outcomes: [{ status: "applying" }, { status: "not_attempted" }],
    });

    const uncertain = yield* seedReview(environmentId, "uncertain");
    yield* insertReceipt(uncertain, {
      decision: "apply",
      state: "settled",
      stopReason: "unknown",
      outcomes: [
        applied(uncertain.files[0]!),
        { proposalId: uncertain.files[1]!.proposalId, status: "unknown", attemptedAt, finishedAt },
      ],
    });
    const receipt = (yield* reviews.readById(uncertain.reviewId))?.receipt;
    expect(receipt).toMatchObject({
      reviewId: uncertain.reviewId,
      manifestDigest: uncertain.manifestDigest,
      decision: "apply",
      state: "settled",
      outcomes: [{ status: "applied" }, { status: "unknown" }],
      stopReason: "unknown",
    });
    expect(JSON.stringify(receipt)).not.toContain("fixture-private");

    for (const bad of [
      "order",
      "missing",
      "applying-settled",
      "missing-writer",
      "wrong-revision",
      "preflight",
    ] as const) {
      const review = yield* seedReview(environmentId, bad);
      const first = review.files[0]!;
      const second = review.files[1]!;
      const outcomes =
        bad === "order"
          ? [untouched(second), untouched(first)]
          : bad === "missing"
            ? [untouched(first)]
            : bad === "applying-settled"
              ? [
                  { proposalId: first.proposalId, status: "applying", attemptedAt },
                  untouched(second),
                ]
              : bad === "missing-writer"
                ? [
                    { proposalId: first.proposalId, status: "applied", attemptedAt, finishedAt },
                    untouched(second),
                  ]
                : bad === "wrong-revision"
                  ? [
                      {
                        ...applied(first),
                        writtenRevision: {
                          ...applied(first).writtenRevision,
                          digest: "a".repeat(64),
                        },
                      },
                      untouched(second),
                    ]
                  : [applied(first), untouched(second)];
      yield* insertReceipt(review, {
        decision: "apply",
        state: "settled",
        stopReason: bad === "preflight" ? "preflight_stale" : "interrupted",
        outcomes,
      });
      expect(yield* reviews.readById(review.reviewId), bad).toBeUndefined();
    }
    const inconsistent = yield* seedReview(environmentId, "changed-child");
    yield* sql`UPDATE exodus_draft_proposals SET status='applied' WHERE proposal_id=${inconsistent.files[0]!.proposalId}`;
    expect(yield* reviews.readById(inconsistent.reviewId)).toBeUndefined();
  }).pipe(Effect.provide(layer)),
);
