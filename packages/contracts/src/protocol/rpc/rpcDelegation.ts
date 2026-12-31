import {
  AutomationProposalRef,
  AutomationDraftConfirmInput,
  AutomationDraftDetails,
  AutomationDraftDecisionResult,
  AutomationDraftRequestError,
} from "../../automation/rule/draft.ts";
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "../../access/session/auth.ts";
import {
  SecretRequestAnswerInput,
  SecretRequestError,
} from "../../access/secrets/secretRequest.ts";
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
import {
  WorkflowPlanProposalRef,
  WorkflowPlanProposalReview,
  WorkflowPlanConfirmationResult,
} from "../../workflow/run/planProposal.ts";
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

const WsWorkflowsGetPlanProposalRpc = Rpc.make(WS_METHODS.workflowsGetPlanProposal, {
  payload: WorkflowPlanProposalRef,
  success: WorkflowPlanProposalReview,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});
const WsWorkflowsConfirmPlanRpc = Rpc.make(WS_METHODS.workflowsConfirmPlan, {
  payload: WorkflowPlanProposalRef,
  success: WorkflowPlanConfirmationResult,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});
const WsWorkflowsRejectPlanRpc = Rpc.make(WS_METHODS.workflowsRejectPlan, {
  payload: WorkflowPlanProposalRef,
  success: WorkflowPlanProposalReview,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsDeleteDefinitionRpc = Rpc.make(WS_METHODS.workflowsDeleteDefinition, {
  payload: WorkflowDefinitionDeleteInput,
  success: WorkflowDefinitionChangeResult,
  error: EnvironmentAuthorizationError,
});

export const WsSecretsAnswerRequestRpc = Rpc.make(WS_METHODS.secretsAnswerRequest, {
  payload: SecretRequestAnswerInput,
  error: Schema.Union([SecretRequestError, EnvironmentAuthorizationError]),
});

const WsAutomationGetDraftRpc = Rpc.make(WS_METHODS.automationGetDraft, {
  payload: AutomationProposalRef,
  success: AutomationDraftDetails,
  error: Schema.Union([AutomationDraftRequestError, EnvironmentAuthorizationError]),
});
const WsAutomationConfirmDraftRpc = Rpc.make(WS_METHODS.automationConfirmDraft, {
  payload: AutomationDraftConfirmInput,
  success: AutomationDraftDecisionResult,
  error: Schema.Union([AutomationDraftRequestError, EnvironmentAuthorizationError]),
});
const WsAutomationRejectDraftRpc = Rpc.make(WS_METHODS.automationRejectDraft, {
  payload: AutomationProposalRef,
  success: AutomationDraftDecisionResult,
  error: Schema.Union([AutomationDraftRequestError, EnvironmentAuthorizationError]),
});

export const workflowRpcs = [
  WsAutomationGetDraftRpc,
  WsAutomationConfirmDraftRpc,
  WsAutomationRejectDraftRpc,
  WsWorkflowsSubscribeRpc,
  WsWorkflowsCountsRpc,
  WsWorkflowsGetRpc,
  WsWorkflowsAnswerRpc,
  WsWorkflowsResumeRpc,
  WsWorkflowsCancelRpc,
  WsWorkflowsStartRpc,
  WsWorkflowsGetDefinitionRpc,
  WsWorkflowsSaveDefinitionRpc,
  WsWorkflowsGetPlanProposalRpc,
  WsWorkflowsConfirmPlanRpc,
  WsWorkflowsRejectPlanRpc,
  WsWorkflowsDeleteDefinitionRpc,
] as const;
