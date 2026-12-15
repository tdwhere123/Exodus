import { selectAutomationGrants } from "@exodus/client-runtime/automation";
import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type {
  AutomationGrantId,
  BotId,
  ConversationId,
  ObservationRuleId,
  ObservationSubscriptionId,
  SourceDisclosureId,
} from "@exodus/contracts/protocol/identity";
import { T, msg, useMessages } from "gt-react";
import { useContext, useState, type Dispatch, type SetStateAction } from "react";

import type { ViewProps } from "~/space/viewRegistry";
import { Plus, Warning, WarningCircle } from "~/ui/icons";
import { Alert, AlertDescription, AlertTitle } from "~/ui/layout/alert";
import { Tabs, TabsList, TabsPanel, TabsTab } from "~/ui/layout/tabs";
import { Button } from "~/ui/primitives/button";
import {
  AutomationSettingsContext,
  GlobalAutomationSections,
  GlobalAutomationsList,
} from "../GlobalAutomationsList";
import type { AutomationKind } from "../automationTypes";
import { WORKSPACE_FILES_SOURCE_KIND } from "../sources/subscriptionSourceConfig";
import {
  BotAutomationGroupSection,
  ObservationSubscriptions,
  UnassignedAutomationGroupSection,
  type AutomationSectionHandlers,
} from "./AutomationGroupSections";
import { ConnectedAutomationEditorModal } from "./ConnectedAutomationEditorModal";
import {
  buildApproveAutomationProposalPlan,
  buildApproveContinuousGrantPlan,
  buildDeleteAutomationRulePlan,
  buildDeleteObservationSubscriptionPlan,
  buildGrantUserPrivateDisclosurePlan,
  buildRejectAutomationProposalPlan,
  buildRevokeContinuousGrantPlan,
  buildRevokeUserPrivateDisclosurePlan,
  buildToggleAutomationRulePlan,
  buildToggleObservationSubscriptionPlan,
  buildUpdateReportTargetPlan,
  classifyAutomationCommandResult,
  makeAutomationRequestId,
  selectGlobalAutomationsGroupedByBot,
  type AutomationCommandPlan,
  type AutomationProjectOption,
  type BotAutomationGroup,
  type ProjectedAutomationRule,
  type ProjectedObservationSubscription,
} from "./automationProjection";
import { useConnectedAutomationRuntime } from "./useAutomationRuntime";
import "../automation.css";

export interface ConnectedGlobalAutomationsProps {
  readonly highlightedRuleId?: ObservationRuleId | null | undefined;
  readonly defaultResponsibleBotId?: BotId | null | undefined;
  readonly status?: "ready" | "loading" | "error" | undefined;
  readonly errorMessage?: string | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly domainState?: DomainProjectionState | undefined;
  readonly observationState?: ObservationProjectionState | undefined;
  readonly projects?: ReadonlyArray<AutomationProjectOption> | undefined;
  readonly dispatchCommand?: ((envelope: CommandEnvelope) => Promise<unknown>) | undefined;
  readonly container?: ViewProps<"automation">["container"] | undefined;
  readonly hidden?: boolean | undefined;
  readonly className?: string | undefined;
}

async function dispatchAutomationPlan(
  pendingKey: string,
  envelope: CommandEnvelope,
  dispatchCommand: (envelope: CommandEnvelope) => Promise<unknown>,
  setPendingKeys: Dispatch<SetStateAction<ReadonlySet<string>>>,
  setCommandError: (message: string | null) => void,
) {
  setCommandError(null);
  setPendingKeys((prev) => new Set([...prev, pendingKey]));
  try {
    const outcome = classifyAutomationCommandResult(await dispatchCommand(envelope));
    if (outcome.kind !== "accepted") setCommandError(outcome.message);
  } finally {
    setPendingKeys((prev) => {
      const next = new Set(prev);
      next.delete(pendingKey);
      return next;
    });
  }
}

