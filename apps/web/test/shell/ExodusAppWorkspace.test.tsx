// @effect-diagnostics nodeBuiltinImport:off - verifies cutover boundaries and file line budgets on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import {
  currentBindingKey,
  emptyDomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import {
  type RichViewActionEnvelope,
  RichComponentId,
  RichViewId,
} from "@exodus/contracts/content";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  IsoDateTime,
  PositiveInt,
  ProjectId,
  RequestId,
  Revision,
  RoomId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { DeviceHostId, DeviceId, IssueTrackerKind } from "@exodus/contracts/workspace";
import { mergeWithDefaultKeybindings } from "@exodus/shared/keybindings";
import { Atom } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { createRichContentRegistry } from "~/domains/conversation/rich-content/registry/richContentRegistry";
import { registerDefaultRichContent } from "~/domains/conversation/rich-content/registerDefaultRichContent";
import type { InteractionTarget } from "~/domains/interaction/target/interactionTargetTypes";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { resourcePanes } from "~/space/spaceLayout";
import { createSpaceStore } from "~/space/spaceStore";
import { m, type MessageResolver } from "~/i18n/messages";
import {
  buildWorkspaceAddableViews,
  buildWorkspaceViewPool,
  toggleWorkspaceResources,
  workspaceTerminalToggleTarget,
} from "~/shell/workspace/workspaceViewPool";
import { ExodusShell } from "~/shell/ExodusShell";
import { WorkspaceContactActions } from "~/shell/workspace/WorkspaceCreationDialogs";
import type { ExodusProjectionStatus } from "~/environments/exodus";

const mocked = vi.hoisted(() => ({
  environmentId: null as EnvironmentId | null,
  domainProjection: null as ExodusProjectionStatus<typeof emptyDomainProjectionState> | null,
  observationProjection: null as ExodusProjectionStatus<
    typeof emptyObservationProjectionState
  > | null,
  activeTarget: null as InteractionTarget | null,
  refreshProviders: vi.fn(async () => ({ _tag: "Right" as const })),
}));

vi.mock("~/environments/environments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/environments")>();
  return {
    ...actual,
    usePrimaryEnvironmentId: () => mocked.environmentId,
  };
});

vi.mock("~/environments/exodus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/exodus")>();
  return {
    ...actual,
    useExodusDomainProjection: () =>
      mocked.domainProjection ?? {
        status: "idle" as const,
        state: emptyDomainProjectionState,
        error: null,
      },
    useExodusObservationProjection: () =>
      mocked.observationProjection ?? {
        status: "idle" as const,
        state: emptyObservationProjectionState,
        error: null,
      },
  };
});

vi.mock("~/domains/interaction/target/useInteractionTarget", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/domains/interaction/target/useInteractionTarget")>();
  return {
    ...actual,
    useActiveInteractionTarget: () => mocked.activeTarget,
  };
});

vi.mock("~/rpc/atomHooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/rpc/atomHooks")>();
  return {
    ...actual,
    useAtomCommand: () => mocked.refreshProviders,
  };
});

vi.mock("~/environments/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/server")>();
  const emptyProvidersAtom = Atom.make(actual.EMPTY_SERVER_PROVIDERS);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: () => emptyProvidersAtom,
    },
  };
});

import {
  ExodusAppWorkspace,
  registerDefaultExodusWorkspaceResources,
  registerDefaultL1RichCards,
  resolveDefaultBotConversationId,
} from "~/shell/ExodusAppWorkspace";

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

