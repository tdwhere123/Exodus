import { isDelegatedAppThread, isListedThreadLineage } from "@exodus/contracts/execution";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@exodus/contracts/content";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import { threadTranscriptHeader } from "@exodus/shared/threadTranscript";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import type * as Orchestrator from "../../commands/router/Orchestrator.ts";
import * as ServerEnvironment from "../../../../host/connection/endpoints/ServerEnvironment.ts";
import { projectedRowEncodedBytes } from "../../history/threadHistoryPaging.ts";
import { projectTurnItemForDetail } from "../../history/WireProjection.ts";
import {
  ThreadTranscriptTooLargeError,
  ThreadManagementThreadNotFoundError,
  ThreadManagementProjectionLoadError,
  ThreadManagementProjectThreadsListError,
  type ThreadManagementServiceShape,
} from "./threadManagementTypes.ts";

export const makeThreadQueries = Effect.fnUntraced(function* ({
  orchestrator,
}: {
  readonly orchestrator: Orchestrator.OrchestratorV2["Service"];
}) {
  // Full-thread exports can otherwise hold every SQLite reader and stall ordinary thread opens.
  const transcriptExportPermits = yield* Semaphore.make(2);
  const getThreadTranscript = Effect.fn("orchestrationV2.threadManagement.getThreadTranscript")(
    function* (threadId: ThreadId) {
      const byteFloor = yield* orchestrator.getTranscriptByteFloor(
        threadId,
        PROVIDER_SEND_TURN_MAX_FILE_BYTES,
      );
      if (byteFloor > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
        return yield* new ThreadTranscriptTooLargeError({ threadId });
      }
      const { projection } = yield* orchestrator.getThreadSnapshot(threadId);
      const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
      const transcript = {
        threadId: projection.thread.id,
        title: projection.thread.title,
        updatedAt: projection.updatedAt,
        items: projection.visibleTurnItems,
      };
      let sizeBytes = Buffer.byteLength(
        threadTranscriptHeader(yield* environment.getEnvironmentId, transcript),
        "utf8",
      );
      if (sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
        return yield* new ThreadTranscriptTooLargeError({ threadId });
      }
      for (const row of transcript.items) {
        sizeBytes += projectedRowEncodedBytes(row) + 1;
        if (sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
          return yield* new ThreadTranscriptTooLargeError({ threadId });
        }
      }
      return transcript;
    },
    transcriptExportPermits.withPermits(1),
  );
  const getProjectThreadRecords: ThreadManagementServiceShape["getProjectThreadRecords"] = (
    input,
    fields,
    filter,
  ) =>
    orchestrator.getThreadRecords(input.threadId, fields, filter).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadManagementProjectionLoadError({
            projectId: input.projectId,
            threadId: input.threadId,
            cause,
          }),
      ),
      Effect.filterOrFail(
        (projection) =>
          projection.thread.projectId === input.projectId && projection.thread.deletedAt === null,
        (_projection) =>
          new ThreadManagementThreadNotFoundError({
            projectId: input.projectId,
            threadId: input.threadId,
          }),
      ),
    );

  const listProjectThreads: ThreadManagementServiceShape["listProjectThreads"] = (input) =>
    orchestrator.listActiveThreads(input.projectId).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadManagementProjectThreadsListError({
            projectId: input.projectId,
            cause,
          }),
      ),
      Effect.map((threads) =>
        threads
          .filter((thread) =>
            input.includeSubagents
              ? thread.lineage.sideChat !== true
              : isListedThreadLineage(thread.lineage) && !isDelegatedAppThread(thread),
          )
          .toSorted(
            (left, right) =>
              DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt) ||
              right.id.localeCompare(left.id),
          ),
      ),
    );

  const getTurnItem: ThreadManagementServiceShape["getTurnItem"] = Effect.fn(
    "ThreadManagementService.getTurnItem",
  )(function (input) {
    return orchestrator
      .getTurnItem(input)
      .pipe(
        Effect.map((item) => ({ item: item === null ? null : projectTurnItemForDetail(item) })),
      );
  });
  return { getThreadTranscript, getProjectThreadRecords, listProjectThreads, getTurnItem };
});
