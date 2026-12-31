import { AuthTerminalOperateScope } from "@exodus/contracts/access";
import {
  WorkflowPlan,
  WorkflowPlanProposal,
  WorkflowPlanProposalMarker,
  WorkflowRequestError,
  type WorkflowPlanProposalRef,
  type WorkflowPlanProposalDecision,
} from "@exodus/contracts/workflow";
import { RequestId } from "@exodus/contracts/protocol/identity";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { RichContentService } from "../../content/rich/richContentService.ts";
import {
  createProposalCarrier,
  readProposalReceipt,
} from "../../content/rich/authorizedProposal.ts";
import {
  canonicalJsonDigest,
  readInternalReceipt,
} from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import { ProviderRegistry } from "../../execution/provider/registry/ProviderRegistry.ts";
import { readToolExecutionCaller } from "../../source/reader/personaAccess.ts";
import { McpInvocationContext } from "../../protocol/command/McpInvocationContext.ts";
import { checkWorkflowBot } from "../step/WorkflowAgents.ts";
import { validateWorkflowPlanModels } from "../definition/planModels.ts";
import { remoteReadTargetIsAvailableInTx } from "../../work/remote/reviewedRemoteScope.ts";
import { isRegisteredWorkflowPlan, workflowPlanBase } from "../definition/planRegistration.ts";
import { WorkflowDefinitions } from "./WorkflowRuntime.ts";
import { WorkflowPlanProposalToolName } from "@exodus/contracts/workflow";

const command = "workflow.plan.propose";
const decisionCommand = "workflow.plan.decision";
const decisionId = (ref: WorkflowPlanProposalRef) =>
  RequestId.make("workflow-plan-decision:" + canonicalJsonDigest(ref));
const choiceCodec = Schema.Literals(["approved", "rejected"]);
const reviewDenied = () =>
  new WorkflowRequestError({
    message: "Only a verified human authorized to register definitions can decide a plan.",
  });

const unavailable = () =>
  new WorkflowRequestError({ message: "The workflow proposal is no longer available for review." });
const denied = { _tag: "permission_denied" } as const;
const invalid = { _tag: "target_invalidated" } as const;
const fault = { _tag: "internal_fault" } as const;
const decodePlan = Schema.decodeUnknownEffect(WorkflowPlan, { onExcessProperty: "error" });
const decodeProposal = Schema.decodeUnknownEffect(WorkflowPlanProposal, {
  onExcessProperty: "error",
});
const encodeProposal = Schema.encodeEffect(Schema.toCodecJson(WorkflowPlanProposal));

const resolveProposal = Effect.fn("Workflows.resolvePlanProposal")(function* (
  ref: WorkflowPlanProposalRef,
  principal: VerifiedHumanPrincipal,
) {
  const { view, value } = yield* readProposalReceipt({
    ref,
    marker: WorkflowPlanProposalMarker,
    command,
    principal,
  }).pipe(Effect.mapError(unavailable));
  const proposal = yield* decodeProposal(value).pipe(Effect.mapError(unavailable));
  if (
    view.author.kind !== "bot" ||
    view.roomId !== null ||
    view.workItemId !== null ||
    (proposal.plan.botId !== null && proposal.plan.botId !== view.author.botId) ||
    canonicalJsonDigest(proposal.plan) !== proposal.planDigest ||
    canonicalJsonDigest({ plan: proposal.plan, base: proposal.base }) !== ref.proposalDigest
  )
    return yield* unavailable();
  return { proposal, authorBotId: view.author.botId };
});

const readDecision = Effect.fn("Workflows.readPlanDecision")(function* (
  ref: WorkflowPlanProposalRef,
) {
  const sql = yield* SqlClient.SqlClient;
  const stored = yield* readInternalReceipt(sql, decisionId(ref)).pipe(
    Effect.mapError(unavailable),
  );
  if (!stored) return "pending" as const;
  if (stored.command !== decisionCommand || stored.receipt.outcome.kind !== "success")
    return yield* unavailable();
  return yield* Schema.decodeUnknownEffect(choiceCodec)(stored.receipt.outcome.value).pipe(
    Effect.mapError(unavailable),
  );
});

export const readWorkflowPlanProposal = Effect.fn("Workflows.readPlanProposal")(function* (
  ref: WorkflowPlanProposalRef,
  principal: VerifiedHumanPrincipal,
) {
  const { proposal } = yield* resolveProposal(ref, principal);
  const definitions = yield* WorkflowDefinitions;
  return {
    ...proposal,
    decision: yield* readDecision(ref),
    registered: isRegisteredWorkflowPlan(
      yield* definitions.read,
      proposal.plan,
      proposal.planDigest,
    ),
  };
});

