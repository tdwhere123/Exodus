import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import {
  endOrphanedNativeSubagent,
  endRunlessRootTurns,
} from "@exodus/provider-core/server/subagentProjection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { mapDispatchError } from "../router/errors.ts";

export type DyingNativeSubagent = {
  readonly projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "subagents" | "turnItems">;
  readonly subagent: Pick<
    Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }>,
    "subagentId" | "origin" | "childThreadId" | "providerInstanceId"
  >;
};

export const nativeSubagentRef = (
  subagent: OrchestrationV2Subagent,
): DyingNativeSubagent["subagent"] => ({
  subagentId: subagent.id,
  origin: subagent.origin,
  childThreadId: subagent.childThreadId,
  providerInstanceId: subagent.providerInstanceId,
});

export const makeEndNativeSubagentTrees = ({
  idAllocator,
  projectionStore,
}: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">;
}) =>
  // Ends each native subagent's record, its own thread's runless root turns, and the
  // subagents it started there, which a provider can record on that thread rather than its parent's.
  Effect.fn("Orchestrator.endNativeSubagentTrees")(function* (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.background-work.settle" | "thread.stop" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly dying: ReadonlyArray<DyingNativeSubagent>;
    readonly childThreadIds: Set<ThreadId>;
    readonly now: DateTime.Utc;
  }) {
    const allocateEventId = () =>
      idAllocator.allocate.event({
        threadId: input.command.threadId,
        commandId: input.command.commandId,
      });
    const dying = [...input.dying];
    const { childThreadIds } = input;
    for (const { projection, subagent } of dying) {
      const ended = yield* endOrphanedNativeSubagent({
        projection,
        subagentId: subagent.subagentId,
        status: "interrupted",
        now: input.now,
        emitted: yield* Ref.get(input.events),
        allocateEventId,
      }).pipe(mapDispatchError(input.command));
      yield* Ref.update(input.events, (events) => [...events, ...ended]);
      const childThreadId = subagent.childThreadId;
      if (
        subagent.origin !== "provider_native" ||
        childThreadId === null ||
        childThreadIds.has(childThreadId)
      ) {
        continue;
      }
      childThreadIds.add(childThreadId);
      const child = yield* projectionStore
        .getThreadRecords(childThreadId, ["nodes", "providerTurns", "subagents", "turnItems"], {
          // Runless items are the subagent's; any run there is the user's own.
          turnItemRunIds: [null],
          turnItemStatuses: ["pending", "running", "waiting"],
        })
        .pipe(
          Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }),
          mapDispatchError(input.command),
        );
      if (child === null) continue;
      const childEnded = yield* endRunlessRootTurns({
        threadId: childThreadId,
        providerInstanceId: subagent.providerInstanceId,
        projection: child,
        status: "interrupted",
        now: input.now,
        emitted: yield* Ref.get(input.events),
        allocateEventId,
      }).pipe(mapDispatchError(input.command));
      yield* Ref.update(input.events, (events) => [...events, ...childEnded]);
      for (const nested of child.turnItems) {
        if (nested.type === "subagent") dying.push({ projection: child, subagent: nested });
      }
      for (const nested of child.subagents) {
        if (nested.origin === "provider_native" && nested.runId === null) {
          dying.push({ projection: child, subagent: nativeSubagentRef(nested) });
        }
      }
    }
  });
