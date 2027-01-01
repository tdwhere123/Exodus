import type { ContactsViewProps } from "~/domains/relations/contacts/ContactsView";
import type { PopoverCreateHandle } from "~/ui/overlays/popover";
import type { TimelineBotBatchResultCard } from "@exodus/contracts/bot";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  ConversationId,
  EnvironmentId,
  PiModelSelection,
  BotId,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import { msg, useGT } from "gt-react";
import { createContext, use, useState, type Dispatch, type SetStateAction } from "react";

import { RoomManageDialog } from "~/domains/conversation/room/connected/ConnectedRoomCompanionCard";
import { CreateRoomModal } from "~/domains/conversation/room/connected/CreateRoomModal";
import {
  ConnectedBotConfigModal,
  formatBotConfigFailureCause,
  formatCommandReceiptError,
  offerPersonalReadSetup,
} from "~/domains/relations/bot-config/ConnectedBotConfigModal";
import { CreateBotModal } from "~/domains/relations/bot-config/CreateBotModal";
import type {
  BotConfigModalProps,
  ConfigOption,
  CreateBotModalProps,
} from "~/domains/relations/bot-config/botConfigTypes";
import { ConnectedBotBatchCreateCard } from "~/domains/relations/onboarding/BotBatchCreateCard";
import {
  buildOnboardingCreateBotEnvelope,
  deriveOnboardingModelsFromProviders,
  type OnboardingPortraitDraft,
} from "~/domains/relations/onboarding/OnboardingFlow";
import { ConnectedAutomationEditorModal } from "~/domains/work/automation/connected/ConnectedAutomationEditorModal";
import { m } from "~/i18n/messages";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "~/environments/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusObservationProjection,
  useExodusDomainProjection,
} from "~/environments/exodus";
import { toastManager } from "~/ui/layout/toast";

import { WorkspaceBotAutomations } from "./WorkspaceBotAutomations";
import { captureWorkspaceFocus, focusWorkspaceConversation } from "./useExodusWorkspaceActions";

type CreateBotDraft = Parameters<CreateBotModalProps["onCreate"]>[0];

type CreateBotSubmitOutcome =
  | { readonly ok: true; readonly conversationId: ConversationId; readonly botId: BotId }
  | { readonly ok: false; readonly error: string };

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string" && reader.result.length > 0) {
        resolve(reader.result);
      } else {
        reject(new Error(m(msg("Could not read the selected image file."))));
      }
    };
    reader.onerror = () => {
      reject(new Error(m(msg("Could not read the selected image file."))));
    };
    reader.readAsDataURL(file);
  });
}

async function resolveDraftPortrait(
  portrait: CreateBotDraft["portrait"],
): Promise<OnboardingPortraitDraft> {
  if (portrait.kind === "neighbor") {
    return portrait;
  }
  const dataUrl = await readFileAsDataUrl(portrait.file);
  return {
    kind: "upload",
    fileName: portrait.file.name,
    dataUrl,
  };
}

async function submitCreateBotDraft(input: {
  readonly environmentId: EnvironmentId | null;
  readonly draft: CreateBotDraft;
  readonly modelSelectionById: ReadonlyMap<string, PiModelSelection>;
  readonly dispatchCommand: ReturnType<typeof useExodusDispatchCommand>;
}): Promise<CreateBotSubmitOutcome> {
  if (input.environmentId === null) {
    return { ok: false, error: m(msg("Connect an environment before creating a Bot.")) };
  }

  try {
    const portrait = await resolveDraftPortrait(input.draft.portrait);
    const defaultModel =
      input.draft.modelId === null
        ? null
        : (input.modelSelectionById.get(input.draft.modelId) ?? null);
    const envelope = buildOnboardingCreateBotEnvelope({
      requestId: newExodusRequestId(),
      name: input.draft.name,
      portrait,
      defaultModel,
    });
    const result = await input.dispatchCommand(input.environmentId, envelope);
    if (result._tag === "Failure") {
      return { ok: false, error: formatBotConfigFailureCause(result.cause) };
    }
    if (result.value.command !== "bot.create") {
      return { ok: false, error: m(msg("Unexpected command receipt received.")) };
    }
    if (result.value.outcome.kind === "error") {
      return { ok: false, error: formatCommandReceiptError(result.value.outcome.error) };
    }
    return {
      ok: true,
      conversationId: result.value.outcome.value.mainConversation.conversationId,
      botId: result.value.outcome.value.bot.botId,
    };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : m(msg("Could not create Bot. Try again.")),
    };
  }
}

