import { workerEventEvidenceInTx } from "./workerEventEvidence.ts";
import {
  hasActiveProjectGrantInTx,
  hasNoRevokedProjectGrantInTx,
} from "../../access/project-grants/ProjectGrants.ts";
import {
  EventId,
  Revision,
  SourceId,
  type MessageId,
  type RunId,
  type ThreadId,
  type BotId,
  type ObservationRuleId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { ExecutionDisclosureRef } from "@exodus/contracts/execution";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import type { SourceAuthor, SourceRef, SourceRevisionRef } from "@exodus/contracts/source";
import type { StartWorkerPayload, WorkAttempt, WorkItem, WorkOrigin } from "@exodus/contracts/work";
import { decodeReadOnlyText } from "@exodus/shared/filePreview";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import type {
  SourceAuthorization,
  SourceReadAuthorizationOptions,
} from "../../access/disclosure/SourceAuthorization.ts";
import {
  isPinnedPrivateSourceLiveInTx,
  verifyLiveSourceDisclosureInTx,
} from "../../access/disclosure/sourceDisclosureStore.ts";
import {
  readExecutionSnapshot,
  type ExecutionSnapshotAdmission,
} from "../../execution/binding/executionSnapshots.ts";
import * as DomainEvents from "../../platform/sqlite/DomainEvents.ts";
import { mainMessageDigest } from "../../source/reader/mainMessageSources.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { createFormalSource } from "../../source/reader/sourceStore.ts";
import { PROJECT_READ_FILE_MAX_BYTES } from "../../workspace/files/fs/io/WorkspaceFileReader.ts";
import { WorkspaceFileSystem } from "../../workspace/files/fs/WorkspaceFileSystem.ts";
import { readWorkAttemptByChildThreadInTx, readWorkItemInTx } from "../item/workStore.ts";
import { assessWorkerCompletion } from "./workCompletion.ts";

const denied = { _tag: "permission_denied" } as const;

export interface WorkResultAutomationReportInput {
  readonly workItem: WorkItem;
  readonly attempt: WorkAttempt | undefined;
  readonly result: SourceRevisionRef;
  readonly bodyText: string;
  readonly now: string;
}

export class WorkResultAutomationReportParticipant extends Context.Reference<{
  readonly deliverForAutomationWorkInTx?: (
    input: WorkResultAutomationReportInput,
  ) => Effect.Effect<
    ReadonlyArray<DomainProjectionChange>,
    SqlError | Schema.SchemaError,
    SqlClient.SqlClient
  >;
}>("@exodus/server/work/result/workResultPublication/WorkResultAutomationReportParticipant", {
  defaultValue: () => ({}),
}) {}

export const hasActiveRoomMembership = Effect.fn("WorkResultPublication.hasRoomMember")(function* (
  roomId: string,
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [member] = yield* sql`
    SELECT 1 FROM exodus_room_members
    WHERE room_id = ${roomId} AND bot_id = ${botId} AND status = 'active'
    LIMIT 1
  `;
  return member !== undefined;
});

export const verifyPinnedDisclosureInTx = Effect.fn("WorkResultPublication.verifyPinnedDisclosure")(
  function* (
    pinned: ExecutionDisclosureRef,
    targetBotId: BotId,
    ruleId: ObservationRuleId | null,
    now: string,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ readonly ruleId: string | null }>`
      SELECT rule_id AS ruleId FROM exodus_source_disclosure_grants
      WHERE disclosure_id = ${pinned.disclosureId}
        AND target_bot_id = ${targetBotId}
        AND revision = ${pinned.revision}
        AND source_id IS ${pinned.sourceId}
        AND source_revision IS ${pinned.sourceRevision}
        AND subscription_id IS ${pinned.subscriptionId}
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > ${now})
      LIMIT 1
    `;
    if (row === undefined) return false;
    if (row.ruleId !== null) {
      if (ruleId !== null && row.ruleId !== ruleId) return false;
      const [rule] = yield* sql<{ readonly status: string }>`
        SELECT status FROM exodus_observation_rules
        WHERE rule_id = ${row.ruleId} AND responsible_bot_id = ${targetBotId}
        LIMIT 1
      `;
      if (rule === undefined || rule.status === "revoked" || rule.status === "unbound") {
        return false;
      }
    }
    return yield* isPinnedPrivateSourceLiveInTx(pinned);
  },
);

