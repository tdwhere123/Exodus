import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import {
  SourceControlDomainEventPort,
  SourceControlThreadPort,
} from "../../../workspace/source-control/thread/SourceControlThreadPort.ts";
import { ThreadLinkWrites } from "../commands/thread/threadLinks.ts";
import { mapProjectionError } from "../../kernel/commandErrors.ts";
import { EventSinkV2, liveDomainEvents } from "../commit/EventSink.ts";
import { ProjectionStoreV2 } from "../projection/ProjectionStore.ts";
import { awaitStartupRecovery } from "../../recovery/startupBarriers.ts";

/** Consumers: ThreadIssue/PR adapters and MCP toolkit. Remove when thread reads and writes leave the engine. */
export const sourceControlThreadPortLayer = Layer.effect(
  SourceControlThreadPort,
  Effect.gen(function* () {
    const writeThreadLink = yield* ThreadLinkWrites;
    const projections = yield* ProjectionStoreV2;
    return SourceControlThreadPort.of({
      writeThreadLink,
      getThreadShell: Effect.fn("SourceControlThreadPort.getThreadShell")((threadId, options) =>
        projections.getThreadShell(threadId, options).pipe(mapProjectionError(threadId)),
      ),
      getCheckpointContext: projections.getCheckpointContext,
      getPullRequestSnapshot: projections.getPullRequestSnapshot,
      getThreadsWithPullRequests: projections.getThreadsWithPullRequests,
    });
  }),
);

export const sourceControlDomainEventPortLayer = Layer.effect(
  SourceControlDomainEventPort,
  Effect.gen(function* () {
    const eventSink = yield* EventSinkV2;
    return SourceControlDomainEventPort.of({
      liveDomainEvents: liveDomainEvents(eventSink).pipe(Stream.orDie),
      awaitReady: awaitStartupRecovery,
    });
  }),
);
