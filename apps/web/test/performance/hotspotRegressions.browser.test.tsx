// Must load before react-dom so the fiber commit hook attaches cleanly.
import { commitsSoFar, startCounting, stopCounting } from "../renderCounter";

import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import {
  NonNegativeInt,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { AsyncResult } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const mocked = vi.hoisted(() => ({
  mountedThreadKeys: new Set<string>(),
  peakMountedThreadKeys: 0,
  domainSubscribers: 0,
  telemetrySubscribers: 0,
  disabledViewLoads: { pr: 0, issue: 0, workflow: 0, device: 0 },
  metricsLog: {} as Record<string, unknown>,
  api: null as null | ReturnType<typeof import("./benchmarkHarness").createBenchmarkAtomStore>,
}));

vi.mock("@exodus/client-runtime/execution", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@exodus/client-runtime/execution")>();
  return {
    ...actual,
    createEnvironmentThreadStateAtoms: () => ({
      stateAtom: (environmentId: EnvironmentId, threadId: ThreadId) =>
        mocked.api!.getWritableThreadAtom(environmentId, threadId),
    }),
  };
});

vi.mock("@exodus/client-runtime/protocol/projection", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@exodus/client-runtime/protocol/projection")>();
  return {
    ...actual,
    getExodusEnvironmentStreams: () => ({
      domainProjection: () => mocked.api!.domainProjectionAtom,
      observationProjection: () => mocked.api!.idleObservationAtom,
      physicalResource: () => mocked.api!.physicalResourceAtom,
      hostResources: () => mocked.api!.hostResourcesAtom,
      resourceTelemetry: () => mocked.api!.resourceTelemetryAtom,
      dispatchCommand: {} as never,
    }),
  };
});

vi.mock("~/connection/catalog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/connection/catalog")>();
  const { Atom: ReactivityAtom } = await import("effect/reactivity");
  return {
    ...actual,
    environmentCatalog: {
      ...actual.environmentCatalog,
      catalogValueAtom: ReactivityAtom.make(() => mocked.api!.catalog),
    },
  };
});

vi.mock("~/environments/shell", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/shell")>();
  const { Atom: ReactivityAtom } = await import("effect/reactivity");
  return {
    ...actual,
    environmentSnapshotAtom: () => mocked.api!.shellSnapshotAtom,
    allEnvironmentProjectSnapshotsReadyAtom: ReactivityAtom.make(true),
  };
});

vi.mock("~/environments/workspace/projects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/workspace/projects")>();
  const { Atom: ReactivityAtom } = await import("effect/reactivity");
  const projects = [
    {
      environmentId: "env-perf-baseline" as EnvironmentId,
      id: "proj-exodus-core" as ProjectId,
      title: "Exodus Core",
      workspaceRoot: "/work/exodus",
      isScratch: false,
    },
  ];
  return {
    ...actual,
    environmentProjects: {
      ...actual.environmentProjects,
      projectsAtom: ReactivityAtom.make(projects),
      projectAtom: () => ReactivityAtom.make(projects[0]!),
    },
  };
});

vi.mock("~/environments/access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/access")>();
  const { benchmarkSessionFor } = await import("./benchmarkUiFixtures");
  return {
    ...actual,
    environmentSession: {
      ...actual.environmentSession,
      sessionStateAtom: (environmentId: EnvironmentId) =>
        benchmarkSessionFor(mocked.api!.envId, environmentId),
    },
  };
});

vi.mock("~/environments/environments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/environments")>();
  return {
    ...actual,
    usePrimaryEnvironmentId: () => mocked.api!.envId,
    useEnvironment: (environmentId: EnvironmentId | null) =>
      environmentId === mocked.api!.envId
        ? { environmentId, connection: { phase: "connected" } }
        : null,
    readPrimaryEnvironmentId: () => mocked.api!.envId,
    useEnvironmentProviders: () => mocked.api!.providersMap,
  };
});

