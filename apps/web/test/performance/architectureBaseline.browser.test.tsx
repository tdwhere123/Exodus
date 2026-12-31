import { cancelRetainedScrollForTarget } from "~/ui/dom/retainedScrollViewport";
// Must load before react-dom so the fiber commit hook attaches cleanly.
import { startCounting, stopCounting } from "../renderCounter";

import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import {
  NonNegativeInt,
  RunId,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { AsyncResult } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { Profiler } from "react";
import { cdp, page } from "vite-plus/test/browser";

const mocked = vi.hoisted(() => ({
  mountedThreadKeys: new Set<string>(),
  peakMountedThreadKeys: 0,
  domainSubscribers: 0,
  telemetrySubscribers: 0,
  disabledViewLoads: {
    pr: 0,
    issue: 0,
    workflow: 0,
    device: 0,
  },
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
    {
      environmentId: "env-perf-baseline" as EnvironmentId,
      id: "proj-exodus-docs" as ProjectId,
      title: "Exodus Docs",
      workspaceRoot: "/work/exodus-docs",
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
    readPrimaryEnvironmentId: () => mocked.api!.envId,
    useEnvironmentProviders: () => mocked.api!.providersMap,
  };
});

vi.mock("~/environments/workspace/filesystem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/workspace/filesystem")>();
  return {
    ...actual,
    useComposerPathSearch: () => ({ entries: [], loading: false }),
  };
});

vi.mock("~/rpc/atomHooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/rpc/atomHooks")>();
  return {
    ...actual,
    useAtomCommand: () => vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
  };
});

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

import { act, render } from "../render";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { ExodusShell } from "~/shell/ExodusShell";
import { createSpaceStore } from "~/space/spaceStore";

import {
  attachSecondaryConversationTabs,
  createBenchmarkAtomStore,
  createBenchmarkManifests,
  createDisabledBenchmarkResources,
  fullDesktopContainer,
  measureAsyncStepMs,
  nextAnimationFrame,
  observeLongTasks,
  readJsHeapBytes,
  setNativeTextareaValue,
  StreamingHarnessShell,
  summarizeMs,
} from "./benchmarkHarness";
import {
  BENCHMARK_BOTS,
  BENCHMARK_ENV_ID,
  BENCHMARK_PROJECT_ID,
  SEGMENTS_PER_CONVERSATION,
  segmentThreadId,
} from "./performanceDataset";

const atomStore = createBenchmarkAtomStore(mocked);
mocked.api = atomStore;

async function warmFourConversations(store: ReturnType<typeof createSpaceStore>) {
  for (const conversationId of atomStore.ds.conversationIds.slice(1)) {
    const viewKey = resourceRefIdentityKey({
      kind: "conversation",
      conversationId,
      presentation: "timeline",
    });
    await act(() => store.activateView("activity", viewKey));
    await nextAnimationFrame();
  }
  await act(() => store.activateView("activity", null));
  await nextAnimationFrame();
}

let gtInitialized = false;

async function prepareBenchmarkEnv() {
  if (!gtInitialized) {
    await initializeGT({
      defaultLocale: "zh",
      locales: ["en", "zh"],
      loadTranslations: async () => ({}),
    });
    gtInitialized = true;
  }
  await page.viewport(1440, 900);
  atomStore.resetMutableAtoms(appAtomRegistry);
  mocked.peakMountedThreadKeys = mocked.mountedThreadKeys.size;
  return {
    [Symbol.dispose]: () => {
      atomStore.resetMutableAtoms(appAtomRegistry);
    },
  };
}

function renderDesktopShell(store: ReturnType<typeof createSpaceStore>) {
  const shell = (
    <ExodusShell store={store} activeConversationId={atomStore.ds.primaryConversationId} />
  );
  return render(
    <AppAtomRegistryProvider>
      <GTProvider locale="zh" translations={{ zh: {} }}>
        {import.meta.env.VITE_EXODUS_BENCH_PROFILE === "1" ? (
          <Profiler
            id="ExodusShell"
            onRender={(_id, _phase, actualDuration) => {
              const durations = ((
                globalThis as typeof globalThis & { __benchCommitDurations?: number[] }
              ).__benchCommitDurations ??= []);
              durations.push(actualDuration);
            }}
          >
            {shell}
          </Profiler>
        ) : (
          shell
        )}
      </GTProvider>
    </AppAtomRegistryProvider>,
    { container: fullDesktopContainer() },
  );
}

