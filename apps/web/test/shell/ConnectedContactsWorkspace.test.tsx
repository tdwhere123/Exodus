// @effect-diagnostics nodeBuiltinImport:off - verifies shell/domain boundaries on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { makeCreateRoomEnvelope } from "@exodus/client-runtime/conversation";
import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { BotId, ConversationId, EnvironmentId, RoomId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ContactsViewProps } from "~/domains/relations/contacts/ContactsView";
import type { CreateRoomModalProps } from "~/domains/conversation/room/connected/CreateRoomModal";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { defaultSpaceStore } from "~/space/spaceStore";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";

const captured = vi.hoisted(() => ({
  contactsProps: null as ContactsViewProps | null,
  createBotOpen: false,
  createRoomOpen: false,
  dispatchRoom: undefined as CreateRoomModalProps["onDispatchCommand"],
  botConfigProps: null as { open: boolean; botId: BotId | null; initialSection?: string } | null,
  environmentId: null as EnvironmentId | null,
  dispatchCommand: vi.fn(),
}));

vi.mock("~/environments/environments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/environments")>();
  return {
    ...actual,
    usePrimaryEnvironmentId: () => captured.environmentId,
    readPrimaryEnvironmentId: () => captured.environmentId,
    useEnvironmentProviders: () => new Map(),
  };
});

vi.mock("~/environments/exodus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/exodus")>();
  return {
    ...actual,
    useExodusDispatchCommand: () => captured.dispatchCommand,
    useExodusDomainProjection: () => ({
      status: "ready" as const,
      state: emptyDomainProjectionState,
      error: null,
    }),
    useExodusObservationProjection: () => ({
      status: "ready" as const,
      state: emptyObservationProjectionState,
      error: null,
    }),
  };
});

vi.mock("~/domains/relations/contacts/ContactsView", () => ({
  default: (props: ContactsViewProps) => {
    captured.contactsProps = props;
    return (
      <div
        data-testid="mock-contacts-view"
        data-collapsed={props.collapsed ? "true" : "false"}
        data-container={props.container}
      />
    );
  },
}));

vi.mock("~/domains/relations/bot-config/CreateBotModal", () => ({
  CreateBotModal: (props: { open: boolean }) => {
    captured.createBotOpen = props.open;
    return <div data-testid="mock-create-bot-modal" data-open={props.open ? "true" : "false"} />;
  },
}));

vi.mock("~/domains/conversation/room/connected/CreateRoomModal", () => ({
  CreateRoomModal: (props: CreateRoomModalProps) => {
    captured.createRoomOpen = props.open;
    captured.dispatchRoom = props.onDispatchCommand;
    return <div data-testid="mock-create-room-modal" data-open={props.open ? "true" : "false"} />;
  },
}));

vi.mock("~/domains/relations/bot-config/ConnectedBotConfigModal", () => ({
  ConnectedBotConfigModal: (props: {
    open: boolean;
    botId: BotId | null;
    initialSection?: string;
  }) => {
    captured.botConfigProps = props;
    return (
      <div
        data-testid="mock-bot-config-modal"
        data-open={props.open ? "true" : "false"}
        data-bot-id={props.botId ?? ""}
        data-section={props.initialSection ?? ""}
      />
    );
  },
}));

import { ConnectedContactsWorkspace } from "~/shell/ConnectedContactsWorkspace";
import { WorkspaceContactActions } from "~/shell/workspace/WorkspaceCreationDialogs";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

function renderEn(node: ReactNode): string {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <AppAtomRegistryProvider>{node}</AppAtomRegistryProvider>
    </GTProvider>,
  );
}