export function ConnectedGlobalAutomations({
  highlightedRuleId = null,
  defaultResponsibleBotId = null,
  status,
  errorMessage,
  onRetry,
  domainState: domainOverride,
  observationState: observationOverride,
  projects: projectsOverride,
  dispatchCommand: dispatchOverride,
  container,
  hidden,
  className,
}: ConnectedGlobalAutomationsProps) {
  const t = useMessages();
  const embeddedInSettings = useContext(AutomationSettingsContext);
  const monitoring = embeddedInSettings === "observation";
  const runtime = useConnectedAutomationRuntime({
    domainState: domainOverride,
    observationState: observationOverride,
    projects: projectsOverride,
    dispatchCommand: dispatchOverride,
  });

  const resolvedStatus = status ?? runtime.liveStatus;
  const resolvedError = errorMessage ?? runtime.liveErrorMessage;
  const grouped = selectGlobalAutomationsGroupedByBot(
    runtime.domainState,
    runtime.observationState,
    {
      resolve: t,
    },
  );

  const [viewTab, setViewTab] = useState<"grouped" | "directory">("grouped");
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [commandError, setCommandError] = useState<string | null>(null);
  const [editorState, setEditorState] = useState<{
    readonly open: boolean;
    readonly defaultKind: AutomationKind;
    readonly editingRuleId: ObservationRuleId | null;
    readonly editingSubscriptionId: ObservationSubscriptionId | null;
  }>({
    open: false,
    defaultKind: "rule",
    editingRuleId: null,
    editingSubscriptionId: null,
  });

  function runPlan(pendingKey: string, plan: AutomationCommandPlan) {
    if (pendingKeys.has(pendingKey)) return;
    if (plan.kind === "invalid") {
      setCommandError(plan.message);
      return;
    }

    return dispatchAutomationPlan(
      pendingKey,
      plan.envelope,
      runtime.dispatchCommand,
      setPendingKeys,
      setCommandError,
    );
  }

  function openCreateModal(defaultKind: AutomationKind) {
    setCommandError(null);
    setEditorState({ open: true, defaultKind, editingRuleId: null, editingSubscriptionId: null });
  }

  function openEditRuleModal(ruleId: ObservationRuleId) {
    setCommandError(null);
    setEditorState({
      open: true,
      defaultKind: "rule",
      editingRuleId: ruleId,
      editingSubscriptionId: null,
    });
  }

  function openEditSubscriptionModal(subscriptionId: ObservationSubscriptionId) {
    setCommandError(null);
    setEditorState({
      open: true,
      defaultKind: "subscription",
      editingRuleId: null,
      editingSubscriptionId: subscriptionId,
    });
  }

  const handlers: AutomationSectionHandlers = {
    pendingKeys,
    highlightedRuleId,
    activeBots: grouped.activeBots,
    reportTargets: grouped.reportTargets,
    onToggleRule: (rule: ProjectedAutomationRule, enabled: boolean) => {
      void runPlan(
        rule.ruleId,
        buildToggleAutomationRulePlan(rule.rule, enabled, makeAutomationRequestId()),
      );
    },
    onApproveProposal: (rule: ProjectedAutomationRule, grantId: AutomationGrantId) => {
      void runPlan(
        rule.ruleId,
        buildApproveAutomationProposalPlan(
          runtime.observationState,
          rule.rule,
          grantId,
          makeAutomationRequestId(),
        ),
      );
    },
    onRejectProposal: (rule: ProjectedAutomationRule) => {
      void runPlan(
        rule.ruleId,
        buildRejectAutomationProposalPlan(rule.rule, makeAutomationRequestId()),
      );
    },
    onEditRule: (rule: ProjectedAutomationRule) => openEditRuleModal(rule.ruleId),
    onDeleteRule: (rule: ProjectedAutomationRule) => {
      void runPlan(
        rule.ruleId,
        buildDeleteAutomationRulePlan(rule.rule, makeAutomationRequestId()),
      );
    },
    onChangeReportTarget: (
      rule: ProjectedAutomationRule,
      conversationId: ConversationId | null,
    ) => {
      void runPlan(
        rule.ruleId,
        buildUpdateReportTargetPlan(
          runtime.domainState,
          rule.rule,
          conversationId,
          makeAutomationRequestId(),
        ),
      );
    },
    onApproveContinuousGrant: (group: BotAutomationGroup) => {
      void runPlan(
        `grant:${group.botId}`,
        buildApproveContinuousGrantPlan(runtime.domainState, runtime.observationState, {
          requestId: makeAutomationRequestId(),
          botId: group.botId,
          projectId: null,
        }),
      );
    },
    onRevokeContinuousGrant: (grantId: AutomationGrantId, group: BotAutomationGroup) => {
      const grant = runtime.observationState.automationGrants[grantId];
      if (!grant) return;
      void runPlan(
        `grant:${group.botId}`,
        buildRevokeContinuousGrantPlan(grant, makeAutomationRequestId()),
      );
    },
    onGrantDisclosure: (
      subOrProjected: ProjectedObservationSubscription | ObservationSubscription,
      targetBotId: BotId,
      ruleId?: ObservationRuleId | null,
    ) => {
      const rawSub =
        "subscription" in subOrProjected ? subOrProjected.subscription : subOrProjected;
      void runPlan(
        rawSub.subscriptionId,
        buildGrantUserPrivateDisclosurePlan(runtime.domainState, rawSub, {
          requestId: makeAutomationRequestId(),
          targetBotId,
          ruleId,
        }),
      );
    },
    onRevokeDisclosure: (disclosureId: SourceDisclosureId) => {
      const disclosure = runtime.observationState.disclosureGrants[disclosureId];
      if (!disclosure) return;
      void runPlan(
        disclosureId,
        buildRevokeUserPrivateDisclosurePlan(disclosure, makeAutomationRequestId()),
      );
    },
    onToggleSubscription: (sub: ProjectedObservationSubscription, enabled: boolean) => {
      void runPlan(
        sub.subscriptionId,
        buildToggleObservationSubscriptionPlan(
          sub.subscription,
          enabled,
          makeAutomationRequestId(),
        ),
      );
    },
    onEditSubscription: (sub: ProjectedObservationSubscription) =>
      openEditSubscriptionModal(sub.subscriptionId),
    onDeleteSubscription: (sub: ProjectedObservationSubscription) => {
      void runPlan(
        sub.subscriptionId,
        buildDeleteObservationSubscriptionPlan(sub.subscription, makeAutomationRequestId()),
      );
    },
  };

  function handleDirectoryToggle(id: string, enabled: boolean) {
    const rule = runtime.observationState.rules[id];
    if (rule) {
      void runPlan(
        rule.ruleId,
        buildToggleAutomationRulePlan(rule, enabled, makeAutomationRequestId()),
      );
      return;
    }
    const subscription = runtime.observationState.subscriptions[id as ObservationSubscriptionId];
    if (subscription) {
      void runPlan(
        subscription.subscriptionId,
        buildToggleObservationSubscriptionPlan(subscription, enabled, makeAutomationRequestId()),
      );
    }
  }

  function handleDirectoryInspect(id: string) {
    const rule = runtime.observationState.rules[id];
    if (rule) {
      openEditRuleModal(rule.ruleId);
      return;
    }
    const subscription = runtime.observationState.subscriptions[id as ObservationSubscriptionId];
    if (subscription) openEditSubscriptionModal(subscription.subscriptionId);
  }

  function handleDirectoryApprove(_approvalId: string, ruleId: string) {
    const rule = runtime.observationState.rules[ruleId];
    if (!rule || rule.responsibleBotId === null) return;
    const activeGrant = selectAutomationGrants(runtime.observationState, {
      forRuleId: rule.ruleId,
      botId: rule.responsibleBotId,
    }).find((candidate) => candidate.projectId === rule.targetProjectId);
    if (!activeGrant) {
      setCommandError(
        t(msg("Approve a continuous execution grant for this Bot before approving its rule.")),
      );
      return;
    }
    void runPlan(
      rule.ruleId,
      buildApproveAutomationProposalPlan(
        runtime.observationState,
        rule,
        activeGrant.grantId,
        makeAutomationRequestId(),
      ),
    );
  }

  const hasAnyItems =
    grouped.botGroups.length > 0 ||
    grouped.unassignedGroup.deterministicRules.length > 0 ||
    grouped.unassignedGroup.standaloneSubscriptions.length > 0;

  const hasBanners = Boolean(commandError || grouped.historyGaps.length > 0);
  const banners = hasBanners ? (
    <>
      {commandError ? (
        <Alert variant="error" data-testid="automation-command-error">
          <WarningCircle size={15} />
          <AlertTitle>
            <T>Automation update failed</T>
          </AlertTitle>
          <AlertDescription>{commandError}</AlertDescription>
        </Alert>
      ) : null}
      {grouped.historyGaps.length > 0 ? (
        <Alert variant="warning" data-testid="automation-history-gap-banner">
          <Warning size={15} />
          <AlertTitle>
            {t(msg("{count} observation subscription reported a history gap"), {
              count: grouped.historyGaps.length,
            })}
          </AlertTitle>
          <AlertDescription>
            {grouped.historyGaps
              .map((gap) =>
                gap.gapReason
                  ? `${gap.subscription.targetKey} (${gap.gapReason})`
                  : gap.subscription.targetKey,
              )
              .join(", ")}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  ) : undefined;

  return (
    <>
      <GlobalAutomationsList
        className={className}
        container={container}
        hidden={hidden}
        rules={grouped.allRuleSummaries}
        status={resolvedStatus}
        errorMessage={resolvedError}
        pendingToggleIds={pendingKeys}
        onRetry={onRetry}
        onCreateRule={() => openCreateModal("rule")}
        onCreateSubscription={() => openCreateModal("subscription")}
        toolbar={
          monitoring
            ? undefined
            : {
                title: <T>Automations & subscriptions</T>,
                actions: (
                  <>
                    <Button
                      type="button"
                      variant="secondary"
                      size="xs"
                      onClick={() => openCreateModal("subscription")}
                    >
                      <Plus size={12} />
                      <T>New subscription</T>
                    </Button>
                    <Button
                      type="button"
                      variant="default"
                      size="xs"
                      onClick={() => openCreateModal("rule")}
                    >
                      <Plus size={12} />
                      <T>New automation</T>
                    </Button>
                  </>
                ),
              }
        }
        banners={banners}
      >
        {monitoring ? (
          <ObservationSubscriptions
            subscriptions={[
              ...grouped.unassignedGroup.standaloneSubscriptions,
              ...grouped.botGroups.flatMap((group) => group.subscriptions),
            ].filter((sub) => sub.subscription.sourceKind !== WORKSPACE_FILES_SOURCE_KIND)}
            handlers={handlers}
            onCreate={() => openCreateModal("subscription")}
          />
        ) : embeddedInSettings ? (
          <div data-slot="settings-automation-overview">
            {hasAnyItems ? (
              <div data-slot="automation-groups">
                {grouped.botGroups.map((group) => (
                  <BotAutomationGroupSection key={group.botId} group={group} handlers={handlers} />
                ))}
                <UnassignedAutomationGroupSection
                  group={grouped.unassignedGroup}
                  handlers={handlers}
                />
              </div>
            ) : (
              <p data-slot="settings-automation-empty">
                <T>No automations configured</T>
              </p>
            )}
            <details data-slot="settings-secondary-disclosure">
              <summary>
                <T>Directory</T>
              </summary>
              <GlobalAutomationSections
                rules={grouped.allRuleSummaries}
                pendingToggleIds={pendingKeys}
                onToggleEnabled={handleDirectoryToggle}
                onReviewApproval={handleDirectoryApprove}
                onInspectRule={handleDirectoryInspect}
              />
            </details>
          </div>
        ) : (
          <Tabs
            value={viewTab}
            onValueChange={(next) => {
              if (next === "grouped" || next === "directory") setViewTab(next);
            }}
          >
            <TabsList variant="pill">
              <TabsTab value="grouped">
                <T>By responsible Bot</T>
              </TabsTab>
              <TabsTab value="directory">
                <T>Directory</T>
              </TabsTab>
            </TabsList>

            <TabsPanel value="grouped">
              {hasAnyItems ? (
                <div data-slot="automation-groups">
                  {grouped.botGroups.map((group) => (
                    <BotAutomationGroupSection
                      key={group.botId}
                      group={group}
                      handlers={handlers}
                    />
                  ))}
                  <UnassignedAutomationGroupSection
                    group={grouped.unassignedGroup}
                    handlers={handlers}
                  />
                </div>
              ) : (
                <GlobalAutomationSections
                  rules={[]}
                  onCreateRule={() => openCreateModal("rule")}
                  onCreateSubscription={() => openCreateModal("subscription")}
                />
              )}
            </TabsPanel>

            <TabsPanel value="directory" keepMounted>
              <GlobalAutomationSections
                rules={grouped.allRuleSummaries}
                pendingToggleIds={pendingKeys}
                onToggleEnabled={handleDirectoryToggle}
                onReviewApproval={handleDirectoryApprove}
                onInspectRule={handleDirectoryInspect}
                onCreateRule={() => openCreateModal("rule")}
                onCreateSubscription={() => openCreateModal("subscription")}
              />
            </TabsPanel>
          </Tabs>
        )}
      </GlobalAutomationsList>

      <ConnectedAutomationEditorModal
        open={editorState.open}
        onOpenChange={(open) => setEditorState((prev) => ({ ...prev, open }))}
        defaultKind={editorState.defaultKind}
        hideWorkspaceFiles={monitoring}
        defaultResponsibleBotId={defaultResponsibleBotId}
        editingRuleId={editorState.editingRuleId}
        editingSubscriptionId={editorState.editingSubscriptionId}
        domainState={domainOverride}
        observationState={observationOverride}
        projects={runtime.projects}
        dispatchCommand={dispatchOverride}
      />
    </>
  );
}

export default function AutomationResourceView(props: ViewProps<"automation">) {
  return (
    <ConnectedGlobalAutomations
      highlightedRuleId={props.resource.ruleId ?? null}
      container={props.container}
      hidden={!props.visible}
    />
  );
}