export type WorkspaceCreationKind = "bot" | "room";

export const WorkspaceContactActions = createContext<{
  readonly onCreate: (kind: WorkspaceCreationKind) => void;
  readonly onOpenBotCompanion: (botId: BotId) => void;
  readonly canOpenBotConversation?: (environmentId: EnvironmentId, botId: BotId) => boolean;
  readonly onOpenBotConversation?: (environmentId: EnvironmentId, botId: BotId) => void;
  readonly onOpenRoomCompanion: (roomId: RoomId) => void;
  readonly onOpenRoomConfig: (roomId: RoomId) => void;
  readonly inbox?: {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  };
  readonly onConversationPointerDown?: ContactsViewProps["onConversationPointerDown"];
  readonly island?:
    | { readonly botId: BotId; readonly handle: ReturnType<typeof PopoverCreateHandle> }
    | undefined;
  readonly companionOpen?: boolean;
  readonly onToggleCompanion?: () => void;
  readonly onOpenModelSettings?: () => void;
} | null>(null);

export function WorkspaceBotBatchResultCard({
  card,
  environmentId,
}: {
  readonly card: TimelineBotBatchResultCard;
  readonly environmentId: EnvironmentId | null;
}) {
  const actions = use(WorkspaceContactActions);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const onOpen = actions?.onOpenBotConversation;
  const canOpen = actions?.canOpenBotConversation;
  return (
    <ConnectedBotBatchCreateCard
      card={card}
      environmentId={environmentId}
      {...(environmentId !== null &&
      environmentId === primaryEnvironmentId &&
      onOpen !== undefined &&
      canOpen !== undefined
        ? {
            canOpenBot: (botId: BotId) => canOpen(environmentId, botId),
            onOpenBot: (botId: BotId) => onOpen(environmentId, botId),
          }
        : {})}
    />
  );
}

function WorkspaceCreationDialogsActive({
  open,
  onOpenChange,
  onPersonalReadSetup,
}: {
  readonly open: WorkspaceCreationKind;
  readonly onOpenChange: Dispatch<SetStateAction<WorkspaceCreationKind | null>>;
  readonly onPersonalReadSetup?: ((botId: BotId) => void) | undefined;
}) {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const providersByEnvironment = useEnvironmentProviders();
  const bots = useExodusDomainProjection(environmentId, ["bots"]);
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const [creatingBot, setCreatingBot] = useState(false);
  const [createBotError, setCreateBotError] = useState<string | null>(null);

  const providers = environmentId === null ? [] : (providersByEnvironment.get(environmentId) ?? []);
  const catalog = deriveOnboardingModelsFromProviders(providers);
  const modelOptions: ConfigOption[] = catalog.models.map((option) => ({
    id: option.id,
    name: option.providerName ? `${option.label} · ${option.providerName}` : option.label,
  }));
  const modelSelectionById = new Map<string, PiModelSelection>(
    catalog.models.map((option) => [option.id, option.selection]),
  );

  const handleCreateBot = async (draft: CreateBotDraft) => {
    if (creatingBot) return;
    const canFocus = captureWorkspaceFocus(environmentId);
    setCreatingBot(true);
    setCreateBotError(null);
    const outcome = await submitCreateBotDraft({
      environmentId,
      draft,
      modelSelectionById,
      dispatchCommand,
    });
    setCreatingBot(false);
    if (!outcome.ok) {
      setCreateBotError(outcome.error);
      toastManager.add({
        type: "error",
        title: gt("Could not create Bot"),
        description: outcome.error,
      });
      return;
    }
    setCreateBotError(null);
    onOpenChange((current) => (current === "bot" ? null : current));
    if (canFocus()) focusWorkspaceConversation(outcome.conversationId);
    if (environmentId && onPersonalReadSetup)
      void offerPersonalReadSetup(environmentId, () => onPersonalReadSetup(outcome.botId));
  };

  if (open === "bot") {
    return (
      <CreateBotModal
        open
        domainState={bots.state}
        isSubmitting={creatingBot}
        errorMessage={createBotError}
        onOpenChange={(visible) => {
          if (!visible) setCreateBotError(null);
          onOpenChange((current) => (visible ? "bot" : current === "bot" ? null : current));
        }}
        models={modelOptions}
        onCreate={(draft) => {
          void handleCreateBot(draft);
        }}
      />
    );
  }

  return (
    <CreateRoomModal
      open
      onOpenChange={(visible) =>
        onOpenChange((current) => (visible ? "room" : current === "room" ? null : current))
      }
      environmentId={environmentId}
      onDispatchCommand={async (envelope) => {
        if (environmentId === null) return undefined;
        const canFocus = captureWorkspaceFocus(environmentId);
        const result = await dispatchCommand(environmentId, envelope);
        if (
          result._tag === "Success" &&
          result.value.command === "room.create" &&
          result.value.outcome.kind === "success" &&
          canFocus()
        ) {
          focusWorkspaceConversation(result.value.outcome.value.conversation.conversationId);
        }
        return result;
      }}
    />
  );
}

