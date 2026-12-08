import { EventId, RequestId, type BotId } from "@exodus/contracts/protocol/identity";
import {
  BotArchiveCommand,
  BotDeletionJob,
  BotDeletionStep,
  BotPermanentDeleteCommand,
  BotPermanentDeletePayload,
  BotRestoreCommand,
  BotResumeDeletionCleanupCommand,
  BotResumeDeletionCleanupPayload,
  type BotDeletionJobId,
  type BotDeletionJobProgress,
  type BotArchiveImpact,
  type LifecycleCommand,
} from "@exodus/contracts/bot";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
} from "@exodus/contracts/protocol/command";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import { tombstoneLiveFormalSources } from "../../source/reader/sourceStore.ts";
import type { OrchestrationEventStoreError } from "../../platform/sqlite/Errors.ts";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { PersonaDocuments } from "../persona/storage/PersonaDocuments.ts";
import { RichContentService } from "../../content/rich/richContentService.ts";
import { BotLifecycleParticipants } from "./botLifecycleParticipants.ts";
import {
  BotLifecycleTargetError,
  applyArchiveBotCommand,
  applyRestoreBotCommand,
  botChange,
  inspectArchiveImpactInTx,
  mapLifecycleError,
  type BotLifecycleError,
} from "./archiveLifecycle.ts";
import {
  checkedAttachmentConfig,
  deleteAttachmentsAndAvatar,
  deleteBotSnapshotsInTx,
  deletePrivateSessions,
  stopActiveRuns,
} from "./deletionResources.ts";
import {
  finalizeDeletionBotInTx,
  finishDeletionStepInTx,
  listDeletionStepsForJobInTx,
  listIncompleteDeletionJobsInTx,
  readDeletionJobInTx,
  startDeletionStepInTx,
} from "./lifecycleStore.ts";
import { establishDeletionBarrierInTx } from "./permanentDeletion.ts";

const DeletionProgress = Schema.Struct({
  job: BotDeletionJob,
  steps: Schema.Array(BotDeletionStep),
});
type DeletionProgress = typeof DeletionProgress.Type;
type DeletionProgressError = SqlError | OrchestrationEventStoreError;

const decodeDelete = Schema.decodeUnknownEffect(BotPermanentDeletePayload);
const decodeResume = Schema.decodeUnknownEffect(BotResumeDeletionCleanupPayload);
const decodeProgress = Schema.decodeUnknownEffect(DeletionProgress);

const unavailable = { _tag: "configuration_unavailable" } as const;

export type LifecycleCommandTag = LifecycleCommand["command"];

export class LifecycleService extends Context.Service<
  LifecycleService,
  {
    readonly inspectArchiveImpact: (
      botId: BotId,
    ) => Effect.Effect<BotArchiveImpact, BotLifecycleError | SqlError>;
    readonly getDeletionJobProgress: (
      target: { readonly botId: BotId } | { readonly jobId: BotDeletionJobId },
    ) => Effect.Effect<BotDeletionJobProgress | null, SqlError>;
    readonly dispatch: <K extends LifecycleCommandTag>(
      envelope: CommandEnvelope<K>,
    ) => Effect.Effect<CommandReceipt<K>, CommandError>;
    readonly runDeletionJob: (
      jobId: BotDeletionJobId,
    ) => Effect.Effect<DeletionProgress | undefined, DeletionProgressError>;
    readonly resumeIncompleteDeletionJobs: () => Effect.Effect<
      ReadonlyArray<DeletionProgress>,
      DeletionProgressError
    >;
  }
>()("@exodus/server/bot/lifecycle/lifecycleService") {}

const applyPermanentDeleteCommand = Effect.fn("ExodusLifecycleCommands.permanentDelete")(function* (
  envelope: CommandEnvelope<typeof BotPermanentDeleteCommand>,
) {
  const payload = yield* decodeDelete(envelope.payload).pipe(Effect.mapError(() => unavailable));
  const { result, changes } = yield* establishDeletionBarrierInTx({
    botId: payload.botId,
    successorMainBotId: payload.successorMainBotId ?? null,
    expectedVersion: payload.expectedVersion ?? null,
  }).pipe(Effect.mapError(mapLifecycleError));
  return { value: result, changes, effects: [] as const };
});

