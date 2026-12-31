import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type {
  AutomationDraftEditData,
  AutomationDraftEditReceipt,
  AutomationDraftDecisionResult,
  AutomationEditInput,
  AutomationEditSummary,
  AutomationOwnedRulesResult,
} from "@exodus/contracts/automation";
import type { ObservationRule } from "@exodus/contracts/observation";
import {
  ObservationRuleId,
  PositiveInt,
  type RequestId,
} from "@exodus/contracts/protocol/identity";
import type { EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import {
  readObservationRuleInTx,
  readSubscriptionInTx,
  notifyObservationCommitted,
} from "../../observation/truth/observationStore.ts";
import { confirmProposalInTx } from "../grant/automationGrants.ts";
import { describeDraftSource, draftInvalid, draftSourceDigest } from "./automationDraftSource.ts";
import { checkRuleActivationInTx, resolvedRuleReportTarget } from "./automationRuleActivation.ts";
import { updateRule } from "./automationRuleCrud.ts";

type Registry = EnvironmentSourceRegistry["Service"] | undefined;
type Owner = Pick<AutomationDraftEditData, "botId" | "projectId" | "conversationId">;
const digest = canonicalJsonDigest;

/** Only the exact original owner, audience, grant and hourly cadence are eligible. */
const readOwned = Effect.fn("AutomationDraft.readOwnedRule")(function* (
  owner: Owner,
  ruleId: ObservationRuleId,
  registry: Registry,
) {
  const rule = yield* readObservationRuleInTx(ruleId);
  if (
    !rule ||
    rule.creatorKind !== "bot" ||
    rule.responsibleBotId !== owner.botId ||
    rule.targetProjectId !== owner.projectId ||
    resolvedRuleReportTarget(rule) !== owner.conversationId ||
    rule.action.audience.kind !== "bot_private" ||
    rule.action.audience.botId !== owner.botId ||
    (rule.status !== "active" && rule.status !== "paused") ||
    rule.pendingProposal !== null ||
    rule.grantId === null ||
    rule.grantRevision === null ||
    rule.quotaWindowMs !== 3_600_000 ||
    rule.maxWakesPerWindow > 60
  )
    return yield* Effect.fail(draftInvalid);
  const source = yield* readSubscriptionInTx(rule.subscriptionId);
  if (!source || source.status !== "active") return yield* Effect.fail(draftInvalid);
  const { grant, authorized } = yield* checkRuleActivationInTx(rule, rule.grantId, registry);
  if (
    !authorized ||
    !grant ||
    grant.grantId !== rule.grantId ||
    grant.revision !== rule.grantRevision
  )
    return yield* Effect.fail(draftInvalid);
  const prompt =
    rule.executorKind === "bot_worker" && typeof rule.action.params.prompt === "string"
      ? rule.action.params.prompt
      : undefined;
  if (
    (rule.executorKind === "bot_worker" && prompt === undefined) ||
    (rule.executorKind === "deterministic_workflow" &&
      (!rule.workflowName ||
        rule.action.workflowVersion === undefined ||
        rule.action.workflowPlanDigest === undefined))
  )
    return yield* Effect.fail(draftInvalid);
  const summary: AutomationEditSummary = {
    title: rule.action.subject,
    ...(prompt === undefined ? {} : { prompt }),
    maxRunsPerHour: rule.maxWakesPerWindow,
    status: rule.status,
    ...(rule.workflowName === null ? {} : { workflowName: rule.workflowName }),
    ...(rule.action.workflowVersion === undefined
      ? {}
      : { workflowVersion: rule.action.workflowVersion }),
  };
  return { rule, source, summary, grantId: grant.grantId, grantRevision: grant.revision };
});

export const inspectOwnedAutomations = Effect.fn("AutomationDraft.inspectOwned")(function* (
  owner: Owner,
  registry: Registry,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ ruleId: string }>`
    SELECT rule_id AS ruleId FROM exodus_observation_rules
    WHERE responsible_bot_id = ${owner.botId} AND target_project_id IS ${owner.projectId}
      AND report_target_conversation_id = ${owner.conversationId} AND creator_kind = 'bot'
      AND status IN ('active', 'paused') AND pending_proposal_json IS NULL
    ORDER BY rule_id LIMIT 32
  `;
  const values = yield* Effect.forEach(rows, ({ ruleId }) =>
    readOwned(owner, ObservationRuleId.make(ruleId), registry).pipe(Effect.option),
  );
  return {
    status: "owned",
    rules: values.flatMap((value) =>
      Option.isSome(value)
        ? [
            {
              ruleId: value.value.rule.ruleId,
              version: value.value.rule.version,
              ...value.value.summary,
            },
          ]
        : [],
    ),
  } satisfies AutomationOwnedRulesResult;
});