export const verifyWorkDependencyDisclosuresLive = Effect.fn(
  "WorkResultPublication.verifyDependencyWork",
)(function* (
  workItemId: WorkItem["workItemId"],
  readerBotId: BotId,
  now: string,
  visited = new Set<string>(),
): Effect.fn.Return<boolean, SqlError, SqlClient.SqlClient> {
  if (visited.has(workItemId)) return false;
  visited.add(workItemId);
  const work = yield* readWorkItemInTx(workItemId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.succeed(null) }),
  );
  if (work === null) return false;
  if (work === undefined || work.currentAttemptId === null) return true;
  const sql = yield* SqlClient.SqlClient;
  const [attempt] = yield* sql<{ readonly executionSnapshotId: string | null }>`
    SELECT execution_snapshot_id AS executionSnapshotId
    FROM exodus_work_attempts WHERE attempt_id = ${work.currentAttemptId} LIMIT 1
  `;
  if (attempt?.executionSnapshotId == null) return true;
  const snapshot = yield* readExecutionSnapshot({
    snapshotId: attempt.executionSnapshotId as never,
  }).pipe(Effect.catchTags({ SchemaError: () => Effect.undefined }));
  if (snapshot === undefined) return false;
  const disclosures = snapshot.disclosures ?? [];
  if (disclosures.length === 0) return true;
  if (
    work.origin.audience.kind === "room" ||
    work.origin.audience.kind === "project" ||
    work.responsibleBotId !== readerBotId
  ) {
    return false;
  }
  for (const pinned of disclosures) {
    if (!(yield* verifyPinnedDisclosureInTx(pinned, readerBotId, null, now))) {
      return false;
    }
  }
  for (const dep of snapshot.sourceDependencies ?? []) {
    const depSource = yield* lookupFormalSource(dep.sourceId).pipe(
      Effect.catchTags({ SchemaError: () => Effect.undefined }),
    );
    if (
      depSource !== undefined &&
      depSource.owner.kind === "restricted_work" &&
      !(yield* verifyWorkDependencyDisclosuresLive(
        depSource.owner.workItemId,
        readerBotId,
        now,
        visited,
      ))
    ) {
      return false;
    }
  }
  return true;
});

const verifyDependencySourceAccess = Effect.fn("WorkResultPublication.verifyDependency")(
  function* (input: {
    readonly workItem: WorkItem;
    readonly source: SourceRef;
    readonly expectedRevision: Revision;
    readonly disclosures: ReadonlyArray<ExecutionDisclosureRef>;
    readonly ruleId: ObservationRuleId | null;
    readonly now: string;
  }) {
    const { workItem, source, expectedRevision, disclosures, ruleId, now } = input;
    if (source.deletedAt !== null || source.revision !== expectedRevision) return false;
    if (
      source.metadata?.location.kind === "project_relative" &&
      !(yield* hasActiveProjectGrantInTx(
        workItem.responsibleBotId,
        source.metadata.location.projectId,
      ))
    ) {
      return false;
    }
    switch (source.owner.kind) {
      case "user_private": {
        if (
          workItem.origin.audience.kind === "room" ||
          workItem.origin.audience.kind === "project"
        ) {
          return false;
        }
        const pinned = disclosures.find((entry) =>
          entry.sourceId !== null && entry.sourceRevision !== null
            ? entry.sourceId === source.sourceId && entry.sourceRevision === source.revision
            : source.locator.kind === "environment_event" &&
              entry.subscriptionId !== null &&
              entry.subscriptionId === source.locator.subscriptionId,
        );
        if (pinned === undefined) return false;
        const verified = yield* verifyLiveSourceDisclosureInTx({
          targetBotId: workItem.responsibleBotId,
          source,
          disclosureId: pinned.disclosureId,
          expectedRevision: pinned.revision,
          requirePinnedMatch: true,
          ...(ruleId === null ? {} : { ruleId }),
          now: now as never,
        });
        return verified.decision === "allow";
      }
      case "bot_private":
        return source.owner.botId === workItem.responsibleBotId;
      case "project":
        if (workItem.projectId !== null && workItem.projectId !== source.owner.projectId) {
          return false;
        }
        return yield* hasActiveProjectGrantInTx(workItem.responsibleBotId, source.owner.projectId);
      case "room":
        return yield* hasActiveRoomMembership(source.owner.roomId, workItem.responsibleBotId);
      case "restricted_work":
        return yield* verifyWorkDependencyDisclosuresLive(
          source.owner.workItemId,
          workItem.responsibleBotId,
          now,
        );
    }
  },
);

