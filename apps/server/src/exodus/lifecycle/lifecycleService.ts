import { EventId } from "@exodus/contracts";
import {
  BotDeletionJob,
  type BotDeletionJobId,
  type BotDeletionJobProgress,
  BotDeletionStep,
  type BotId,
  BotPermanentDeleteCommand,
  BotPermanentDeletePayload,
  BotResumeDeletionCleanupCommand,
  BotResumeDeletionCleanupPayload,
  RequestId,
  type BotArchiveImpact,
  type CommandEnvelope,
  type CommandError,
  type CommandReceipt,
} from "@exodus/contracts/exodus";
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

import { ServerConfig } from "../../config.ts";
import type { OrchestrationEventStoreError } from "../../persistence/Errors.ts";
import { OrchestrationEventStore } from "../../persistence/OrchestrationEventStore.ts";
import { CommandAdmission } from "../admission/CommandAdmission.ts";
import { cleanupBotObservationsOnDeleteInTx } from "../observation/ruleLifecycle.ts";
import { PersonaDocuments } from "../persona/PersonaDocuments.ts";
import { RichContentService } from "../rich-content/richContentService.ts";
import {
  BotLifecycleTargetError,
  botChange,
  inspectArchiveImpactInTx,
  lifecycleCommandHandlers,
  mapLifecycleError,
  resolveCommandExpectedVersion,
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

export class LifecycleService extends Context.Service<
  LifecycleService,
  {
    readonly inspectArchiveImpact: (
      botId: BotId,
    ) => Effect.Effect<BotArchiveImpact, BotLifecycleError | SqlError>;
    readonly getDeletionJobProgress: (
      target: { readonly botId: BotId } | { readonly jobId: BotDeletionJobId },
    ) => Effect.Effect<BotDeletionJobProgress | null, SqlError>;
    readonly dispatch: (envelope: CommandEnvelope) => Effect.Effect<CommandReceipt, CommandError>;
    readonly runDeletionJob: (
      jobId: BotDeletionJobId,
    ) => Effect.Effect<DeletionProgress | undefined, DeletionProgressError>;
    readonly resumeIncompleteDeletionJobs: () => Effect.Effect<
      ReadonlyArray<DeletionProgress>,
      DeletionProgressError
    >;
  }
>()("@exodus/server/exodus/lifecycle/lifecycleService") {}

const permanentDeleteCommand = Effect.fn("ExodusLifecycleCommands.permanentDelete")(function* (
  envelope: CommandEnvelope,
) {
  const payload = yield* decodeDelete(envelope.payload).pipe(Effect.mapError(() => unavailable));
  const expectedVersion = yield* resolveCommandExpectedVersion(
    envelope.expectedVersion,
    payload.expectedVersion,
  );
  const { result, changes } = yield* establishDeletionBarrierInTx({
    botId: payload.botId,
    successorMainBotId: payload.successorMainBotId ?? null,
    expectedVersion,
  }).pipe(Effect.mapError(mapLifecycleError));
  return { value: result, changes, effects: [] };
});

const resumeDeletionCommand = Effect.fn("ExodusLifecycleCommands.resumeDeletion")(function* (
  envelope: CommandEnvelope,
) {
  if (envelope.expectedVersion !== null) return yield* Effect.fail(unavailable);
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
    changes: [],
    effects: [],
  };
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const admission = yield* CommandAdmission;
  const persona = yield* PersonaDocuments;
  const richContent = yield* RichContentService;
  const jobs = yield* KeyedLock.make<BotDeletionJobId>();
  const provideSql = Effect.provideService(SqlClient.SqlClient, sql);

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
        yield* cleanupBotObservationsOnDeleteInTx(job.botId).pipe(provideSql);
        yield* events.notifyExodusCommitted;
        return;
      case "cleanup_rich_content": {
        const config = yield* checkedAttachmentConfig();
        yield* richContent
          .cleanupForBot(job.botId)
          .pipe(Effect.provideService(ServerConfig, config));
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

  const dispatch = Effect.fn("ExodusLifecycle.dispatch")(function* (envelope: CommandEnvelope) {
    const cleanup =
      envelope.command === BotPermanentDeleteCommand ||
      envelope.command === BotResumeDeletionCleanupCommand;
    const handler =
      envelope.command === BotPermanentDeleteCommand
        ? permanentDeleteCommand
        : envelope.command === BotResumeDeletionCleanupCommand
          ? resumeDeletionCommand
          : lifecycleCommandHandlers.get(envelope.command);
    if (handler === undefined) return yield* Effect.fail(unavailable);
    const receipt = yield* admission.admit(envelope, handler(envelope));
    if (cleanup && receipt.outcome.kind === "success") {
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
  });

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
      inspectArchiveImpactInTx(botId).pipe(provideSql),
    ),
    getDeletionJobProgress,
    dispatch,
    runDeletionJob,
    resumeIncompleteDeletionJobs,
  });
});

export const layer = Layer.effect(LifecycleService, make);