const recordDecision = Effect.fn("Workflows.recordPlanDecision")(function* (
  ref: WorkflowPlanProposalRef,
  principal: VerifiedHumanPrincipal,
  decision: Exclude<WorkflowPlanProposalDecision, "pending">,
) {
  if (
    !isVerifiedHumanOperatePrincipal(principal) ||
    !principal.scopes.includes(AuthTerminalOperateScope)
  )
    return yield* reviewDenied();
  const admission = yield* CommandAdmission;
  const rich = yield* RichContentService;
  const sql = yield* SqlClient.SqlClient;
  const authorize = resolveProposal(ref, principal).pipe(
    Effect.provideService(RichContentService, rich),
    Effect.flatMap(({ proposal, authorBotId }) =>
      decision === "approved"
        ? checkWorkflowBot(sql, authorBotId, proposal.plan.projectId ?? null)
        : Effect.void,
    ),
    Effect.mapError(() => denied),
  );
  const receipt = yield* admission
    .admitInternal(
      {
        command: decisionCommand,
        requestId: decisionId(ref),
        payload: { ref, decision },
        encodeValue: (value: Exclude<WorkflowPlanProposalDecision, "pending">) =>
          Effect.succeed(value),
      },
      Effect.succeed({ value: decision, changes: [], effects: [] as const }),
      authorize,
    )
    .pipe(
      Effect.mapError(
        () =>
          new WorkflowRequestError({
            message: "This proposal has already been decided or is no longer available.",
          }),
      ),
    );
  if (receipt.outcome.kind !== "success" || receipt.outcome.value !== decision)
    return yield* new WorkflowRequestError({
      message: "This proposal has already been decided or is no longer available.",
    });
  return decision;
});

export const rejectWorkflowPlanProposal = Effect.fn("Workflows.rejectPlan")(function* (
  ref: WorkflowPlanProposalRef,
  principal: VerifiedHumanPrincipal,
) {
  yield* recordDecision(ref, principal, "rejected");
  return yield* readWorkflowPlanProposal(ref, principal);
});

/** The sole approval path for an assistant-authored plan. It is also callable
 * by the human-confirmed automation flow before activation. Never starts work. */
export const confirmWorkflowPlanProposal = Effect.fn("Workflows.confirmPlan")(function* (
  ref: WorkflowPlanProposalRef,
  principal: VerifiedHumanPrincipal,
) {
  if (
    !isVerifiedHumanOperatePrincipal(principal) ||
    !principal.scopes.includes(AuthTerminalOperateScope)
  )
    return yield* reviewDenied();
  const { proposal, authorBotId } = yield* resolveProposal(ref, principal);
  const sql = yield* SqlClient.SqlClient;
  if (
    proposal.plan.remoteReadTarget !== undefined &&
    !(yield* sql
      .withTransaction(remoteReadTargetIsAvailableInTx(authorBotId, proposal.plan.remoteReadTarget))
      .pipe(Effect.mapError(reviewDenied)))
  )
    return yield* reviewDenied();
  yield* checkWorkflowBot(sql, authorBotId, proposal.plan.projectId ?? null).pipe(
    Effect.mapError((error) => new WorkflowRequestError({ message: error.message })),
  );
  yield* validateWorkflowPlanModels(proposal.plan).pipe(
    Effect.mapError((error) => new WorkflowRequestError({ message: error.reason })),
  );
  // The durable human decision and the filesystem registration have separate
  // commits. A retry of the same decision recovers the exact existing version;
  // rejecting that already-approved proposal cannot win a second decision.
  yield* recordDecision(ref, principal, "approved");
  const definitions = yield* WorkflowDefinitions;
  return yield* definitions.registerPlan(proposal.plan, proposal.base);
});

// Remote proposals confer no authority. Ordinary proposals keep the authenticated local scope.
const localWorkflowProposal = (requested: WorkflowPlan, projectId: WorkflowPlan["projectId"]) =>
  requested.remoteReadTarget !== undefined
    ? projectId == null
      ? requested
      : undefined
    : requested.botId !== null && requested.projectId === undefined && projectId != null
      ? { ...requested, projectId }
      : requested;

