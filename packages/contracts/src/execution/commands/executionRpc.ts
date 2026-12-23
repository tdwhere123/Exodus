import * as Schema from "effect/Schema";

import {
  CommandId,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "../../protocol/identity/baseSchemas.ts";
import { ChatAttachment } from "../../content/attachment/chatAttachment.ts";
import { OrchestrationMessageContext } from "../../content/attachment/composerContext.ts";
import { ModelSelection } from "../provider/modelSelection.ts";
import {
  ExecutionDelegationCommandMembers,
  ExecutionDelegationInternalCommandMembers,
} from "../records/delegation.ts";
import { ExecutionRunCommandMembers, ExecutionRunInternalCommandMembers } from "./runCommands.ts";
import {
  ExecutionCreationSource,
  ExecutionThreadLaunchWorkspaceStrategy,
} from "../records/primitives.ts";
import { ExecutionOlderSettledCursor } from "../projection/threadProjection.ts";
import {
  ExecutionThreadCommandMembers,
  ExecutionThreadInternalCommandMembers,
} from "./threadCommands.ts";
import { ExecutionTurnItem } from "../records/timeline.ts";
import { ProviderInteractionMode, RuntimeMode } from "../provider/providerPolicy.ts";

export const ExecutionCommand = Schema.Union([
  ...ExecutionThreadCommandMembers,
  ...ExecutionRunCommandMembers,
  ...ExecutionDelegationCommandMembers,
]);
export type ExecutionCommand = typeof ExecutionCommand.Type;

// Excluded from dispatchCommand so only the server can send these.
const ExecutionInternalCommand = Schema.Union([
  ...ExecutionThreadInternalCommandMembers,
  ...ExecutionRunInternalCommandMembers,
  ...ExecutionDelegationInternalCommandMembers,
]);
export type ExecutionInternalCommand = typeof ExecutionInternalCommand.Type;

export type ExecutionServerCommand = ExecutionCommand | ExecutionInternalCommand;

export const EXECUTION_WS_METHODS = {
  dispatchCommand: "execution.dispatchCommand",
  getTurnDiff: "execution.getTurnDiff",
  getArchivedShellSnapshot: "execution.getArchivedShellSnapshot",
  getThreadFamily: "execution.getThreadFamily",
  getOlderSettledThreads: "execution.getOlderSettledThreads",
  getTurnItem: "execution.getTurnItem",
  launchThread: "execution.launchThread",
  subscribeShell: "execution.subscribeShell",
  subscribeThread: "execution.subscribeThread",
  subscribeCommandOutput: "execution.subscribeCommandOutput",
} as const;

export const ExecutionSubscribeCommandOutputInput = Schema.Struct({
  threadId: ThreadId,
  itemId: TurnItemId,
});
export type ExecutionSubscribeCommandOutputInput = typeof ExecutionSubscribeCommandOutputInput.Type;

/** Unpersisted stream for expanded rows: replace resets the bounded tail, append extends it, and running:false ends it.
 * Feed both through @exodus/shared/terminalOutput appendTerminalOutput to preserve cursor and style escapes. */
export const ExecutionCommandOutputFrame = Schema.Struct({
  kind: Schema.Literals(["replace", "append"]),
  text: Schema.String,
  /** Earlier output was dropped to keep the tail bounded. */
  truncated: Schema.Boolean,
  running: Schema.Boolean,
});
export type ExecutionCommandOutputFrame = typeof ExecutionCommandOutputFrame.Type;

export class ExecutionCommandOutputError extends Schema.TaggedError<ExecutionCommandOutputError>()(
  "ExecutionCommandOutputError",
  {
    threadId: ThreadId,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const ExecutionThreadLaunchInput = Schema.Struct({
  commandId: CommandId,
  creationSource: Schema.optional(ExecutionCreationSource),
  threadId: Schema.optional(ThreadId),
  reuseExistingThread: Schema.optional(Schema.Boolean),
  projectId: Schema.NullOr(ProjectId),
  title: TrimmedNonEmptyString,
  generateTitle: Schema.optional(Schema.Boolean),
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  workspaceStrategy: ExecutionThreadLaunchWorkspaceStrategy,
  initialMessage: Schema.optional(
    Schema.Struct({
      messageId: Schema.optional(MessageId),
      text: Schema.String,
      context: Schema.optional(OrchestrationMessageContext),
      attachments: Schema.Array(ChatAttachment),
    }),
  ),
});
export type ExecutionThreadLaunchInput = typeof ExecutionThreadLaunchInput.Type;

export const ExecutionSubscribeShellInput = Schema.Struct({
  afterSequence: Schema.optionalKey(NonNegativeInt),
  /**
   * With `afterSequence`, a gap the server cannot replay answers `snapshot-required` instead of
   * a socket snapshot, which clients without transport compression download over gzip HTTP.
   */
  httpSnapshotFallback: Schema.optionalKey(Schema.Literal(true)),
  /**
   * The `projectIdentities` of the HTTP snapshot whose cursor is `afterSequence`, when the client
   * changed nothing since. A resume that still has the same identities does not resend them.
   */
  knownProjectIdentities: Schema.optionalKey(Schema.String),
  requestCompletionMarker: Schema.optionalKey(Schema.Boolean),
  /**
   * Snapshots leave out idle subagent children; read them with `getThreadFamily`. Send only to
   * servers that advertise `shellThreadFamilies`.
   */
  omitIdleSubagents: Schema.optionalKey(Schema.Boolean),
  /**
   * Snapshots leave out older settled threads and count them in `olderSettled`; read them with
   * `getOlderSettledThreads`. Send only to servers that advertise `shellOlderSettled`.
   */
  omitOlderSettled: Schema.optionalKey(Schema.Boolean),
});
export type ExecutionSubscribeShellInput = typeof ExecutionSubscribeShellInput.Type;

export const ExecutionGetThreadFamilyInput = Schema.Struct({
  threadId: ThreadId,
});
export type ExecutionGetThreadFamilyInput = typeof ExecutionGetThreadFamilyInput.Type;

export const ExecutionGetOlderSettledThreadsInput = Schema.Struct({
  before: ExecutionOlderSettledCursor,
  /** Every project when absent. */
  projectIds: Schema.optionalKey(Schema.Array(ProjectId)),
  /** 0 reads only the counts. */
  limit: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50 })),
});
export type ExecutionGetOlderSettledThreadsInput = typeof ExecutionGetOlderSettledThreadsInput.Type;