export const verifyWorkerSnapshotAccessInTx = Effect.fn(
  "WorkResultPublication.verifySnapshotAccess",
)(function* (input: {
  readonly workItem: WorkItem;
  readonly attempt: Pick<WorkAttempt, "executionSnapshotId">;
  readonly now: string;
}) {
  const { workItem, attempt, now } = input;
  if (workItem.projectId !== null) {
    if (!(yield* hasNoRevokedProjectGrantInTx(workItem.responsibleBotId, workItem.projectId))) {
      return false;
    }
  }
  if (attempt.executionSnapshotId === null) return true;
  const snapshot = yield* readExecutionSnapshot({
    snapshotId: attempt.executionSnapshotId,
  }).pipe(Effect.catchTags({ SchemaError: () => Effect.undefined }));
  if (snapshot === undefined) return false;
  const disclosures = snapshot.disclosures ?? [];
  const wideAudience =
    workItem.origin.audience.kind === "room" || workItem.origin.audience.kind === "project";
  if (disclosures.length > 0 && wideAudience) return false;

  const sql = yield* SqlClient.SqlClient;
  let ruleId: ObservationRuleId | null = null;
  if (workItem.origin.initiator.kind === "automation") {
    const [delivery] = yield* sql<{ readonly ruleId: string | null }>`
      SELECT rule_id AS ruleId FROM exodus_observation_deliveries
      WHERE delivery_id = ${workItem.origin.initiator.deliveryId}
      LIMIT 1
    `;
    ruleId = (delivery?.ruleId ?? null) as ObservationRuleId | null;
  }

  for (const pinned of disclosures) {
    if (!(yield* verifyPinnedDisclosureInTx(pinned, workItem.responsibleBotId, ruleId, now))) {
      return false;
    }
  }
  const deps: ReadonlyArray<SourceRevisionRef> =
    snapshot.sourceDependencies ?? snapshot.explicitSources ?? [];
  for (const dep of deps) {
    const source = yield* lookupFormalSource(dep.sourceId).pipe(
      Effect.catchTags({ SchemaError: () => Effect.undefined }),
    );
    if (
      source === undefined ||
      !(yield* verifyDependencySourceAccess({
        workItem,
        source,
        expectedRevision: dep.revision,
        disclosures,
        ruleId,
        now,
      }))
    ) {
      return false;
    }
  }
  return true;
});