describe("ExodusAppWorkspace default shell cutover", () => {
  it("registers all 10 L2 rich components and 3 L1 cards idempotently", () => {
    const registry = createRichContentRegistry({ l3: null });

    registerDefaultRichContent(registry);
    registerDefaultL1RichCards(registry);

    const expectedL2 = [
      "table",
      "chart",
      "metric_compare",
      "spec_sheet",
      "steps",
      "excerpt",
      "artifact_preview",
      "choice_checklist",
      "option_compare",
      "form",
    ] as const;
    for (const kind of expectedL2) {
      expect(registry.getL2Component(kind)).toBeDefined();
    }

    const expectedL1 = ["bot_batch_create_result", "fork_cut_point", "automation_report"] as const;
    for (const kind of expectedL1) {
      expect(registry.getL1Card(kind)).toBeDefined();
    }

    const tableBefore = registry.getL2Component("table");
    const l1Before = registry.getL1Card("fork_cut_point");
    registerDefaultRichContent(registry);
    registerDefaultL1RichCards(registry);

    expect(registry.getL2Component("table")).toBe(tableBefore);
    expect(registry.getL1Card("fork_cut_point")).toBe(l1Before);
  });

  it("offers Bot receipt navigation only for openable rows on the current Host", () => {
    const registry = createRichContentRegistry({ l3: null });
    registerDefaultL1RichCards(registry);
    const receipt = registry.getL1Card("bot_batch_create_result")!;
    const environmentId = EnvironmentId.make("receipt-host");
    const openable = BotId.make("receipt-bot");
    const deleted = BotId.make("deleted-bot");
    const canOpenBotConversation = vi.fn(
      (host: EnvironmentId, id: BotId) => host === environmentId && id === openable,
    );
    const onOpenBotConversation = vi.fn();
    const renderReceipt = (receiptHost: EnvironmentId | null) =>
      renderEn(
        <WorkspaceContactActions
          value={{
            onCreate: vi.fn(),
            onOpenBotCompanion: vi.fn(),
            onOpenRoomCompanion: vi.fn(),
            onOpenRoomConfig: vi.fn(),
            canOpenBotConversation,
            onOpenBotConversation,
          }}
        >
          {receipt.render({
            context: { environmentId: receiptHost },
            card: {
              kind: "bot_batch_create_result",
              batchRequestId: RequestId.make("receipt-batch"),
              status: "succeeded",
              canRetryFailed: false,
              succeededCount: 2,
              failedCount: 0,
              items: [
                {
                  itemKey: "available",
                  name: "Available Bot",
                  status: "succeeded",
                  botId: openable,
                  bot: { avatar: null },
                },
                {
                  itemKey: "deleted",
                  name: "Deleted Bot",
                  status: "succeeded",
                  botId: deleted,
                  bot: { avatar: null },
                },
              ],
            },
          })}
        </WorkspaceContactActions>,
      );

    const previous = mocked.environmentId;
    try {
      mocked.environmentId = environmentId;
      const local = renderReceipt(environmentId);
      expect(local).toContain("Available Bot");
      expect(local).toContain("Deleted Bot");
      expect(local.match(/>Open<\/button>/g)).toHaveLength(1);
      expect(canOpenBotConversation.mock.calls).toEqual([
        [environmentId, openable],
        [environmentId, deleted],
      ]);
      canOpenBotConversation.mockClear();
      expect(renderReceipt(EnvironmentId.make("other-host"))).not.toContain(">Open</button>");
      expect(renderReceipt(null)).not.toContain(">Open</button>");
      expect(canOpenBotConversation).not.toHaveBeenCalled();
      expect(onOpenBotConversation).not.toHaveBeenCalled();
    } finally {
      mocked.environmentId = previous;
    }
  });

  it("adapts L2 display and interactive actions to context.dispatchAction", () => {
    const registry = createRichContentRegistry({ l3: null });
    registerDefaultRichContent(registry);

    const dispatched: Array<RichViewActionEnvelope> = [];
    const formReg = registry.getL2Component("form");
    expect(formReg?.interactionChannel).toBe("server");
    expect(registry.getL2Component("table")?.interactionChannel).toBe("local");

    const viewId = RichViewId.make("view-1");
    const html = renderEn(
      registry.getL2Component("metric_compare")!.render({
        component: {
          kind: "metric_compare",
          componentId: RichComponentId.make("metric-1"),
          title: "Latency",
          items: [{ label: "P95", value: "120 ms", delta: "-15%", trend: "down" }],
        },
        context: {
          view: {
            viewId,
            author: { kind: "system", originBindingId: null },
            conversationId: ConversationId.make("conv-1"),
            roomId: null,
            workItemId: null,
            projectId: ProjectId.make("proj-1"),
            sourceVersion: EntityVersion.make(1),
            title: "Metrics",
            components: [],
            referencedSources: [],
            status: "active",
            createdAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
            updatedAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
            deletedAt: null,
          },
          localState: { collapsed: false, zoomLevel: 1, table: null },
          activeArtifactPreview: null,
          dispatchAction: (envelope) => {
            dispatched.push(envelope);
          },
        },
      }),
    );
    expect(html).toContain("P95");
    expect(dispatched).toHaveLength(0);
  });

  it("registers all 16 view manifests and renders ExodusShell cleanly", () => {
    mocked.environmentId = null;
    mocked.domainProjection = null;
    mocked.observationProjection = null;
    mocked.activeTarget = null;

    const spaceStore = createSpaceStore({ storage: null });
    const richRegistry = createRichContentRegistry({ l3: null });
    registerDefaultExodusWorkspaceResources(spaceStore, richRegistry);

    for (const manifest of EXODUS_VIEW_MANIFESTS) {
      expect(spaceStore.registry.get(manifest.kind)).toBeDefined();
    }

    const html = renderEn(<ExodusAppWorkspace />);
    expect(html).toContain('data-testid="exodus-shell"');
    expect(html).toContain('data-exodus-theme="ember"');
    expect(html).not.toContain('aria-label="Workbench"');
  });

  it("offers enabled workbench views using the active project and concrete secondary references", () => {
    const store = createSpaceStore({ storage: null });
    const projectId = ProjectId.make("bound-project");
    const device = {
      kind: "device",
      hostId: DeviceHostId.make("host"),
      deviceId: DeviceId.make("device"),
    } as const;
    try {
      registerDefaultExodusWorkspaceResources(store);
      const readPool = () =>
        buildWorkspaceViewPool(store.registry, store.getSnapshot(), projectId, m, [
          device,
          { kind: "preview", sessionId: "browser-tab" },
          { kind: "workflow", runId: "run" },
          { kind: "pr", projectId, repository: "project/repo", number: 1 },
          {
            kind: "issue",
            projectId,
            tracker: IssueTrackerKind.make("github"),
            scope: "project/repo",
            key: "2",
          },
        ]);
      expect(readPool().map(({ kind }) => kind)).toEqual(
        expect.arrayContaining([
          "attention",
          "activity-feed",
          "background-work",
          "automation",
          "file",
          "git",
          "diff",
          "terminal",
          "preview",
          "pr",
          "issue",
        ]),
      );
      expect(readPool().some(({ kind }) => kind === "device")).toBe(false);
      expect(readPool().some(({ kind }) => kind === "workflow")).toBe(false);
      const opened: unknown[] = [];
      const readAddMenu = () =>
        buildWorkspaceAddableViews({
          registry: store.registry,
          snapshot: store.getSnapshot(),
          viewPool: readPool(),
          projectId,
          registeredProjects: [{ id: ProjectId.make("other-project"), title: "Other" }],
          translate: m,
          onOpenResource: (resource, persist) => opened.push({ resource, persist }),
        });
      expect(readAddMenu().map((view) => view.id)).not.toContain("device");
      expect(readAddMenu().map((view) => view.id)).not.toContain("workflow");
      for (const kind of ["workflow", "device"] as const) {
        expect(store.setViewKindEnabled(kind, true)).toBe(true);
        expect(readPool().some((entry) => entry.kind === kind)).toBe(true);
      }
      const addMenu = readAddMenu();
      expect(addMenu.map(({ groupLabel, id }) => [groupLabel, id])).toEqual([
        ["Project", "file"],
        ["Project", "diff"],
        ["Project", "git"],
        ["Project", "pr"],
        ["Project", "issue"],
        ["Run and view", "terminal"],
        ["Run and view", "preview"],
        ["Run and view", "device"],
        ["Follow-up work", "attention"],
        ["Follow-up work", "activity-feed"],
        ["Follow-up work", "background-work"],
        ["Follow-up work", "automation"],
        ["Follow-up work", "workflow"],
      ]);
      addMenu.find(({ id }) => id === "preview")?.onSelect();
      addMenu.find(({ id }) => id === "git")?.onSelect();
      expect(opened).toEqual([
        { resource: { kind: "preview", sessionId: "browser-tab" }, persist: true },
        { resource: { kind: "git", projectId }, persist: true },
      ]);
      expect(readPool().find(({ kind }) => kind === "git")?.resource).toEqual({
        kind: "git",
        projectId,
      });
      store.setViewKindEnabled("file", false);
      toggleWorkspaceResources(store, readPool());
      expect(
        resourcePanes(store.getSnapshot().effectiveLayout.resources)[0]?.views[0]?.resource,
      ).toEqual({
        kind: "git",
        projectId,
      });
    } finally {
      store.dispose();
    }
  });

  it("opens an intentional empty projectless pane instead of opening another resource", () => {
    const store = createSpaceStore({ storage: null });
    try {
      registerDefaultExodusWorkspaceResources(store);
      const viewPool = buildWorkspaceViewPool(store.registry, store.getSnapshot(), null, m);
      expect(viewPool.map(({ kind }) => kind)).toContain("activity-feed");
      toggleWorkspaceResources(store, viewPool);
      const { effectiveLayout, temporaryStack } = store.getSnapshot();
      expect(effectiveLayout.resources.collapsed).toBe(false);
      expect(resourcePanes(effectiveLayout.resources).flatMap(({ views }) => views)).toEqual([]);
      expect(temporaryStack).toEqual([]);
      const markup = renderEn(<ExodusShell store={store} activeConversationId={null} />);
      expect(markup).toContain("No views open");
      expect(markup).toContain("Files and Git need a project. You can chat without one.");
      expect(markup).not.toContain('aria-label="Focus mode"');
      toggleWorkspaceResources(store, viewPool);
      expect(store.getSnapshot().effectiveLayout.resources.collapsed).toBe(true);
    } finally {
      store.dispose();
    }
  });

  it("keeps Git, Files, Diff, Terminal, PR, and Issue discoverable in addable views when no project is bound", () => {
    const store = createSpaceStore({ storage: null });
    const repoA = ProjectId.make("repo-a");
    const repoB = ProjectId.make("repo-b");
    try {
      registerDefaultExodusWorkspaceResources(store);
      const snapshot = store.getSnapshot();
      const unboundPool = buildWorkspaceViewPool(store.registry, snapshot, null, m, []);
      expect(unboundPool.some(({ kind }) => kind === "git")).toBe(false);
      expect(unboundPool.some(({ kind }) => kind === "workflow")).toBe(false);
      expect(store.setViewKindEnabled("workflow", true)).toBe(true);
      expect(buildWorkspaceViewPool(store.registry, store.getSnapshot(), null, m)).toContainEqual(
        expect.objectContaining({
          kind: "workflow",
          resource: { kind: "workflow", runId: "__workbench__" },
        }),
      );

      // Single registered project: opens Git / PR / Issue for that project. Terminal opens with no project gate.
      const openedSingle: unknown[] = [];
      let requiredCount = 0;
      const singleProjectViews = buildWorkspaceAddableViews({
        registry: store.registry,
        snapshot,
        viewPool: unboundPool,
        projectId: null,
        registeredProjects: [{ id: repoA, title: "Exodus" }],
        translate: m,
        onOpenResource: (resource) => openedSingle.push(resource),
        onRequireProject: () => {
          requiredCount += 1;
        },
      });
      expect(singleProjectViews.map((v) => v.id)).toEqual(
        expect.arrayContaining(["file", "diff", "git", "terminal", "pr", "issue"]),
      );
      expect(singleProjectViews.find((v) => v.id === "git")?.groupLabel).toBe("Project · Exodus");
      expect(singleProjectViews.find((v) => v.id === "terminal")?.groupLabel).toBe("Run and view");
      singleProjectViews.find((v) => v.id === "git")?.onSelect();
      singleProjectViews.find((v) => v.id === "pr")?.onSelect();
      singleProjectViews.find((v) => v.id === "issue")?.onSelect();
      singleProjectViews.find((v) => v.id === "terminal")?.onSelect();
      expect(openedSingle).toEqual([
        { kind: "git", projectId: repoA },
        expect.objectContaining({ kind: "pr", projectId: repoA }),
        expect.objectContaining({ kind: "issue", projectId: repoA }),
        { kind: "terminal", terminalId: "term-1" },
      ]);
      expect(requiredCount).toBe(0);
      expect(singleProjectViews.find((view) => view.id === "terminal")?.detail).toBeUndefined();

      // Multiple registered projects: exposes project submenu entries for each project view.
      const multiOpened: unknown[] = [];
      const multiProjectViews = buildWorkspaceAddableViews({
        registry: store.registry,
        snapshot,
        viewPool: unboundPool,
        projectId: null,
        registeredProjects: [
          { id: repoA, title: "Exodus" },
          { id: repoB, title: "Docs" },
        ],
        translate: m,
        onOpenResource: (resource) => multiOpened.push(resource),
      });
      const gitEntry = multiProjectViews.find((v) => v.id === "git");
      expect(gitEntry?.groupLabel).toBe("Project");
      expect(gitEntry?.children?.map((child) => child.label)).toEqual(["Exodus", "Docs"]);
      gitEntry?.children?.[1]?.onSelect();
      expect(multiOpened).toEqual([{ kind: "git", projectId: repoB }]);

      // Zero registered projects: keeps project views listed and routes clicks to project setup.
      let setupCalls = 0;
      const noProjectViews = buildWorkspaceAddableViews({
        registry: store.registry,
        snapshot,
        viewPool: unboundPool,
        projectId: null,
        registeredProjects: [],
        translate: m,
        onOpenResource: () => {},
        onRequireProject: () => {
          setupCalls += 1;
        },
      });
      const emptyGit = noProjectViews.find((v) => v.id === "git");
      expect(emptyGit?.groupLabel).toBe("Project");
      expect(emptyGit?.detail).toBe("Add project folder");
      emptyGit?.onSelect();
      expect(setupCalls).toBe(1);
      const emptyTerminal = noProjectViews.find((v) => v.id === "terminal");
      expect(emptyTerminal?.detail).toBeUndefined();
      emptyTerminal?.onSelect();
      expect(setupCalls).toBe(1);
    } finally {
      store.dispose();
    }
  });

  it("opens a user terminal from 终端 and terminal.toggle without the project dialog", () => {
    const store = createSpaceStore({ storage: null });
    try {
      registerDefaultExodusWorkspaceResources(store);
      const translate = ((message, variables) => {
        const text = m(message, variables);
        return text === "Terminal" ? "终端" : text;
      }) as MessageResolver;
      const opened: unknown[] = [];
      let requiredCount = 0;
      const views = buildWorkspaceAddableViews({
        registry: store.registry,
        snapshot: store.getSnapshot(),
        viewPool: buildWorkspaceViewPool(store.registry, store.getSnapshot(), null, translate, []),
        projectId: null,
        registeredProjects: [],
        translate,
        onOpenResource: (resource) => opened.push(resource),
        onRequireProject: () => {
          requiredCount += 1;
        },
      });
      const terminal = views.find((view) => view.label === "终端");
      expect(terminal?.detail).toBeUndefined();
      terminal?.onSelect();
      expect(opened).toEqual([{ kind: "terminal", terminalId: "term-1" }]);
      expect(requiredCount).toBe(0);
      views.find((view) => view.id === "file")?.onSelect();
      expect(requiredCount).toBe(1);

      const resource = { kind: "terminal" as const, terminalId: "term-1" };
      expect(
        workspaceTerminalToggleTarget(
          { key: "j", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
          mergeWithDefaultKeybindings([]),
          resource,
          { platform: "Linux" },
        ),
      ).toEqual(resource);
      expect(
        workspaceTerminalToggleTarget(
          { key: "j", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
          mergeWithDefaultKeybindings([]),
          { kind: "file", projectId: ProjectId.make("proj"), path: "/" },
          { platform: "Linux" },
        ),
      ).toBeNull();
    } finally {
      store.dispose();
    }
  });

  it("renders ConnectedOnboardingFlow inside ExodusShell when onboarding is required", () => {
    mocked.environmentId = EnvironmentId.make("env-1");
    mocked.domainProjection = {
      status: "ready",
      state: emptyDomainProjectionState,
      error: null,
    };
    mocked.observationProjection = {
      status: "ready",
      state: emptyObservationProjectionState,
      error: null,
    };
    mocked.activeTarget = null;

    const html = renderEn(<ExodusAppWorkspace />);
    expect(html).toContain('data-testid="exodus-shell"');
    expect(html).toContain('data-overlay-mode=""');
    expect(html).toContain('data-slot="onboarding-title"');
    expect(html).toContain("Connect a model");
    expect(html.match(/data-slot="exodus-wordmark"/g)).toHaveLength(1);
    expect(html).not.toContain('aria-label="Workbench"');
    expect(html).not.toContain('aria-label="Companion Card"');
  });

  it.each([
    { kind: "main", bound: true },
    { kind: "main", bound: false },
    { kind: "room", bound: true },
    { kind: "room", bound: false },
  ] as const)(
    "shows separate Companion and Workbench controls for $kind (bound=$bound)",
    ({ kind, bound }) => {
      const conversationId = ConversationId.make("selected-conversation");
      const botId = BotId.make("xi");
      const roomId = RoomId.make("studio");
      const projectId = bound ? ProjectId.make("proj-bound") : null;
      const now = IsoDateTime.make("2026-01-01T00:00:00.000Z");
      const identity = kind === "main" ? { kind, botId } : { kind, roomId };
      const bindingId = BindingId.make("bind-selected");
      mocked.environmentId = EnvironmentId.make("env-1");
      mocked.domainProjection = {
        status: "ready",
        state: {
          ...emptyDomainProjectionState,
          bots: {
            [botId]: {
              botId,
              name: "Xi",
              avatar: null,
              identityColor: "mint",
              defaultModel: null,
              lifecycle: "active",
              isMain: true,
              version: EntityVersion.make(1),
              deletionBarrierAt: null,
              createdAt: now,
              updatedAt: now,
            },
          },
          rooms:
            kind === "room"
              ? {
                  [roomId]: {
                    roomId,
                    conversationId,
                    name: "Studio",
                    projectId,
                    coordinatorBotId: botId,
                    nextSeq: 1,
                    revision: Revision.make(1),
                    createdAt: now,
                    updatedAt: now,
                  },
                }
              : {},
          bindings:
            kind === "main"
              ? {
                  [bindingId]: {
                    bindingId,
                    kind: "bot_main",
                    generation: PositiveInt.make(1),
                    conversationId,
                    botId,
                    projectId,
                    threadId: ThreadId.make("thread-selected"),
                    status: "valid",
                    invalidationReason: null,
                    version: EntityVersion.make(1),
                    createdAt: now,
                    updatedAt: now,
                  },
                }
              : {},
          currentBindings:
            kind === "main"
              ? {
                  [currentBindingKey({ kind: "conversation", conversationId })]: {
                    scope: { kind: "conversation", conversationId },
                    bindingId,
                    version: EntityVersion.make(1),
                    updatedAt: now,
                  },
                }
              : {},
          conversations: {
            [conversationId]: {
              ...identity,
              conversationId,
              version: EntityVersion.make(1),
              createdAt: now,
              updatedAt: now,
            },
          },
        },
        error: null,
      };
      mocked.activeTarget = { conversationId };

      const html = renderEn(<ExodusAppWorkspace />);
      expect(html).toContain('aria-label="Companion Card"');
      const inboxPos = html.indexOf('data-slot="inbox-anchor"');
      const companionPos = html.indexOf('aria-label="Companion Card"');
      const workbenchPos = html.indexOf('aria-label="Workbench"');
      expect(inboxPos).toBeGreaterThan(-1);
      expect(companionPos).toBeGreaterThan(inboxPos);
      expect(workbenchPos).toBeGreaterThan(companionPos);
    },
  );

  it("resolves the pinned Main Bot or first active Bot main conversation and skips deleted Bots", () => {
    const t0 = IsoDateTime.make("2026-01-01T00:00:00.000Z");
    const t1 = IsoDateTime.make("2026-01-02T00:00:00.000Z");
    const botDeleted = BotId.make("bot-deleted");
    const botFirst = BotId.make("bot-first");
    const botMain = BotId.make("bot-main");
    const convDeleted = ConversationId.make("conv-deleted");
    const convFirst = ConversationId.make("conv-first");
    const convMain = ConversationId.make("conv-main");

    const baseBot = {
      avatar: null,
      identityColor: "mint" as const,
      defaultModel: null,
      version: EntityVersion.make(1),
      deletionBarrierAt: null,
    };

    const deletedBot = {
      ...baseBot,
      botId: botDeleted,
      name: "Deleted",
      createdAt: t0,
      updatedAt: t0,
      lifecycle: "deleted" as const,
      deletionBarrierAt: t0,
      isMain: false as const,
    };
    const firstBot = {
      ...baseBot,
      botId: botFirst,
      name: "First",
      createdAt: t0,
      updatedAt: t0,
      lifecycle: "active" as const,
      isMain: false,
    };
    const mainBot = {
      ...baseBot,
      botId: botMain,
      name: "Main",
      createdAt: t1,
      updatedAt: t1,
      lifecycle: "active" as const,
      isMain: true,
    };

    const withMainBot = {
      ...emptyDomainProjectionState,
      bots: {
        [botDeleted]: deletedBot,
        [botFirst]: firstBot,
        [botMain]: mainBot,
      },
      conversations: {
        [convDeleted]: {
          conversationId: convDeleted,
          kind: "main" as const,
          botId: botDeleted,
          version: EntityVersion.make(1),
          createdAt: t0,
          updatedAt: t0,
        },
        [convFirst]: {
          conversationId: convFirst,
          kind: "main" as const,
          botId: botFirst,
          version: EntityVersion.make(1),
          createdAt: t0,
          updatedAt: t0,
        },
        [convMain]: {
          conversationId: convMain,
          kind: "main" as const,
          botId: botMain,
          version: EntityVersion.make(1),
          createdAt: t1,
          updatedAt: t1,
        },
      },
    };
    expect(resolveDefaultBotConversationId(withMainBot)).toBe(convMain);

    const withoutMainBot = {
      ...withMainBot,
      bots: {
        [botDeleted]: deletedBot,
        [botFirst]: firstBot,
      },
    };
    expect(resolveDefaultBotConversationId(withoutMainBot)).toBe(convFirst);

    const onlyDeleted = {
      ...withMainBot,
      bots: {
        [botDeleted]: deletedBot,
      },
    };
    expect(resolveDefaultBotConversationId(onlyDeleted)).toBeNull();
  });

  it("keeps slice files under 500 lines and free of legacy UI/shell imports", () => {
    const repoWebSrc = NodePath.resolve(import.meta.dirname, "../../src");
    const files = [
      "domains/conversation/rich-content/registerDefaultRichContent.ts",
      "shell/ExodusAppWorkspace.tsx",
      "routes/index.tsx",
      "routes/__root.tsx",
    ] as const;

    for (const rel of files) {
      const content = NodeFS.readFileSync(NodePath.join(repoWebSrc, rel), "utf8");
      const lines = content.split(/\r?\n/);
      expect(lines.length).toBeLessThan(500);
      expect(content).not.toMatch(/useMemo|useCallback/);
      if (rel !== "routes/__root.tsx") {
        expect(content).not.toContain("~/components/");
      }
    }

    const workspaceSource = NodeFS.readFileSync(
      NodePath.join(repoWebSrc, "shell/ExodusAppWorkspace.tsx"),
      "utf8",
    );
    expect(workspaceSource).not.toMatch(
      /^import\s+.*from\s+["']~\/domains\/relations\/companion\/BotCompanionView["']/m,
    );
    expect(workspaceSource).not.toMatch(
      /^import\s+.*from\s+["']~\/domains\/work\/automation\/connected\/AutomationResourceView["']/m,
    );

    const richContentSource = NodeFS.readFileSync(
      NodePath.join(repoWebSrc, "domains/conversation/rich-content/registerDefaultRichContent.ts"),
      "utf8",
    );
    expect(richContentSource).not.toContain("~/domains/");

    const rootSource = NodeFS.readFileSync(NodePath.join(repoWebSrc, "routes/__root.tsx"), "utf8");
    expect(rootSource).not.toContain("components/ui");
    expect(rootSource).not.toContain("lucide-react");
    expect(rootSource).not.toContain("AppSidebarLayout");
    expect(rootSource).not.toContain("CommandPalette");
    expect(rootSource).not.toContain("FirstRunGate");
    expect(rootSource).not.toContain("ThemeEditorHost");
    expect(rootSource).not.toContain("EventRouter");
    expect(rootSource).not.toContain("ReopenClosedViewShortcut");
    expect(rootSource).not.toContain("CustomSnoozeDialogHost");
    expect(rootSource).not.toContain("AddProjectToMachineDialogHost");
    expect(rootSource).not.toContain("DevReplayHost");
  });
});