const applyResumeDeletionCommand = Effect.fn("ExodusLifecycleCommands.resumeDeletion")(function* (
  envelope: CommandEnvelope<typeof BotResumeDeletionCleanupCommand>,
) {
  const { botId, jobId } = yield* decodeResume(envelope.payload).pipe(
    Effect.mapError(() => unavailable),
  );
  const job = yield* readDeletionJobInTx(jobId == null ? { botId } : { jobId });
  if (job === undefined || job.botId !== botId) {
    return yield* Effect.fail(
      mapLifecycleError(new BotLifecycleTargetError({ botId, reason: "deletion_job_not_found" })),
    );
  }
  return {
    value: { job, steps: yield* listDeletionStepsForJobInTx(job.jobId) },
    changes: [] as const,
    effects: [] as const,
  };
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const admission = yield* CommandAdmission;
  const persona = yield* PersonaDocuments;
  const richContent = yield* RichContentService;
  const participants = yield* BotLifecycleParticipants;
  const jobs = yield* KeyedLock.make<BotDeletionJobId>();
  const provideSql = Effect.provideService(SqlClient.SqlClient, sql);
  const provideParticipants = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, BotLifecycleParticipants, participants);

  const deletePersona = (botId: BotId) =>
    persona.deleteBotPersona(botId).pipe(Effect.andThen(persona.gcUnreferencedFiles()), provideSql);

  const runStep = Effect.fn("ExodusLifecycle.runDeletionStep")(function* (
    job: BotDeletionJob,
    step: Exclude<BotDeletionStep["stepKind"], "finalize_tombstone">,
  ) {
    switch (step) {
      case "stop_active_runs":
        yield* stopActiveRuns(job);
        return;
      case "cleanup_observation_rules":
        yield* participants.onDeleteInTx.cleanupObservations(job.botId).pipe(provideSql);
        yield* events.notifyExodusCommitted;
        return;
      case "cleanup_rich_content": {
        const config = yield* checkedAttachmentConfig();
        const cleanup = yield* richContent
          .cleanupForBot(job.botId)
          .pipe(Effect.provideService(ServerConfig, config));
        const deletedAt = DateTime.formatIso(yield* DateTime.now);
        for (const attachmentId of cleanup.deletedAttachmentIds) {
          yield* tombstoneLiveFormalSources({ deletedAt, attachmentId }).pipe(provideSql);
        }
        return;
      }
      case "cleanup_persona":
        yield* deletePersona(job.botId);
        return;
      case "cleanup_private_sessions":
        yield* deletePrivateSessions(job);
        return;
      case "cleanup_attachments_and_avatar":
        yield* deleteAttachmentsAndAvatar(job.botId);
        return;
      case "cleanup_execution_snapshots":
        yield* sql.withTransaction(deleteBotSnapshotsInTx(job.botId)).pipe(provideSql);
        // Execution snapshots, including Room turns, pin persona revisions until this step.
        yield* deletePersona(job.botId);
        return;
    }
  });

  const cleanupContext = yield* Effect.context<Effect.Services<ReturnType<typeof runStep>>>();

  const finishStep = Effect.fn("ExodusLifecycle.finishDeletionStep")(function* (
    job: BotDeletionJob,
    step: BotDeletionStep["stepKind"],
    error: string | null,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const finalized = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          if (step === "finalize_tombstone" && error === null) {
            const bot = yield* finalizeDeletionBotInTx(job.botId, now);
            if (bot === undefined) return yield* Effect.die("Deletion job has no deleting Bot");
            yield* events.appendExodusEvents([
              {
                eventId: EventId.make(uuidV4Unsafe()),
                requestId: RequestId.make(job.jobId),
                occurredAt: now,
                change: botChange(bot),
              },
            ]);
          }
          yield* finishDeletionStepInTx(job.jobId, step, now, error);
          return step === "finalize_tombstone" && error === null;
        }),
      )
      .pipe(provideSql);
    if (finalized) yield* events.notifyExodusCommitted;
  });

  const processStep = Effect.fn("ExodusLifecycle.processDeletionStep")(function* (
    job: BotDeletionJob,
    step: BotDeletionStep["stepKind"],
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql.withTransaction(startDeletionStepInTx(job.jobId, step, now)).pipe(provideSql);
    const completion =
      step === "finalize_tombstone"
        ? finishStep(job, step, null)
        : runStep(job, step).pipe(
            provideParticipants,
            Effect.provideContext(cleanupContext),
            Effect.andThen(finishStep(job, step, null)),
          );
    return yield* Effect.matchCauseEffect(completion, {
      onSuccess: () => Effect.succeed(true),
      onFailure: (cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : finishStep(job, step, Cause.pretty(cause)).pipe(Effect.as(false)),
    });
  });

  const runDeletionJob = Effect.fn("ExodusLifecycle.runDeletionJob")(function* (
    jobId: BotDeletionJobId,
  ) {
    return yield* jobs
      .withLock(
        jobId,
        Effect.gen(function* () {
          const job = yield* readDeletionJobInTx({ jobId });
          if (job === undefined) return undefined;
          const steps = yield* listDeletionStepsForJobInTx(jobId);
          if (job.status === "completed") return { job, steps };
          for (const step of steps) {
            if (step.status !== "completed" && !(yield* processStep(job, step.stepKind))) break;
          }
          const current = yield* readDeletionJobInTx({ jobId });
          if (current === undefined) return yield* Effect.die("Deletion job disappeared");
          return { job: current, steps: yield* listDeletionStepsForJobInTx(jobId) };
        }),
      )
      .pipe(provideSql);
  });

  const resumeIncompleteDeletionJobs = Effect.fn("ExodusLifecycle.resumeIncompleteDeletionJobs")(
    function* () {
      const incomplete = yield* listIncompleteDeletionJobsInTx().pipe(provideSql);
      const resumed = yield* Effect.forEach(incomplete, (job) => runDeletionJob(job.jobId));
      return resumed.filter((progress) => progress !== undefined);
    },
  );

  const dispatchImpl = Effect.fn("ExodusLifecycle.dispatch")(function* (
    envelope: CommandEnvelope<LifecycleCommandTag>,
  ): Effect.fn.Return<CommandReceipt<LifecycleCommandTag>, CommandError> {
    switch (envelope.command) {
      case BotArchiveCommand:
        return yield* admission.admit(
          envelope,
          applyArchiveBotCommand(envelope).pipe(provideParticipants),
        );
      case BotRestoreCommand:
        return yield* admission.admit(envelope, applyRestoreBotCommand(envelope));
      case BotPermanentDeleteCommand:
      case BotResumeDeletionCleanupCommand: {
        const receipt =
          envelope.command === BotPermanentDeleteCommand
            ? yield* admission.admit(
                envelope,
                applyPermanentDeleteCommand(envelope).pipe(provideParticipants),
              )
            : yield* admission.admit(envelope, applyResumeDeletionCommand(envelope));
        if (receipt.outcome.kind === "success") {
          const { job } = yield* decodeProgress(receipt.outcome.value).pipe(Effect.orDie);
          yield* runDeletionJob(job.jobId).pipe(
            Effect.catch((error) =>
              Effect.logError("Could not process durable Bot deletion job", {
                jobId: job.jobId,
                error,
              }),
            ),
          );
        }
        return receipt;
      }
    }
  });

  function dispatch<K extends LifecycleCommandTag>(
    envelope: CommandEnvelope<K>,
  ): Effect.Effect<CommandReceipt<K>, CommandError>;
  function dispatch(envelope: CommandEnvelope<LifecycleCommandTag>) {
    return dispatchImpl(envelope);
  }

  const getDeletionJobProgress = Effect.fn("LifecycleService.getDeletionJobProgress")(function* (
    target: { readonly botId: BotId } | { readonly jobId: BotDeletionJobId },
  ) {
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const job = yield* readDeletionJobInTx(target);
          if (job === undefined) return null;
          return {
            job,
            steps: yield* listDeletionStepsForJobInTx(job.jobId),
          } satisfies BotDeletionJobProgress;
        }),
      )
      .pipe(NodeSqliteClient.readOnly, provideSql);
  });

  return LifecycleService.of({
    inspectArchiveImpact: Effect.fn("LifecycleService.inspectArchiveImpact")((botId) =>
      inspectArchiveImpactInTx(botId).pipe(provideSql, provideParticipants),
    ),
    getDeletionJobProgress,
    dispatch,
    runDeletionJob,
    resumeIncompleteDeletionJobs,
  });
});

export const layer = Layer.effect(LifecycleService, make);
