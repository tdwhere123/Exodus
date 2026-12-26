import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
} from "../../transport/rpc/runtime.ts";
import { getExodusEnvironmentStreams } from "../../protocol/projection/subscriptions.ts";
import type { EditorMaterialSummaryInput } from "@exodus/contracts/execution";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";
import type { Atom } from "effect/reactivity";
import { EXODUS_TIMELINE_QUERY_METHODS as methods } from "@exodus/contracts/protocol/rpc";
export function createTimelineCommands<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const readRuler = createEnvironmentRpcCommand(runtime, {
    label: "conversation-timeline-ruler",
    tag: methods.ruler,
  });

  const readWindow = createEnvironmentRpcCommand(runtime, {
    label: "conversation-timeline-window",
    tag: methods.windowAround,
  });

  const readSearch = createEnvironmentRpcCommand(runtime, {
    label: "conversation-timeline-search",
    tag: methods.search,
  });

  const readRoomHistory = createEnvironmentRpcCommand(runtime, {
    label: "conversation-timeline-room-history",
    tag: methods.roomHistory,
  });
  const editorMaterialSummaryQuery = createEnvironmentQueryAtomFamily(runtime, {
    label: "editor-material-summary",
    execute: ({
      environmentId,
      threadId,
      messageId,
    }: {
      environmentId: EnvironmentId;
      generation: number;
    } & EditorMaterialSummaryInput) =>
      Effect.flatMap(AtomRegistry.AtomRegistry, (registry) =>
        getExodusEnvironmentStreams(runtime).editorMaterialSummary.run(registry, {
          environmentId,
          input: { threadId, messageId },
        }),
      ),
    idleTtlMs: 0,
  });
  return { readRuler, readWindow, readSearch, readRoomHistory, editorMaterialSummaryQuery };
}