describe("ConnectedContactsWorkspace", () => {
  beforeEach(() => {
    captured.contactsProps = null;
    captured.createBotOpen = false;
    captured.createRoomOpen = false;
    captured.dispatchRoom = undefined;
    captured.botConfigProps = null;
    captured.environmentId = EnvironmentId.make("env-1");
    captured.dispatchCommand.mockReset();
  });

  it.each([
    { navigation: "staying in the conversation", navigate: false },
    { navigation: "selecting another conversation", navigate: true },
  ])("handles a late Room receipt after $navigation", async ({ navigate }) => {
    renderEn(
      <ConnectedContactsWorkspace resource={{ kind: "contacts" }} container="navigation" visible />,
    );
    const original = ConversationId.make("original-conversation");
    const selected = ConversationId.make("selected-conversation");
    const created = ConversationId.make("created-room-conversation");
    const response = Promise.withResolvers<unknown>();
    captured.dispatchCommand.mockReturnValueOnce(response.promise);
    defaultInteractionTargetStore.setExplicitTarget({ conversationId: original }, "user-select");

    try {
      const envelope = makeCreateRoomEnvelope({ requestId: "create-room", name: "Studio" });
      const completion = captured.dispatchRoom!(envelope);
      expect(captured.dispatchCommand).toHaveBeenCalledWith(captured.environmentId, envelope);
      if (navigate) {
        defaultInteractionTargetStore.setExplicitTarget(
          { conversationId: selected },
          "user-select",
        );
      }
      response.resolve({
        _tag: "Success",
        value: {
          command: "room.create",
          outcome: { kind: "success", value: { conversation: { conversationId: created } } },
        },
      });
      await completion;
      expect(defaultInteractionTargetStore.getActiveTarget()?.conversationId).toBe(
        navigate ? selected : created,
      );
    } finally {
      defaultInteractionTargetStore.setExplicitTarget(null, "user-select");
    }
  });

  it("mounts ContactsView with modal handlers and closed modals by default", () => {
    const html = renderEn(
      <ConnectedContactsWorkspace
        resource={{ kind: "contacts" }}
        container="navigation"
        visible={true}
      />,
    );

    expect(html).toContain('data-testid="mock-contacts-view"');
    expect(html).toContain('data-testid="mock-create-bot-modal" data-open="false"');
    expect(html).toContain('data-testid="mock-create-room-modal" data-open="false"');
    expect(html).toContain('data-testid="mock-bot-config-modal" data-open="false"');

    expect(captured.contactsProps?.onCreateBot).toBeTypeOf("function");
    expect(captured.contactsProps?.onCreateRoom).toBeTypeOf("function");
    expect(captured.contactsProps?.onOpenConfig).toBeTypeOf("function");
    expect(captured.contactsProps?.onOpenPersona).toBeTypeOf("function");
    expect(captured.contactsProps?.onSelectConversation).toBeTypeOf("function");
  });

  it("routes onSelectConversation to interaction target and activates the conversation anchor", () => {
    const activateSpy = vi.spyOn(defaultSpaceStore, "activateView");
    const targetSpy = vi.spyOn(defaultInteractionTargetStore, "setExplicitTarget");
    const conversationId = ConversationId.make("conv-selected");

    renderEn(
      <ConnectedContactsWorkspace
        resource={{ kind: "contacts" }}
        container="navigation"
        visible={true}
      />,
    );

    captured.contactsProps?.onSelectConversation?.(conversationId);

    expect(targetSpy).toHaveBeenCalledWith({ conversationId }, "user-select");
    expect(activateSpy).toHaveBeenCalledWith("activity", null);
    activateSpy.mockRestore();
    targetSpy.mockRestore();
  });

  it("delegates the creation, Companion and Room settings actions to the workspace", () => {
    const actions = {
      onCreate: vi.fn(),
      onOpenBotCompanion: vi.fn(),
      onOpenRoomCompanion: vi.fn(),
      onOpenRoomConfig: vi.fn(),
    };
    const botId = BotId.make("bot");
    const roomId = RoomId.make("room");
    const html = renderEn(
      <WorkspaceContactActions value={actions}>
        <ConnectedContactsWorkspace
          resource={{ kind: "contacts" }}
          container="navigation"
          visible
        />
      </WorkspaceContactActions>,
    );
    expect(html).not.toContain('data-testid="mock-create-bot-modal"');
    captured.contactsProps?.onCreateBot?.();
    captured.contactsProps?.onCreateRoom?.();
    captured.contactsProps?.onOpenCompanion?.(botId);
    captured.contactsProps?.onOpenRoomCompanion?.(roomId);
    captured.contactsProps?.onOpenRoomConfig?.(roomId);
    expect(actions.onCreate.mock.calls).toEqual([["bot"], ["room"]]);
    expect(actions.onOpenBotCompanion).toHaveBeenCalledWith(botId);
    expect(actions.onOpenRoomCompanion).toHaveBeenCalledWith(roomId);
    expect(actions.onOpenRoomConfig).toHaveBeenCalledWith(roomId);
  });

  it("keeps cross-domain modal assembly inside shell and within size/compiler budgets", () => {
    const workspacePath = NodePath.resolve(
      import.meta.dirname,
      "../../src/shell/ConnectedContactsWorkspace.tsx",
    );
    const source = NodeFS.readFileSync(workspacePath, "utf8");
    expect(source.split(/\r?\n/).length).toBeLessThan(500);
    expect(source).not.toMatch(/useMemo|useCallback/);
    expect(source).not.toContain("~/components/");
  });
});
