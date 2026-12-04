import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "../../access/session/auth.ts";
import {
  SecretRequestAnswerInput,
  SecretRequestError,
} from "../../access/secrets/secretRequest.ts";
import {
  ScheduledTaskDeleteInput,
  ScheduledTaskDeleteResult,
  ScheduledTaskError,
  ScheduledTaskGetWebhookDeliveryInput,
  ScheduledTaskGetWebhookDeliveryResult,
  ScheduledTaskListInput,
  ScheduledTaskListResult,
  ScheduledTaskListWebhookDeliveriesInput,
  ScheduledTaskListWebhookDeliveriesResult,
  ScheduledTaskMutationResult,
  ScheduledTaskRotateWebhookTokenInput,
  ScheduledTaskRunNowInput,
  ScheduledTaskRunNowResult,
  ScheduledTaskSetEnabledInput,
  ScheduledTaskUpsertInput,
} from "../../legacy-ade/scheduledTask.ts";
import {
  WorkflowAnswerInput,
  WorkflowCounts,
  WorkflowDefinitionChangeResult,
  WorkflowDefinitionDeleteInput,
  WorkflowDefinitionFiles,
  WorkflowDefinitionGetInput,
  WorkflowDefinitionSaveInput,
  WorkflowRequestError,
  WorkflowRunCancelInput,
  WorkflowRunDetail,
  WorkflowRunGetInput,
  WorkflowRunResumeInput,
  WorkflowStartInput,
  WorkflowStartResult,
  WorkflowRunsSnapshot,
  WorkflowRunsSubscribeInput,
} from "../../workflow/run/workflow.ts";
import { WS_METHODS } from "../command/rpcMethods.ts";

const WsWorkflowsSubscribeRpc = Rpc.make(WS_METHODS.workflowsSubscribe, {
  payload: WorkflowRunsSubscribeInput,
  success: WorkflowRunsSnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsCountsRpc = Rpc.make(WS_METHODS.workflowsCounts, {
  payload: WorkflowRunsSubscribeInput,
  success: WorkflowCounts,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsGetRpc = Rpc.make(WS_METHODS.workflowsGet, {
  payload: WorkflowRunGetInput,
  success: WorkflowRunDetail,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsAnswerRpc = Rpc.make(WS_METHODS.workflowsAnswer, {
  payload: WorkflowAnswerInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsResumeRpc = Rpc.make(WS_METHODS.workflowsResume, {
  payload: WorkflowRunResumeInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsCancelRpc = Rpc.make(WS_METHODS.workflowsCancel, {
  payload: WorkflowRunCancelInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsStartRpc = Rpc.make(WS_METHODS.workflowsStart, {
  payload: WorkflowStartInput,
  success: WorkflowStartResult,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsGetDefinitionRpc = Rpc.make(WS_METHODS.workflowsGetDefinition, {
  payload: WorkflowDefinitionGetInput,
  success: WorkflowDefinitionFiles,
  error: EnvironmentAuthorizationError,
});

const WsWorkflowsSaveDefinitionRpc = Rpc.make(WS_METHODS.workflowsSaveDefinition, {
  payload: WorkflowDefinitionSaveInput,
  success: WorkflowDefinitionChangeResult,
  error: EnvironmentAuthorizationError,
});

const WsWorkflowsDeleteDefinitionRpc = Rpc.make(WS_METHODS.workflowsDeleteDefinition, {
  payload: WorkflowDefinitionDeleteInput,
  success: WorkflowDefinitionChangeResult,
  error: EnvironmentAuthorizationError,
});

const WsScheduledTasksSubscribeRpc = Rpc.make(WS_METHODS.scheduledTasksSubscribe, {
  payload: ScheduledTaskListInput,
  success: ScheduledTaskListResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsScheduledTasksUpsertRpc = Rpc.make(WS_METHODS.scheduledTasksUpsert, {
  payload: ScheduledTaskUpsertInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksSetEnabledRpc = Rpc.make(WS_METHODS.scheduledTasksSetEnabled, {
  payload: ScheduledTaskSetEnabledInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksDeleteRpc = Rpc.make(WS_METHODS.scheduledTasksDelete, {
  payload: ScheduledTaskDeleteInput,
  success: ScheduledTaskDeleteResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksRunNowRpc = Rpc.make(WS_METHODS.scheduledTasksRunNow, {
  payload: ScheduledTaskRunNowInput,
  success: ScheduledTaskRunNowResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksRotateWebhookTokenRpc = Rpc.make(
  WS_METHODS.scheduledTasksRotateWebhookToken,
  {
    payload: ScheduledTaskRotateWebhookTokenInput,
    success: ScheduledTaskMutationResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

export const WsSecretsAnswerRequestRpc = Rpc.make(WS_METHODS.secretsAnswerRequest, {
  payload: SecretRequestAnswerInput,
  error: Schema.Union([SecretRequestError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksListWebhookDeliveriesRpc = Rpc.make(
  WS_METHODS.scheduledTasksListWebhookDeliveries,
  {
    payload: ScheduledTaskListWebhookDeliveriesInput,
    success: ScheduledTaskListWebhookDeliveriesResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsScheduledTasksGetWebhookDeliveryRpc = Rpc.make(
  WS_METHODS.scheduledTasksGetWebhookDelivery,
  {
    payload: ScheduledTaskGetWebhookDeliveryInput,
    success: ScheduledTaskGetWebhookDeliveryResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

export const workflowAndScheduledTaskRpcs = [
  WsWorkflowsSubscribeRpc,
  WsWorkflowsCountsRpc,
  WsWorkflowsGetRpc,
  WsWorkflowsAnswerRpc,
  WsWorkflowsResumeRpc,
  WsWorkflowsCancelRpc,
  WsWorkflowsStartRpc,
  WsWorkflowsGetDefinitionRpc,
  WsWorkflowsSaveDefinitionRpc,
  WsWorkflowsDeleteDefinitionRpc,
  WsScheduledTasksSubscribeRpc,
  WsScheduledTasksUpsertRpc,
  WsScheduledTasksSetEnabledRpc,
  WsScheduledTasksDeleteRpc,
  WsScheduledTasksRunNowRpc,
  WsScheduledTasksRotateWebhookTokenRpc,
  WsScheduledTasksListWebhookDeliveriesRpc,
  WsScheduledTasksGetWebhookDeliveryRpc,
] as const;