export const proposeWorkflowPlan = Effect.fn("Workflows.proposePlan")(function* (input: {
  readonly plan: WorkflowPlan;
}) {
  const mcpDenied = new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "Proposing a workflow requires an authorized active Main Bot.",
  });
  const scope = yield* McpInvocationContext;
  const thread = scope.thread;
  if (
    !thread?.execution ||
    thread.subagent ||
    scope.client ||
    scope.executionKind !== "bot_main" ||
    !scope.toolCallId
  )
    return yield* mcpDenied;
  const credential = {
    threadId: thread.threadId,
    providerInstanceId: thread.providerInstanceId,
    execution: thread.execution,
  };
  const sourceAuth = yield* SourceAuthorization;
  const rich = yield* RichContentService;
  const readCaller = readToolExecutionCaller(sourceAuth, credential, WorkflowPlanProposalToolName);
  const caller = yield* readCaller.pipe(Effect.mapError(() => mcpDenied));
  if (caller?.kind !== "bot_main" || caller.threadId !== thread.threadId) return yield* mcpDenied;
  const requested = yield* decodePlan(input.plan).pipe(
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Invalid structured workflow plan.",
        }),
    ),
  );
  const plan = localWorkflowProposal(requested, caller.projectId);
  if (plan === undefined) return yield* mcpDenied;
  const authorize = Effect.gen(function* () {
    const live = yield* readCaller;
    if (
      live?.kind !== "bot_main" ||
      live.threadId !== caller.threadId ||
      live.botId !== caller.botId ||
      live.bindingId !== caller.bindingId ||
      live.generation !== caller.generation ||
      live.projectId !== caller.projectId ||
      (plan.botId !== null && plan.botId !== live.botId) ||
      (plan.projectId != null && plan.projectId !== live.projectId)
    )
      return yield* Effect.fail(denied);
    if (
      plan.remoteReadTarget !== undefined &&
      !(yield* remoteReadTargetIsAvailableInTx(live.botId, plan.remoteReadTarget))
    )
      return yield* Effect.fail(denied);
    if (
      plan.projectId != null &&
      (yield* sourceAuth.checkProjectAccessReadOnly(live, plan.projectId)).decision !== "allow"
    )
      return yield* Effect.fail(denied);
    yield* rich.authorizeCreateView(credential).pipe(Effect.mapError(() => denied));
  }).pipe(Effect.mapError(() => denied));
  const definitions = yield* WorkflowDefinitions;
  const admission = yield* CommandAdmission;
  const registry = yield* ProviderRegistry;
  const requestId = RequestId.make(
    "workflow-plan:" + canonicalJsonDigest([credential, scope.toolCallId]),
  );
  let prepared = false;
  const receipt = yield* admission
    .admitInternal(
      {
        command,
        requestId,
        payload: plan,
        encodeValue: encodeProposal,
      },
      Effect.gen(function* () {
        if (!prepared) return yield* Effect.fail(fault);
        const files = yield* definitions.read;
        const current = workflowPlanBase(files, plan.name);
        if ("problem" in current || plan.version !== (current.base?.version ?? 0) + 1)
          return yield* Effect.fail(invalid);
        const proposalDigest = canonicalJsonDigest({ plan, base: current.base });
        const ref = yield* createProposalCarrier({
          credential,
          requestId,
          marker: WorkflowPlanProposalMarker,
          proposalDigest,
          title: "Workflow proposal",
          description:
            "Review the workflow plan before registering a new version. No workflow has been started.",
        }).pipe(
          Effect.provideService(RichContentService, rich),
          Effect.mapError(() => fault),
        );
        return {
          value: { ref, plan, base: current.base, planDigest: canonicalJsonDigest(plan) },
          changes: [],
          effects: [] as const,
        };
      }),
      authorize,
      (commit) =>
        Effect.gen(function* () {
          yield* authorize;
          yield* validateWorkflowPlanModels(plan).pipe(
            Effect.provideService(ProviderRegistry, registry),
            Effect.mapError(() => invalid),
          );
          prepared = true;
          return yield* commit;
        }),
    )
    .pipe(
      Effect.mapError((error) =>
        error._tag === "permission_denied"
          ? mcpDenied
          : new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "Could not prepare the workflow proposal.",
            }),
      ),
    );
  if (receipt.outcome.kind !== "success")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "Could not prepare the proposed version. Check the current workflow version and model selection.",
    });
  const proposal = yield* decodeProposal(receipt.outcome.value).pipe(
    Effect.mapError(() => mcpDenied),
  );
  return { ref: proposal.ref, status: "pending" as const };
});

/** Bind once at the host RPC boundary; unavailable optional services do not
 * make older read-only/test host sessions unable to load. */
export const makeWorkflowProposalOperations = Effect.fn("Workflows.proposalOperations")(
  function* () {
    const rich = Option.getOrUndefined(yield* Effect.serviceOption(RichContentService));
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
    const definitions = Option.getOrUndefined(yield* Effect.serviceOption(WorkflowDefinitions));
    const admission = Option.getOrUndefined(yield* Effect.serviceOption(CommandAdmission));
    const registry = Option.getOrUndefined(yield* Effect.serviceOption(ProviderRegistry));
    if (!rich || !sql || !definitions || !admission || !registry) {
      const failed = (_ref: WorkflowPlanProposalRef, _principal: VerifiedHumanPrincipal) =>
        Effect.fail(unavailable());
      return { read: failed, confirm: failed, reject: failed };
    }
    const context = Context.make(RichContentService, rich).pipe(
      Context.add(SqlClient.SqlClient, sql),
      Context.add(WorkflowDefinitions, definitions),
      Context.add(CommandAdmission, admission),
      Context.add(ProviderRegistry, registry),
    );
    return {
      read: (ref: WorkflowPlanProposalRef, principal: VerifiedHumanPrincipal) =>
        readWorkflowPlanProposal(ref, principal).pipe(Effect.provideContext(context)),
      confirm: (ref: WorkflowPlanProposalRef, principal: VerifiedHumanPrincipal) =>
        confirmWorkflowPlanProposal(ref, principal).pipe(Effect.provideContext(context)),
      reject: (ref: WorkflowPlanProposalRef, principal: VerifiedHumanPrincipal) =>
        rejectWorkflowPlanProposal(ref, principal).pipe(Effect.provideContext(context)),
    };
  },
);
