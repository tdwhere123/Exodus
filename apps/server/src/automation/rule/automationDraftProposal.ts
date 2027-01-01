import {
  AutomationDraftData,
  AutomationProposalInput,
  AutomationDraftReceipt,
  AutomationDraftDecisionResult,
  AutomationDraftRequestError,
  type AutomationDraftDetails,
  type AutomationProposalRef,
  type AutomationDraftProposalResult,
  AutomationProposalToolName,
} from "@exodus/contracts/automation";
import { RequestId } from "@exodus/contracts/protocol/identity";
import type { WorkflowRemoteReadReview } from "@exodus/contracts/workflow";
import { EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { RichContentService } from "../../content/rich/richContentService.ts";
import {
  createProposalCarrier,
  readProposalReceipt,
} from "../../content/rich/authorizedProposal.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import {
  canonicalJsonDigest,
  readInternalReceipt,
} from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import {
  readToolExecutionCaller,
  type ToolExecutionCredential,
} from "../../source/reader/personaAccess.ts";
import {
  confirmWorkflowPlanProposal,
  readWorkflowPlanProposal,
} from "../../workflow/run/workflowPlanProposal.ts";
import {
  prepareDraftData,
  prepareObservationDraft,
  activateObservationDraft,
  readDraftSource,
  draftSourceDigest,
  draftDenied,
  draftInvalid,
} from "./automationDraftSource.ts";
import {
  readObservationRuleInTx,
  readSubscriptionInTx,
} from "../../observation/truth/observationStore.ts";
import { activateAutomationDraft, validateDraftOwner } from "./automationDraftActivation.ts";
import {
  inspectOwnedAutomations,
  prepareAutomationEdit,
  activateAutomationEdit,
} from "./automationDraftEdit.ts";

const AutomationProposalMarker = "automationProposal";
const proposeCommand = "automation.draft.propose";
const decisionCommand = "automation.draft.decide";
const unavailable = () =>
  new AutomationDraftRequestError({
    message: "The automation proposal is unavailable or its authorization changed.",
  });
const decodeInput = Schema.decodeUnknownEffect(AutomationProposalInput, {
  onExcessProperty: "error",
});
const decodeData = Schema.decodeUnknownEffect(AutomationDraftData, { onExcessProperty: "error" });
const decodeReceipt = Schema.decodeUnknownEffect(AutomationDraftReceipt, {
  onExcessProperty: "error",
});
const encodeReceipt = Schema.encodeEffect(Schema.toCodecJson(AutomationDraftReceipt));
const decodeDecision = Schema.decodeUnknownEffect(AutomationDraftDecisionResult, {
  onExcessProperty: "error",
});
const encodeDecision = Schema.encodeEffect(Schema.toCodecJson(AutomationDraftDecisionResult));
const decisionId = (ref: AutomationProposalRef) =>
  RequestId.make("automation-draft-decision:" + canonicalJsonDigest(ref));
// Serialize confirmation/rejection through the same lock while the existing workflow registry
// performs its filesystem work outside the database transaction.
const decisionLock = Semaphore.makeUnsafe(1);
const safeDraft = (input: AutomationProposalInput) =>
  Buffer.byteLength(JSON.stringify(input), "utf8") <= 16 * 1024;

