import type {
  ExecutionSnapshotId,
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { CommandId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

type InterruptRun = Extract<OrchestrationV2ServerCommand, { type: "run.interrupt" }>;
type QueueDisposition = Extract<
  OrchestrationV2ServerCommand,
  { type: "queue.resume" | "queue.clear" }
>;
type QueueMutation = Extract<
  OrchestrationV2ServerCommand,
  { type: "queued-run.edit" | "queued-run.cancel" | "queued-message.promote-to-steer" }
>;

/** A public binding must name the exact attempt or queue generation it observed. */
export type BindingControlCommand =
  | (InterruptRun & Required<Pick<InterruptRun, "expectedVersion">>)
  | (QueueDisposition & Required<Pick<QueueDisposition, "expectedPauseVersion">>)
  | QueueMutation;

export function isBindingControlCommand(
  command: OrchestrationV2ServerCommand,
): command is BindingControlCommand {
  switch (command.type) {
    case "run.interrupt":
      return command.expectedVersion !== undefined;
    case "queue.resume":
    case "queue.clear":
      return command.expectedPauseVersion !== undefined;
    case "queued-run.edit":
    case "queued-run.cancel":
    case "queued-message.promote-to-steer":
      return true;
    default:
      return false;
  }
}

type ControlState = Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "attempts">;
type ExecutionStop = Extract<
  OrchestrationV2ServerCommand,
  { type: "queued-run.cancel" | "run.interrupt" | "thread.stop" }
>;
type OpenSegment = Extract<OrchestrationV2ServerCommand, { type: "thread.create" }>;
type ForkAtRun = {
  readonly commandId: CommandId;
  readonly sourceThreadId: ThreadId;
  readonly targetThreadId: ThreadId;
  readonly runId: RunId;
  readonly title: string;
};
type Write = Effect.Effect<void, { readonly _tag: "BindingCommandFailed"; readonly cause: string }>;

export class BindingExecution extends Context.Service<
  BindingExecution,
  {
    readonly readControlState: (
      threadId: ThreadId,
    ) => Effect.Effect<ControlState, { readonly _tag: "BindingMissing" | "BindingReadFailed" }>;
    readonly dispatchBindingControl: (command: BindingControlCommand) => Write;
    readonly stopExecution: (command: ExecutionStop) => Write;
    readonly reconcileWorkerCompletion: (childThreadId: ThreadId) => Effect.Effect<void, Error>;
    readonly delegateWorker: (
      command: Extract<
        OrchestrationV2ServerCommand,
        { type: "delegated_task.request"; projectId: string }
      >,
      snapshotId: ExecutionSnapshotId,
    ) => Effect.Effect<void, Error>;
    readonly forkAtRun: (input: ForkAtRun) => Write;
    readonly openSegment: (
      input: Omit<OpenSegment, "type" | "createdBy" | "creationSource">,
    ) => Write;
  }
>()("@exodus/server/execution/kernel/BindingExecution") {}

export function makeBindingExecution(
  readControlState: BindingExecution["Service"]["readControlState"],
  control: (command: BindingControlCommand | ExecutionStop) => Write,
  fork: (command: Extract<OrchestrationV2ServerCommand, { type: "thread.fork" }>) => Write,
  open: (command: OpenSegment) => Write,
  delegateWorker: BindingExecution["Service"]["delegateWorker"],
  reconcileWorkerCompletion: BindingExecution["Service"]["reconcileWorkerCompletion"],
) {
  return BindingExecution.of({
    readControlState,
    dispatchBindingControl: control,
    stopExecution: control,
    delegateWorker,
    reconcileWorkerCompletion,
    forkAtRun: Effect.fn("BindingExecution.forkAtRun")(({ runId, ...input }) =>
      fork({
        ...input,
        type: "thread.fork",
        sourcePoint: { type: "run", runId },
        createdBy: "user",
        creationSource: "web",
      }),
    ),
    openSegment: Effect.fn("BindingExecution.openSegment")((input) =>
      open({ ...input, type: "thread.create", createdBy: "user", creationSource: "web" }),
    ),
  });
}

type MessageCommand = Extract<OrchestrationV2ServerCommand, { type: "message.dispatch" }>;
type OriginNotice = Pick<MessageCommand, "commandId" | "threadId" | "messageId" | "text"> & {
  readonly notification: NonNullable<MessageCommand["notification"]>;
};

export class WorkOriginNoticeWrites extends Context.Service<
  WorkOriginNoticeWrites,
  {
    readonly deliver: (notice: OriginNotice) => Write;
  }
>()("@exodus/server/execution/kernel/BindingExecution/WorkOriginNoticeWrites") {}

export function makeWorkOriginNoticeWrites(commit: (command: MessageCommand) => Write) {
  return WorkOriginNoticeWrites.of({
    deliver: Effect.fn("ExecutionKernel.deliverOriginNotice")((notice) =>
      commit({
        type: "message.dispatch",
        commandId: notice.commandId,
        threadId: notice.threadId,
        messageId: notice.messageId,
        text: notice.text,
        notification: notice.notification,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      }),
    ),
  });
}