export function WorkspaceCreationDialogs({
  open,
  onOpenChange,
  onPersonalReadSetup,
}: {
  readonly open: WorkspaceCreationKind | null;
  readonly onOpenChange: Dispatch<SetStateAction<WorkspaceCreationKind | null>>;
  readonly onPersonalReadSetup?: ((botId: BotId) => void) | undefined;
}) {
  if (open === null) return null;
  return (
    <WorkspaceCreationDialogsActive
      open={open}
      onOpenChange={onOpenChange}
      onPersonalReadSetup={onPersonalReadSetup}
    />
  );
}

function WorkspaceAutomationModalActive({
  environmentId,
  domainState,
  botId,
  onClose,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly domainState: DomainProjectionState;
  readonly botId: BotId | null;
  readonly onClose: () => void;
}) {
  const observationProjection = useExodusObservationProjection(environmentId, undefined, [
    "subscriptions",
    "rules",
    "automationGrants",
    "disclosureGrants",
  ]);
  return (
    <ConnectedAutomationEditorModal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      defaultKind="rule"
      {...(botId !== null ? { defaultResponsibleBotId: botId } : {})}
      domainState={domainState}
      observationState={observationProjection.state}
    />
  );
}

export function WorkspaceSecondaryModals({
  environmentId,
  domainState,
  botConfigModal,
  onCloseBotConfig,
  onOpenBotConfig,
  roomManageDialog,
  onCloseRoomManage,
  automationModal,
  onCloseAutomationModal,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly domainState: DomainProjectionState;
  readonly botConfigModal: {
    readonly botId: BotId;
    readonly initialSection: NonNullable<BotConfigModalProps["initialSection"]>;
    readonly skillForkId?: ConversationId;
  } | null;
  readonly onCloseBotConfig: () => void;
  readonly onOpenBotConfig: (
    botId: BotId,
    section?: NonNullable<BotConfigModalProps["initialSection"]>,
  ) => void;
  readonly roomManageDialog: { readonly open: boolean; readonly roomId: RoomId | null };
  readonly onCloseRoomManage: () => void;
  readonly automationModal: { readonly open: boolean; readonly botId: BotId | null };
  readonly onCloseAutomationModal: () => void;
}) {
  return (
    <>
      {botConfigModal !== null ? (
        <ConnectedBotConfigModal
          open
          onOpenChange={(open) => {
            if (!open) onCloseBotConfig();
          }}
          environmentId={environmentId}
          botId={botConfigModal.botId}
          initialSection={botConfigModal.initialSection}
          skillForkId={botConfigModal.skillForkId}
          automationsSlot={
            <WorkspaceBotAutomations
              botId={botConfigModal.botId}
              environmentId={environmentId}
              onNavigate={onCloseBotConfig}
            />
          }
        />
      ) : null}
      {roomManageDialog.open && roomManageDialog.roomId !== null ? (
        <RoomManageDialog
          open
          onOpenChange={(open) => {
            if (!open) onCloseRoomManage();
          }}
          roomId={roomManageDialog.roomId}
          initialIntent="manage"
          environmentId={environmentId}
          onConfigureMember={onOpenBotConfig}
        />
      ) : null}
      {automationModal.open ? (
        <WorkspaceAutomationModalActive
          environmentId={environmentId}
          domainState={domainState}
          botId={automationModal.botId}
          onClose={onCloseAutomationModal}
        />
      ) : null}
    </>
  );
}