export const proposeAutomation = Effect.fn("AutomationDraft.propose")(function* (
  credential: ToolExecutionCredential,
  toolCallId: string,
  raw: unknown,
) {
  const input = yield* decodeInput(raw).pipe(Effect.mapError(unavailable));
  if (!safeDraft(input) || !toolCallId) return yield* unavailable();
  const sourceAuth = yield* SourceAuthorization;
  const rich = Option.getOrUndefined(yield* Effect.serviceOption(RichContentService));
  if (rich === undefined) return yield* unavailable();
  const admission = yield* CommandAdmission;
  const authorize = Effect.gen(function* () {
    const caller = yield* readToolExecutionCaller(
      sourceAuth,
      credential,
      AutomationProposalToolName,
    );
    if (!caller || caller.kind !== "bot_main") return yield* Effect.fail(draftDenied);
    return caller;
  }).pipe(Effect.mapError(() => draftDenied));
  const registry = Option.getOrUndefined(yield* Effect.serviceOption(EnvironmentSourceRegistry));
  if ("inspectOwned" in input) {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const caller = yield* authorize;
          return yield* inspectOwnedAutomations(caller, registry);
        }),
      )
      .pipe(Effect.mapError(unavailable));
  }
  const prefix = "automation-draft:" + canonicalJsonDigest(credential) + ":";
  const requestId = RequestId.make(prefix + canonicalJsonDigest(toolCallId));
  const receipt = yield* admission
    .admitInternal<AutomationDraftReceipt>(
      {
        command: proposeCommand,
        requestId,
        payload: input,
        encodeValue: encodeReceipt,
      },
      Effect.gen(function* () {
        const caller = yield* authorize;
        const sql = yield* SqlClient.SqlClient;
        const [count] = yield* sql<{ n: number | bigint }>`SELECT COUNT(*) AS n
      FROM exodus_command_receipts WHERE request_id LIKE ${prefix + "%"} AND command=${proposeCommand}`;
        if (Number(count?.n ?? 0) >= 4) return yield* Effect.fail(draftInvalid);
        const data: AutomationDraftData =
          "observe" in input
            ? yield* prepareObservationDraft(input.observe, caller, registry).pipe(
                Effect.mapError(() => draftInvalid),
              )
            : "edit" in input
              ? yield* prepareAutomationEdit(input.edit, caller, registry).pipe(
                  Effect.mapError(() => draftInvalid),
                )
              : yield* prepareDraftData(input, caller).pipe(Effect.mapError(() => draftInvalid));
        const ref = yield* createProposalCarrier({
          credential,
          requestId,
          marker: AutomationProposalMarker,
          proposalDigest: canonicalJsonDigest(data),
          title:
            "observe" in data
              ? "Observation proposal"
              : "edit" in data
                ? "Automation edit proposal"
                : "Automation proposal",
          description:
            "observe" in data
              ? "Review this personal listener. No automatic work or new read permission will be enabled."
              : "edit" in data
                ? "Review the exact changes before updating this automation; its current rule is unchanged."
                : "Review this automation and its exact permissions before enabling it.",
        }).pipe(
          Effect.provideService(RichContentService, rich),
          Effect.mapError(() => draftInvalid),
        );
        return { value: { ref, ...data }, changes: [], effects: [] };
      }),
      authorize.pipe(Effect.asVoid),
    )
    .pipe(Effect.mapError(unavailable));
  if (receipt.outcome.kind !== "success") return yield* unavailable();
  const proposal = yield* decodeReceipt(receipt.outcome.value).pipe(Effect.mapError(unavailable));
  return {
    ref: proposal.ref,
    status: "pending",
    summary:
      "observe" in proposal
        ? "Awaiting human approval; no listener has been created."
        : "edit" in proposal
          ? "Awaiting human approval; the existing rule is unchanged."
          : "Awaiting human approval; no automation has started.",
  } satisfies AutomationDraftProposalResult;
});

const readProposal = Effect.fn("AutomationDraft.read")(function* (
  ref: AutomationProposalRef,
  principal: VerifiedHumanPrincipal,
) {
  const { value, view } = yield* readProposalReceipt({
    ref,
    principal,
    marker: AutomationProposalMarker,
    command: proposeCommand,
  }).pipe(Effect.mapError(unavailable));
  const proposal = yield* decodeReceipt(value).pipe(Effect.mapError(unavailable));
  const { ref: _ref, ...rest } = proposal;
  const data = yield* decodeData(rest).pipe(Effect.mapError(unavailable));
  if (
    canonicalJsonDigest(data) !== ref.proposalDigest ||
    view.author.kind !== "bot" ||
    view.author.botId !== data.botId ||
    view.author.originBindingId !== data.bindingId ||
    view.conversationId !== data.conversationId
  )
    return yield* unavailable();
  return proposal;
});

