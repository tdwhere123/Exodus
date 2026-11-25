import type { ProjectId } from "@exodus/contracts";
import {
  type BindingId,
  type BotId,
  type CompactionId,
  type EntityVersion,
  EXODUS_WS_METHODS,
  SegmentConfirmRestartSummaryCommand,
  SegmentOpenNewCommand,
  SegmentRestartCommand,
  type SegmentRestartMode,
  SegmentRestoreCommand,
  SegmentSwitchProjectCommand,
  type SourceRevisionRef,
} from "@exodus/contracts/exodus";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../connection/registry.ts";
import { createEnvironmentRpcCommand } from "../../state/runtime.ts";
import { makeCommandEnvelope } from "../command.ts";

export function createSegmentDispatchCommand<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcCommand(runtime, {
    label: "environment-data:exodus:segment",
    tag: EXODUS_WS_METHODS.dispatchCommand,
  });
}

export const makeSegmentSwitchProjectEnvelope = (input: {
  readonly requestId: string;
  readonly botId: BotId;
  readonly projectId: ProjectId | null;
  readonly createNew?: boolean;
  readonly expectedVersion?: EntityVersion | null;
}) =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: SegmentSwitchProjectCommand,
    expectedVersion: input.expectedVersion ?? null,
    payload: {
      botId: input.botId,
      projectId: input.projectId,
      ...(input.createNew === undefined ? {} : { createNew: input.createNew }),
    },
  });

export const makeSegmentOpenNewEnvelope = (input: {
  readonly requestId: string;
  readonly botId: BotId;
  readonly projectId: ProjectId | null;
  readonly expectedVersion?: EntityVersion | null;
}) =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: SegmentOpenNewCommand,
    expectedVersion: input.expectedVersion ?? null,
    payload: {
      botId: input.botId,
      projectId: input.projectId,
    },
  });

export const makeSegmentRestoreEnvelope = (input: {
  readonly requestId: string;
  readonly botId: BotId;
  readonly bindingId: BindingId;
  readonly expectedVersion?: EntityVersion | null;
}) =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: SegmentRestoreCommand,
    expectedVersion: input.expectedVersion ?? null,
    payload: {
      botId: input.botId,
      bindingId: input.bindingId,
    },
  });

export const makeSegmentRestartEnvelope = (input: {
  readonly requestId: string;
  readonly botId: BotId;
  readonly mode?: SegmentRestartMode;
  readonly expectedVersion?: EntityVersion | null;
}) =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: SegmentRestartCommand,
    expectedVersion: input.expectedVersion ?? null,
    payload: {
      botId: input.botId,
      ...(input.mode === undefined ? {} : { mode: input.mode }),
    },
  });

export const makeSegmentConfirmRestartSummaryEnvelope = (input: {
  readonly requestId: string;
  readonly botId: BotId;
  readonly sourceBindingId: BindingId;
  readonly compactionId: CompactionId | null;
  readonly includeRecentHistory: boolean;
  readonly explicitSources?: ReadonlyArray<SourceRevisionRef>;
  readonly expectedVersion?: EntityVersion | null;
}) =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: SegmentConfirmRestartSummaryCommand,
    expectedVersion: input.expectedVersion ?? null,
    payload: {
      botId: input.botId,
      sourceBindingId: input.sourceBindingId,
      compactionId: input.compactionId,
      includeRecentHistory: input.includeRecentHistory,
      ...(input.explicitSources === undefined
        ? {}
        : { explicitSources: [...input.explicitSources] }),
    },
  });
