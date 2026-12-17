import {
  Activity,
  lazy,
  Suspense,
  useContext,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useViewAvailability } from "~/space/layout/useViewAvailability";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { resolveContinuousGrantState } from "./automationDisplayHelpers";
import { buildWorkflowGrantPlan } from "./grantAndSubscriptionCommands";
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

import type { ViewProps } from "~/space/viewRegistry";
import { Plus, Warning, WarningCircle } from "~/ui/icons";
import { Alert, AlertDescription, AlertTitle } from "~/ui/layout/alert";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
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

function AutomationRules({
  openWorkflow,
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
}: ConnectedGlobalAutomationsProps & { openWorkflow?: (tag: string) => void }) {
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
  const [search, setSearch] = useState("");
  const grouped = selectGlobalAutomationsGroupedByBot(
    runtime.domainState,
    runtime.observationState,
    {
      resolve: t,
      search,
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
    onGrantWorkflow: (item) =>
      runPlan(
        item.ruleId,
        buildWorkflowGrantPlan(
          runtime.domainState,
          runtime.observationState,
          item.rule,
          makeAutomationRequestId(),
        ),
      ),
    openWorkflow,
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
    const [activeGrant] = resolveContinuousGrantState(
      runtime.observationState,
      rule,
    ).matchingActiveGrants;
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
                subtitle: (
                  <T>Pausing a rule stops future triggers. Cancel an active run in Run history.</T>
                ),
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
        {!monitoring && (search || grouped.allRuleSummaries.length > 0) && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-40 flex-1">
              <Input
                type="search"
                size="compact"
                value={search}
                onChange={(event) => setSearch(event.currentTarget.value)}
                placeholder={t(msg("Search rules, workflows and Bots"))}
                aria-label={t(msg("Search rules, workflows and Bots"))}
              />
            </div>
            {!embeddedInSettings && (
              <SegmentedControl
                ariaLabel={t(msg("Automations"))}
                variant="text"
                optimistic={false}
                value={viewTab}
                onValueChange={setViewTab}
                items={[
                  { id: "grouped", label: <T>By responsible Bot</T> },
                  { id: "directory", label: <T>Directory</T> },
                ]}
              />
            )}
          </div>
        )}
        {!monitoring && search.trim() && !hasAnyItems ? (
          <p role="status">
            <T>No matching automations.</T>
          </p>
        ) : monitoring ? (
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
        ) : viewTab === "grouped" ? (
          hasAnyItems ? (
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
            <GlobalAutomationSections
              rules={[]}
              onCreateRule={() => openCreateModal("rule")}
              onCreateSubscription={() => openCreateModal("subscription")}
            />
          )
        ) : (
          <GlobalAutomationSections
            rules={grouped.allRuleSummaries}
            pendingToggleIds={pendingKeys}
            onToggleEnabled={handleDirectoryToggle}
            onReviewApproval={handleDirectoryApprove}
            onInspectRule={handleDirectoryInspect}
            onCreateRule={() => openCreateModal("rule")}
            onCreateSubscription={() => openCreateModal("subscription")}
          />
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

const WorkflowWorkbench = lazy(async () => ({
  default: (await import("~/domains/environment/secondary/WorkflowResourceView")).WorkflowWorkbench,
}));
export default function AutomationResourceView(props: ViewProps<"automation">) {
  return (
    <ConnectedGlobalAutomations
      highlightedRuleId={props.resource.ruleId ?? null}
      container={props.container}
      hidden={!props.visible}
    />
  );
}
export function ConnectedGlobalAutomations(props: ConnectedGlobalAutomationsProps) {
  const settings = useContext(AutomationSettingsContext);
  const workflow = useViewAvailability("workflow");
  const [panel, setPanel] = useState<"rules" | "definitions" | "runs">("rules");
  const [workflowTag, setWorkflowTag] = useState<string | null>(null);
  const environmentId = usePrimaryEnvironmentId();
  const t = useMessages();
  if (settings === "observation") return <AutomationRules {...props} />;
  return (
    <section
      className={
        settings
          ? "flex min-w-0 flex-col gap-3 text-xs"
          : "flex h-full min-h-0 flex-col gap-3 overflow-hidden p-3 text-xs"
      }
    >
      <SegmentedControl
        optimistic={false}
        variant="text"
        ariaLabel={t(msg("Automations"))}
        value={panel}
        onValueChange={(next) => {
          if (next === "rules") setWorkflowTag(null);
          setPanel(next);
        }}
        items={[
          { id: "rules", label: <T>Rules</T> },
          { id: "definitions", label: <T>Workflows</T> },
          { id: "runs", label: <T>Run history</T> },
        ]}
      />
      <Activity mode={panel === "rules" ? "visible" : "hidden"}>
        <div className={settings ? undefined : "min-h-0 flex-1 overflow-auto"}>
          <AutomationRules
            {...props}
            openWorkflow={(tag) => {
              setWorkflowTag(tag);
              setPanel("definitions");
            }}
          />
        </div>
      </Activity>
      {panel === "rules" ? null : !workflow.enabled ? (
        <p>
          <T>Enable Workflows in the view catalog to use this section.</T>
          <Button size="compact" variant="secondary" onClick={workflow.enable}>
            <T>Enable workflow view</T>
          </Button>
        </p>
      ) : !environmentId ? (
        <p>
          <T>Connect to an environment to view workflows.</T>
        </p>
      ) : (
        !props.hidden && (
          <Suspense
            fallback={
              <p role="status">
                <T>Loading…</T>
              </p>
            }
          >
            <WorkflowWorkbench
              key={JSON.stringify([environmentId, workflowTag])}
              panel={panel}
              initialWorkflowTag={workflowTag}
              showRuns={() => setPanel("runs")}
              environmentId={environmentId}
              initialRunId={null}
            />
          </Suspense>
        )
      )}
    </section>
  );
}
