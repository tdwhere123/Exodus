import type {
  ProjectId,
  BindingId,
  BotId,
  EntityVersion,
} from "@exodus/contracts/protocol/identity";
import {
  SegmentConfirmRestartSummaryCommand,
  SegmentOpenNewCommand,
  SegmentRestartCommand,
  SegmentRestoreCommand,
  SegmentSwitchProjectCommand,
  type CompactionId,
  type SegmentRestartMode,
} from "@exodus/contracts/conversation";
import type { SourceRevisionRef } from "@exodus/contracts/source";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

export const makeSegmentSwitchProjectEnvelope = (input: {
  readonly requestId: string;
  readonly botId: BotId;
  readonly projectId: ProjectId | null;
  readonly createNew?: boolean;
  readonly matterId?: string | null;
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
      ...(input.matterId === undefined ? {} : { matterId: input.matterId }),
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
