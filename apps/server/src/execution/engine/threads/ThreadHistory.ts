import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@exodus/contracts/content";
import type { OrchestrationV2GetTurnItemResult } from "@exodus/contracts/execution";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import { threadTranscriptHeader } from "@exodus/shared/threadTranscript";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerEnvironment from "../../../host/connection/endpoints/ServerEnvironment.ts";
import { projectedRowEncodedBytes } from "../history/threadHistoryPaging.ts";
import { projectTurnItemForDetail } from "../history/WireProjection.ts";
import { ProjectionStoreV2 } from "../projection/ProjectionStore.ts";

export class ThreadTranscriptTooLargeError extends Schema.TaggedError<ThreadTranscriptTooLargeError>()(
  "ThreadTranscriptTooLargeError",
  { threadId: ThreadId },
) {
  override get message(): string {
    return "The thread transcript exceeds the file attachment limit.";
  }
}

export const makeTurnItemQuery = (read: ProjectionStoreV2["Service"]["getTurnItem"]) =>
  Effect.fn("ThreadHistory.getTurnItem")(function (input: Parameters<typeof read>[0]) {
    return read(input).pipe(
      Effect.map((item): OrchestrationV2GetTurnItemResult => ({
        item: item === null ? null : projectTurnItemForDetail(item),
      })),
    );
  });

export const makeThreadTranscriptQuery = Effect.gen(function* () {
  const projections = yield* ProjectionStoreV2;
  // Full-thread exports can otherwise hold every SQLite reader and stall ordinary thread opens.
  const transcriptExportPermits = yield* Semaphore.make(2);
  return Effect.fn("ThreadHistory.getThreadTranscript")(function* (threadId: ThreadId) {
    const byteFloor = yield* projections.getTranscriptByteFloor(
      threadId,
      PROVIDER_SEND_TURN_MAX_FILE_BYTES,
    );
    if (byteFloor > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
      return yield* new ThreadTranscriptTooLargeError({ threadId });
    }
    const { projection } = yield* projections.getThreadSnapshot(threadId);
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
  }, transcriptExportPermits.withPermits(1));
});