export const prepareAutomationEdit = Effect.fn("AutomationDraft.prepareEdit")(function* (
  input: AutomationEditInput,
  caller: ExecutionCallerContext,
  registry: Registry,
) {
  if (caller.kind !== "bot_main") return yield* Effect.fail(draftInvalid);
  const {
    rule,
    source,
    summary: before,
    grantId,
    grantRevision,
  } = yield* readOwned(caller, input.ruleId, registry);
  const { title, prompt, maxRunsPerHour } = input.patch;
  if (
    rule.version !== input.expectedVersion ||
    (prompt !== undefined && before.prompt === undefined) ||
    (maxRunsPerHour !== undefined && maxRunsPerHour > before.maxRunsPerHour)
  )
    return yield* Effect.fail(draftInvalid);
  const after: AutomationEditSummary = {
    ...before,
    ...(title === undefined ? {} : { title }),
    ...(prompt === undefined ? {} : { prompt }),
    maxRunsPerHour: maxRunsPerHour ?? before.maxRunsPerHour,
  };
  if (digest(before) === digest(after)) return yield* Effect.fail(draftInvalid);
  return {
    botId: caller.botId,
    bindingId: caller.bindingId,
    bindingGeneration: caller.generation,
    threadId: caller.threadId,
    conversationId: caller.conversationId,
    projectId: caller.projectId,
    toolIds: rule.action.toolIds,
    maxRunsPerHour: after.maxRunsPerHour,
    source: describeDraftSource(source),
    edit: {
      ruleId: rule.ruleId,
      version: rule.version,
      grantId,
      grantRevision,
      subscriptionId: source.subscriptionId,
      sourceVersion: source.version,
      ruleDigest: digest(rule),
      before,
      after,
    },
  } satisfies AutomationDraftEditData;
});

/** Called only in the human decision's existing admission transaction. */
export const activateAutomationEdit = Effect.fn("AutomationDraft.applyEdit")(function* (
  data: AutomationDraftEditReceipt,
  requestId: RequestId,
  registry: Registry,
) {
  const { edit } = data;
  const { rule, source, summary, grantId, grantRevision } = yield* readOwned(
    data,
    edit.ruleId,
    registry,
  );
  if (
    rule.version !== edit.version ||
    digest(rule) !== edit.ruleDigest ||
    digest(summary) !== digest(edit.before) ||
    grantId !== edit.grantId ||
    grantRevision !== edit.grantRevision ||
    source.subscriptionId !== edit.subscriptionId ||
    source.version !== edit.sourceVersion ||
    draftSourceDigest(source) !== data.source?.configurationDigest
  )
    return yield* Effect.fail(draftInvalid);
  const { after } = edit;
  if (
    after.maxRunsPerHour > summary.maxRunsPerHour ||
    after.status !== summary.status ||
    after.workflowName !== summary.workflowName ||
    after.workflowVersion !== summary.workflowVersion ||
    (after.prompt === undefined) !== (summary.prompt === undefined)
  )
    return yield* Effect.fail(draftInvalid);
  const now = DateTime.formatIso(yield* DateTime.now);
  const action: ObservationRule["action"] = {
    ...rule.action,
    subject: after.title,
    params:
      after.prompt === undefined
        ? rule.action.params
        : { ...rule.action.params, prompt: after.prompt },
  };
  // updateRule's human path applies narrowing directly, or creates its ordinary pending proposal for a changed subject/prompt. Both paths stay inside this approved transaction.
  const updated = yield* updateRule(
    {
      command: "automation.rule.update",
      requestId,
      expectedVersion: rule.version,
      payload: {
        ruleId: rule.ruleId,
        subscriptionId: rule.subscriptionId,
        action,
        grantId,
        maxWakesPerWindow: PositiveInt.make(after.maxRunsPerHour),
      },
    },
    now,
    registry,
  );
  let final = updated.rule;
  if (updated.approvalRequired) {
    const proposal = final.pendingProposal;
    if (
      !proposal ||
      proposal.expectedGrantRevision !== grantRevision ||
      digest(proposal.proposedAction) !== digest(action) ||
      proposal.proposedPolicy?.maxWakesPerWindow !== after.maxRunsPerHour
    )
      return yield* Effect.fail(draftInvalid);
    const payload = {
      ruleId: rule.ruleId,
      subscriptionId: rule.subscriptionId,
      grantId,
      expectedGrantRevision: grantRevision,
      proposalDigest: proposal.proposalDigest,
      proposalRequestId: proposal.requestId,
    };
    const confirmed = yield* confirmProposalInTx(
      { command: "automation.confirmProposal", requestId, expectedVersion: final.version, payload },
      payload,
      now,
      registry,
    );
    const applied = yield* readObservationRuleInTx(rule.ruleId);
    if (!applied || applied.version !== confirmed.value.version)
      return yield* Effect.fail(draftInvalid);
    final = applied;
  }
  if (
    final.grantId !== grantId ||
    final.grantRevision !== grantRevision ||
    final.pendingProposal !== null ||
    final.status !== rule.status ||
    final.subscriptionId !== rule.subscriptionId ||
    final.workflowName !== rule.workflowName ||
    final.quotaWindowMs !== rule.quotaWindowMs ||
    final.coalesceWindowMs !== rule.coalesceWindowMs ||
    final.offlineCatchupEnabled !== rule.offlineCatchupEnabled ||
    final.resumeAfterSequence !== rule.resumeAfterSequence ||
    final.maxWakesPerWindow !== after.maxRunsPerHour ||
    digest(final.action) !== digest(action)
  )
    return yield* Effect.fail(draftInvalid);
  const sql = yield* SqlClient.SqlClient;
  yield* sql.afterCommit(notifyObservationCommitted);
  return {
    ref: data.ref,
    status: "active",
    ruleId: final.ruleId,
    grantId,
    subscriptionId: final.subscriptionId,
    version: final.version,
  } satisfies AutomationDraftDecisionResult;
});