vi.mock("~/environments/workspace/filesystem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/workspace/filesystem")>()),
  useComposerPathSearch: () => ({ entries: [], loading: false }),
}));

vi.mock("~/rpc/atomHooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: () => vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
}));

vi.mock("~/domains/interaction/voice/useBrowserVoiceControl", async () => {
  const { unavailableBenchmarkVoice } = await import("./benchmarkUiFixtures");
  return { useBrowserVoiceControl: () => unavailableBenchmarkVoice };
});

vi.mock("~/domains/conversation/timeline/timelineQueries", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/domains/conversation/timeline/timelineQueries")>();
  return {
    ...actual,
    useTimelineQueries: (
      _envId: EnvironmentId,
      conversationId: NonNullable<typeof mocked.api>["ds"]["primaryConversationId"],
    ) => mocked.api!.getQueries(conversationId),
  };
});

vi.mock("~/domains/conversation/rich-content/registry/RichContentHost", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("~/domains/conversation/rich-content/registry/RichContentHost")
    >();
  return {
    ...actual,
    useConversationRichViews: () => ({
      viewsById: new Map(),
      status: "ready" as const,
      replayingViewIds: new Set<string>(),
      failedViewIds: new Set<string>(),
      requestReplay: () => {},
    }),
  };
});

import { act, render } from "../render";
import { serializeBotMention } from "~/domains/interaction/controls/botMention";
import { ConnectedExodusComposer } from "~/domains/interaction/composer/ExodusComposer";
import { clearRetainedTimelineWindows } from "~/domains/conversation/timeline/useTimelineWindow";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import { ConnectedConversationWorkspace } from "~/shell/ConnectedConversationWorkspace";
import { ExodusShell } from "~/shell/ExodusShell";
import { createSpaceStore } from "~/space/spaceStore";

import {
  createBenchmarkAtomStore,
  createBenchmarkManifests,
  fullDesktopContainer,
  nextAnimationFrame,
} from "./benchmarkHarness";
import {
  BENCHMARK_BOTS,
  BENCHMARK_ENV_ID,
  BENCHMARK_PROJECT_ID,
  BENCHMARK_ROOM_CONVERSATION_ID,
} from "./performanceDataset";

const atomStore = createBenchmarkAtomStore(mocked);
mocked.api = atomStore;

let gtReady = false;
async function openTestEnv() {
  if (!gtReady) {
    await initializeGT({
      defaultLocale: "en",
      locales: ["en", "zh"],
      loadTranslations: async () => ({}),
    });
    gtReady = true;
  }
  await page.viewport(1440, 900);
  clearRetainedTimelineWindows();
  atomStore.resetMutableAtoms(appAtomRegistry);
  return {
    [Symbol.dispose]: () => {
      clearRetainedTimelineWindows();
      atomStore.resetMutableAtoms(appAtomRegistry);
    },
  };
}