// Call inside the transaction that settles the Attempt. Projection upserts retain the
// row's original insertion order across streaming updates and wall-clock changes.
const verifyAndPublishWorkerArtifactInTx = Effect.fn("WorkResultPublication.verifyArtifact")(
  function* (input: {
    readonly workItem: WorkItem;
    readonly attempt: WorkAttempt;
    readonly snapshot: ExecutionSnapshotAdmission | undefined;
    readonly owner: {
      readonly kind: "restricted_work";
      readonly workItemId: WorkItem["workItemId"];
    };
    readonly author: SourceAuthor;
    readonly now: string;
    readonly path: string;
    readonly expectedDigest: string | undefined;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const filesystem = yield* Effect.serviceOption(WorkspaceFileSystem);
    const { workItem, attempt, snapshot, owner, author, now, path, expectedDigest } = input;
    const projectId = workItem.projectId;
    if (
      projectId === null ||
      snapshot?.projectId !== projectId ||
      Option.isNone(filesystem) ||
      !(yield* hasActiveProjectGrantInTx(workItem.responsibleBotId, projectId))
    ) {
      return null;
    }
    const [binding] = yield* sql`
      SELECT 1 FROM exodus_execution_bindings AS binding
      JOIN exodus_projects AS project ON project.project_id = binding.project_id
      WHERE binding.binding_id = ${attempt.bindingId} AND binding.status = 'valid'
        AND binding.cwd = ${snapshot.workspaceIdentity.cwd}
        AND project.archived_at IS NULL AND project.deleted_at IS NULL
    `;
    if (binding === undefined) return null;
    // Capture the same bounded bytes that are verified. In particular, a BOM is part of
    // the delivered version; text preview normalization or a later path read must not drop it.
    const file = yield* filesystem.value
      .openBoundedBytes({ cwd: snapshot.workspaceIdentity.cwd, relativePath: path })
      .pipe(
        Effect.flatMap((handle) => handle.read(PROJECT_READ_FILE_MAX_BYTES)),
        Effect.option,
      );
    if (Option.isNone(file)) return null;
    const bytes = file.value;
    const decoded = yield* Effect.try({
      try: () => decodeReadOnlyText(bytes, { allowLegacy: false, preserveBOM: true }).text,
      catch: () => undefined,
    }).pipe(Effect.option);
    if (Option.isNone(decoded)) return null;
    const contents = decoded.value;
    if (Buffer.byteLength(contents, "utf8") !== bytes.byteLength) return null;
    const digest = mainMessageDigest(contents);
    if (expectedDigest !== undefined && expectedDigest !== digest) return null;
    const artifactId = `${attempt.attemptId}:${path}`;
    const sourceId = SourceId.make(`worker-artifact:${artifactId}`);
    const revision = Revision.make(1);
    yield* createFormalSource(
      {
        sourceId,
        revision,
        digest,
        owner,
        author,
        locator: { kind: "work_artifact", workItemId: workItem.workItemId, artifactId },
        metadata: {
          resourceKind: "artifact",
          mimeType: "text/plain",
          byteSize: bytes.byteLength,
          location: { kind: "project_relative", projectId, relativePath: path },
        },
        publicationStatus: "committed",
        createdAt: now,
      },
      workItem.currentAttemptId === attempt.attemptId &&
        (workItem.status === "open" ||
          workItem.status === "running" ||
          workItem.status === "waiting")
        ? contents
        : undefined,
    );
    return { sourceId, revision };
  },
);

const deliverAutomationWorkResultInTx = Effect.fn(
  "WorkResultPublication.deliverAutomationWorkResultInTx",
)(function* (input: {
  readonly sql: SqlClient.SqlClient;
  readonly workItem: WorkItem;
  readonly attempt: WorkAttempt;
  readonly artifacts: WorkItem["artifacts"];
  readonly result: { readonly sourceId: SourceId; readonly revision: Revision };
  readonly bodyText: string;
  readonly now: string;
}) {
  const { sql, workItem, attempt, artifacts, result, bodyText, now } = input;
  const liveWorkItem = yield* readWorkItemInTx(workItem.workItemId);
  const isCurrentActiveAttempt =
    attempt.workItemId === workItem.workItemId &&
    workItem.status !== "cancelled" &&
    workItem.status !== "rejected" &&
    workItem.status !== "completed" &&
    workItem.currentAttemptId === attempt.attemptId &&
    liveWorkItem !== undefined &&
    liveWorkItem.status !== "cancelled" &&
    liveWorkItem.status !== "rejected" &&
    liveWorkItem.status !== "completed" &&
    liveWorkItem.currentAttemptId === attempt.attemptId;
  if (!isCurrentActiveAttempt) return;
  const participant = yield* WorkResultAutomationReportParticipant;
  if (participant.deliverForAutomationWorkInTx === undefined) return;
  const mergedArtifacts =
    artifacts.length === 0
      ? liveWorkItem.artifacts
      : [
          ...liveWorkItem.artifacts,
          ...artifacts.filter(
            (artifact) =>
              !liveWorkItem.artifacts.some(
                (existing) =>
                  existing.sourceId === artifact.sourceId &&
                  existing.revision === artifact.revision,
              ),
          ),
        ];
  const changes = yield* participant.deliverForAutomationWorkInTx({
    workItem:
      artifacts.length === 0 ? liveWorkItem : { ...liveWorkItem, artifacts: mergedArtifacts },
    attempt,
    result,
    bodyText,
    now,
  });
  if (changes.length > 0) {
    yield* DomainEvents.append(
      sql,
      changes.map((change) => ({
        eventId: EventId.make(uuidV4Unsafe()),
        requestId: null,
        occurredAt: now,
        change,
      })),
    );
  }
});

export const settleWorkerResultInTx = Effect.fn("WorkResultPublication.settle")(function* (
  threadId: ThreadId,
  workItem: WorkItem,
  runId: RunId,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [message] = yield* sql<{ id: MessageId; text: string }>`
      SELECT message_id AS id, json_extract(payload_json, '$.text') AS text
      FROM exodus_messages
      WHERE run_id = ${runId} AND thread_id = ${threadId} AND role = 'assistant'
        AND streaming = 0 AND length(trim(json_extract(payload_json, '$.text'))) > 0
      ORDER BY rowid DESC LIMIT 1
    `;
  const unpublished = {
    result: null,
    artifacts: [] as const,
    outcome: "failed" as const,
    failureReason: "Worker ended without a publishable result.",
  };
  if (message === undefined) return unpublished;
  const attempt = yield* readWorkAttemptByChildThreadInTx(threadId);
  if (
    attempt === undefined ||
    attempt.workItemId !== workItem.workItemId ||
    !(yield* verifyWorkerSnapshotAccessInTx({
      workItem,
      attempt,
      now: DateTime.formatIso(yield* DateTime.now),
    }))
  ) {
    return unpublished;
  }
  const author: SourceAuthor = {
    kind: "worker",
    attemptId: attempt.attemptId,
    responsibleBotId: workItem.responsibleBotId,
    dispatchedByBotId:
      workItem.origin.initiator.kind === "bot" ? workItem.origin.initiator.botId : null,
  };
  const snapshot =
    attempt.executionSnapshotId === null
      ? undefined
      : yield* readExecutionSnapshot({ snapshotId: attempt.executionSnapshotId });
  const owner = { kind: "restricted_work", workItemId: workItem.workItemId } as const;
  const assessment = yield* assessWorkerCompletion({
    text: message.text,
    eventEvidence:
      workItem.origin.initiator.kind === "automation"
        ? yield* workerEventEvidenceInTx(
            workItem.origin.initiator.deliveryId,
            attempt.attemptId,
            threadId,
          )
        : undefined,
    required: snapshot?.workerRequiredArtifacts ?? [],
    verifyArtifact: (path, expectedDigest) =>
      verifyAndPublishWorkerArtifactInTx({
        workItem,
        attempt,
        snapshot,
        owner,
        author,
        now,
        path,
        expectedDigest,
      }),
  });
  const sourceId = SourceId.make(`worker-result:${message.id}`);
  const revision = Revision.make(1);
  yield* createFormalSource({
    sourceId,
    revision,
    digest: mainMessageDigest(message.text),
    owner,
    locator: { kind: "thread_message", threadId, messageId: message.id },
    author,
    publicationStatus: "committed",
    createdAt: now,
  });
  if (assessment.outcome === "completed" && workItem.origin.initiator.kind === "automation") {
    yield* deliverAutomationWorkResultInTx({
      sql,
      workItem,
      attempt,
      artifacts: assessment.artifacts,
      result: { sourceId, revision },
      bodyText: message.text,
      now,
    });
  }
  return { result: { sourceId, revision }, ...assessment };
});

export const publishCompletedWorkResultInTx = Effect.fn("WorkResultPublication.publish")(function* (
  threadId: ThreadId,
  workItem: WorkItem,
  runId: RunId,
  now: string,
) {
  return (yield* settleWorkerResultInTx(threadId, workItem, runId, now)).result;
});

const hasPinnedWorkDisclosures = Effect.fn("WorkResultPublication.hasPinnedWorkDisclosures")(
  function* (workItemId: WorkItem["workItemId"]) {
    const work = yield* readWorkItemInTx(workItemId).pipe(
      Effect.catchTags({ SchemaError: () => Effect.fail(denied) }),
    );
    if (work?.currentAttemptId == null) return false;
    const sql = yield* SqlClient.SqlClient;
    const [attempt] = yield* sql<{ readonly snapshotId: string | null }>`
      SELECT execution_snapshot_id AS snapshotId FROM exodus_work_attempts
      WHERE attempt_id = ${work.currentAttemptId} LIMIT 1
    `;
    if (attempt?.snapshotId == null) return false;
    const snap = yield* readExecutionSnapshot({ snapshotId: attempt.snapshotId as never }).pipe(
      Effect.catchTags({ SchemaError: () => Effect.fail(denied) }),
    );
    return (snap?.disclosures?.length ?? 0) > 0;
  },
);

export const verifyWorkerExplicitSources = Effect.fn("WorkerAdmission.verifyExplicitSources")(
  function* (resolvedAudience: WorkOrigin["audience"], payload: StartWorkerPayload) {
    if (resolvedAudience.kind !== "room" && resolvedAudience.kind !== "project") return;
    for (const ref of payload.explicitSources ?? []) {
      const source = yield* lookupFormalSource(ref.sourceId).pipe(
        Effect.catchTags({ SchemaError: () => Effect.undefined }),
      );
      if (source?.owner.kind === "user_private") return yield* Effect.fail(denied);
    }
  },
);

export const validateAndPinWorkerSources = Effect.fn("WorkResultPublication.validateSources")(
  function* (input: {
    readonly sources: ReadonlyArray<SourceRevisionRef>;
    readonly automationAdmission?: SourceReadAuthorizationOptions["automationAdmission"];
    readonly origin: ExecutionCallerContext | null;
    readonly binding: ExecutionCallerContext;
    readonly audience: WorkOrigin["audience"];
    readonly automationDisclosures: ReadonlyArray<ExecutionDisclosureRef> | undefined;
    readonly authorization: SourceAuthorization["Service"];
  }) {
    const sql = yield* SqlClient.SqlClient;
    const wideAudience = input.audience.kind === "room" || input.audience.kind === "project";
    const pinnedById = new Map<string, ExecutionDisclosureRef>();
    const now = DateTime.formatIso(yield* DateTime.now);

    let automationRuleId: ObservationRuleId | undefined;
    if (input.automationAdmission !== undefined) {
      const [delivery] = yield* sql<{ readonly ruleId: string | null }>`
        SELECT rule_id AS ruleId FROM exodus_observation_deliveries
        WHERE delivery_id = ${input.automationAdmission.deliveryId}
        LIMIT 1
      `;
      if (delivery?.ruleId != null) automationRuleId = delivery.ruleId as ObservationRuleId;
    }

    for (const prePinned of input.automationDisclosures ?? []) {
      if (wideAudience || input.origin?.kind === "room_member") {
        return yield* Effect.fail(denied);
      }
      if (
        !(yield* verifyPinnedDisclosureInTx(
          prePinned,
          input.binding.botId,
          automationRuleId ?? null,
          now,
        ))
      ) {
        return yield* Effect.fail(denied);
      }
      pinnedById.set(prePinned.disclosureId, prePinned);
    }

    for (const ref of input.sources) {
      const source = yield* lookupFormalSource(ref.sourceId).pipe(
        Effect.catchTags({ SchemaError: () => Effect.fail(denied) }),
      );
      if (source === undefined || source.revision !== ref.revision || source.deletedAt !== null) {
        return yield* Effect.fail(denied);
      }
      if (source.owner.kind === "user_private") {
        if (wideAudience || input.origin?.kind === "room_member") {
          return yield* Effect.fail(denied);
        }
        const verified = yield* verifyLiveSourceDisclosureInTx({
          targetBotId: input.binding.botId,
          source,
          ...(automationRuleId === undefined ? {} : { ruleId: automationRuleId }),
          now: now as never,
        });
        if (verified.decision !== "allow") return yield* Effect.fail(denied);
        if (input.origin !== null && input.origin.botId !== input.binding.botId) {
          const originVerified = yield* verifyLiveSourceDisclosureInTx({
            targetBotId: input.origin.botId,
            source,
            now: now as never,
          });
          if (originVerified.decision !== "allow") return yield* Effect.fail(denied);
        }
        const { disclosure } = verified;
        pinnedById.set(disclosure.disclosureId, {
          disclosureId: disclosure.disclosureId,
          sourceId: disclosure.sourceId,
          sourceRevision: disclosure.sourceRevision,
          subscriptionId: disclosure.subscriptionId,
          expiresAt: disclosure.expiresAt,
          revision: disclosure.revision,
        });
        continue;
      }
      if (
        source.owner.kind === "restricted_work" &&
        wideAudience &&
        (yield* hasPinnedWorkDisclosures(source.owner.workItemId))
      ) {
        return yield* Effect.fail(denied);
      }
      if (
        (input.origin !== null &&
          (yield* input.authorization.authorizeSourceRead(input.origin, source)).decision !==
            "allow") ||
        (yield* input.authorization.authorizeSourceRead(
          input.binding,
          source,
          input.automationAdmission === undefined
            ? undefined
            : { automationAdmission: input.automationAdmission },
        )).decision !== "allow"
      ) {
        return yield* Effect.fail(denied);
      }
    }
    return [...pinnedById.values()];
  },
);
