import type { ProviderRequestComposition } from "@exodus/contracts/execution";
import type { ReactNode } from "react";
import type { ContactIdentity, ContactOpticalCenter } from "../contacts/contactsTypes";

export interface BotContextUsage {
  readonly usedTokens: number | null;
  readonly limitTokens: number | null;
  readonly autoCompactThreshold?: number;
  readonly lastRequest?: ProviderRequestComposition;
}

export type ContextUsageTone = "unknown" | "calm" | "elevated" | "critical";

export type ContextUsageMetrics =
  | {
      readonly known: false;
      readonly ratio: null;
      readonly percent: null;
      readonly usedTokens: null;
      readonly limitTokens: null;
      readonly tone: "unknown";
    }
  | {
      readonly known: true;
      readonly ratio: number;
      readonly percent: number;
      readonly usedTokens: number;
      readonly limitTokens: number;
      readonly tone: Exclude<ContextUsageTone, "unknown">;
    };

export function resolveContextUsageMetrics(
  usage: BotContextUsage | null | undefined,
): ContextUsageMetrics {
  if (
    !usage ||
    usage.usedTokens === null ||
    usage.limitTokens === null ||
    !Number.isFinite(usage.usedTokens) ||
    !Number.isFinite(usage.limitTokens) ||
    usage.usedTokens < 0 ||
    usage.limitTokens <= 0
  ) {
    return {
      known: false,
      ratio: null,
      percent: null,
      usedTokens: null,
      limitTokens: null,
      tone: "unknown",
    };
  }

  const ratio = Math.min(1, Math.max(0, usage.usedTokens / usage.limitTokens));
  const percent = Math.round(ratio * 100);
  const tone = ratio >= 0.95 ? "critical" : ratio >= 0.8 ? "elevated" : "calm";

  return {
    known: true,
    ratio,
    percent,
    usedTokens: Math.round(usage.usedTokens),
    limitTokens: Math.round(usage.limitTokens),
    tone,
  };
}

export type CompanionWorkerState = "running" | "waiting" | "finishing";

export interface CompanionWorkerSummary {
  readonly id: string;
  readonly title: string;
  readonly elapsedLabel: string;
  readonly state?: CompanionWorkerState;
  readonly modelLabel?: string | undefined;
  readonly workCopyLabel?: string;
  readonly responsibleBotPortraitSrc?: string;
  readonly responsibleBotName?: string;
}

export interface CompanionSkillSummary {
  readonly id: string;
  readonly name: string;
  readonly summary?: string;
  readonly enabled?: boolean;
}

export interface CompanionProjectBinding {
  readonly id: string;
  readonly name: string;
  readonly pathHint?: string;
}

export interface CompanionProjectOption {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  readonly needsGrant: boolean;
  readonly access?: "read" | "work" | null;
}

export interface CompanionPersonaSummary {
  readonly summary: string;
  readonly revisionLabel?: string;
}

export interface CompanionBotModel {
  readonly id: string;
  readonly displayName: string;
  readonly statusSubtitle?: string;
  readonly modelIssue?: boolean;
  readonly portrait?: ReactNode;
  readonly portraitSrc?: string;
  readonly portraitAlt?: string;
  readonly contextUsage: BotContextUsage | null;
  readonly project: CompanionProjectBinding | null;
  readonly runningWorkers: ReadonlyArray<CompanionWorkerSummary>;
  readonly recentWorkStatus?: "ready" | "loading" | "error";
  readonly recentWork?: ReadonlyArray<Pick<CompanionWorkerSummary, "id" | "title">>;
  readonly skills: ReadonlyArray<CompanionSkillSummary>;
  readonly skillsStatus?: "loading" | "unavailable" | "stale" | "ready" | undefined;
  readonly persona: CompanionPersonaSummary | null;
}

export type CompanionCardStatus = "ready" | "loading" | "empty" | "error";

export interface CompanionCardProps {
  readonly bot: CompanionBotModel | null;
  readonly status?: CompanionCardStatus;
  readonly errorMessage?: string;
  readonly automationAttention?: boolean;
  readonly automationsSlot?: ReactNode;
  readonly activeAutomations?: readonly { id: string; title: string; open?: () => void }[];
  readonly defaultSkillsExpanded?: boolean | undefined;
  readonly modelInComposer?: boolean | undefined;
  readonly onSelectProject?: (() => void) | undefined;
  readonly onBindProject?: (() => void) | undefined;
  readonly projectOptions?: ReadonlyArray<CompanionProjectOption> | undefined;
  readonly onChooseProject?: ((projectId: string | null) => void) | undefined;
  readonly onOpenWorker?: ((workerId: string) => void) | undefined;
  readonly onRetryRecentWork?: (() => void) | undefined;
  readonly onSelectSkill?: ((skillId: string) => void) | undefined;
  readonly onOpenPersona?: (() => void) | undefined;
  readonly onManageBot?: () => void;
  readonly onOpenPersonaHistory?: () => void;
  readonly onCreateFork?: () => void;
  readonly onSetMainBot?: () => void;
  readonly onResetConversationView?: () => void;
  readonly onRetry?: () => void;
  readonly className?: string | undefined;
}

export interface RoomCompanionModel {
  readonly id: string;
  readonly displayName: string;
  readonly coordinatorId: string | null;
  readonly members: ReadonlyArray<{
    id: string;
    displayName: string;
    portraitSrc?: string;
    opticalCenter?: ContactOpticalCenter;
    state: "idle" | "running" | "paused" | "needs_you";
  }>;
  readonly project: CompanionProjectBinding | null;
  readonly runningWorkers: ReadonlyArray<CompanionWorkerSummary & { responsibleBotId: string }>;
}

export interface RoomCompanionCardProps {
  readonly room: RoomCompanionModel;
  readonly availableBots?: readonly ContactIdentity[];
  readonly onManageRoom?: () => void;
  readonly onSelectProject?: () => void;
  readonly onMountProject?: () => void;
  readonly onChangeCoordinator?: () => void;
  readonly onSelectMember?: (botId: string) => void;
  readonly onStopMember?: (botId: string) => void;
  readonly onAddMember?: (botId: string) => void;
  readonly onRemoveMember?: (botId: string) => void;
  readonly onSetCoordinator?: (botId: string | null) => void;
  readonly onConfigureMember?: (botId: string) => void;
  readonly onOpenWorker?: ((workerId: string) => void) | undefined;
}
