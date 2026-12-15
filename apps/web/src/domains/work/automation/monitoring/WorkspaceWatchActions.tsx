import type { AutomationGrantCeiling } from "@exodus/contracts/automation";
import type { ObservationRule, ObservationSubscription } from "@exodus/contracts/observation";
import {
  AutomationGrantId,
  NonNegativeInt,
  PositiveInt,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";
import { Button } from "~/ui/primitives/button";
import { ConnectedAutomationEditorModal } from "../connected/ConnectedAutomationEditorModal";
import {
  buildApproveAutomationProposalPlan,
  buildApproveContinuousGrantPlan,
  buildRevokeContinuousGrantPlan,
  classifyAutomationCommandResult,
  makeAutomationRequestId,
  selectAutomationReportTargets,
  type AutomationCommandPlan,
} from "../connected/automationProjection";
import { useConnectedAutomationRuntime } from "../connected/useAutomationRuntime";
import { resolveContinuousGrantState } from "../connected/automationDisplayHelpers";
import { WORKSPACE_FILES_SOURCE_KIND } from "../sources/subscriptionSourceConfig";

function listenerCeiling(
  subscription: ObservationSubscription,
  projectId: ProjectId,
  rule: ObservationRule,
): AutomationGrantCeiling {
  const targetId = rule.action.reportTargetConversationId ?? rule.reportTargetConversationId;
  const audience = rule.action.audience;
  return {
    schemaVersion: 1,
    sourceSelectors: [
      {
        ownerKind: "project",
        projectId,
        sourceKind: WORKSPACE_FILES_SOURCE_KIND,
        subscription: {
          subscriptionId: subscription.subscriptionId,
          ruleId: rule.ruleId,
          targetKey: subscription.targetKey,
          filterDigest: subscription.filterDigest,
        },
      },
    ],
    triggers: [WORKSPACE_FILES_SOURCE_KIND],
    allowedActions: [{ schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience }],
    allowedToolIds: [],
    allowedAudiences: [audience],
    allowedReportConversationIds: targetId ? [targetId] : [],
    runtimeCeiling: { maxRuntimeMode: "approval-required" },
    minIntervalMs: NonNegativeInt.make(0),
    quotaWindowMs: PositiveInt.make(3_600_000),
    maxRunsPerWindow: PositiveInt.make(10),
    maxCostUnitsPerWindow: null,
    maxConcurrency: PositiveInt.make(1),
    maxDepth: NonNegativeInt.make(0),
    maxFanOut: PositiveInt.make(1),
    allowWebhook: false,
    allowOfflineCatchup: false,
  };
}

export function WorkspaceWatchActions({
  subscription,
}: {
  readonly subscription: ObservationSubscription;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const sending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const { domainState, observationState, dispatchCommand, liveStatus } =
    useConnectedAutomationRuntime({});
  const projectId = subscription.projectId;
  if (
    !projectId ||
    liveStatus !== "ready" ||
    observationState.subscriptions[subscription.subscriptionId]?.version !== subscription.version
  )
    return null;
  const rules = Object.values(observationState.rules).filter(
    (rule) =>
      rule.subscriptionId === subscription.subscriptionId &&
      rule.status !== "unbound" &&
      rule.status !== "revoked",
  );
  const targets = selectAutomationReportTargets(domainState);
  const access = Object.values(domainState.grants).filter(
    (grant) =>
      grant.projectId === projectId &&
      grant.status === "active" &&
      domainState.bots[grant.botId]?.lifecycle === "active",
  );
  async function send(plan: AutomationCommandPlan) {
    if (sending.current) return;
    if (plan.kind === "invalid") {
      setError(plan.message);
      return;
    }
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      const receipt = classifyAutomationCommandResult(await dispatchCommand(plan.envelope));
      if (receipt.kind === "error") setError(receipt.message);
    } catch {
      setError(gt("Check the Host before retrying. The result is unknown."));
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return (
    <section className="grid gap-2 text-xs" aria-label={gt("Listener automations")}>
      <p className="text-(--ex-text-muted)">
        <T>Changes appear in Activity. A report or ongoing task needs a separate rule.</T>
      </p>
      {rules.map((rule) => {
        const botId = rule.responsibleBotId;
        const targetId = rule.action.reportTargetConversationId ?? rule.reportTargetConversationId;
        const target = targets.find((item) => item.conversationId === targetId);
        const grant = Object.values(observationState.automationGrants).find(
          (candidate) =>
            candidate.botId === botId &&
            candidate.revokedAt === null &&
            candidate.ceiling.sourceSelectors.some(
              (selector) =>
                selector.ownerKind === "project" &&
                selector.subscription?.ruleId === rule.ruleId &&
                selector.subscription.subscriptionId === subscription.subscriptionId,
            ),
        );
        const bound = resolveContinuousGrantState(observationState, rule);
        const allowed = access.some((row) => row.botId === botId);
        const audience = rule.action.audience;
        const canGrant =
          botId &&
          allowed &&
          rule.creatorKind === "user" &&
          rule.targetProjectId === projectId &&
          rule.executorKind === "bot_worker" &&
          audience.kind === "project" &&
          audience.projectId === projectId &&
          rule.action.toolIds.length === 0 &&
          !rule.offlineCatchupEnabled &&
          (!targetId || target);
        return (
          <div key={rule.ruleId} className="grid gap-1">
            <strong>{rule.action.subject}</strong>
            <span>
              {botId ? domainState.bots[botId]?.name : rule.workflowName} ·{" "}
              {targetId ? (target?.label ?? gt("Target unavailable")) : gt("Activity only")}
            </span>
            {botId && !allowed ? (
              <T>Project access required</T>
            ) : rule.status === "active" && botId && bound.status !== "granted" ? (
              <T>Execution grant unavailable</T>
            ) : rule.status === "awaiting_approval" ? (
              <T>Awaiting approval</T>
            ) : rule.status === "paused" ? (
              <T>Rule paused</T>
            ) : (
              <T>Rule active</T>
            )}
            {rule.status === "awaiting_approval" &&
              canGrant &&
              botId &&
              subscription.status === "active" && (
                <div>
                  {!grant ? (
                    <>
                      <p>
                        <T>
                          Allow this Bot to process file changes on this listener, without tools or
                          offline catch-up. Up to 10 runs per hour. Reports are limited to the
                          selected destination.
                        </T>
                      </p>
                      <Button
                        size="xs"
                        variant="secondary"
                        disabled={pending}
                        onClick={() =>
                          void send(
                            buildApproveContinuousGrantPlan(domainState, observationState, {
                              botId,
                              projectId,
                              grantId: AutomationGrantId.make(makeAutomationRequestId()),
                              requestId: makeAutomationRequestId(),
                              ceiling: listenerCeiling(subscription, projectId, rule),
                            }),
                          )
                        }
                      >
                        <T>Allow this listener</T>
                      </Button>
                    </>
                  ) : (
                    grant.revokedAt === null && (
                      <Button
                        size="xs"
                        disabled={pending}
                        onClick={() =>
                          void send(
                            buildApproveAutomationProposalPlan(
                              observationState,
                              rule,
                              grant.grantId,
                              makeAutomationRequestId(),
                            ),
                          )
                        }
                      >
                        <T>Activate rule</T>
                      </Button>
                    )
                  )}
                </div>
              )}
            {grant &&
              (grant.revokedAt !== null ? (
                <T>Grant revoked</T>
              ) : (
                <div>
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    disabled={pending}
                    onClick={() =>
                      void send(buildRevokeContinuousGrantPlan(grant, makeAutomationRequestId()))
                    }
                  >
                    <T>Revoke automation grant</T>
                  </Button>
                </div>
              ))}
          </div>
        );
      })}
      {error && <p role="alert">{error}</p>}
      {subscription.status === "active" &&
        (access.length === 0 ? (
          <T>Grant a Bot access in Projects &amp; Worktrees before adding a rule.</T>
        ) : (
          <div>
            <Button size="xs" variant="secondary" onClick={() => setOpen(true)}>
              <T>Add task or report</T>
            </Button>
          </div>
        ))}
      {open && (
        <ConnectedAutomationEditorModal open onOpenChange={setOpen} listener={subscription} />
      )}
    </section>
  );
}
