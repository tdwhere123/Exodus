import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { createEnvironmentRpcCommand } from "../../transport/rpc/runtime.ts";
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
  return { readRuler, readWindow, readSearch };
}
