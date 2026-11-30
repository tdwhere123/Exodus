import {
  makePauseAutomationRuleEnvelope,
  makeResumeAutomationRuleEnvelope,
} from "@exodus/client-runtime/automation";
import { selectBotById } from "@exodus/client-runtime/bot";
import { selectMainConversationForBot } from "@exodus/client-runtime/conversation";
import type {
  BotId,
  ConversationId,
  EnvironmentId,
  ObservationRuleId,
} from "@exodus/contracts/protocol/identity";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { BotAutomationsSection } from "~/domains/work/automation/BotAutomationsSection";
import type { ViewProps } from "~/space/viewRegistry";
import { useProjects } from "~/state/entities";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "~/state/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusObservationProjection,
} from "~/state/exodus";
import { NeighborAvatar } from "../avatar/NeighborAvatar";
import { CompanionCard } from "./CompanionCard";
import {
  insertAutomationSetupDraft,
  mapBotAutomationsForCompanion,
  mapDomainProjectionToCompanionBot,
} from "./companionProjection";
import type {
  BotContextUsage,
  CompanionCardStatus,
  CompanionPersonaSummary,
} from "./companionTypes";

export interface BotCompanionViewProps {
  readonly botId: BotId | null;
  readonly environmentId?: EnvironmentId | null;
  readonly interactionStore?: InteractionTargetStore;
  readonly personaSummary?: CompanionPersonaSummary | null;
  readonly contextUsage?: BotContextUsage | null;
  readonly defaultSkillsExpanded?: boolean;
  readonly defaultAutomationsExpanded?: boolean;
  readonly onManageBot?: (botId: BotId) => void;
  readonly onSelectModel?: (botId: BotId) => void;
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

export function BotCompanionView({
  botId,
  environmentId,
  interactionStore = defaultInteractionTargetStore,
  personaSummary,
  contextUsage,
  defaultSkillsExpanded,
  defaultAutomationsExpanded = false,
  onManageBot,
  onSelectModel,
  onSelectProject,
  onBindProject,
  onOpenWorker,
  onSelectSkill,
  onOpenPersona,
  onOpenPersonaHistory,
  onCreateFork,
  onResetConversationView,
  onCreateAutomation,
  onInspectAutomationRule,
  onOpenInboxApproval,
  onDraftInserted,
  onRetry,
  className,
}: BotCompanionViewProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const targetEnvironmentId = environmentId === undefined ? primaryEnvironmentId : environmentId;
  const domain = useExodusDomainProjection(targetEnvironmentId);
  const observation = useExodusObservationProjection(targetEnvironmentId);
  const dispatchCommand = useExodusDispatchCommand();
  const providersByEnvironment = useEnvironmentProviders();
  const allProjects = useProjects();
  const [pendingToggleIds, setPendingToggleIds] = useState<ReadonlySet<string>>(() => new Set());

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
  const mappedBot = mapDomainProjectionToCompanionBot({
    domainState: domain.state,
    observationState: observation.state,
    botId,
    providers,
    projects,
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

  const companionBot =
    mappedBot && rawBot
      ? {
          ...mappedBot,
          portrait: (
            <NeighborAvatar
              variant="headshot"
              size={44}
              avatar={rawBot.avatar}
              name={rawBot.name}
            />
          ),
        }
      : mappedBot;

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

  const mainConversation =
    botId === null ? null : selectMainConversationForBot(domain.state, botId);

  const automationsSlot =
    status === "ready" && botId !== null && companionBot !== null ? (
      <BotAutomationsSection
        botId={botId}
        botName={companionBot.displayName}
        rules={automations}
        status={automationsStatus}
        {...(automationsError ? { errorMessage: automationsError } : {})}
        defaultExpanded={defaultAutomationsExpanded}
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

  return (
    <CompanionCard
      bot={companionBot}
      status={status}
      {...(errorMessage ? { errorMessage } : {})}
      automationsSlot={automationsSlot}
      defaultSkillsExpanded={defaultSkillsExpanded}
      {...(botId && onManageBot ? { onManageBot: () => onManageBot(botId) } : {})}
      {...(botId && onSelectModel ? { onSelectModel: () => onSelectModel(botId) } : {})}
      {...(botId && onSelectProject ? { onSelectProject: () => onSelectProject(botId) } : {})}
      {...(botId && onBindProject ? { onBindProject: () => onBindProject(botId) } : {})}
      onOpenWorker={onOpenWorker}
      onSelectSkill={onSelectSkill}
      {...(botId && onOpenPersona ? { onOpenPersona: () => onOpenPersona(botId) } : {})}
      {...(botId && onOpenPersonaHistory
        ? { onOpenPersonaHistory: () => onOpenPersonaHistory(botId) }
        : {})}
      {...(botId && onCreateFork ? { onCreateFork: () => onCreateFork(botId) } : {})}
      {...(botId && onResetConversationView
        ? { onResetConversationView: () => onResetConversationView(botId) }
        : {})}
      {...(onRetry ? { onRetry } : {})}
      className={className}
    />
  );
}

export default function BotCompanionResourceView({ resource }: ViewProps<"bot-profile">) {
  return <BotCompanionView botId={resource.botId} />;
}
