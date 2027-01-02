import { RegistryContext } from "@effect/atom-react";
import { selectPendingProjectGrantRequestForMainSwitch } from "@exodus/client-runtime/access";
import {
  makePauseAutomationRuleEnvelope,
  makeResumeAutomationRuleEnvelope,
} from "@exodus/client-runtime/automation";
import { makeSetMainBotEnvelope, selectBotById } from "@exodus/client-runtime/bot";
import {
  makeSegmentSwitchProjectEnvelope,
  selectMainBindingForBot,
  selectMainPointerForBot,
  selectMainConversationForBot,
} from "@exodus/client-runtime/conversation";
import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import { grantKey } from "@exodus/client-runtime/protocol/projection";
import {
  WorkItemId,
  type BotId,
  type ConversationId,
  type EnvironmentId,
  type ObservationRuleId,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
import { useGT, useMessages } from "gt-react";
import { useContext, useState } from "react";

import { withUiCleanup } from "~/ui/withUiCleanup";
import { useProviderSkillCatalogs } from "~/environments/server";
import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { BotAutomationsSection } from "~/domains/work/automation/BotAutomationsSection";
import { SpaceStoreContext } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { useProjects } from "~/environments/entities";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "~/environments/environments";
import {
  exodusStreams,
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusObservationProjection,
} from "~/environments/exodus";
import { toastManager } from "~/ui/layout/toast";
import { NeighborAvatar } from "../avatar/NeighborAvatar";
import { neighborActivity, useMainBotPresence } from "../avatar/neighborPresence";
import { ConnectedBotConfigModal } from "../bot-config/ConnectedBotConfigModal";
import type { BotConfigModalProps } from "../bot-config/botConfigTypes";
import { resolveBotSkillScope } from "../bot-config/botSkillScope";
import { CompanionCard } from "./CompanionCard";
import { useCompanionRecentWork } from "./companionRecentWork";
import { ProjectGrantDialog, type CompanionProjectGrantPrompt } from "./ProjectGrantDialog";
import {
  insertAutomationSetupDraft,
  mapBotAutomationsForCompanion,
  mapDomainProjectionToCompanionBot,
} from "./companionProjection";
import type {
  BotContextUsage,
  CompanionCardStatus,
  CompanionPersonaSummary,
  CompanionProjectOption,
} from "./companionTypes";

export interface BotCompanionViewProps {
  readonly botId: BotId | null;
  readonly skillForkId?: ConversationId | undefined;
  readonly environmentId?: EnvironmentId | null;
  readonly interactionStore?: InteractionTargetStore;
  readonly personaSummary?: CompanionPersonaSummary | null;
  readonly contextUsage?: BotContextUsage | null;
  readonly defaultSkillsExpanded?: boolean;
  readonly modelInComposer?: boolean | undefined;
  readonly defaultAutomationsExpanded?: boolean;
  readonly onManageBot?: (botId: BotId) => void;
  readonly onSelectProject?: (botId: BotId) => void;
  readonly onBindProject?: (botId: BotId) => void;
  readonly onOpenWorker?: (workerId: string) => void;
  readonly onSelectSkill?: (skillId: string) => void;
  readonly onOpenPersona?: (botId: BotId) => void;
  readonly onOpenPersonaHistory?: (botId: BotId) => void;
  readonly onCreateFork?: (botId: BotId) => void;
  readonly onResetConversationView?: (botId: BotId) => void;
  readonly onCreateAutomation?: (botId: BotId) => void;
  readonly onInspectAutomationRule?: (ruleId: ObservationRuleId) => void;
  readonly onOpenInboxApproval?: (approvalId: string, ruleId: ObservationRuleId) => void;
  readonly onDraftInserted?: (conversationId: ConversationId) => void;
  readonly onRetry?: () => void;
  readonly className?: string;
}

function useCompanionData({
  botId,
  environmentId,
  skillForkId,
  defaultSkillsExpanded,
  personaSummary,
  contextUsage,
}: BotCompanionViewProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const targetEnvironmentId = environmentId === undefined ? primaryEnvironmentId : environmentId;
  const domain = useExodusDomainProjection(targetEnvironmentId, [
    "bots",
    "botReadiness",
    "conversations",
    "bindings",
    "currentBindings",
    "grants",
    "projectGrantRequests",
    "managedSkills",
    "skillConfigs",
    "workRevision",
    "workItems",
    "workAttempts",
    "workDeliveries",
    "rooms",
    "roomMembers",
    "automationReports",
  ]);
  const observation = useExodusObservationProjection(targetEnvironmentId, undefined, [
    "subscriptions",
    "cursors",
    "coverageIntervals",
    "rules",
    "deliveries",
    "automationGrants",
    "disclosureGrants",
  ]);
  const dispatchCommand = useExodusDispatchCommand();
  const providersByEnvironment = useEnvironmentProviders();
  const allProjects = useProjects();
  const providers =
    targetEnvironmentId === null ? undefined : providersByEnvironment.get(targetEnvironmentId);
  const projects =
    targetEnvironmentId === null
      ? []
      : allProjects.filter(
          (project) => project.environmentId === targetEnvironmentId && project.isScratch !== true,
        );
  const scratchIds = new Set(
    targetEnvironmentId === null
      ? []
      : allProjects
          .filter(
            (project) =>
              project.environmentId === targetEnvironmentId && project.isScratch === true,
          )
          .map((project) => project.id),
  );

  const rawBot = botId === null ? undefined : selectBotById(domain.state, botId);
  const currentMainBinding =
    botId === null
      ? null
      : selectMainBindingForBot(domain.state, botId, (id) => scratchIds.has(id));
  const skillScope =
    defaultSkillsExpanded && rawBot
      ? resolveBotSkillScope({
          state: domain.state,
          bot: rawBot,
          mainProjectId: currentMainBinding?.projectId ?? null,
          forkId: skillForkId,
          isScratch: (id) => scratchIds.has(id),
        })
      : null;
  const skillCwd = projects.find((project) => project.id === skillScope?.projectId)?.workspaceRoot;
  const skillInstanceId = skillScope?.modelSelection?.instanceId;
  useProviderSkillCatalogs(
    targetEnvironmentId,
    skillCwd ?? null,
    skillInstanceId ? [skillInstanceId] : [],
  );
  const mappedBot = mapDomainProjectionToCompanionBot({
    domainState: domain.state,
    observationState: observation.state,
    botId,
    providers,
    projects,
    skillScope,
    isInternalScratchProject: (id) => scratchIds.has(id),
    personaSummary,
    contextUsage,
    resolve: resolveMessage,
  });

  const status: CompanionCardStatus =
    domain.status === "error"
      ? "error"
      : targetEnvironmentId === null || domain.status === "idle" || domain.status === "loading"
        ? "loading"
        : botId === null || mappedBot === null
          ? "empty"
          : "ready";

  const errorMessage =
    domain.status === "error"
      ? domain.error instanceof Error && domain.error.message.trim().length > 0
        ? domain.error.message
        : gt("Unable to load companion details.")
      : undefined;

  const presence = useMainBotPresence(targetEnvironmentId, domain.state, botId, status === "ready");
  const activity = mappedBot?.statusSubtitle ? null : neighborActivity(presence);
  const activitySubtitle =
    activity === "thinking"
      ? gt("Replying")
      : activity === "waiting"
        ? presence?.mainConversation.state === "active"
          ? gt("{count} queued", { count: presence.mainConversation.queuedCount })
          : gt("Waiting")
        : undefined;

  const companionBot =
    mappedBot && rawBot
      ? {
          ...mappedBot,
          ...(activitySubtitle ? { statusSubtitle: activitySubtitle } : {}),
          portrait: (
            <NeighborAvatar
              variant="headshot"
              size={44}
              avatar={rawBot.avatar}
              name={rawBot.name}
              activity={activity ?? "static"}
              surface="card"
              gesture={activity !== null}
            />
          ),
        }
      : mappedBot;

  const mainConversation =
    botId === null ? null : selectMainConversationForBot(domain.state, botId);

  return {
    botId,
    domain,
    observation,
    targetEnvironmentId,
    dispatchCommand,
    projects,
    rawBot,
    currentMainBinding,
    companionBot,
    status,
    errorMessage,
    mainConversation,
  };
}

type CompanionData = ReturnType<typeof useCompanionData>;

function useAutomationToggle(
  { targetEnvironmentId, dispatchCommand }: CompanionData,
  automations: ReturnType<typeof mapBotAutomationsForCompanion>,
) {
  const [pendingToggleIds, setPendingToggleIds] = useState<ReadonlySet<string>>(() => new Set());
  const handleToggleAutomationEnabled = (ruleId: string, enabled: boolean) => {
    if (targetEnvironmentId === null) return;
    const item = automations.find((entry) => entry.id === ruleId);
    if (!item) return;

    setPendingToggleIds((current) => {
      const next = new Set(current);
      next.add(ruleId);
      return next;
    });

    const envelope = enabled
      ? makeResumeAutomationRuleEnvelope({
          requestId: newExodusRequestId(),
          expectedVersion: item.version,
          subscriptionId: item.subscriptionId,
          ruleId: item.ruleId,
        })
      : makePauseAutomationRuleEnvelope({
          requestId: newExodusRequestId(),
          expectedVersion: item.version,
          subscriptionId: item.subscriptionId,
          ruleId: item.ruleId,
        });

    void dispatchCommand(targetEnvironmentId, envelope).finally(() => {
      setPendingToggleIds((current) => {
        if (!current.has(ruleId)) return current;
        const next = new Set(current);
        next.delete(ruleId);
        return next;
      });
    });
  };

  return { pendingToggleIds, handleToggleAutomationEnabled };
}

function useCompanionAutomations(data: CompanionData, props: BotCompanionViewProps) {
  const { botId, domain, observation, mainConversation, status, companionBot } = data;
  const {
    interactionStore = defaultInteractionTargetStore,
    onOpenInboxApproval,
    onInspectAutomationRule,
    onCreateAutomation,
    onDraftInserted,
    onRetry,
  } = props;
  const resolveMessage = useMessages();
  const automations = mapBotAutomationsForCompanion({
    domainState: domain.state,
    observationState: observation.state,
    botId,
    resolve: resolveMessage,
  });

  const automationsStatus =
    observation.status === "error"
      ? "error"
      : observation.status === "idle" || observation.status === "loading"
        ? "loading"
        : "ready";

  const automationsError =
    observation.status === "error" && observation.error instanceof Error
      ? observation.error.message
      : undefined;

  const { pendingToggleIds, handleToggleAutomationEnabled } = useAutomationToggle(
    data,
    automations,
  );
  const automationsSlot =
    status === "ready" &&
    botId !== null &&
    companionBot !== null &&
    (automations.length > 0 ||
      automationsStatus === "error" ||
      props.defaultAutomationsExpanded ||
      onCreateAutomation ||
      mainConversation !== null) ? (
      <BotAutomationsSection
        botId={botId}
        botName={companionBot.displayName}
        rules={automations}
        status={automationsStatus}
        {...(automationsError ? { errorMessage: automationsError } : {})}
        defaultExpanded={true}
        pendingToggleIds={pendingToggleIds}
        onToggleEnabled={handleToggleAutomationEnabled}
        {...(onOpenInboxApproval
          ? {
              onReviewApproval: (approvalId, ruleId) =>
                onOpenInboxApproval(approvalId, ruleId as ObservationRuleId),
            }
          : {})}
        {...(onInspectAutomationRule
          ? {
              onInspectRule: (ruleId) => onInspectAutomationRule(ruleId as ObservationRuleId),
            }
          : {})}
        {...(onCreateAutomation ? { onCreateAutomation: () => onCreateAutomation(botId) } : {})}
        {...(mainConversation !== null
          ? {
              onDraftSetupPrompt: (_targetBotId, draftText) => {
                const insertedConversationId = insertAutomationSetupDraft({
                  store: interactionStore,
                  domainState: domain.state,
                  botId,
                  draftText,
                });
                if (insertedConversationId !== null) {
                  onDraftInserted?.(insertedConversationId);
                }
              },
            }
          : {})}
        {...(onRetry ? { onRetry } : {})}
      />
    ) : undefined;

  return { automationsSlot, automations, automationsStatus };
}

const formatReceiptError = (
  error: { readonly _tag: string; readonly message?: string },
  fallback: string,
): string =>
  typeof error.message === "string" && error.message.trim().length > 0 ? error.message : fallback;

function useProjectSelection(data: CompanionData) {
  const { targetEnvironmentId, botId, rawBot, projects, domain, dispatchCommand } = data;
  const gt = useGT();
  const resolveMessage = useMessages();
  const [access, setAccess] = useState<"read" | "work">("read");
  const [grantPromptProject, setGrantPromptProject] = useState<CompanionProjectGrantPrompt | null>(
    null,
  );
  const [projectSwitching, setProjectSwitching] = useState(false);

  const canSwitchProjects =
    targetEnvironmentId !== null &&
    botId !== null &&
    (data.currentMainBinding !== null || !selectMainPointerForBot(domain.state, botId)) &&
    rawBot !== undefined &&
    rawBot.lifecycle === "active";
  const projectOptions: ReadonlyArray<CompanionProjectOption> = canSwitchProjects
    ? projects.map((project) => {
        const grant = domain.state.grants[grantKey(botId, project.id)];
        return {
          id: project.id,
          name: project.title,
          active: data.companionBot?.project?.id === project.id,
          needsGrant: grant?.status === "revoked",
          access: grant?.status === "revoked" ? null : (grant?.access ?? "read"),
        };
      })
    : [];

  const switchToProject = async (nextProjectId: ProjectId | null) => {
    if (!canSwitchProjects || targetEnvironmentId === null || botId === null || projectSwitching) {
      return;
    }
    setProjectSwitching(true);
    return withUiCleanup(
      async () => {
        const envelope = makeSegmentSwitchProjectEnvelope({
          requestId: newExodusRequestId(),
          botId,
          projectId: nextProjectId,
          expectedVersion: data.currentMainBinding?.version ?? null,
        });
        const result = await dispatchCommand(targetEnvironmentId, envelope);
        if (result._tag === "Failure") {
          toastManager.add({
            type: "error",
            title: gt("Could not update project binding"),
            description:
              errorDisplayMessage(result.cause, resolveMessage) ??
              gt("Could not update project binding."),
          });
        } else if (result.value.outcome.kind === "error") {
          toastManager.add({
            type: "error",
            title: gt("Could not update project binding"),
            description: formatReceiptError(
              result.value.outcome.error,
              gt("Could not update project binding."),
            ),
          });
        }
      },
      () => {
        setProjectSwitching(false);
      },
    );
  };

  const handleChooseProject = (nextProjectId: string | null) => {
    if (!canSwitchProjects || botId === null || targetEnvironmentId === null) return;
    if (nextProjectId === null) {
      void switchToProject(null);
      return;
    }
    const targetProject = projects.find((project) => project.id === nextProjectId);
    if (!targetProject) return;
    const hasGrant = domain.state.grants[grantKey(botId, targetProject.id)]?.status !== "revoked";
    if (!hasGrant) {
      setAccess("read");
      setGrantPromptProject({
        pointerVersion: data.currentMainBinding?.version ?? null,
        revision: domain.state.grants[grantKey(botId, targetProject.id)]?.revision ?? null,
        pending: selectPendingProjectGrantRequestForMainSwitch(
          domain.state,
          botId,
          targetProject.id,
          data.mainConversation?.conversationId,
        ),
        id: targetProject.id,
        name: targetProject.title,
        botId,
        environmentId: targetEnvironmentId,
      });
      return;
    }
    void switchToProject(targetProject.id);
  };

  return {
    canSwitchProjects,
    projectOptions,
    handleChooseProject,
    access,
    setAccess,
    grantPromptProject,
    setGrantPromptProject,
    projectSwitching,
    setProjectSwitching,
  };
}

export function BotCompanionView(props: BotCompanionViewProps) {
  const data = useCompanionData(props);
  const {
    botId,
    companionBot,
    status,
    errorMessage,
    rawBot,
    targetEnvironmentId,
    dispatchCommand,
  } = data;
  const { recentWork, recentWorkStatus, retryRecentWork } = useCompanionRecentWork(
    targetEnvironmentId,
    companionBot !== null && rawBot?.deletionBarrierAt == null ? (rawBot?.botId ?? null) : null,
    data.mainConversation?.conversationId ?? null,
    data.domain.state,
  );
  const { automationsSlot, automations, automationsStatus } = useCompanionAutomations(data, props);
  const selection = useProjectSelection(data);
  const { canSwitchProjects, projectOptions, handleChooseProject } = selection;
  const {
    onInspectAutomationRule,
    defaultAutomationsExpanded = false,
    modelInComposer,
    defaultSkillsExpanded,
    onManageBot,
    onSelectProject,
    onBindProject,
    onOpenWorker,
    onSelectSkill,
    onOpenPersona,
    onOpenPersonaHistory,
    onCreateFork,
    onResetConversationView,
    onRetry,
    className,
  } = props;
  return (
    <>
      <CompanionCard
        bot={companionBot ? { ...companionBot, recentWork, recentWorkStatus } : null}
        onRetryRecentWork={retryRecentWork}
        status={status}
        {...(errorMessage ? { errorMessage } : {})}
        automationsSlot={automationsSlot}
        activeAutomations={
          automationsStatus === "ready"
            ? automations
                .filter((rule) => rule.enabled)
                .slice(0, 2)
                .map((rule) => ({
                  id: rule.ruleId,
                  title: rule.title,
                  ...(onInspectAutomationRule
                    ? { open: () => onInspectAutomationRule(rule.ruleId) }
                    : {}),
                }))
            : []
        }
        automationAttention={
          automationsStatus === "error" ||
          defaultAutomationsExpanded ||
          automations.some((rule) => Boolean(rule.pendingApprovalId))
        }
        modelInComposer={modelInComposer}
        defaultSkillsExpanded={defaultSkillsExpanded}
        {...(botId && onManageBot ? { onManageBot: () => onManageBot(botId) } : {})}
        {...(botId && onSelectProject ? { onSelectProject: () => onSelectProject(botId) } : {})}
        {...(botId && onBindProject ? { onBindProject: () => onBindProject(botId) } : {})}
        {...(canSwitchProjects ? { projectOptions, onChooseProject: handleChooseProject } : {})}
        onOpenWorker={onOpenWorker}
        onSelectSkill={onSelectSkill}
        {...(botId && onOpenPersona ? { onOpenPersona: () => onOpenPersona(botId) } : {})}
        {...(botId && onOpenPersonaHistory
          ? { onOpenPersonaHistory: () => onOpenPersonaHistory(botId) }
          : {})}
        {...(botId && onCreateFork ? { onCreateFork: () => onCreateFork(botId) } : {})}
        {...(rawBot &&
        rawBot.lifecycle === "active" &&
        !rawBot.isMain &&
        targetEnvironmentId !== null
          ? {
              onSetMainBot: () => {
                void dispatchCommand(
                  targetEnvironmentId,
                  makeSetMainBotEnvelope({
                    requestId: newExodusRequestId(),
                    expectedVersion: rawBot.version,
                    botId: rawBot.botId,
                  }),
                );
              },
            }
          : {})}
        {...(botId && onResetConversationView
          ? { onResetConversationView: () => onResetConversationView(botId) }
          : {})}
        {...(onRetry ? { onRetry } : {})}
        className={className}
      />

      <ProjectGrantDialog data={data} selection={selection} />
    </>
  );
}

export default function BotCompanionResourceView({ resource, visible }: ViewProps<"bot-profile">) {
  const store = useContext(SpaceStoreContext);
  const registry = useContext(RegistryContext);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = visible ? primaryEnvironmentId : null;
  const { botId } = resource;
  const [config, setConfig] = useState<{
    botId: BotId;
    environmentId: EnvironmentId;
    section: NonNullable<BotConfigModalProps["initialSection"]>;
  }>();
  function openConfig(section: NonNullable<BotConfigModalProps["initialSection"]>) {
    if (environmentId !== null) setConfig({ botId, environmentId, section });
  }

  function retry() {
    if (environmentId === null) return;
    registry.refresh(exodusStreams.domainProjection({ environmentId, input: {} }));
    registry.refresh(exodusStreams.observationProjection({ environmentId, input: {} }));
  }

  return (
    <div data-companion-standalone="true">
      <BotCompanionView
        botId={botId}
        environmentId={environmentId}
        defaultSkillsExpanded
        onOpenWorker={(workerId) =>
          store.openResourceInTemporaryLayer({
            kind: "background-work",
            filter: { workItemId: WorkItemId.make(workerId) },
          })
        }
        onManageBot={() => openConfig("general")}
        onOpenPersona={() => openConfig("persona")}
        onSelectSkill={() => openConfig("skills")}
        onBindProject={() => openConfig("access")}
        onRetry={retry}
      />
      <ConnectedBotConfigModal
        open={config?.botId === botId && config.environmentId === environmentId}
        environmentId={environmentId}
        botId={botId}
        initialSection={config?.section}
        onOpenChange={(open) => {
          if (!open) setConfig(undefined);
        }}
      />
    </div>
  );
}