describe("Frontend hotspot behavioral regressions", () => {
  it("recovers a Room draft and routes inline popup mentions while ordinary typing leaves the composer host untouched", async () => {
    using _env = await openTestEnv();
    const rawStorage = new Map<string, string>();
    rawStorage.set(
      `exodus:interaction-draft:v1:${BENCHMARK_ROOM_CONVERSATION_ID}`,
      JSON.stringify({
        version: 1,
        conversationId: BENCHMARK_ROOM_CONVERSATION_ID,
        text: "",
        attachments: [],
        roomRecipientBotIds: [null, BENCHMARK_BOTS[0]!.botId],
        updatedAtMs: 1,
        revision: 1,
      }),
    );
    const storage = {
      getItem: (key: string) => rawStorage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        rawStorage.set(key, value);
      },
      removeItem: (key: string) => {
        rawStorage.delete(key);
      },
    };
    const store = createInteractionTargetStore({ storage, persistDebounceMs: 0 });

    await using screen = await render(
      <AppAtomRegistryProvider>
        <GTProvider locale="en" translations={{ en: {} }}>
          <ConnectedExodusComposer
            environmentId={BENCHMARK_ENV_ID}
            conversationId={BENCHMARK_ROOM_CONVERSATION_ID}
            store={store}
          />
        </GTProvider>
      </AppAtomRegistryProvider>,
      { container: fullDesktopContainer() },
    );

    const [lin, mira, sage] = BENCHMARK_BOTS;
    const freeze = vi.spyOn(store, "setFrozenSubmission");
    const draft = () => store.getDraft(BENCHMARK_ROOM_CONVERSATION_ID);
    await screen.getByRole("button", { name: "Remove invalid recipients" }).click();
    expect(draft()?.roomRecipientSelectionInvalid).not.toBe(true);
    expect(draft()?.roomRecipientBotIds).toEqual([lin.botId]);
    await screen.getByRole("button", { name: "Remove Lin from recipients" }).click();
    const editor = screen.getByRole("textbox", { name: "Message composer" });
    const defaultHint = screen.getByText(`${lin.name} replies by default`, { exact: true });
    await expect.element(defaultHint).not.toBeInTheDocument();
    await editor.fill("Review this");
    await expect.element(defaultHint).toBeVisible();
    expect(screen.getByRole("button", { name: "@Mira" }).elements()).toHaveLength(0);
    for (const member of [mira, sage]) {
      await editor.click();
      await userEvent.keyboard(`{End} @${member.name}`);
      await page.getByRole("option", { name: `${member.name} Bot`, exact: true }).click();
      await expect
        .poll(
          () =>
            editor
              .element()
              .closest("[data-slot='composer-mention-editor']")
              ?.querySelector(`[data-bot-id="${member.botId}"]`)?.textContent,
        )
        .toBe(`@${member.name}`);
      expect(draft()?.text).toContain(
        serializeBotMention({ botId: member.botId, label: member.name }),
      );
      expect(
        screen.getByRole("button", { name: `Remove ${member.name} from recipients` }).elements(),
      ).toHaveLength(0);
    }
    expect((editor.element() as HTMLTextAreaElement).value).not.toContain("@{bot:");
    expect(defaultHint.elements()).toHaveLength(0);

    await editor.click();
    await userEvent.keyboard("{End} please review:");
    const before = draft()?.text;
    expect(before).toMatch(/please review:$/u);
    startCounting();
    await userEvent.keyboard("abcde");
    await nextAnimationFrame();
    const proseReport = stopCounting();
    expect(draft()?.text).toBe(`${before}abcde`);
    expect(proseReport.commits).toBeGreaterThan(0);
    expect(proseReport.components.ConnectedExodusComposer ?? 0).toBe(0);

    expect(freeze).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    await expect
      .poll(() =>
        freeze.mock.calls.map(([, { envelope }]) =>
          envelope.command === "room.sendMessage" ? envelope.payload.mentions : envelope.command,
        ),
      )
      .toEqual([
        [
          { kind: "bot", botId: mira.botId, label: mira.name },
          { kind: "bot", botId: sage.botId, label: sage.name },
        ],
      ]);
  });

  it("keeps ConnectedConversationWorkspace composer and header at zero re-renders across streaming chunks and shell snapshot ticks", async () => {
    using _env = await openTestEnv();
    await using screen = await render(
      <AppAtomRegistryProvider>
        <GTProvider locale="zh" translations={{ zh: {} }}>
          <ConnectedConversationWorkspace
            resource={{
              kind: "conversation",
              conversationId: atomStore.ds.primaryConversationId,
              presentation: "timeline",
            }}
            container="activity"
            visible
          />
        </GTProvider>
      </AppAtomRegistryProvider>,
      { container: fullDesktopContainer() },
    );

    await expect
      .element(screen.getByText("第 16 执行段 · 回合 1200 分析结论", { exact: false }))
      .toBeVisible();

    const { threadId, turnItemId } = atomStore.ds.activeStreamingTarget;
    const baseProj = atomStore.ds.threadProjections.get(threadId)!;

    const buildChunkProj = (text: string, tick: number) => {
      const ts = DateTime.makeUnsafe(
        new Date(Date.UTC(2026, 11, 1, 11, 0, 0, tick * 25)).toISOString(),
      );
      const nextItems = baseProj.turnItems.map((item) =>
        item.id === turnItemId && item.type === "assistant_message"
          ? {
              ...item,
              status: "running" as const,
              streaming: true,
              completedAt: null,
              text,
              updatedAt: ts,
            }
          : item,
      );
      return {
        ...baseProj,
        turnItems: nextItems,
        visibleTurnItems: nextItems.map((item, position) => ({
          position: NonNegativeInt.make(position),
          visibility: "local" as const,
          sourceThreadId: threadId,
          sourceItemId: item.id,
          item,
        })),
        updatedAt: ts,
      };
    };

    await act(() => {
      atomStore.setThreadState(
        appAtomRegistry,
        BENCHMARK_ENV_ID,
        threadId,
        atomStore.makeLiveThreadState(buildChunkProj("开始：", 0), 2),
      );
    });
    await nextAnimationFrame();

    startCounting();
    for (let tick = 1; tick <= 8; tick += 1) {
      const ts = DateTime.makeUnsafe(
        new Date(Date.UTC(2026, 11, 1, 11, 0, 0, tick * 25)).toISOString(),
      );
      await act(() => {
        atomStore.setThreadState(
          appAtomRegistry,
          BENCHMARK_ENV_ID,
          threadId,
          atomStore.makeLiveThreadState(buildChunkProj(`开始：增量#${tick}`, tick), tick + 2),
        );
        appAtomRegistry.set(atomStore.shellSnapshotAtom, {
          ...atomStore.ds.shellSnapshot,
          snapshotSequence: NonNegativeInt.make(tick + 1),
          threads: atomStore.ds.shellSnapshot.threads.map((shell) =>
            shell.id === threadId
              ? {
                  ...shell,
                  updatedAt: ts,
                  itemCount: NonNegativeInt.make(shell.itemCount + 1),
                }
              : shell,
          ),
        });
      });
    }
    const report = stopCounting();

    expect(report.components.ConnectedExodusComposer ?? 0).toBe(0);
    expect(report.components.WorkspaceHeader ?? 0).toBe(0);
    await expect.element(screen.getByText("增量#8", { exact: false })).toBeVisible();
  });

  it("keeps the conversation workspace still when domain projection updates touch nothing it shows", async () => {
    using _env = await openTestEnv();
    const base = atomStore.ds.domainState;
    await using screen = await render(
      <AppAtomRegistryProvider>
        <GTProvider locale="zh" translations={{ zh: {} }}>
          <ConnectedConversationWorkspace
            resource={{
              kind: "conversation",
              conversationId: atomStore.ds.primaryConversationId,
              presentation: "timeline",
            }}
            container="activity"
            visible
          />
        </GTProvider>
      </AppAtomRegistryProvider>,
      { container: fullDesktopContainer() },
    );
    await expect
      .element(screen.getByText("第 16 执行段 · 回合 1200 分析结论", { exact: false }))
      .toBeVisible();

    // Tail text can be visible before the virtual rows and branch rail finish
    // their initial measurements. Measure projection updates only after a full
    // paint cycle with no layout-driven React commits.
    await expect
      .poll(async () => {
        await nextAnimationFrame();
        const before = commitsSoFar();
        await nextAnimationFrame();
        await nextAnimationFrame();
        return commitsSoFar() - before;
      })
      .toBe(0);

    const primary = base.conversations[atomStore.ds.primaryConversationId];
    const primaryBotId = primary && "botId" in primary ? primary.botId : null;
    const otherBot = Object.values(base.bots).find((bot) => bot.botId !== primaryBotId)!;
    const push = (state: typeof base) =>
      act(() => {
        appAtomRegistry.set(atomStore.domainProjectionAtom, AsyncResult.success(state));
      });

    try {
      startCounting();
      for (let tick = 1; tick <= 8; tick += 1) {
        await push({
          ...base,
          cursor: { ...base.cursor!, sequence: base.cursor!.sequence + tick },
        });
      }
      await nextAnimationFrame();
      const cursorReport = stopCounting();

      startCounting();
      for (let tick = 1; tick <= 8; tick += 1) {
        await push({
          ...base,
          bots: {
            ...base.bots,
            [otherBot.botId]: { ...otherBot, name: `${otherBot.name} ${tick}` },
          },
        });
      }
      await nextAnimationFrame();
      const otherBotReport = stopCounting();

      const watched = [
        "ConnectedExodusComposer",
        "WorkspaceHeader",
        "ConnectedConversationTimeline",
        "ConversationHeader",
        "ConversationBranchHistory",
        "SmartBranchRail",
        "MessageReadAloudButton",
        "TimelineMessage",
        "TimelineRow",
      ];
      const counts = (report: typeof cursorReport) =>
        Object.fromEntries(watched.map((name) => [name, report.components[name] ?? 0]));
      expect({ cursor: counts(cursorReport), otherBot: counts(otherBotReport) }).toEqual({
        cursor: Object.fromEntries(watched.map((name) => [name, 0])),
        otherBot: Object.fromEntries(watched.map((name) => [name, 0])),
      });
    } finally {
      await push(base);
    }
  });

  it("clears KeepAliveViewHost saved scroll when user scrolls back to (0, 0) before collapsing the outlet", async () => {
    using _env = await openTestEnv();
    const interactionStore = createInteractionTargetStore({ storage: null });
    const spaceStore = createSpaceStore({
      storage: null,
      persistDebounceMs: 0,
      viewManifests: createBenchmarkManifests(interactionStore, mocked.disabledViewLoads),
    });

    try {
      const fileRes = {
        kind: "file" as const,
        projectId: BENCHMARK_PROJECT_ID,
        path: "src/space/KeepAliveViewHost.tsx",
      };
      spaceStore.addViewToResources(fileRes);
      spaceStore.activateView("resources", resourceRefIdentityKey(fileRes));

      await using screen = await render(
        <AppAtomRegistryProvider>
          <GTProvider locale="zh" translations={{ zh: {} }}>
            <ExodusShell
              store={spaceStore}
              activeConversationId={atomStore.ds.primaryConversationId}
            />
          </GTProvider>
        </AppAtomRegistryProvider>,
        { container: fullDesktopContainer() },
      );

      const fileViewport = screen
        .getByTestId("bench-file-src/space/KeepAliveViewHost.tsx")
        .element() as HTMLElement;
      fileViewport.scrollTop = 180;
      fileViewport.dispatchEvent(new Event("scroll", { bubbles: true }));

      await act(() => {
        spaceStore.setResourcesCollapsed(true);
      });
      await nextAnimationFrame();
      await act(() => {
        spaceStore.setResourcesCollapsed(false);
      });
      await expect.poll(() => fileViewport.scrollTop).toBe(180);

      // Now scroll back to (0, 0) while active, collapse directly, and reopen.
      fileViewport.scrollTop = 0;
      fileViewport.dispatchEvent(new Event("scroll", { bubbles: true }));
      expect(fileViewport.scrollTop).toBe(0);

      await act(() => {
        spaceStore.setResourcesCollapsed(true);
      });
      await nextAnimationFrame();
      await act(() => {
        spaceStore.setResourcesCollapsed(false);
      });
      await nextAnimationFrame();
      expect(fileViewport.scrollTop).toBe(0);
    } finally {
      spaceStore.dispose();
    }
  });
});
