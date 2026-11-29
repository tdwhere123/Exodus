import type { ReactNode } from "react";
import type { NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import type { AutosaveState } from "~/ui/form/AutosaveStatus";
import type { ContactIdentity } from "../contacts/contactsTypes";

export interface ConfigOption {
  id: string;
  name: string;
}

export type SkillsSnapshot =
  | { state: "ready"; skills: readonly (ConfigOption & { enabled: boolean })[] }
  | { state: "empty" }
  | { state: "unavailable"; reason?: string };

export type PersonaDocumentKind = "self_agreement" | "self_habits";
export interface PersonaDocument {
  body: string;
  revision: string;
  updatedLabel: string;
  hasPrevious: boolean;
  history: readonly { id: string; label: string; content: string }[];
}

export interface ModalControls {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export interface BotConfigModalProps extends ModalControls {
  initialSection?: "general" | "access" | "skills" | "persona" | "more";
  bot: ContactIdentity & {
    avatarId: NeighborAvatarId | null;
    modelId: string | null;
    effortId: string | null;
    modelReady: boolean;
    archived: boolean;
  };
  models: readonly ConfigOption[];
  efforts: readonly ConfigOption[];
  projects: readonly (ConfigOption & { pathHint: string; granted: boolean })[];
  globalSkills: SkillsSnapshot;
  projectSkills: SkillsSnapshot;
  persona: Record<PersonaDocumentKind, PersonaDocument>;
  automationsSlot?: ReactNode;
  saveStatus?: AutosaveState;
  saveError?: string;
  deletionImpact: string;
  onNameChange: (name: string) => void;
  onPickAvatar: (id: NeighborAvatarId) => void;
  onUploadAvatar?: (file: File) => void;
  onSelectModel: (id: string | null) => void;
  onSelectEffort: (id: string | null) => void;
  onToggleProjectGrant: (projectId: string, granted: boolean) => void;
  onToggleSkill: (skillId: string, enabled: boolean) => void;
  onRevertPersona: (kind: PersonaDocumentKind, expectedRevision: string) => void;
  onResetPersona: (kind: PersonaDocumentKind, expectedRevision: string) => void;
  onArchiveBot: () => void;
  onRestoreBot: () => void;
  onDeleteBot: () => void;
}

export type DraftPortrait =
  | { kind: "neighbor"; id: NeighborAvatarId }
  | { kind: "upload"; file: File };
export interface CreateBotModalProps extends ModalControls {
  models: readonly ConfigOption[];
  onCreate: (draft: {
    name: string;
    portrait: DraftPortrait;
    modelId: string | null;
    personaSeed: string;
  }) => void;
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
