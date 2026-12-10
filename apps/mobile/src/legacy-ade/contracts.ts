import type {
  ModelSelection,
  OrchestrationV2Actor,
  OrchestrationV2CreationSource,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  ProviderInteractionMode,
  RuntimeMode,
} from "@exodus/contracts/execution";
import {
  type CommandId,
  type IsoDateTime,
  type ProjectId,
  type ScheduledTaskId,
  type ThreadId,
  TrimmedNonEmptyString,
} from "@exodus/contracts/protocol/identity";

type TrimmedNonEmpty = typeof TrimmedNonEmptyString.Type;
import {
  MAX_WEBHOOK_DELIVERY_AGE_MINUTES,
  MAX_WEBHOOK_FILTERS,
  ScheduledTaskSchedule,
  ScheduledTaskThreadMode,
  ScheduledTaskUpsertSchedule,
  ScheduledTaskWebhookSignature,
} from "@exodus/contracts/observation";
import * as Schema from "effect/Schema";

export {
  MAX_WEBHOOK_DELIVERY_AGE_MINUTES,
  MAX_WEBHOOK_FILTERS,
  ScheduledTaskSchedule,
  ScheduledTaskThreadMode,
  ScheduledTaskUpsertSchedule,
  ScheduledTaskWebhookSignature,
};

export interface ScheduledTaskWebhookEndpoint {
  readonly path: TrimmedNonEmpty;
  readonly url: TrimmedNonEmpty | null;
  readonly hasSecret: boolean;
}

const WebhookFilterPath = Schema.NonEmptyString.check(
  Schema.isPattern(/^(body|headers|query)(\.|$)/),
);
const WebhookFilterListValue = Schema.String.check(Schema.isPattern(/^[^,\s](?:[^,]*[^,\s])?$/));

export const ScheduledTaskWebhookFilter = Schema.Union([
  Schema.Struct({ path: WebhookFilterPath, op: Schema.Literal("equals"), value: Schema.String }),
  Schema.Struct({
    path: WebhookFilterPath,
    op: Schema.Literal("notEquals"),
    value: Schema.String,
  }),
  Schema.Struct({
    path: WebhookFilterPath,
    op: Schema.Literal("in"),
    value: Schema.Array(WebhookFilterListValue).check(Schema.isMinLength(1)),
  }),
  Schema.Struct({
    path: WebhookFilterPath,
    op: Schema.Literal("startsWith"),
    value: Schema.NonEmptyString,
  }),
  Schema.Struct({ path: WebhookFilterPath, op: Schema.Literal("exists") }),
]);
export type ScheduledTaskWebhookFilter = typeof ScheduledTaskWebhookFilter.Type;
export type ScheduledTaskWebhookFilterOp = ScheduledTaskWebhookFilter["op"];

export interface ScheduledTask {
  readonly id: ScheduledTaskId;
  readonly title: TrimmedNonEmpty;
  readonly prompt: TrimmedNonEmpty;
  readonly enabled: boolean;
  readonly schedule: ScheduledTaskSchedule;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId | null;
  readonly threadMode?: ScheduledTaskThreadMode | undefined;
  readonly workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly nextRunAt: IsoDateTime | null;
  readonly lastRunAt: IsoDateTime | null;
  readonly lastRunStatus: "never" | "running" | "completed" | "failed" | null;
  readonly lastRunError: string | null;
  readonly runCount: number;
  readonly webhook?: ScheduledTaskWebhookEndpoint | undefined;
  readonly blockedByPolicy?: string;
}

export interface ScheduledTaskListResult {
  readonly tasks: ReadonlyArray<ScheduledTask>;
  readonly timeZone?: TrimmedNonEmpty | undefined;
}

export interface ScheduledTaskUpsertInput {
  readonly id?: ScheduledTaskId | undefined;
  readonly requireExisting?: boolean | undefined;
  readonly commandId?: CommandId | undefined;
  readonly title: TrimmedNonEmpty;
  readonly prompt: TrimmedNonEmpty;
  readonly enabled: boolean;
  readonly schedule: ScheduledTaskUpsertSchedule;
  readonly projectId: ProjectId;
  readonly threadId?: ThreadId | null | undefined;
  readonly unbindThread?: boolean | undefined;
  readonly threadMode?: ScheduledTaskThreadMode | undefined;
  readonly workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly createdBy?: OrchestrationV2Actor | undefined;
  readonly creationSource?: OrchestrationV2CreationSource | undefined;
}

export function scheduledTaskThreadMode(
  task: Pick<ScheduledTask, "threadId" | "threadMode">,
): ScheduledTaskThreadMode {
  return task.threadMode ?? (task.threadId === null ? "new_thread" : "continue");
}