const readDecision = Effect.fn("AutomationDraft.readDecision")(function* (
  ref: AutomationProposalRef,
) {
  const sql = yield* SqlClient.SqlClient;
  const stored = yield* readInternalReceipt(sql, decisionId(ref)).pipe(
    Effect.mapError(unavailable),
  );
  if (!stored) return null;
  if (stored.command !== decisionCommand || stored.receipt.outcome.kind !== "success")
    return yield* unavailable();
  const value = yield* decodeDecision(stored.receipt.outcome.value).pipe(
    Effect.mapError(unavailable),
  );
  if (canonicalJsonDigest(value.ref) !== canonicalJsonDigest(ref)) return yield* unavailable();
  return value;
});

export const readAutomationDraft = Effect.fn("AutomationDraft.details")(function* (
  ref: AutomationProposalRef,
  principal: VerifiedHumanPrincipal,
) {
  const proposal = yield* readProposal(ref, principal);
  const decision = yield* readDecision(ref);
  const rule =
    decision?.status === "active"
      ? yield* readObservationRuleInTx(decision.ruleId).pipe(Effect.mapError(unavailable))
      : undefined;
  const subscription =
    decision?.status === "subscribed"
      ? yield* readSubscriptionInTx(decision.subscriptionId).pipe(Effect.mapError(unavailable))
      : undefined;
  return {
    ...proposal,
    decision,
    ruleStatus: rule?.status ?? null,
    ...("observe" in proposal ? { subscriptionStatus: subscription?.status ?? null } : {}),
  } satisfies AutomationDraftDetails;
});

const verifyRemoteDraftReview = Effect.fn("AutomationDraft.verifyRemoteReview")(function* (
  existing: AutomationDraftDetails,
  principal: VerifiedHumanPrincipal,
  approve: boolean,
  review: WorkflowRemoteReadReview | undefined,
) {
  const remote =
    "draft" in existing && existing.draft.execution.kind === "workflow"
      ? existing.draft.execution.remoteRead
      : undefined;
  if (!approve || remote === undefined) {
    if (review !== undefined) return yield* unavailable();
    return undefined;
  }
  if (
    !review ||
    !("draft" in existing) ||
    existing.draft.execution.kind !== "workflow" ||
    existing.draft.trigger.kind !== "schedule" ||
    existing.projectId !== null ||
    existing.draft.execution.readProjectFiles
  )
    return yield* unavailable();
  const plan = yield* readWorkflowPlanProposal(existing.draft.execution.proposal, principal).pipe(
    Effect.mapError(unavailable),
  );
  if (
    !plan.plan.remoteReadTarget ||
    plan.plan.botId !== existing.botId ||
    (plan.plan.projectId ?? null) !== null ||
    canonicalJsonDigest(plan.plan.remoteReadTarget) !== canonicalJsonDigest(remote.target) ||
    canonicalJsonDigest({ ...remote, planDigest: plan.planDigest }) !== canonicalJsonDigest(review)
  )
    return yield* unavailable();
  return { plan, review, sessionId: principal.sessionId };
});

const confirmDraftWorkflow = Effect.fn("AutomationDraft.confirmWorkflow")(function* (
  proposal: AutomationDraftReceipt,
  approve: boolean,
  principal: VerifiedHumanPrincipal,
  remoteReview: Effect.Success<ReturnType<typeof verifyRemoteDraftReview>>,
) {
  let workflow;
  let workerCount = 0;
  if (approve && "draft" in proposal && proposal.draft.execution.kind === "workflow") {
    const target = proposal.draft.execution.proposal;
    const plan =
      remoteReview?.plan ??
      (yield* readWorkflowPlanProposal(target, principal).pipe(Effect.mapError(unavailable)));
    if ((plan.plan.remoteReadTarget === undefined) !== (remoteReview === undefined))
      return yield* unavailable();
    if (
      plan.plan.botId !== null &&
      (plan.plan.botId !== proposal.botId || (plan.plan.projectId ?? null) !== proposal.projectId)
    )
      return yield* unavailable();
    workerCount = plan.plan.nodes.filter((node) => node.kind === "worker").length;
    if (
      proposal.draft.execution.readProjectFiles &&
      (workerCount === 0 ||
        proposal.projectId === null ||
        plan.plan.projectId !== proposal.projectId)
    )
      return yield* unavailable();
    workflow = yield* confirmWorkflowPlanProposal(target, principal).pipe(
      Effect.mapError(unavailable),
    );
    if (
      !workflow.registered ||
      workflow.workflow !== plan.plan.name ||
      workflow.version !== plan.plan.version ||
      workflow.planDigest !== plan.planDigest
    )
      return yield* unavailable();
  }
  return { workflow, workerCount };
});