describe("Frontend clean-architecture performance baseline", () => {
  it("measures rapid typing, Chinese IME composition, and telemetry ticks with 1 active + 3 parked conversations", async () => {
    using _env = await prepareBenchmarkEnv();
    const interactionStore = createInteractionTargetStore({ storage: null });
    interactionStore.setExplicitTarget(
      { conversationId: atomStore.ds.primaryConversationId },
      "user-select",
    );
    const spaceStore = createSpaceStore({
      storage: null,
      persistDebounceMs: 0,
      viewManifests: createBenchmarkManifests(interactionStore, mocked.disabledViewLoads),
    });

    try {
      attachSecondaryConversationTabs(spaceStore, atomStore.ds.conversationIds);
      await using screen = await renderDesktopShell(spaceStore);
      await warmFourConversations(spaceStore);
      await nextAnimationFrame();

      const textareas = Array.from(
        screen.container.querySelectorAll<HTMLTextAreaElement>('[data-slot="composer-input"]'),
      );
      const activeTextarea = textareas.find((node) => !node.closest("[inert]"))!;
      expect(activeTextarea).toBeDefined();
      activeTextarea.focus();

      using longTasks = observeLongTasks();
      const stepDurations: number[] = [];
      startCounting();

      let currentText = "";
      const asciiSample = "Inspect timeline subscriptions and frame budget ";
      for (let i = 0; i < 40; i += 1) {
        currentText += asciiSample[i % asciiSample.length]!;
        stepDurations.push(
          await measureAsyncStepMs(() =>
            act(() => {
              setNativeTextareaValue(activeTextarea, currentText);
            }),
          ),
        );
      }

      const imePhrases = [
        ["z", "zh", "zhong", "中文"],
        ["s", "sh", "shu", "输入"],
        ["j", "ji", "jixian", "基线"],
        ["b", "ba", "baohuo", "保活"],
        ["d", "di", "dingyue", "订阅"],
        ["s", "sh", "shousuo", "收敛"],
        ["l", "li", "liushi", "流式"],
        ["y", "ya", "yace", "压测"],
      ] as const;

      for (const steps of imePhrases) {
        const baseText = currentText;
        await act(() => {
          activeTextarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        });
        for (let idx = 0; idx < steps.length - 1; idx += 1) {
          stepDurations.push(
            await measureAsyncStepMs(() =>
              act(() => {
                setNativeTextareaValue(activeTextarea, baseText + steps[idx]!);
              }),
            ),
          );
        }
        const committed = baseText + steps.at(-1)!;
        stepDurations.push(
          await measureAsyncStepMs(() =>
            act(() => {
              setNativeTextareaValue(activeTextarea, committed);
              activeTextarea.dispatchEvent(
                new CompositionEvent("compositionend", { bubbles: true, data: steps.at(-1)! }),
              );
            }),
          ),
        );
        currentText = committed;
      }

      const typingRenderReport = stopCounting();

      startCounting();
      for (let tick = 1; tick <= 10; tick += 1) {
        await act(() => {
          appAtomRegistry.set(
            atomStore.resourceTelemetryAtom,
            AsyncResult.success(atomStore.makeTelemetry(14 + (tick % 5), tick)),
          );
        });
      }
      const telemetryRenderReport = stopCounting();

      expect(activeTextarea.value).toContain("中文输入基线保活订阅收敛流式压测");
      expect(typingRenderReport.components.ConnectedExodusComposer ?? 0).toBe(0);
      expect(typingRenderReport.components.ComposerFooter ?? 0).toBeLessThanOrEqual(2);
      expect(telemetryRenderReport.commits).toBe(0);
      expect(telemetryRenderReport.components.ConnectedExodusComposer ?? 0).toBe(0);

      mocked.metricsLog.typingAndIme = {
        steps: summarizeMs(stepDurations),
        longTasksCount: longTasks.durations.length,
        longTasksMs: longTasks.durations,
        commits: typingRenderReport.commits,
        totalComponentRenders: typingRenderReport.renders,
        connectedComposerRenders: typingRenderReport.components.ConnectedExodusComposer ?? 0,
        exodusComposerRenders: typingRenderReport.components.ExodusComposer ?? 0,
        composerFooterRenders: typingRenderReport.components.ComposerFooter ?? 0,
        telemetryIdleCommits: telemetryRenderReport.commits,
        telemetryIdleConnectedComposerRenders:
          telemetryRenderReport.components.ConnectedExodusComposer ?? 0,
      };
    } finally {
      spaceStore.dispose();
    }
  });

  it("measures 1,200-item multi-segment timeline scroll, subscription fan-out, and finishing older segment overlay", async () => {
    using _env = await prepareBenchmarkEnv();
    const interactionStore = createInteractionTargetStore({ storage: null });
    const spaceStore = createSpaceStore({
      storage: null,
      persistDebounceMs: 0,
      viewManifests: createBenchmarkManifests(interactionStore, mocked.disabledViewLoads),
    });

    try {
      attachSecondaryConversationTabs(spaceStore, atomStore.ds.conversationIds);
      await using screen = await renderDesktopShell(spaceStore);
      await warmFourConversations(spaceStore);

      await vi.waitFor(() => {
        const list = Array.from(
          screen.container.querySelectorAll<HTMLElement>(
            '[data-slot="conversation-timeline-list"]',
          ),
        ).find((el) => !el.closest("[inert]"));
        expect(list?.querySelectorAll("article").length ?? 0).toBeGreaterThan(0);
      });
      await nextAnimationFrame();

      const mountedThreadSubscriptionsWith4Convs = mocked.mountedThreadKeys.size;
      expect(mountedThreadSubscriptionsWith4Convs).toBe(4);
      const activeTimelineViewport = Array.from(
        screen.container.querySelectorAll<HTMLElement>('[data-slot="conversation-timeline-list"]'),
      ).find((el) => !el.closest("[inert]"))!;
      expect(activeTimelineViewport).toBeDefined();

      const mountedArticlesAtTail = activeTimelineViewport.querySelectorAll("article").length;
      expect(mountedArticlesAtTail).toBeGreaterThan(0);
      expect(mountedArticlesAtTail).toBeLessThan(120);

      using longTasks = observeLongTasks();
      const scrollFrameDeltas: number[] = [];
      const mountedRowsDuringSweep: number[] = [];
      const maxScroll = Math.max(
        1,
        activeTimelineViewport.scrollHeight - activeTimelineViewport.clientHeight,
      );

      const fractions = [
        0.92, 0.84, 0.75, 0.66, 0.57, 0.48, 0.39, 0.3, 0.22, 0.14, 0.07, 0, 0.08, 0.18, 0.3, 0.42,
        0.55, 0.68, 0.78, 0.86, 0.92, 0.96, 0.99, 1,
      ];
      let prevFrame = await nextAnimationFrame();
      for (const fraction of fractions) {
        activeTimelineViewport.scrollTop = Math.round(maxScroll * fraction);
        activeTimelineViewport.dispatchEvent(new Event("scroll", { bubbles: true }));
        const nowFrame = await nextAnimationFrame();
        scrollFrameDeltas.push(nowFrame - prevFrame);
        prevFrame = nowFrame;
        mountedRowsDuringSweep.push(
          activeTimelineViewport.querySelectorAll('[data-slot="conversation-timeline-row"]').length,
        );
      }

      expect(mountedRowsDuringSweep.every((count) => count > 0)).toBe(true);
      const mountedArticlesAfterSweep = activeTimelineViewport.querySelectorAll("article").length;
      expect(mountedArticlesAfterSweep).toBeLessThan(120);

      const primaryBotId = BENCHMARK_BOTS[0]!.botId;
      const seg15ThreadId = segmentThreadId(primaryBotId, SEGMENTS_PER_CONVERSATION - 1);
      await act(() => {
        appAtomRegistry.set(atomStore.shellSnapshotAtom, {
          ...atomStore.ds.shellSnapshot,
          threads: atomStore.ds.shellSnapshot.threads.map((shell) =>
            shell.id === seg15ThreadId
              ? {
                  ...shell,
                  status: "running" as const,
                  latestRunId: RunId.make("run-live-seg15"),
                  activeRunId: RunId.make("run-live-seg15"),
                  activityRunStatus: "running" as const,
                }
              : shell,
          ),
        });
      });
      await nextAnimationFrame();

      const seg15Proj = atomStore.ds.threadProjections.get(seg15ThreadId)!;
      const lastSeg15AssistantIdx = seg15Proj.turnItems.findLastIndex(
        (item) => item.type === "assistant_message",
      );
      const updatedTurnItems = seg15Proj.turnItems.map((item, idx) =>
        idx === lastSeg15AssistantIdx && item.type === "assistant_message"
          ? {
              ...item,
              text: "第 15 执行段延后回合已完成落盘（Older segment finished cleanly）",
              updatedAt: DateTime.makeUnsafe("2026-12-01T12:00:00.000Z"),
            }
          : item,
      );
      const updatedSeg15Proj = {
        ...seg15Proj,
        turnItems: updatedTurnItems,
        visibleTurnItems: updatedTurnItems.map((item, position) => ({
          position: NonNegativeInt.make(position),
          visibility: "local" as const,
          sourceThreadId: seg15ThreadId,
          sourceItemId: item.id,
          item,
        })),
        updatedAt: DateTime.makeUnsafe("2026-12-01T12:00:00.000Z"),
      };

      await act(() => {
        atomStore.setThreadState(
          appAtomRegistry,
          BENCHMARK_ENV_ID,
          seg15ThreadId,
          atomStore.makeLiveThreadState(updatedSeg15Proj, 2),
        );
        appAtomRegistry.set(atomStore.shellSnapshotAtom, atomStore.ds.shellSnapshot);
      });

      activeTimelineViewport.scrollTop =
        activeTimelineViewport.scrollHeight - activeTimelineViewport.clientHeight;
      for (let step = 0; step < 48; step += 1) {
        if (activeTimelineViewport.textContent?.includes("第 15 执行段延后回合已完成落盘")) break;
        activeTimelineViewport.scrollTop = Math.max(
          0,
          activeTimelineViewport.scrollTop - Math.round(activeTimelineViewport.clientHeight * 0.8),
        );
        activeTimelineViewport.dispatchEvent(new Event("scroll", { bubbles: true }));
        await nextAnimationFrame();
        await nextAnimationFrame();
      }
      expect(activeTimelineViewport.textContent).toContain("第 15 执行段延后回合已完成落盘");
      await expect.poll(() => mocked.mountedThreadKeys.size).toBe(4);

      mocked.metricsLog.timeline1200ScrollAndSubscriptions = {
        totalConversationsMounted: 4,
        totalSegmentsAcrossMountedConversations: 4 * SEGMENTS_PER_CONVERSATION,
        mountedThreadDetailStreams: mountedThreadSubscriptionsWith4Convs,
        mountedArticlesAtTail,
        mountedArticlesAfterSweep,
        scrollFrames: summarizeMs(scrollFrameDeltas),
        framesOver16_7ms: scrollFrameDeltas.filter((ms) => ms > 16.7).length,
        longTasksCount: longTasks.durations.length,
        longTasksMs: longTasks.durations,
      };
      if (import.meta.env.VITE_PERF_BASELINE_LOG === "1") {
        console.info(
          `[PERF_TIMELINE_SUMMARY] ${JSON.stringify(mocked.metricsLog.timeline1200ScrollAndSubscriptions)}`,
        );
      }
    } finally {
      spaceStore.dispose();
    }
  });

  it("measures local programmable token streaming while concurrently toggling companion card and workbench panels", async () => {
    using _env = await prepareBenchmarkEnv();
    const interactionStore = createInteractionTargetStore({ storage: null });
    const spaceStore = createSpaceStore({
      storage: null,
      persistDebounceMs: 0,
      viewManifests: createBenchmarkManifests(interactionStore, mocked.disabledViewLoads),
    });

    try {
      await using screen = await render(
        <AppAtomRegistryProvider>
          <GTProvider locale="zh" translations={{ zh: {} }}>
            <StreamingHarnessShell
              store={spaceStore}
              activeConversationId={atomStore.ds.primaryConversationId}
            />
          </GTProvider>
        </AppAtomRegistryProvider>,
        { container: fullDesktopContainer() },
      );

      await expect
        .element(screen.getByText("第 16 执行段 · 回合 1200 分析结论", { exact: false }))
        .toBeVisible();

      const composerNodeBefore = screen.container.querySelector('[data-slot="composer-input"]');
      expect(composerNodeBefore).not.toBeNull();

      const { threadId, turnItemId } = atomStore.ds.activeStreamingTarget;
      const baseProj = atomStore.ds.threadProjections.get(threadId)!;

      const enterStreamingProj = (streamText: string, tick: number) => {
        const ts = DateTime.makeUnsafe(
          new Date(Date.UTC(2026, 11, 1, 10, 0, 0, tick * 20)).toISOString(),
        );
        const nextItems = baseProj.turnItems.map((item) =>
          item.id === turnItemId && item.type === "assistant_message"
            ? {
                ...item,
                status: "running" as const,
                streaming: true,
                completedAt: null,
                text: streamText,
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
          atomStore.makeLiveThreadState(enterStreamingProj("流式输出起点：", 0), 2),
        );
      });
      await nextAnimationFrame();

      using longTasks = observeLongTasks();
      const streamFrameDeltas: number[] = [];
      const toggleBtn = screen.getByTestId("toggle-companion-bench").element() as HTMLButtonElement;
      startCounting();

      let accText = "流式输出起点：";
      let prevFrame = await nextAnimationFrame();
      for (let chunk = 1; chunk <= 30; chunk += 1) {
        accText += ` 第${chunk}块增量Token（streaming delta ${chunk}）`;
        await act(() => {
          atomStore.setThreadState(
            appAtomRegistry,
            BENCHMARK_ENV_ID,
            threadId,
            atomStore.makeLiveThreadState(enterStreamingProj(accText, chunk), chunk + 2),
          );
          if (chunk % 5 === 0) {
            toggleBtn.click();
            if (chunk % 10 === 5) {
              spaceStore.addViewToResources({
                kind: "file",
                projectId: BENCHMARK_PROJECT_ID,
                path: `src/module-${chunk}.ts`,
              });
            } else {
              spaceStore.addViewToResources({
                kind: "diff",
                projectId: BENCHMARK_PROJECT_ID,
                scope: { kind: "working_tree" },
              });
            }
          }
        });
        const nowFrame = await nextAnimationFrame();
        streamFrameDeltas.push(nowFrame - prevFrame);
        prevFrame = nowFrame;
      }

      const streamReport = stopCounting();
      const composerNodeAfter = screen.container.querySelector('[data-slot="composer-input"]');
      expect(composerNodeAfter).toBe(composerNodeBefore);
      expect(streamReport.components.ConnectedExodusComposer ?? 0).toBe(0);
      await expect.element(screen.getByText("第30块增量Token", { exact: false })).toBeVisible();

      mocked.metricsLog.streamingWithPanelSwitches = {
        chunks: 30,
        panelAndCompanionToggles: 6,
        frames: summarizeMs(streamFrameDeltas),
        framesOver16_7ms: streamFrameDeltas.filter((ms) => ms > 16.7).length,
        longTasksCount: longTasks.durations.length,
        longTasksMs: longTasks.durations,
        commits: streamReport.commits,
        totalComponentRenders: streamReport.renders,
        connectedTimelineRenders: streamReport.components.ConnectedConversationTimeline ?? 0,
        connectedComposerRenders: streamReport.components.ConnectedExodusComposer ?? 0,
        sameComposerNode: composerNodeAfter === composerNodeBefore,
      };
    } finally {
      atomStore.resetMutableAtoms(appAtomRegistry);
      spaceStore.dispose();
    }
  });

  it("measures KeepAliveViewHost switch scan cost across 4 rich views, disabled-view zero-load invariant, and steady-state heap", async () => {
    using _env = await prepareBenchmarkEnv();
    const interactionStore = createInteractionTargetStore({ storage: null });
    const spaceStore = createSpaceStore({
      storage: null,
      persistDebounceMs: 0,
      viewManifests: createBenchmarkManifests(interactionStore, mocked.disabledViewLoads),
    });

    try {
      attachSecondaryConversationTabs(spaceStore, atomStore.ds.conversationIds);
      const disabledResources = createDisabledBenchmarkResources();
      const fileRes = {
        kind: "file" as const,
        projectId: BENCHMARK_PROJECT_ID,
        path: "src/space/KeepAliveViewHost.tsx",
      };
      const diffRes = {
        kind: "diff" as const,
        projectId: BENCHMARK_PROJECT_ID,
        scope: { kind: "working_tree" as const },
      };

      spaceStore.addViewToResources(fileRes);
      spaceStore.addViewToResources(diffRes);
      for (const res of disabledResources) {
        spaceStore.addViewToResources(res);
      }

      const secondSpace = spaceStore.createSpace({
        name: "Deep Work",
        mode: "blank",
        activate: false,
      });

      await using screen = await renderDesktopShell(spaceStore);

      await warmFourConversations(spaceStore);
      await vi.waitFor(() => {
        const list = Array.from(
          screen.container.querySelectorAll<HTMLElement>(
            '[data-slot="conversation-timeline-list"]',
          ),
        ).find((el) => !el.closest("[inert]"));
        expect(list?.querySelectorAll("article").length ?? 0).toBeGreaterThan(0);
      });

      for (const res of disabledResources) {
        await act(() => {
          spaceStore.activateView("resources", resourceRefIdentityKey(res));
        });
        await nextAnimationFrame();
      }
      expect(mocked.disabledViewLoads).toEqual({ pr: 0, issue: 0, workflow: 0, device: 0 });

      await act(() => {
        spaceStore.activateView("resources", resourceRefIdentityKey(fileRes));
        spaceStore.activateView("activity", null);
      });
      await nextAnimationFrame();

      const fileViewport = screen
        .getByTestId("bench-file-src/space/KeepAliveViewHost.tsx")
        .element() as HTMLElement;
      fileViewport.scrollTop = 180;
      fileViewport.dispatchEvent(new Event("scroll", { bubbles: true }));
      expect(fileViewport.scrollTop).toBe(180);

      await act(() => {
        spaceStore.setResourcesCollapsed(true);
      });
      await nextAnimationFrame();

      const primaryKey = resourceRefIdentityKey({
        kind: "conversation",
        conversationId: atomStore.ds.primaryConversationId,
        presentation: "timeline",
      });
      const primarySelector = `[data-ex-view-identity="${CSS.escape(primaryKey)}"][data-ex-view-lifecycle="visible"] [data-slot="conversation-timeline-list"]`;
      const visiblePrimaryViewport = () =>
        screen.container.querySelector<HTMLElement>(primarySelector);
      const primaryViewport = visiblePrimaryViewport();
      if (!primaryViewport) throw new Error("Primary conversation viewport is not visible");
      const primaryPortalSelector = `[data-ex-view-identity="${CSS.escape(primaryKey)}"]`;
      const checkpoints: unknown[] = [];
      const visibleAnchor = (viewport: HTMLElement | null | undefined) => {
        if (!viewport) return null;
        const clip = viewport.getBoundingClientRect();
        let first: { key: string; offset: number } | null = null;
        for (const row of viewport.querySelectorAll<HTMLElement>("[data-timeline-row-key]")) {
          const rect = row.getBoundingClientRect(),
            key = row.dataset.timelineRowKey;
          if (!key || rect.height <= 0 || rect.bottom <= clip.top || rect.top >= clip.bottom)
            continue;
          const offset = rect.top - clip.top;
          if (!first || offset < first.offset) first = { key, offset };
        }
        return first;
      };
      const traceScroll = (step: string | number) => {
        if (import.meta.env.VITE_EXODUS_BENCH || import.meta.env.VITE_PERF_BASELINE_LOG === "1")
          return;
        const portal = screen.container.querySelector<HTMLElement>(primaryPortalSelector);
        const viewport = portal?.querySelector<HTMLElement>(
          '[data-slot="conversation-timeline-list"]',
        );
        const lifecycle = portal?.dataset.exViewLifecycle ?? null;
        const parked = Boolean(portal?.closest("[data-ex-keepalive-parking]"));
        // Never force layout of a content-visibility:hidden subtree to diagnose it.
        const painted = lifecycle === "visible" && !parked ? viewport : null;
        checkpoints.push({
          step,
          lifecycle,
          parked,
          originalViewport: viewport === primaryViewport,
          connected: viewport?.isConnected ?? false,
          inert: Boolean(viewport?.closest("[inert]")),
          scrollTop: painted?.scrollTop ?? null,
          clientHeight: painted?.clientHeight ?? null,
          scrollHeight: painted?.scrollHeight ?? null,
          anchor: visibleAnchor(painted),
          outletChildren: portal?.parentElement?.childElementCount ?? null,
        });
      };
      // The diagnostic seeds an explicit reader scroll, not a native layout
      // correction. Cancel a restore from the initial warm-up before seeding.
      cancelRetainedScrollForTarget(primaryViewport);
      primaryViewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
      primaryViewport.scrollTop = 2400;
      await nextAnimationFrame();
      await nextAnimationFrame();
      traceScroll("seeded");
      expect(Math.abs(primaryViewport.scrollTop - 2400)).toBeLessThanOrEqual(3);
      const seedAnchor = visibleAnchor(primaryViewport);
      expect(seedAnchor).not.toBeNull();

      const totalDomNodesInDocument = document.querySelectorAll("*").length;
      const heapStart = readJsHeapBytes();

      using longTasks = observeLongTasks();
      const switchSyncDurations: number[] = [];
      let heapMid: number | null = null;

      const activityTargets: readonly (string | null)[] = [
        null,
        ...atomStore.ds.conversationIds.slice(1).map((conversationId) =>
          resourceRefIdentityKey({
            kind: "conversation",
            conversationId,
            presentation: "timeline",
          }),
        ),
      ];

      const navigation = import.meta.env.VITE_EXODUS_BENCH === "navigation-markdown";
      const profiling = navigation && import.meta.env.VITE_EXODUS_BENCH_PROFILE === "1";
      const profileFrames = new Map<string, number>();
      const switchSamples: {
        kind: string;
        syncMs: number;
        toFrameMs: number;
        portalElementWalkers: number;
      }[] = [];
      // Only time the established switch sequence. The two actual Space transitions are
      // not interchangeable with activating a retained conversation in the same Space.
      const walkers = navigation ? vi.spyOn(document, "createTreeWalker") : undefined;
      try {
        for (let i = 0; i < 24; i += 1) {
          const nextKey = activityTargets[(i + 1) % activityTargets.length] ?? null;
          const firstWalker = walkers?.mock.calls.length ?? 0;
          const switchAndWaitForFrame = async () => {
            const captureProfile = profiling && (i === 0 || i === 11 || i === 12);
            if (captureProfile) {
              const session = cdp();
              await session.send("Profiler.enable");
              await session.send("Profiler.setSamplingInterval", { interval: 1000 });
              await session.send("Profiler.start");
              switchSyncDurations.push(
                await measureAsyncStepMs(() =>
                  act(() => {
                    if (i === 11) spaceStore.switchSpace(secondSpace.id);
                    else if (i === 12) spaceStore.switchSpace("default");
                    else spaceStore.activateView("activity", nextKey);
                  }),
                ),
              );
              const { profile } = await session.send("Profiler.stop");
              const sampleCounts = new Map<number, number>();
              const parentById = new Map<number, number>();
              const frameById = new Map(profile.nodes.map((node) => [node.id, node.callFrame]));
              for (const node of profile.nodes)
                for (const childId of node.children ?? []) parentById.set(childId, node.id);
              for (const id of profile.samples ?? [])
                sampleCounts.set(id, (sampleCounts.get(id) ?? 0) + 1);
              for (const [id, count] of sampleCounts) {
                const stack: string[] = [];
                for (
                  let nodeId: number | undefined = id;
                  nodeId !== undefined && stack.length < 6;
                ) {
                  const frame = frameById.get(nodeId);
                  if (frame !== undefined) {
                    stack.push(
                      `${frame.functionName || "(anonymous)"} ${frame.url}:${frame.lineNumber + 1}:${frame.columnNumber + 1}`,
                    );
                  }
                  nodeId = parentById.get(nodeId);
                }
                const key = stack.join(" <- ");
                if (key) profileFrames.set(key, (profileFrames.get(key) ?? 0) + count);
              }
              await session.send("Profiler.disable");
            } else {
              switchSyncDurations.push(
                await measureAsyncStepMs(() =>
                  act(() => {
                    if (i === 11) spaceStore.switchSpace(secondSpace.id);
                    else if (i === 12) spaceStore.switchSpace("default");
                    else spaceStore.activateView("activity", nextKey);
                  }),
                ),
              );
            }
            await nextAnimationFrame();
          };
          const toFrameMs = navigation ? await measureAsyncStepMs(switchAndWaitForFrame) : 0;
          if (!navigation) await switchAndWaitForFrame();
          if (walkers) {
            switchSamples.push({
              kind: i === 11 ? "toEmptySpace" : i === 12 ? "returnToWarmSpace" : "sameSpaceView",
              syncMs: switchSyncDurations[i]!,
              toFrameMs,
              portalElementWalkers: walkers.mock.calls
                .slice(firstWalker)
                .filter(
                  ([root, mask]) =>
                    mask === NodeFilter.SHOW_ELEMENT &&
                    root instanceof HTMLElement &&
                    root.hasAttribute("data-ex-keepalive-portal"),
                ).length,
            });
          }
          traceScroll(i);
          if (i === 11) heapMid = readJsHeapBytes();
        }
      } finally {
        walkers?.mockRestore();
      }
      expect(switchSamples.every((sample) => sample.portalElementWalkers === 0)).toBe(true);
      if (navigation) {
        longTasks[Symbol.dispose](); // Flush queued observer entries before the sample is emitted.
        console.info(
          "[EXODUS_BENCH_NAVIGATION] " +
            JSON.stringify({
              browser: navigator.userAgent,
              viewport: [innerWidth, innerHeight],
              switchSamples,
              profile: profiling
                ? {
                    topFrames: [...profileFrames.entries()]
                      .map(([location, samples]) => ({ location, samples }))
                      .toSorted((a, b) => b.samples - a.samples)
                      .slice(0, 30),
                    commitDurationsMs:
                      (
                        globalThis as typeof globalThis & {
                          __benchCommitDurations?: number[];
                        }
                      ).__benchCommitDurations ?? [],
                  }
                : undefined,
              longTaskMs:
                typeof PerformanceObserver !== "undefined" &&
                PerformanceObserver.supportedEntryTypes.includes("longtask")
                  ? [...longTasks.durations]
                  : null,
            }),
        );
      }

      await act(() => {
        spaceStore.setResourcesCollapsed(false);
        spaceStore.activateView("resources", resourceRefIdentityKey(fileRes));
        spaceStore.activateView("activity", null);
      });
      await expect.poll(() => fileViewport.scrollTop).toBe(180);
      // The timeline may be remounted, and scroll restoration waits for measurable content.
      // Assert what the reader actually sees, not the DOM node from before the switches.
      try {
        await expect.poll(() => visiblePrimaryViewport()?.scrollTop ?? 0).toBeGreaterThan(800);
        await vi.waitFor(() => {
          const restored = visibleAnchor(visiblePrimaryViewport());
          expect(restored?.key).toBe(seedAnchor!.key);
          expect(Math.abs((restored?.offset ?? Infinity) - seedAnchor!.offset)).toBeLessThanOrEqual(
            3,
          );
        });
      } catch (error) {
        traceScroll("failed");
        console.info(
          "[EXODUS_KEEPALIVE_SCROLL_DIAGNOSTIC] " +
            JSON.stringify({ browser: navigator.userAgent, checkpoints }),
        );
        // Diagnose the actual resize/capture/paint order only after the normal
        // performance path fails. Do not instrument or slow timed switches.
        const diagnosticViewport = visiblePrimaryViewport();
        const trial: unknown[] = [];
        if (
          diagnosticViewport &&
          !import.meta.env.VITE_EXODUS_BENCH &&
          import.meta.env.VITE_PERF_BASELINE_LOG !== "1"
        ) {
          const property = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
          const scrollTo = diagnosticViewport.scrollTo;
          let phase = "seed";
          const painted = () =>
            diagnosticViewport.isConnected && diagnosticViewport.closest("[inert]") === null;
          const readTop = () => property.get!.call(diagnosticViewport) as number;
          const record = (operation: string, value: unknown) => {
            if (!painted() || trial.length >= 40) return;
            trial.push({
              phase,
              operation,
              value,
              source: new Error().stack?.split("\n").slice(2, 5),
            });
          };
          const onScroll = () => {
            if (painted()) record("native-scroll", readTop());
          };
          try {
            Object.defineProperty(diagnosticViewport, "scrollTop", {
              configurable: true,
              get(this: HTMLElement) {
                const value = property.get!.call(this);
                if (phase === "park") record("capture-read", value);
                return value;
              },
              set(this: HTMLElement, value: number) {
                property.set!.call(this, value);
                if (painted()) record("write/readback", [value, readTop()]);
              },
            });
            Object.defineProperty(diagnosticViewport, "scrollTo", {
              configurable: true,
              value(this: HTMLElement, ...args: [ScrollToOptions?] | [number, number]) {
                record("scrollTo", args);
                Reflect.apply(scrollTo, this, args);
              },
            });
            diagnosticViewport.addEventListener("scroll", onScroll);
            await act(() => spaceStore.setResourcesCollapsed(true));
            await nextAnimationFrame();
            diagnosticViewport.scrollTop = 2400;
            await nextAnimationFrame();
            await nextAnimationFrame();
            if (painted()) record("seeded", readTop());
            phase = "park";
            await act(() => spaceStore.activateView("activity", activityTargets[3]!));
            await nextAnimationFrame();
            phase = "empty-space";
            await act(() => spaceStore.switchSpace(secondSpace.id));
            if (painted()) record("after-commit", readTop());
            await nextAnimationFrame();
            if (painted()) record("first-frame", readTop());
            await nextAnimationFrame();
            if (painted()) record("second-frame", readTop());
          } catch (trialError) {
            trial.push({ phase, error: String(trialError) });
          } finally {
            Reflect.deleteProperty(diagnosticViewport, "scrollTop");
            Reflect.deleteProperty(diagnosticViewport, "scrollTo");
            diagnosticViewport.removeEventListener("scroll", onScroll);
            console.info("[EXODUS_KEEPALIVE_HANDOFF_TRIAL] " + JSON.stringify(trial));
          }
        }
        throw error;
      }
      const restoredScrollTop = visiblePrimaryViewport()!.scrollTop;
      if (restoredScrollTop >= 5000) {
        traceScroll("unexpected-final-position");
        console.info(
          "[EXODUS_KEEPALIVE_SCROLL_DIAGNOSTIC] " + JSON.stringify({ seedAnchor, checkpoints }),
        );
      }
      expect(restoredScrollTop).toBeLessThan(5000);
      expect(mocked.mountedThreadKeys.size).toBe(4);

      const heapEnd = readJsHeapBytes();
      const activeRuntimeSubscriptions = {
        mountedThreadDetailStreams: mocked.mountedThreadKeys.size,
        domainProjectionSubscribers: mocked.domainSubscribers,
        telemetrySubscribers: mocked.telemetrySubscribers,
        disabledViewLoads: { ...mocked.disabledViewLoads },
      };

      mocked.metricsLog.keepAliveSwitchingAndMemory = {
        totalDomNodesInDocument,
        switches: summarizeMs(switchSyncDurations),
        longTasksCount: longTasks.durations.length,
        longTasksMs: longTasks.durations,
        scrollRestoredPx: restoredScrollTop,
        activeRuntimeSubscriptions,
        heapBytes: {
          beforeSwitches: heapStart,
          midSwitches: heapMid,
          after24Switches: heapEnd,
          deltaAfterMidBytes: heapMid !== null && heapEnd !== null ? heapEnd - heapMid : null,
        },
      };
      if (import.meta.env.VITE_PERF_BASELINE_LOG === "1") {
        console.info(`[PERF_BASELINE_SUMMARY] ${JSON.stringify(mocked.metricsLog)}`);
      }
    } finally {
      spaceStore.dispose();
    }
  });
});
