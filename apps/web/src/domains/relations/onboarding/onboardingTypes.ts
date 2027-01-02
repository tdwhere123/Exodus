import type {
  BotBatchCreateItem,
  BotBatchCreateResultCard,
  TimelineBotBatchResultCard,
  CreateBotCommand,
  RetryFailedBotBatchCommand,
} from "@exodus/contracts/bot";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type {
  ServerProvider,
  ServerProviderModel,
  ServerProviderState,
  UserProfile,
} from "@exodus/contracts/host";
import type { UserProfilePatch } from "~/domains/settings/settingsTypes";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  BotId,
  type ConversationId,
  type EnvironmentId,
  type PiModelSelection,
  type ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import {
  makeCreateBotEnvelope,
  makeRetryFailedBatchFromCardEnvelope,
  selectBotBatchCreateCardView,
} from "@exodus/client-runtime/bot";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { evaluateBotModelReadiness } from "@exodus/shared/exodusModelReadiness";

import { formatBotLook } from "@exodus/contracts/bot";
import { lookFromDraft, type NeighborPortraitDraft } from "../avatar/botLookDraft";
import type { NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import type {
  ProviderAuthActions,
  UpstreamProviderAuthItem,
} from "~/domains/settings/providers/providerAuthModel";
import { newExodusRequestId } from "~/environments/exodus";

export type OnboardingStep = "profile" | "model" | "create";

export function shouldSkipOnboardingProfileStep(input: {
  readonly userProfile?: UserProfile | null | undefined;
  readonly restoredFromBackup?: boolean | undefined;
}): boolean {
  if (input.restoredFromBackup) return true;
  return Boolean(input.userProfile?.displayName?.trim());
}

export type OnboardingFlowStatus = "ready" | "loading" | "error";

export type OnboardingModelCatalogStatus = "checking" | "failed" | "empty" | "ready";

export interface OnboardingModelCatalogState {
  readonly status: OnboardingModelCatalogStatus;
  readonly error: string | null;
}

export type OnboardingPortraitDraft =
  | NeighborPortraitDraft
  | { readonly kind: "upload"; readonly fileName: string; readonly dataUrl: string };

export interface OnboardingModelOption {
  readonly id: string;
  readonly label: string;
  readonly selection: PiModelSelection;
  readonly providerName?: string | undefined;
  readonly isDefault?: boolean | undefined;
}

export interface OnboardingProviderSummary {
  readonly instanceId: ProviderInstanceId;
  readonly name: string;
  readonly ready: boolean;
  readonly status: ServerProviderState;
  readonly authStatus: ServerProvider["auth"]["status"];
  readonly readyModelCount: number;
  readonly checking?: boolean | undefined;
  readonly failed?: boolean | undefined;
  readonly message?: string | undefined;
}

export interface OnboardingProviderModelsSummary {
  readonly providers: ReadonlyArray<OnboardingProviderSummary>;
  readonly models: ReadonlyArray<OnboardingModelOption>;
}

export type OnboardingCreateBotResult =
  | { readonly ok: true; readonly botId: BotId; readonly conversationId?: ConversationId }
  | { readonly ok: false; readonly error: string }
  | CommandReceipt<"bot.create">;

/** A presentation lifecycle, not a second command or projection authority. */
export type OnboardingCreateEvent =
  | { readonly kind: "started"; readonly requestId: string }
  | { readonly kind: "failed"; readonly requestId: string }
  | {
      readonly kind: "accepted";
      readonly requestId: string;
      readonly botId: BotId;
      readonly conversationId?: ConversationId | undefined;
    };

export type OnboardingCreateReceiptResolution =
  | { readonly ok: true; readonly botId: BotId; readonly conversationId: ConversationId }
  | {
      readonly ok: false;
      readonly errorCode: CommandReceipt<"bot.create">["outcome"] extends infer O
        ? O extends { readonly kind: "error"; readonly error: infer E }
          ? E extends { readonly _tag: infer T }
            ? T
            : never
          : never
        : never;
    };

export interface OnboardingFlowProps {
  readonly locale?: "zh" | "en" | undefined;
  readonly onLocaleChange?: ((locale: "zh" | "en") => void) | undefined;
  readonly status?: OnboardingFlowStatus | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly domainState?: DomainProjectionState | undefined;
  readonly onboardingRequired?: boolean | undefined;
  readonly handoffPending?: boolean | undefined;
  readonly onCreationEvent?: ((event: OnboardingCreateEvent) => void) | undefined;
  readonly models?: ReadonlyArray<OnboardingModelOption | ServerProvider> | undefined;
  readonly providers?: ReadonlyArray<ServerProvider> | undefined;
  readonly modelCatalogStatus?: OnboardingModelCatalogStatus | undefined;
  readonly modelCatalogError?: string | null | undefined;
  readonly providerDirectory?: ReadonlyArray<UpstreamProviderAuthItem> | undefined;
  readonly providerAuth?: ProviderAuthActions | undefined;
  readonly refreshingProviders?: boolean | undefined;
  readonly providerRefreshError?: string | null | undefined;
  readonly userProfile?: UserProfile | null | undefined;
  readonly userProfileLoaded?: boolean | undefined;
  readonly userProfileError?: string | undefined;
  readonly onRetryProfile?: (() => void) | undefined;
  readonly restoredFromBackup?: boolean | undefined;
  readonly onSaveProfile?: ((patch: UserProfilePatch) => Promise<void> | void) | undefined;
  readonly defaultStep?: OnboardingStep | undefined;
  readonly step?: OnboardingStep | undefined;
  readonly onStepChange?: ((step: OnboardingStep) => void) | undefined;
  readonly onOpenProviderSettings?: (() => void) | undefined;
  readonly onRestoreBackup?: (() => void) | undefined;
  readonly onViewArchivedBots?: (() => void) | undefined;
  readonly onRefreshProviders?: (() => void) | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onCreateBot?:
    | ((envelope: CommandEnvelope<typeof CreateBotCommand>) => Promise<OnboardingCreateBotResult>)
    | undefined;
  readonly onCompleted?: ((botId: BotId, conversationId?: ConversationId) => void) | undefined;
  readonly showWordmark?: boolean | undefined;
  readonly requestIdFactory?: (() => string) | undefined;
  readonly className?: string | undefined;
}

export interface ConnectedOnboardingFlowProps {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly restoredFromBackup?: boolean | undefined;
  readonly defaultStep?: OnboardingStep | undefined;
  readonly onOpenProviderSettings?: (() => void) | undefined;
  readonly onRestoreBackup?: (() => void) | undefined;
  readonly onViewArchivedBots?: (() => void) | undefined;
  readonly onCompleted?: OnboardingFlowProps["onCompleted"];
  readonly holdCreationPresentation?: boolean | undefined;
  readonly onCreationEvent?: OnboardingFlowProps["onCreationEvent"];
  readonly showWordmark?: boolean | undefined;
  readonly className?: string | undefined;
}

export interface BotBatchCreateCardProps {
  readonly card: TimelineBotBatchResultCard;
  readonly retrying?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly updatedFailedItems?: ReadonlyArray<BotBatchCreateItem> | undefined;
  readonly onRetryFailed?:
    | ((envelope: CommandEnvelope<typeof RetryFailedBotBatchCommand>) => void)
    | undefined;
  readonly canOpenBot?: ((botId: BotId) => boolean) | undefined;
  readonly onOpenBot?: ((botId: BotId) => void) | undefined;
  readonly requestIdFactory?: (() => string) | undefined;
  readonly className?: string | undefined;
}

export interface ConnectedBotBatchCreateCardProps {
  readonly card: TimelineBotBatchResultCard;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly updatedFailedItems?: ReadonlyArray<BotBatchCreateItem> | undefined;
  readonly canOpenBot?: ((botId: BotId) => boolean) | undefined;
  readonly onOpenBot?: ((botId: BotId) => void) | undefined;
  readonly onCardUpdated?: ((card: BotBatchCreateResultCard) => void) | undefined;
  readonly className?: string | undefined;
}

export const NEIGHBOR_IDENTITY_COLORS: Readonly<Record<NeighborAvatarId, string>> = {
  xi: "amber",
  noah: "blue",
  mira: "sage",
  finn: "teal",
  ren: "slate",
  ada: "violet",
  arun: "emerald",
  clara: "rose",
  ellis: "green",
  nila: "plum",
};

const READINESS_PROBE_BOT_ID = BotId.make("onboarding-readiness-probe");
const CANDIDATE_EFFORTS = ["medium", "low", "high", "off", null] as const;

export function resolveOnboardingIdentityColor(portrait: OnboardingPortraitDraft): string {
  return portrait.kind === "neighbor" ? NEIGHBOR_IDENTITY_COLORS[portrait.id] : "sage";
}

export function resolveOnboardingAvatarValue(portrait: OnboardingPortraitDraft): string {
  return portrait.kind === "neighbor" ? formatBotLook(lookFromDraft(portrait)) : portrait.dataUrl;
}

function isServerProvider(value: OnboardingModelOption | ServerProvider): value is ServerProvider {
  return "driver" in value && "models" in value && Array.isArray(value.models);
}

function resolveCandidateEfforts(model: ServerProviderModel): ReadonlyArray<string | null> {
  const thinking = model.capabilities?.optionDescriptors?.find(
    (option) => option.id === "thinking",
  );
  if (thinking?.type !== "select") {
    return CANDIDATE_EFFORTS;
  }
  const preferred: Array<string | null> = [];
  const defaultOption = thinking.options.find((option) => option.isDefault);
  if (defaultOption) preferred.push(defaultOption.id);
  for (const effort of CANDIDATE_EFFORTS) {
    if (!preferred.includes(effort)) preferred.push(effort);
  }
  for (const option of thinking.options) {
    if (!preferred.includes(option.id)) preferred.push(option.id);
  }
  return preferred;
}

function evaluateCandidateModel(
  provider: ServerProvider,
  model: ServerProviderModel,
): PiModelSelection | null {
  for (const effort of resolveCandidateEfforts(model)) {
    const readiness = evaluateBotModelReadiness(
      {
        botId: READINESS_PROBE_BOT_ID,
        defaultModel: {
          instanceId: provider.instanceId,
          model: model.slug,
          effort,
        },
      },
      [provider],
    );
    if (readiness.status === "ready" && readiness.model !== null) {
      return readiness.model;
    }
  }
  return null;
}

export function isProviderAwaitingInitialCheck(provider: ServerProvider): boolean {
  return (
    provider.driver === PI_DRIVER_KIND &&
    provider.enabled &&
    provider.installed &&
    provider.version === null &&
    provider.status === "warning" &&
    provider.auth.status === "unknown"
  );
}

export function isProviderDiscoveryFailed(provider: ServerProvider): boolean {
  if (provider.driver !== PI_DRIVER_KIND || !provider.enabled) return false;
  if (provider.status === "error") return true;
  return provider.status === "ready" && provider.auth.status === "unknown";
}

export function resolveOnboardingModelCatalogState(input: {
  readonly readyModelCount: number;
  readonly providers?: ReadonlyArray<OnboardingProviderSummary> | undefined;
  readonly modelCatalogStatus?: OnboardingModelCatalogStatus | undefined;
  readonly modelCatalogError?: string | null | undefined;
  readonly refreshingProviders?: boolean | undefined;
  readonly providerRefreshError?: string | null | undefined;
  readonly catalogUnavailable?: boolean | undefined;
}): OnboardingModelCatalogState {
  const explicitError = input.providerRefreshError ?? input.modelCatalogError ?? null;
  if (input.readyModelCount > 0) {
    return { status: "ready", error: explicitError };
  }
  const providers = input.providers ?? [];
  if (
    input.refreshingProviders === true ||
    input.modelCatalogStatus === "checking" ||
    providers.some((provider) => provider.checking === true)
  ) {
    return { status: "checking", error: null };
  }
  const failedProvider = providers.find((provider) => provider.failed === true);
  if (
    input.modelCatalogStatus === "failed" ||
    explicitError !== null ||
    input.catalogUnavailable === true ||
    failedProvider !== undefined
  ) {
    return {
      status: "failed",
      error: explicitError ?? failedProvider?.message ?? null,
    };
  }
  return { status: "empty", error: null };
}

export function deriveOnboardingModelsFromProviders(
  providers: ReadonlyArray<ServerProvider>,
): OnboardingProviderModelsSummary {
  const summaries: Array<OnboardingProviderSummary> = [];
  const options: Array<OnboardingModelOption> = [];
  const seenIds = new Set<string>();

  for (const provider of providers) {
    if (provider.driver !== PI_DRIVER_KIND) continue;
    const providerName = provider.displayName ?? "Pi";
    let readyModelCount = 0;

    for (const model of provider.models) {
      const selection = evaluateCandidateModel(provider, model);
      if (selection === null) continue;
      readyModelCount += 1;
      const optionId = `${provider.instanceId}:${selection.model}`;
      if (seenIds.has(optionId)) continue;
      seenIds.add(optionId);
      options.push({
        id: optionId,
        label: model.name,
        selection,
        providerName,
        isDefault: model.isDefault === true,
      });
    }

    const checking = readyModelCount === 0 && isProviderAwaitingInitialCheck(provider);
    const failed = readyModelCount === 0 && !checking && isProviderDiscoveryFailed(provider);
    summaries.push({
      instanceId: provider.instanceId,
      name: providerName,
      ready: readyModelCount > 0,
      status: provider.status,
      authStatus: provider.auth.status,
      readyModelCount,
      ...(checking ? { checking: true } : {}),
      ...(failed ? { failed: true } : {}),
      ...(provider.message === undefined ? {} : { message: provider.message }),
    });
  }

  return { providers: summaries, models: options };
}

export function resolveOnboardingModelsInput(
  models: ReadonlyArray<OnboardingModelOption | ServerProvider> | undefined,
  providers: ReadonlyArray<ServerProvider> | undefined,
): OnboardingProviderModelsSummary {
  const providerList: Array<ServerProvider> = [...(providers ?? [])];
  const explicitOptions: Array<OnboardingModelOption> = [];

  for (const entry of models ?? []) {
    if (isServerProvider(entry)) {
      providerList.push(entry);
    } else {
      explicitOptions.push(entry);
    }
  }

  const derived = deriveOnboardingModelsFromProviders(providerList);
  if (explicitOptions.length === 0) {
    return derived;
  }

  const seenIds = new Set<string>(derived.models.map((item) => item.id));
  const mergedModels = [...derived.models];
  for (const option of explicitOptions) {
    if (seenIds.has(option.id)) continue;
    seenIds.add(option.id);
    mergedModels.push(option);
  }

  return {
    providers: derived.providers,
    models: mergedModels,
  };
}

export function buildOnboardingCreateBotEnvelope(input: {
  readonly requestId: string;
  readonly name: string;
  readonly portrait: OnboardingPortraitDraft;
  readonly identityColor?: string | undefined;
  readonly defaultModel: PiModelSelection | null;
}): CommandEnvelope<typeof CreateBotCommand> {
  return makeCreateBotEnvelope({
    requestId: input.requestId,
    name: input.name.trim(),
    avatar: resolveOnboardingAvatarValue(input.portrait),
    identityColor: input.identityColor ?? resolveOnboardingIdentityColor(input.portrait),
    defaultModel: input.defaultModel,
  });
}

export function resolveOnboardingCreateReceipt(
  receipt: CommandReceipt<"bot.create">,
): OnboardingCreateReceiptResolution {
  if (receipt.outcome.kind === "success") {
    const { bot, mainConversation } = receipt.outcome.value;
    return { ok: true, botId: bot.botId, conversationId: mainConversation.conversationId };
  }
  return { ok: false, errorCode: receipt.outcome.error._tag };
}

export function buildRetryFailedBatchEnvelope(
  card: TimelineBotBatchResultCard,
  requestId: string = newExodusRequestId(),
  updatedFailedItems?: ReadonlyArray<BotBatchCreateItem>,
): CommandEnvelope<typeof RetryFailedBotBatchCommand> {
  if (updatedFailedItems === undefined) {
    return makeRetryFailedBatchFromCardEnvelope({ requestId, card });
  }
  const view = selectBotBatchCreateCardView(card);
  const failedKeys = new Set(view.failedItems.map((item) => item.itemKey));
  const failedOverrides = updatedFailedItems.filter((item) => failedKeys.has(item.itemKey));
  return makeRetryFailedBatchFromCardEnvelope({
    requestId,
    card,
    ...(failedOverrides.length > 0 ? { updatedFailedItems: failedOverrides } : {}),
  });
}