export const ExecutionSubscribeThreadInput = Schema.Struct({
  threadId: ThreadId,
  afterSequence: Schema.optionalKey(NonNegativeInt),
});
export type ExecutionSubscribeThreadInput = typeof ExecutionSubscribeThreadInput.Type;

export class ExecutionGetThreadProjectionError extends Schema.TaggedError<ExecutionGetThreadProjectionError>()(
  "ExecutionGetThreadProjectionError",
  {
    threadId: ThreadId,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class ExecutionGetShellSnapshotError extends Schema.TaggedError<ExecutionGetShellSnapshotError>()(
  "ExecutionGetShellSnapshotError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class ExecutionThreadLaunchError extends Schema.TaggedError<ExecutionThreadLaunchError>()(
  "ExecutionThreadLaunchError",
  {
    commandId: CommandId,
    projectId: Schema.NullOr(ProjectId),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const ExecutionGetTurnItemInput = Schema.Struct({
  threadId: ThreadId,
  itemId: TurnItemId,
  revision: Schema.optional(Schema.String),
});
export type ExecutionGetTurnItemInput = typeof ExecutionGetTurnItemInput.Type;

export const ExecutionGetTurnItemResult = Schema.Struct({
  item: Schema.NullOr(ExecutionTurnItem),
});
export type ExecutionGetTurnItemResult = typeof ExecutionGetTurnItemResult.Type;

export const ProviderReplayEntry = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("expect_outbound"),
    label: Schema.optional(TrimmedNonEmptyString),
    frame: Schema.Unknown,
  }),
  Schema.Struct({
    type: Schema.Literal("emit_inbound"),
    label: Schema.optional(TrimmedNonEmptyString),
    frame: Schema.Unknown,
    afterMs: Schema.optional(NonNegativeInt),
  }),
  Schema.Struct({
    type: Schema.Literal("runtime_exit"),
    status: Schema.Literals(["success", "error", "cancelled"]),
    error: Schema.optional(Schema.Unknown),
  }),
]);
export type ProviderReplayEntry = typeof ProviderReplayEntry.Type;

export const ProviderReplayTranscript = Schema.Struct({
  provider: TrimmedNonEmptyString,
  protocol: TrimmedNonEmptyString,
  version: TrimmedNonEmptyString,
  scenario: TrimmedNonEmptyString,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  entries: Schema.Array(ProviderReplayEntry),
});
export type ProviderReplayTranscript = typeof ProviderReplayTranscript.Type;

export const ProviderReplayTranscriptHeader = Schema.Struct({
  type: Schema.Literal("transcript_start"),
  provider: TrimmedNonEmptyString,
  protocol: TrimmedNonEmptyString,
  version: TrimmedNonEmptyString,
  scenario: TrimmedNonEmptyString,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
export type ProviderReplayTranscriptHeader = typeof ProviderReplayTranscriptHeader.Type;

export const ProviderReplayNdjsonRecord = Schema.Union([
  ProviderReplayTranscriptHeader,
  ProviderReplayEntry,
]);
export type ProviderReplayNdjsonRecord = typeof ProviderReplayNdjsonRecord.Type;
