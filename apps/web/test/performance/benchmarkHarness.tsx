import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@exodus/client-runtime/execution";
import {
  PrimaryConnectionTarget,
  type EnvironmentCatalogState,
} from "@exodus/client-runtime/host/connection";
import { threadKey } from "@exodus/client-runtime/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import type { HostResourcesSnapshot, ResourceTelemetrySnapshot } from "@exodus/contracts/host";
import {
  PositiveInt,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Schema from "effect/Schema";
import type { PhysicalResourceAdmissionProjectionSnapshotSchema } from "@exodus/contracts/protocol/rpc";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { useState } from "react";

import { ConnectedConversationTimeline } from "~/domains/conversation/timeline/ConversationTimelineView";
import { ConnectedExodusComposer } from "~/domains/interaction/composer/ExodusComposer";
import type { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { ExodusShell } from "~/shell/ExodusShell";
import { createViewRef } from "~/space/spaceLayout";
import type { createSpaceStore } from "~/space/spaceStore";
import { defineViewManifest, type ViewProps } from "~/space/viewRegistry";
import {
  Bug,
  ChatCircle,
  DeviceMobile,
  File,
  FlowArrow,
  GitDiff,
  GitPullRequest,
  UsersThree,
} from "~/ui/icons";

import {
  BENCHMARK_ENV_ID,
  BENCHMARK_PROJECT_ID,
  BENCHMARK_SECONDARY_PROJECT_ID,
  createBenchmarkDataset,
  createInMemoryTimelineQueries,
} from "./performanceDataset";

export interface BenchmarkRuntimeTracker {
  readonly mountedThreadKeys: Set<string>;
  peakMountedThreadKeys: number;
  domainSubscribers: number;
  telemetrySubscribers: number;
  readonly disabledViewLoads: {
    pr: number;
    issue: number;
    workflow: number;
    device: number;
  };
  readonly metricsLog: Record<string, unknown>;
}

export function createBenchmarkAtomStore(tracker: BenchmarkRuntimeTracker) {
  const ds = createBenchmarkDataset();
  const catalog: EnvironmentCatalogState = {
    isReady: true,
    entries: new Map([
      [
        BENCHMARK_ENV_ID,
        {
          target: new PrimaryConnectionTarget({
            environmentId: BENCHMARK_ENV_ID,
            label: BENCHMARK_ENV_ID,
            httpBaseUrl: "https://benchmark.example.test",
            wsBaseUrl: "wss://benchmark.example.test",
          }),
          profile: Option.none(),
          enabled: true,
        },
      ],
    ]),
  };

  const shellSnapshotAtom = Atom.writable(
    () => ds.shellSnapshot,
    (ctx, next: typeof ds.shellSnapshot) => ctx.setSelf(next),
  );

  const domainProjectionAtom = Atom.writable(
    (get): AsyncResult.AsyncResult<typeof ds.domainState> => {
      tracker.domainSubscribers += 1;
      get.addFinalizer(() => {
        tracker.domainSubscribers -= 1;
      });
      return AsyncResult.success(ds.domainState);
    },
    (ctx, next: AsyncResult.AsyncResult<typeof ds.domainState>) => ctx.setSelf(next),
  );

  const initialHostResources = {
    capturedAt: "2026-11-30T10:00:00.000Z",
    measurementScope: { containment: "wsl2", memoryDomain: "guest" },
    freshness: { status: "fresh", ageMs: 50 },
    totalMemoryBytes: 11 * 1024 * 1024 * 1024,
    availableMemoryBytes: 6 * 1024 * 1024 * 1024,
    limitingHeadroomBytes: 6 * 1024 * 1024 * 1024,
    cpuUtilization: 0.18,
    cpuQuotaPercent: null,
  } as unknown as HostResourcesSnapshot;

  const makeTelemetry = (cpuPercent: number, seq: number): ResourceTelemetrySnapshot =>
    ({
      capturedAt: new Date(Date.UTC(2026, 10, 30, 10, 0, seq)).toISOString(),
      groups: {
        allT3: {
          processCount: 4,
          rssBytes: 420 * 1024 * 1024 + seq * 4096,
          cpuPercent,
        },
      },
    }) as unknown as ResourceTelemetrySnapshot;

  const idleObservationAtom = Atom.make(AsyncResult.initial<never, never>(false));
  const physicalResourceAtom = Atom.make(
    AsyncResult.success<PhysicalResourceAdmissionProjectionSnapshotSchema | null>(null),
  );
  const hostResourcesAtom = Atom.make(
    AsyncResult.success<HostResourcesSnapshot | null>(initialHostResources),
  );
  const resourceTelemetryAtom = Atom.writable(
    (get): AsyncResult.AsyncResult<ResourceTelemetrySnapshot | null> => {
      tracker.telemetrySubscribers += 1;
      get.addFinalizer(() => {
        tracker.telemetrySubscribers -= 1;
      });
      return AsyncResult.success<ResourceTelemetrySnapshot | null>(makeTelemetry(12, 0));
    },
    (ctx, next: AsyncResult.AsyncResult<ResourceTelemetrySnapshot | null>) => ctx.setSelf(next),
  );

  const writableThreadAtomByKey = new Map<
    string,
    Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState>>
  >();
  const threadOverrideByKey = new Map<string, EnvironmentThreadState>();

  const makeLiveThreadState = (
    projection: NonNullable<ReturnType<typeof ds.threadProjections.get>>,
    sequence = 1,
  ): EnvironmentThreadState => ({
    ...EMPTY_ENVIRONMENT_THREAD_STATE,
    status: "live",
    data: Option.some(projection),
    sequence,
  });

  const getWritableThreadAtom = (environmentId: EnvironmentId, threadId: ThreadId) => {
    const key = threadKey({ environmentId, threadId });
    let atom = writableThreadAtomByKey.get(key);
    if (!atom) {
      const initialProjection = ds.threadProjections.get(threadId) ?? null;
      const initialState: EnvironmentThreadState = initialProjection
        ? makeLiveThreadState(initialProjection, 1)
        : EMPTY_ENVIRONMENT_THREAD_STATE;
      atom = Atom.make((get): AsyncResult.AsyncResult<EnvironmentThreadState> => {
        tracker.mountedThreadKeys.add(key);
        if (tracker.mountedThreadKeys.size > tracker.peakMountedThreadKeys) {
          tracker.peakMountedThreadKeys = tracker.mountedThreadKeys.size;
        }
        get.addFinalizer(() => {
          tracker.mountedThreadKeys.delete(key);
        });
        return AsyncResult.success(threadOverrideByKey.get(key) ?? initialState);
      }).pipe(Atom.setIdleTTL(0));
      writableThreadAtomByKey.set(key, atom);
    }
    return atom;
  };

  const setThreadState = (
    registry: { readonly refresh: <A>(atom: Atom.Atom<A>) => void },
    environmentId: EnvironmentId,
    threadId: ThreadId,
    state: EnvironmentThreadState,
  ) => {
    const key = threadKey({ environmentId, threadId });
    threadOverrideByKey.set(key, state);
    const atom = writableThreadAtomByKey.get(key);
    if (atom && tracker.mountedThreadKeys.has(key)) {
      registry.refresh(atom);
    }
  };

  const projects: readonly {
    readonly environmentId: EnvironmentId;
    readonly id: ProjectId;
    readonly title: string;
    readonly workspaceRoot: string;
    readonly isScratch: boolean;
  }[] = [
    {
      environmentId: BENCHMARK_ENV_ID,
      id: BENCHMARK_PROJECT_ID,
      title: "Exodus Core",
      workspaceRoot: "/work/exodus",
      isScratch: false,
    },
    {
      environmentId: BENCHMARK_ENV_ID,
      id: BENCHMARK_SECONDARY_PROJECT_ID,
      title: "Exodus Docs",
      workspaceRoot: "/work/exodus-docs",
      isScratch: false,
    },
  ];

  const projectsAtom = Atom.make(projects);
  const defaultProjectAtom = Atom.make(projects[0]!);
  const providersMap = new Map([[BENCHMARK_ENV_ID, ds.providers]]);

  const getQueries = (conversationId: typeof ds.primaryConversationId) => {
    const items = ds.timelineItemsByConversation.get(conversationId) ?? [];
    const anchors = ds.anchorsByConversation.get(conversationId) ?? [];
    return createInMemoryTimelineQueries({
      conversationId,
      items,
      anchors,
      windowSize: items.length,
    });
  };

  const resetMutableAtoms = (registry: {
    readonly set: <A, W>(atom: Atom.Writable<A, W>, value: W) => void;
    readonly refresh: <A>(atom: Atom.Atom<A>) => void;
  }) => {
    registry.set(shellSnapshotAtom, ds.shellSnapshot);
    registry.set(resourceTelemetryAtom, AsyncResult.success(makeTelemetry(12, 0)));
    const overriddenKeys = [...threadOverrideByKey.keys()];
    threadOverrideByKey.clear();
    for (const key of overriddenKeys) {
      const atom = writableThreadAtomByKey.get(key);
      if (atom && tracker.mountedThreadKeys.has(key)) {
        registry.refresh(atom);
      }
    }
  };

  return {
    envId: BENCHMARK_ENV_ID,
    catalog,
    ds,
    providersMap,
    shellSnapshotAtom,
    domainProjectionAtom,
    idleObservationAtom,
    physicalResourceAtom,
    hostResourcesAtom,
    resourceTelemetryAtom,
    makeTelemetry,
    makeLiveThreadState,
    getWritableThreadAtom,
    setThreadState,
    resetMutableAtoms,
    projectsAtom,
    defaultProjectAtom,
    getQueries,
  };
}

function BenchmarkContactsNav() {
  return <div data-testid="bench-contacts">Neighbors & Rooms</div>;
}

function BenchmarkFileResourceView({ resource }: ViewProps<"file">) {
  return (
    <div
      data-testid={`bench-file-${resource.path}`}
      style={{ height: 220, overflowY: "auto", padding: 12 }}
    >
      <div style={{ minHeight: 1200 }}>
        {Array.from({ length: 40 }, (_, i) => (
          <pre key={i} style={{ overflowX: "auto", fontSize: 12 }}>
            <code>{`export const line${i} = "${resource.path} :: segment projection line ${i}";`}</code>
          </pre>
        ))}
      </div>
    </div>
  );
}

function BenchmarkDiffResourceView({ resource }: ViewProps<"diff">) {
  return (
    <div
      data-testid={`bench-diff-${resource.projectId}`}
      style={{ height: "100%", overflowY: "auto", padding: 12 }}
    >
      {Array.from({ length: 30 }, (_, i) => (
        <div key={i}>{`@@ -${i * 4},4 +${i * 4},6 @@ KeepAliveViewHost & Timeline Window`}</div>
      ))}
    </div>
  );
}

function BenchmarkTimelineComposerMount({
  conversationId,
  interactionStore,
  notifyUserSent,
}: {
  readonly conversationId: ReturnType<typeof createBenchmarkDataset>["primaryConversationId"];
  readonly interactionStore: ReturnType<typeof createInteractionTargetStore>;
  readonly notifyUserSent: () => void;
}) {
  return (
    <ConnectedExodusComposer
      environmentId={BENCHMARK_ENV_ID}
      conversationId={conversationId}
      store={interactionStore}
      onSendAccepted={notifyUserSent}
    />
  );
}

export function createBenchmarkManifests(
  interactionStore: ReturnType<typeof createInteractionTargetStore>,
  disabledViewLoads: BenchmarkRuntimeTracker["disabledViewLoads"],
) {
  function BenchmarkConnectedConversationView({ resource, visible }: ViewProps<"conversation">) {
    return (
      <ConnectedConversationTimeline
        environmentId={BENCHMARK_ENV_ID}
        conversationId={resource.conversationId}
        visible={visible}
        renderComposer={(controls) => (
          <BenchmarkTimelineComposerMount
            conversationId={resource.conversationId}
            interactionStore={interactionStore}
            notifyUserSent={controls.notifyUserSent}
          />
        )}
      />
    );
  }

  return [
    defineViewManifest({
      kind: "contacts",
      domain: "relations",
      title: () => "Contacts",
      icon: UsersThree,
      containers: ["navigation"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      singleton: true,
      keepAlive: true,
      load: () => Promise.resolve({ default: BenchmarkContactsNav }),
      defaultEnabled: true,
      disableable: false,
    }),
    defineViewManifest({
      kind: "conversation",
      domain: "conversation",
      title: (ref) => `Conv ${ref.conversationId}`,
      icon: ChatCircle,
      containers: ["activity"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: () => Promise.resolve({ default: BenchmarkConnectedConversationView }),
      defaultEnabled: true,
      disableable: false,
    }),
    defineViewManifest({
      kind: "file",
      domain: "files",
      title: (ref) => ref.path,
      icon: File,
      containers: ["resources", "sheet", "focus"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: () => Promise.resolve({ default: BenchmarkFileResourceView }),
      defaultEnabled: true,
      disableable: true,
    }),
    defineViewManifest({
      kind: "diff",
      domain: "git",
      title: () => "Working Tree Diff",
      icon: GitDiff,
      containers: ["resources", "sheet", "focus"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: () => Promise.resolve({ default: BenchmarkDiffResourceView }),
      defaultEnabled: true,
      disableable: true,
    }),
    defineViewManifest({
      kind: "pr",
      domain: "environment",
      title: () => "Pull Requests",
      icon: GitPullRequest,
      containers: ["resources"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: async () => {
        disabledViewLoads.pr += 1;
        return { default: () => <div>PR</div> };
      },
      defaultEnabled: false,
      disableable: true,
    }),
    defineViewManifest({
      kind: "issue",
      domain: "environment",
      title: () => "Issues",
      icon: Bug,
      containers: ["resources"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: async () => {
        disabledViewLoads.issue += 1;
        return { default: () => <div>Issue</div> };
      },
      defaultEnabled: false,
      disableable: true,
    }),
    defineViewManifest({
      kind: "workflow",
      domain: "environment",
      title: () => "Workflows",
      icon: FlowArrow,
      containers: ["resources"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: async () => {
        disabledViewLoads.workflow += 1;
        return { default: () => <div>Workflow</div> };
      },
      defaultEnabled: false,
      disableable: true,
    }),
    defineViewManifest({
      kind: "device",
      domain: "environment",
      title: () => "Devices",
      icon: DeviceMobile,
      containers: ["resources"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: async () => {
        disabledViewLoads.device += 1;
        return { default: () => <div>Device</div> };
      },
      defaultEnabled: false,
      disableable: true,
    }),
  ];
}

function percentile(sorted: readonly number[], ratio: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
  return Number(sorted[idx]!.toFixed(2));
}

export function summarizeMs(samples: readonly number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  return {
    count: sorted.length,
    meanMs: sorted.length ? Number((sum / sorted.length).toFixed(2)) : 0,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    maxMs: sorted.length ? Number(sorted.at(-1)!.toFixed(2)) : 0,
  };
}

export function nextAnimationFrame(): Promise<number> {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

export async function measureAsyncStepMs(step: () => Promise<void>): Promise<number> {
  const startedAt = performance.now();
  await step();
  return performance.now() - startedAt;
}

export function observeLongTasks() {
  const durations: number[] = [];
  if (typeof PerformanceObserver === "undefined") {
    return { durations, [Symbol.dispose]: () => {} };
  }
  const supported = PerformanceObserver.supportedEntryTypes ?? [];
  if (!supported.includes("longtask")) {
    return { durations, [Symbol.dispose]: () => {} };
  }
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      durations.push(Number(entry.duration.toFixed(2)));
    }
  });
  observer.observe({ entryTypes: ["longtask"] });
  return {
    durations,
    [Symbol.dispose]: () => {
      for (const entry of observer.takeRecords()) {
        durations.push(Number(entry.duration.toFixed(2)));
      }
      observer.disconnect();
    },
  };
}

export function setNativeTextareaValue(textarea: HTMLTextAreaElement, nextValue: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(textarea, nextValue);
  textarea.selectionStart = nextValue.length;
  textarea.selectionEnd = nextValue.length;
  textarea.dispatchEvent(new InputEvent("input", { bubbles: true, data: nextValue }));
}

export function readJsHeapBytes(): number | null {
  const perf = performance as Performance & {
    memory?: { readonly usedJSHeapSize: number };
  };
  return typeof perf.memory?.usedJSHeapSize === "number" ? perf.memory.usedJSHeapSize : null;
}

export function fullDesktopContainer() {
  const container = document.createElement("div");
  container.style.width = "1440px";
  container.style.height = "900px";
  return container;
}

export function createDisabledBenchmarkResources() {
  const decodeResource = Schema.decodeUnknownSync(ResourceRef);
  return [
    decodeResource({
      kind: "pr",
      projectId: BENCHMARK_PROJECT_ID,
      repository: "exodus/core",
      number: PositiveInt.make(42),
    }),
    decodeResource({
      kind: "issue",
      projectId: BENCHMARK_PROJECT_ID,
      tracker: "github",
      scope: "exodus/core",
      key: "EX-42",
    }),
    decodeResource({
      kind: "workflow",
      runId: "wf-run-1",
    }),
    decodeResource({
      kind: "device",
      hostId: "host-local",
      deviceId: "sim-1",
    }),
  ];
}

export function attachSecondaryConversationTabs(
  store: ReturnType<typeof createSpaceStore>,
  conversationIds: ReturnType<typeof createBenchmarkDataset>["conversationIds"],
) {
  const secondaryViews = conversationIds.slice(1).map((conversationId) =>
    createViewRef({
      kind: "conversation",
      conversationId,
      presentation: "timeline",
    }),
  );
  store.updateSavedLayout((layout) => ({
    ...layout,
    activity: {
      ...layout.activity,
      extras: { views: secondaryViews, activeKey: null },
    },
  }));
}

export function StreamingHarnessShell({
  store,
  activeConversationId,
}: {
  readonly store: ReturnType<typeof createSpaceStore>;
  readonly activeConversationId: ReturnType<typeof createBenchmarkDataset>["primaryConversationId"];
}) {
  const [companionOpen, setCompanionOpen] = useState(false);
  return (
    <>
      <ExodusShell
        store={store}
        activeConversationId={activeConversationId}
        topBarTrailingSlot={
          <button
            type="button"
            data-testid="toggle-companion-bench"
            onClick={() => setCompanionOpen((prev) => !prev)}
          >
            Companion
          </button>
        }
      />
      {companionOpen ? (
        <aside
          data-testid="companion-floating-bench"
          style={{ position: "fixed", right: 16, top: 52, width: 296, padding: 12 }}
        >
          <h4>Lin · 伴侣小卡</h4>
          <p>当前项目：Exodus Core · 模型：Claude Sonnet 4.5</p>
        </aside>
      ) : null}
    </>
  );
}