export const decideAutomationDraft = Effect.fn("AutomationDraft.decide")(function* (
  ref: AutomationProposalRef,
  principal: VerifiedHumanPrincipal,
  approve: boolean,
  remoteReadReview?: WorkflowRemoteReadReview,
) {
  if (!isVerifiedHumanOperatePrincipal(principal)) return yield* unavailable();
  const existing = yield* readAutomationDraft(ref, principal);
  const remoteReview = yield* verifyRemoteDraftReview(
    existing,
    principal,
    approve,
    remoteReadReview,
  );
  if (existing.decision) {
    if ((existing.decision.status !== "rejected") !== approve) return yield* unavailable();
    return existing.decision;
  }
  const {
    decision: _decision,
    ruleStatus: _ruleStatus,
    subscriptionStatus: _subscriptionStatus,
    ...proposal
  } = existing;
  const auth = yield* SourceAuthorization;
  const admission = yield* CommandAdmission;
  const registry = Option.getOrUndefined(yield* Effect.serviceOption(EnvironmentSourceRegistry));
  if (approve) {
    yield* validateDraftOwner(proposal, auth).pipe(Effect.mapError(unavailable));
    if ("draft" in proposal && proposal.draft.trigger.kind === "existing") {
      const source = yield* readDraftSource(
        proposal.draft.trigger,
        proposal.botId,
        proposal.projectId,
      ).pipe(Effect.mapError(unavailable));
      if (draftSourceDigest(source) !== proposal.source?.configurationDigest)
        return yield* unavailable();
    }
  }
  const { workflow, workerCount } = yield* confirmDraftWorkflow(
    proposal,
    approve,
    principal,
    remoteReview,
  );
  const requestId = decisionId(ref);
  const rich = yield* RichContentService;
  const authorize = readProposal(ref, principal).pipe(
    Effect.provideService(RichContentService, rich),
    Effect.flatMap((value) => (approve ? validateDraftOwner(value, auth) : Effect.void)),
    Effect.mapError(() => draftDenied),
  );
  const decision: Effect.Effect<
    AutomationDraftDecisionResult,
    typeof draftInvalid,
    SqlClient.SqlClient
  > = approve
    ? "observe" in proposal
      ? activateObservationDraft(proposal, requestId, registry).pipe(
          Effect.mapError(() => draftInvalid),
        )
      : "edit" in proposal
        ? activateAutomationEdit(proposal, requestId, registry).pipe(
            Effect.mapError(() => draftInvalid),
          )
        : activateAutomationDraft(
            proposal,
            requestId,
            auth,
            registry,
            workflow,
            workerCount,
            remoteReview,
          ).pipe(Effect.mapError(() => draftInvalid))
    : Effect.succeed({ ref, status: "rejected" });
  const receipt = yield* admission
    .admitInternal<AutomationDraftDecisionResult>(
      {
        requestId,
        command: decisionCommand,
        payload: {
          ref,
          approve,
          ...(remoteReview === undefined
            ? {}
            : {
                remoteReadReview: remoteReview.review,
                reviewedBySessionId: remoteReview.sessionId,
              }),
        },
        encodeValue: encodeDecision,
      },
      decision.pipe(Effect.map((value) => ({ value, changes: [], effects: [] }))),
      authorize,
    )
    .pipe(Effect.mapError(unavailable));
  if (receipt.outcome.kind !== "success") return yield* unavailable();
  return yield* decodeDecision(receipt.outcome.value).pipe(Effect.mapError(unavailable));
}, decisionLock.withPermits(1));
