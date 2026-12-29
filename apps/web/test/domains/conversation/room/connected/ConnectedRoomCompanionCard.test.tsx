import {
  emptyDomainProjectionState,
  grantKey,
  roomMemberKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import {
  BindingId,
  BotId,
  CommandId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  MessageId,
  PositiveInt,
  ProjectId,
  RequestId,
  Revision,
  RoomId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
// @effect-diagnostics nodeBuiltinImport:off - verifies connected room stylesheet and module hygiene on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

initializeGT({ defaultLocale: "en", locales: ["en"] });

function renderWithGT(node: ReactNode): string {
  return renderToStaticMarkup(createElement(GTProvider, { locale: "en", translations: {} }, node));
}

vi.mock("~/ui/overlays/dialog", () => ({
  Dialog: ({ open, children }: { readonly open: boolean; readonly children?: ReactNode }) =>
    open ? createElement("div", { "data-mock-dialog": "open" }, children) : null,
  DialogPopup: ({ children }: { readonly children?: ReactNode }) =>
    createElement("div", { "data-slot": "dialog-popup" }, children),
  DialogHeader: ({ children }: { readonly children?: ReactNode }) =>
    createElement("div", { "data-slot": "dialog-header" }, children),
  DialogTitle: ({ children }: { readonly children?: ReactNode }) =>
    createElement("h2", { "data-slot": "dialog-title" }, children),
  DialogDescription: ({ children }: { readonly children?: ReactNode }) =>
    createElement("p", { "data-slot": "dialog-description" }, children),
  DialogPanel: ({
    children,
    ...rest
  }: { readonly children?: ReactNode } & Record<string, unknown>) =>
    createElement("div", { "data-slot": "dialog-panel", ...rest }, children),
  DialogFooter: ({ children }: { readonly children?: ReactNode }) =>
    createElement("div", { "data-slot": "dialog-footer" }, children),
  DialogClose: ({ render }: { readonly render: ReactNode }) => render,
}));

vi.mock("~/ui/overlays/menu", () => ({
  Menu: ({ children }: { readonly children?: ReactNode }) =>
    createElement("div", { "data-mock-menu": "true" }, children),
  MenuTrigger: ({
    render,
    children,
  }: {
    readonly render?: ReactNode;
    readonly children?: ReactNode;
  }) => createElement("div", { "data-mock-menu-trigger": "true" }, render ?? children),
  MenuPopup: ({ children }: { readonly children?: ReactNode }) =>
    createElement("div", { "data-slot": "menu-popup" }, children),
  MenuGroup: ({ children }: { readonly children?: ReactNode }) =>
    createElement("div", { "data-slot": "menu-group" }, children),
  MenuGroupLabel: ({ children }: { readonly children?: ReactNode }) =>
    createElement("div", { "data-slot": "menu-group-label" }, children),
  MenuItem: ({
    children,
    onClick,
  }: {
    readonly children?: ReactNode;
    readonly onClick?: () => void;
  }) => createElement("button", { type: "button", onClick }, children),
  MenuItemLabel: ({ children }: { readonly children?: ReactNode }) =>
    createElement("span", null, children),
  MenuSeparator: () => createElement("hr"),
}));

vi.mock("~/ui/overlays/popover", () => ({
  Popover: ({ open, children }: { readonly open?: boolean; readonly children?: ReactNode }) =>
    open === false ? null : createElement("div", { "data-mock-popover": "true" }, children),
  PopoverTrigger: ({
    render,
    children,
  }: {
    readonly render?: ReactNode;
    readonly children?: ReactNode;
  }) => createElement("div", { "data-mock-popover-trigger": "true" }, render ?? children),
  PopoverPopup: ({ children }: { readonly children?: ReactNode }) =>
    createElement("div", { "data-slot": "popover-popup" }, children),
}));

vi.mock("~/ui/primitives/select", () => ({
  Select: ({ children }: { readonly children?: ReactNode }) =>
    createElement("div", { "data-slot": "select" }, children),
  SelectTrigger: ({
    children,
    ...rest
  }: { readonly children?: ReactNode } & Record<string, unknown>) =>
    createElement("button", { type: "button", "data-slot": "select-trigger", ...rest }, children),
  SelectValue: ({
    placeholder,
    children,
  }: {
    readonly placeholder?: string;
    readonly children?: ReactNode;
  }) => createElement("span", { "data-slot": "select-value" }, children ?? placeholder),
  SelectPopup: ({ children }: { readonly children?: ReactNode }) =>
    createElement("div", { "data-slot": "select-popup" }, children),
  SelectItem: ({ value, children }: { readonly value: string; readonly children?: ReactNode }) =>
    createElement("div", { "data-slot": "select-item", "data-value": value }, children),
}));

vi.mock("~/environments/environments", () => ({
  usePrimaryEnvironmentId: () => null,
}));

vi.mock("~/environments/entities", () => ({
  useProjects: () => [],
  useQuietThreadShells: () => [],
}));

vi.mock("~/environments/exodus", () => ({
  newExodusRequestId: () => RequestId.make("req-companion-test"),
  useExodusDispatchCommand: () => vi.fn(async () => undefined),
  useExodusDomainProjection: () => ({
    status: "idle",
    state: emptyDomainProjectionState,
    error: null,
  }),
}));

import { ConnectedRoomCompanionCard } from "~/domains/conversation/room/connected/ConnectedRoomCompanionCard";
import { ConnectedRoomHeader } from "~/domains/conversation/room/connected/ConnectedRoomHeader";
import { RoomManageDialog } from "~/domains/conversation/room/connected/RoomManageDialog";
import type { RoomProjectInput } from "~/domains/conversation/room/connected/roomManagementTypes";

const TS = "2026-11-30T00:00:00.000Z";
const ALPHA_BOT_ID = BotId.make("bot-alpha");
const BETA_BOT_ID = BotId.make("bot-beta");
const DELTA_BOT_ID = BotId.make("bot-delta");
const ARCHIVED_BOT_ID = BotId.make("bot-archived");
const ROOM_ID = RoomId.make("room-design-ops");
const ROOM_CONV_ID = ConversationId.make("conv-design-ops");
const PROJECT_ID = ProjectId.make("proj-product");
const SCRATCH_PROJECT_ID = ProjectId.make("proj-internal-scratch");

function makeRoomState(options?: { readonly projectId?: ProjectId | null }): DomainProjectionState {
  const base = emptyDomainProjectionState;
  const makeBot = (botId: BotId, name: string, lifecycle: "active" | "archived" = "active") =>
    ({
      botId,
      name,
      avatar: null,
      identityColor: "var(--ex-accent)",
      defaultModel: null,
      mainConversationId: ConversationId.make(`conv-${botId}`),
      personaRevision: Revision.make(1),
      lifecycle,
      isMain: botId === ALPHA_BOT_ID,
      version: EntityVersion.make(1),
      createdAt: TS,
      updatedAt: TS,
    }) as unknown as DomainProjectionState["bots"][string];

  return {
    ...base,
    bots: {
      [ALPHA_BOT_ID]: makeBot(ALPHA_BOT_ID, "Alpha Lead"),
      [BETA_BOT_ID]: makeBot(BETA_BOT_ID, "Beta Runner"),
      [DELTA_BOT_ID]: makeBot(DELTA_BOT_ID, "Delta Standby"),
      [ARCHIVED_BOT_ID]: makeBot(ARCHIVED_BOT_ID, "Archived Neighbor", "archived"),
    },
    rooms: {
      [ROOM_ID]: {
        roomId: ROOM_ID,
        conversationId: ROOM_CONV_ID,
        name: "Design Ops Room",
        coordinatorBotId: ALPHA_BOT_ID,
        projectId: options?.projectId ?? null,
        nextSeq: PositiveInt.make(4),
        revision: Revision.make(2),
        createdAt: TS,
        updatedAt: TS,
      },
    },
    roomMembers: {
      [roomMemberKey(ROOM_ID, ALPHA_BOT_ID)]: {
        roomId: ROOM_ID,
        botId: ALPHA_BOT_ID,
        status: "active",
        revision: Revision.make(1),
        joinedAt: TS,
        removedAt: null,
        updatedAt: TS,
      },
      [roomMemberKey(ROOM_ID, BETA_BOT_ID)]: {
        roomId: ROOM_ID,
        botId: BETA_BOT_ID,
        status: "active",
        revision: Revision.make(1),
        joinedAt: TS,
        removedAt: null,
        updatedAt: TS,
      },
    },
    grants: {
      [grantKey(BETA_BOT_ID, PROJECT_ID)]: {
        botId: BETA_BOT_ID,
        projectId: PROJECT_ID,
        access: "read",
        status: "revoked",
        revision: Revision.make(2),
        createdAt: TS,
        updatedAt: TS,
      },
      [grantKey(ALPHA_BOT_ID, PROJECT_ID)]: {
        botId: ALPHA_BOT_ID,
        projectId: PROJECT_ID,
        status: "active",
        revision: Revision.make(1),
        grantedAt: TS,
        revokedAt: null,
        reason: "Granted",
        updatedAt: TS,
      } as unknown as DomainProjectionState["grants"][string],
    },
    recipientDeliveries: {
      [DeliveryId.make("del-beta")]: {
        deliveryId: DeliveryId.make("del-beta"),
        roomId: ROOM_ID,
        messageId: MessageId.make("msg-beta"),
        messageRevision: Revision.make(1),
        recipientBotId: BETA_BOT_ID,
        bindingId: BindingId.make("bind-beta"),
        frozenInput: {
          bindingGeneration: PositiveInt.make(1),
          modelSelection: { provider: "pi", model: "pi-default", effort: null },
          sources: [],
        },
        commandId: CommandId.make("cmd-beta"),
        status: "native_accepted",
        nativeAcceptance: {
          threadId: ThreadId.make("thread-beta"),
          runId: RunId.make("run-beta"),
        },
      } as unknown as DomainProjectionState["recipientDeliveries"][string],
    },
  };
}

function makeProjects(): ReadonlyArray<RoomProjectInput> {
  return [
    {
      id: PROJECT_ID,
      title: "Product Repo",
      workspaceRoot: "/tmp/product-repo",
      archivedAt: null,
    },
    {
      id: SCRATCH_PROJECT_ID,
      title: "Internal Scratch Project",
      workspaceRoot: "/tmp/internal-scratch",
      archivedAt: null,
      isScratch: true,
    },
  ];
}

describe("ConnectedRoomCompanionCard and ConnectedRoomHeader", () => {
  it("renders members, live status, + Add member candidates, and member context menu actions", () => {
    const html = renderWithGT(
      createElement(ConnectedRoomCompanionCard, {
        roomId: ROOM_ID,
        state: makeRoomState(),
        projects: makeProjects(),
        onConfigureMember: vi.fn(),
        onSelectMember: vi.fn(),
      }),
    );

    expect(html).toContain("Design Ops Room");
    expect(html).toContain("Alpha Lead");
    expect(html).toContain("Beta Runner");
    expect(html).toContain("Delta Standby");
    expect(html).not.toContain("Archived Neighbor");
    expect(html).toContain("Add member");
    expect(html).toContain("Alpha Lead replies by default");
    expect(html).toContain("Link project");
    expect(html).toContain("Change coordinator");
    expect(html).toContain("Configure Room");
    expect(html).not.toContain('data-slot="connected-room-companion-footer"');
    expect(html).toContain("Set as coordinator");
    expect(html).toContain("Remove from Room");
    expect(html).not.toMatch(/\btitle=/);
  });

  it("renders ConnectedRoomHeader natively inside RoomHeader without double-chrome wrappers", () => {
    const html = renderWithGT(
      createElement(ConnectedRoomHeader, {
        roomId: ROOM_ID,
        state: makeRoomState({ projectId: PROJECT_ID }),
        projects: makeProjects(),
        companionOpen: false,
      }),
    );

    expect(html.match(/data-slot="room-header"/g)).toHaveLength(1);
    expect(html).not.toContain('data-slot="connected-room-header"');
    expect(html).not.toContain('data-slot="connected-room-header-bar"');
    expect(html).not.toContain('data-slot="connected-room-header-avatar-trigger"');
    expect(html).toContain('data-slot="room-header-avatar-trigger"');
    expect(html).toContain('data-slot="room-avatar-stack"');
    expect(html.match(/data-slot="hover-scatter-stack"/g)).toHaveLength(1);
    expect(html).not.toContain('data-slot="room-header-member-trigger"');
    expect(html).not.toContain('data-slot="room-header-add-member"');
    expect(html).toContain("Design Ops Room");
    expect(html).toContain("Product Repo");
    expect(html).not.toMatch(/\btitle=/);

    const shellHeaderHtml = renderWithGT(
      createElement(ConnectedRoomHeader, {
        roomId: ROOM_ID,
        state: makeRoomState({ projectId: PROJECT_ID }),
        projects: makeProjects(),
        companionOpen: false,
        renderInlineCompanion: false,
      }),
    );
    expect(shellHeaderHtml).toMatch(/<button[^>]*data-slot="room-title"/);
    expect(shellHeaderHtml).not.toContain('data-slot="room-header-actions"');

    const shellWithTrailingHtml = renderWithGT(
      createElement(ConnectedRoomHeader, {
        roomId: ROOM_ID,
        state: makeRoomState({ projectId: PROJECT_ID }),
        projects: makeProjects(),
        companionOpen: false,
        renderInlineCompanion: false,
        trailingActions: createElement("button", { type: "button" }, "Search room"),
      }),
    );
    expect(shellWithTrailingHtml).toContain('data-slot="room-header-actions"');
    expect(shellWithTrailingHtml).toContain("Search room");
    expect(shellWithTrailingHtml).not.toContain('aria-label="Room companion card"');
  });

  it("renders Coordinator handover requirement and run-interruption warning when removing Coordinator", () => {
    const html = renderWithGT(
      createElement(RoomManageDialog, {
        open: true,
        onOpenChange: vi.fn(),
        roomId: ROOM_ID,
        initialIntent: "remove_member",
        initialTargetBotId: ALPHA_BOT_ID,
        state: makeRoomState(),
        projects: makeProjects(),
      }),
    );

    expect(html).toContain("Confirm removal of Alpha Lead");
    expect(html).toContain("Required successor Coordinator");
    expect(html).toContain("Beta Runner");
    expect(html).toContain("Remove and interrupt runs");
  });

  it("renders grant blocker for mounted project missing member grant and hides scratch projects", () => {
    const html = renderWithGT(
      createElement(RoomManageDialog, {
        open: true,
        onOpenChange: vi.fn(),
        roomId: ROOM_ID,
        initialIntent: "mount_project",
        state: makeRoomState({ projectId: PROJECT_ID }),
        projects: makeProjects(),
        onConfigureMember: vi.fn(),
      }),
    );

    expect(html).toContain("These members need access to the project.");
    expect(html).toContain("Beta Runner");
    expect(html).toContain("Grant read-only access");
    expect(html).toContain("Bot settings");
    expect(html).toContain("Product Repo");
    expect(html).not.toContain("Internal Scratch Project");
  });

  it("satisfies connected module hygiene: zero legacy imports, zero native title attributes, and token CSS only", () => {
    const directory = NodePath.resolve(
      NodePath.dirname(new URL(import.meta.url).pathname),
      "../../../../../src/domains/conversation/room/connected",
    );
    const roomCssPath = NodePath.resolve(directory, "../room.css");
    const roomCss = NodeFS.readFileSync(roomCssPath, "utf8");
    expect(roomCss).toContain("--ex-");
    expect(roomCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(roomCss).not.toMatch(/\brgba?\(/i);
    expect(roomCss).not.toMatch(/\bhsla?\(/i);
    expect(roomCss).not.toMatch(/\boklch\(/i);
    expect(NodeFS.existsSync(NodePath.join(directory, "room-connected.css"))).toBe(false);

    const entries = NodeFS.readdirSync(directory).filter((name) => !name.includes(".test."));

    for (const fileName of entries) {
      const source = NodeFS.readFileSync(NodePath.join(directory, fileName), "utf8");
      expect(source).not.toMatch(/from\s+["']~\/components\//);
      expect(source).not.toMatch(/from\s+["']~\/index\.css["']/);
      expect(source).not.toMatch(/\buseMemo\b|\buseCallback\b/);
      expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      if (fileName.endsWith(".tsx")) {
        expect(source).not.toMatch(/<[a-z][a-zA-Z0-9-]*\b[^>]*\btitle=/);
      }
    }
  });
});
