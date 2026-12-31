import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotVoiceProfile } from "@exodus/contracts/protocol/identity";
import type { ReactNode } from "react";
import type { NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import type { NeighborPortraitDraft } from "../avatar/botLookDraft";
import type { AutosaveState } from "~/ui/form/AutosaveStatus";
import type { ContactIdentity } from "../contacts/contactsTypes";

export interface ConfigOption {
  id: string;
  name: string;
}

export interface SkillConfigOption extends ConfigOption {
  readonly managed?: boolean;
  readonly shadowedByNative?: boolean;
  readonly enabled: boolean;
  readonly description?: string;
  readonly shadowedByName?: string;
  readonly providerEnabled?: boolean;
}

export type SkillsSnapshot =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly skills: readonly SkillConfigOption[] }
  | {
      readonly state: "stale";
      readonly skills: readonly SkillConfigOption[];
      readonly note?: string;
    }
  | { readonly state: "empty" }
  | { readonly state: "unavailable"; readonly reason?: string };

export type PersonaDocumentKind = "self_agreement" | "self_habits";

export interface PersonaHistoryItem {
  readonly id: string;
  readonly label: string;
  readonly content?: string | null;
  readonly contentLoading?: boolean;
  readonly contentError?: string;
  readonly defaultOpen?: boolean;
}

export interface PersonaDocument {
  readonly body: string;
  readonly revision: string;
  readonly updatedLabel: string;
  readonly hasPrevious: boolean;
  readonly history: readonly PersonaHistoryItem[];
  readonly hasMoreHistory?: boolean;
  readonly loadingHistory?: boolean;
  readonly historyError?: string;
  readonly defaultHistoryOpen?: boolean;
  readonly onLoadMoreHistory?: () => void;
  readonly onInspectHistoryEntry?: (revision: string) => void;
}

export interface ModalControls {
  onOpenChangeComplete?: ((open: boolean) => void) | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export interface BotCoordinatorRoomBlocker {
  readonly roomId: string;
  readonly roomName: string;
  readonly candidateSuccessorBots: readonly ConfigOption[];
}

export interface BotDeletionProgressView {
  readonly status: "barrier_active" | "cleaning" | "completed" | "failed_retryable";
  readonly percentComplete: number;
  readonly completedSteps: number;
  readonly totalSteps: number;
  readonly currentStep: string | null;
  readonly isRetryable: boolean;
  readonly canResume: boolean;
  readonly lastError?: string | null;
}

export interface BotLifecycleHandoverSelection {
  readonly successorMainBotId: string | null;
  readonly roomCoordinatorSuccessors: Readonly<Record<string, string>>;
}

export interface BotLifecycleHandoverProps {
  readonly loadingImpact?: boolean;
  readonly impactError?: string | null;
  readonly canArchive?: boolean;
  readonly isSoleActiveBot?: boolean;
  readonly returnsToOnboarding?: boolean;
  readonly requiresMainSuccessor: boolean;
  readonly candidateSuccessorBots: readonly ConfigOption[];
  readonly selectedMainSuccessorId?: string | null;
  readonly onSelectMainSuccessor?: (botId: string | null) => void;
  readonly coordinatorRooms: readonly BotCoordinatorRoomBlocker[];
  readonly selectedRoomSuccessors?: Readonly<Record<string, string | null>>;
  readonly onSelectRoomSuccessor?: (roomId: string, botId: string | null) => void;
  readonly activeWorkItemCount?: number;
  readonly pendingRoomDeliveryCount?: number;
  readonly activeObservationRuleCount?: number;
  readonly exclusiveSubscriptionCount?: number;
  readonly deletionProgress?: BotDeletionProgressView | null;
  readonly onResumeDeletionCleanup?: () => void;
}

export interface BotVoiceSettingsProps {
  readonly profile: BotVoiceProfile | null;
  readonly disabled: boolean;
  readonly saving: boolean;
  readonly onSave: (profile: BotVoiceProfile | null) => void;
}

export interface BotConfigModalProps extends ModalControls {
  readonly occupiedLooks?: ReadonlySet<string>;
  readonly voiceSettings?: BotVoiceSettingsProps;
  initialSection?: "general" | "access" | "skills" | "persona" | "more";
  bot: ContactIdentity & {
    avatarId: NeighborAvatarId | null;
    avatar?: string | null;
    modelId: string | null;
    effortId: string | null;
    modelReady: boolean;
    archived: boolean;
    isMain?: boolean;
    lifecycle?: "active" | "archived" | "deleting" | "deleted";
  };
  models: readonly ConfigOption[];
  efforts: readonly ConfigOption[];
  projects: readonly (ConfigOption & { pathHint: string; access: "read" | "work" | null })[];
  globalSkills: SkillsSnapshot;
  projectSkills: SkillsSnapshot;
  readonly skillCatalogRefresh?: ReactNode;
  readonly personalReadFoldersSlot?: ReactNode;
  persona: { self_agreement: PersonaDocument; self_habits?: PersonaDocument };
  onOpenAgreements?: () => void;
  onOpenAgreementHistory?: () => void;
  personaLoading?: boolean;
  personaError?: string | null;
  automationsSlot?: ReactNode;
  saveStatus?: AutosaveState;
  saveError?: string;
  deletionImpact: string;
  lifecycleBlockers?: BotLifecycleHandoverProps;
  onNameChange: (name: string) => void;
  onPickAvatar: (avatar: string) => void;
  onUploadAvatar?: (file: File) => void;
  onSelectModel: (id: string | null) => void;
  onSelectEffort: (id: string | null) => void;
  onToggleProjectGrant: (projectId: string, access: "read" | "work" | null) => void;
  onToggleSkill: (skillId: string, enabled: boolean) => void;
  onRevertPersona: (kind: PersonaDocumentKind, expectedRevision: string) => void;
  onResetPersona: (kind: PersonaDocumentKind, expectedRevision: string) => void;
  onSetMainBot?: () => void;
  readonly mainBotVacant?: boolean;
  onArchiveBot: (handover?: BotLifecycleHandoverSelection) => void;
  onRestoreBot: () => void;
  onDeleteBot: (handover?: BotLifecycleHandoverSelection) => void;
}

export type DraftPortrait = NeighborPortraitDraft | { kind: "upload"; file: File };

export interface CreateBotModalProps extends ModalControls {
  readonly domainState?: DomainProjectionState;
  models: readonly ConfigOption[];
  isSubmitting?: boolean;
  errorMessage?: string | null;
  onCreate: (draft: { name: string; portrait: DraftPortrait; modelId: string | null }) => void;
}

export interface CreateRoomModalProps extends ModalControls {
  bots: readonly ContactIdentity[];
  projects: readonly ConfigOption[];
  onCreate: (draft: {
    name: string;
    memberIds: string[];
    coordinatorId: string;
    projectId: string | null;
  }) => void;
}
