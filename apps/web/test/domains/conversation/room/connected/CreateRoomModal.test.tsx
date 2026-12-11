import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import {
  BotId,
  ConversationId,
  EntityVersion,
  ProjectId,
  ReceiptId,
  RequestId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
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
}));

vi.mock("~/environments/exodus", () => ({
  newExodusRequestId: () => RequestId.make("req-test-room"),
  useExodusDispatchCommand: () => vi.fn(async () => undefined),
  useExodusDomainProjection: () => ({
    status: "idle",
    state: emptyDomainProjectionState,
    error: null,
  }),
}));

import {
  CreateRoomModal,
  submitCreateRoomPlan,
} from "~/domains/conversation/room/connected/CreateRoomModal";
import type { RoomProjectInput } from "~/domains/conversation/room/connected/roomManagementTypes";

const TS = "2026-11-30T00:00:00.000Z";
const ALPHA_BOT_ID = BotId.make("bot-alpha");
const BETA_BOT_ID = BotId.make("bot-beta");
const ARCHIVED_BOT_ID = BotId.make("bot-archived");
const APP_PROJECT_ID = ProjectId.make("proj-exodus");
const SCRATCH_PROJECT_ID = ProjectId.make("proj-internal-scratch");

function makeCreateStateFixture(): DomainProjectionState {
  const base = emptyDomainProjectionState;
  const makeBot = (botId: BotId, name: string, lifecycle: "active" | "archived") =>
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
      [ALPHA_BOT_ID]: makeBot(ALPHA_BOT_ID, "Alpha Planner", "active"),
      [BETA_BOT_ID]: makeBot(BETA_BOT_ID, "Beta Reviewer", "active"),
      [ARCHIVED_BOT_ID]: makeBot(ARCHIVED_BOT_ID, "Retired Bot", "archived"),
    },
  };
}

function makeProjects(): ReadonlyArray<RoomProjectInput> {
  return [
    {
      id: APP_PROJECT_ID,
      title: "Primary Workspace",
      workspaceRoot: "/tmp/primary-workspace",
      archivedAt: null,
    },
    {
      id: SCRATCH_PROJECT_ID,
      title: "Hidden Internal Scratch",
      workspaceRoot: "/tmp/scratch",
      archivedAt: null,
      isScratch: true,
    },
  ];
}

describe("CreateRoomModal", () => {
  it("renders active Bots, Coordinator hint, and non-scratch projects only", () => {
    const html = renderWithGT(
      createElement(CreateRoomModal, {
        open: true,
        onOpenChange: vi.fn(),
        state: makeCreateStateFixture(),
        projects: makeProjects(),
      }),
    );

    expect(html).toContain("Create Room");
    expect(html).toContain("Alpha Planner");
    expect(html).toContain("Beta Reviewer");
    expect(html).not.toContain("Retired Bot");
    expect(html).toContain("Primary Workspace");
    expect(html).not.toContain("Hidden Internal Scratch");
    expect(html).not.toMatch(/\btitle=/);
  });

  it("validates name, members, Coordinator, and scratch project before dispatching", async () => {
    const state = makeCreateStateFixture();
    const projects = makeProjects();
    const dispatchCommand = vi.fn(async () => ({}));

    const missingName = await submitCreateRoomPlan({
      state,
      projects,
      requestId: "req-empty-name",
      name: "   ",
      memberBotIds: [ALPHA_BOT_ID],
      coordinatorBotId: ALPHA_BOT_ID,
      projectId: null,
      dispatchCommand,
    });
    expect(missingName.ok).toBe(false);
    expect(missingName.shouldClose).toBe(false);
    expect(dispatchCommand).not.toHaveBeenCalled();

    const missingMembers = await submitCreateRoomPlan({
      state,
      projects,
      requestId: "req-no-members",
      name: "Triage",
      memberBotIds: [],
      coordinatorBotId: null,
      projectId: null,
      dispatchCommand,
    });
    expect(missingMembers.ok).toBe(false);
    expect(missingMembers.shouldClose).toBe(false);

    const scratchProject = await submitCreateRoomPlan({
      state,
      projects,
      requestId: "req-scratch",
      name: "Triage",
      memberBotIds: [ALPHA_BOT_ID, BETA_BOT_ID],
      coordinatorBotId: ALPHA_BOT_ID,
      projectId: SCRATCH_PROJECT_ID,
      dispatchCommand,
    });
    expect(scratchProject.ok).toBe(false);
    expect(scratchProject.shouldClose).toBe(false);
    expect(dispatchCommand).not.toHaveBeenCalled();
  });

  it("dispatches exact create envelope, stays open on error, and closes only on accepted receipt", async () => {
    const state = makeCreateStateFixture();
    const projects = makeProjects();

    const rejectedDispatch = vi.fn(async () => ({
      requestId: RequestId.make("req-create-fail"),
      receiptId: ReceiptId.make("rec-fail"),
      command: "room.create",
      outcome: {
        kind: "error",
        error: { _tag: "internal_fault", message: "Room service rejected command" },
      },
      createdAt: TS,
    }));

    const failedResult = await submitCreateRoomPlan({
      state,
      projects,
      requestId: "req-create-fail",
      name: "Incident Desk",
      memberBotIds: [ALPHA_BOT_ID, BETA_BOT_ID],
      coordinatorBotId: BETA_BOT_ID,
      projectId: APP_PROJECT_ID,
      dispatchCommand: rejectedDispatch,
    });
    expect(failedResult.ok).toBe(false);
    expect(failedResult.shouldClose).toBe(false);
    expect(failedResult.ok ? "" : failedResult.message).toContain("Room service rejected command");

    const acceptedDispatch = vi.fn(async () => ({
      _tag: "Success",
      value: {
        requestId: RequestId.make("req-create-ok"),
        receiptId: ReceiptId.make("rec-ok"),
        command: "room.create",
        outcome: { kind: "success", value: {} },
        createdAt: TS,
      },
    }));

    const successResult = await submitCreateRoomPlan({
      state,
      projects,
      requestId: "req-create-ok",
      name: "Incident Desk",
      memberBotIds: [ALPHA_BOT_ID, BETA_BOT_ID],
      coordinatorBotId: BETA_BOT_ID,
      projectId: APP_PROJECT_ID,
      dispatchCommand: acceptedDispatch,
    });

    expect(acceptedDispatch).toHaveBeenCalledTimes(1);
    expect(acceptedDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "room.create",
        payload: {
          name: "Incident Desk",
          coordinatorBotId: BETA_BOT_ID,
          memberBotIds: [ALPHA_BOT_ID, BETA_BOT_ID],
          projectId: APP_PROJECT_ID,
        },
      }),
    );
    expect(successResult.ok).toBe(true);
    expect(successResult.shouldClose).toBe(true);
  });
});
