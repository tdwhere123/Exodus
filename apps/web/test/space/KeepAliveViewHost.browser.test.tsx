import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import {
  createKeepAliveController,
  KEEP_ALIVE_IDLE_TTL_MS,
  KeepAliveViewHost,
  resolveKeepAlivePlacements,
  useRetainedKeepAliveKeys,
  type KeepAliveController,
} from "~/space/KeepAliveViewHost";
import {
  createViewRef,
  DEFAULT_RESOURCES_PANE_ID,
  resourceOutletSlot,
  resourcePanes,
  type LayoutOutletSlot,
  type ViewRef,
} from "~/space/spaceLayout";
import { createSpaceStore, type SpaceStoreSnapshot } from "~/space/spaceStore";
import { createViewRegistry, defineViewManifest, type ViewProps } from "~/space/viewRegistry";
import { ChatCircle, File, Globe, TerminalWindow } from "~/ui/icons";

import { act, render } from "../render";

function buildRegistry() {
  const ConversationView = ({ resource, visible }: ViewProps<"conversation">) => (
    <div data-testid={`conv-${resource.conversationId}`} data-visible={visible ? "true" : "false"}>
      {resource.conversationId}
    </div>
  );

  const TerminalView = ({ resource }: ViewProps<"terminal">) => (
    <div data-testid={`term-${resource.terminalId}`}>{resource.terminalId}</div>
  );

  const PreviewView = ({ resource }: ViewProps<"preview">) => (
    <div data-testid={`prev-${resource.sessionId}`}>{resource.sessionId}</div>
  );

  const FileView = ({ resource }: ViewProps<"file">) => (
    <div data-testid={`file-${resource.path}`}>
      <div
        data-testid={`scroll-${resource.path}`}
        data-slot="scroll-area-viewport"
        style={{ height: 100, overflowY: "auto" }}
      >
        <div style={{ height: 800 }}>{resource.path}</div>
      </div>
    </div>
  );

  return createViewRegistry([
    defineViewManifest({
      kind: "conversation",
      domain: "conversation",
      title: (ref) => ref.conversationId,
      icon: ChatCircle,
      containers: ["navigation", "activity", "resources", "focus"],
      identityKey: resourceRefIdentityKey,
      persistenceKey: resourceRefIdentityKey,
      keepAlive: true,
      load: async () => ({ default: ConversationView }),
      defaultEnabled: true,
      disableable: true,
    }),
    defineViewManifest({
      kind: "terminal",
      domain: "environment",
      title: (ref) => ref.terminalId,
      icon: TerminalWindow,
      containers: ["resources", "focus"],
      identityKey: resourceRefIdentityKey,
      persistenceKey: resourceRefIdentityKey,
      keepAlive: true,
      load: async () => ({ default: TerminalView }),
      defaultEnabled: true,
      disableable: true,
    }),
    defineViewManifest({
      kind: "preview",
      domain: "environment",
      title: (ref) => ref.sessionId,
      icon: Globe,
      containers: ["resources", "focus"],
      identityKey: resourceRefIdentityKey,
      persistenceKey: resourceRefIdentityKey,
      keepAlive: true,
      load: async () => ({ default: PreviewView }),
      defaultEnabled: true,
      disableable: true,
    }),
    defineViewManifest({
      kind: "file",
      domain: "files",
      title: (ref) => ref.path,
      icon: File,
      containers: ["resources", "focus"],
      identityKey: resourceRefIdentityKey,
      persistenceKey: resourceRefIdentityKey,
      keepAlive: true,
      load: async () => ({ default: FileView }),
      defaultEnabled: true,
      disableable: true,
    }),
  ]);
}

function HostHarness({
  snapshot,
  controller,
  registry,
  now,
  onEnableKind = () => {},
}: {
  readonly snapshot: SpaceStoreSnapshot;
  readonly controller: KeepAliveController;
  readonly registry: ReturnType<typeof buildRegistry>;
  readonly now?: () => number;
  readonly onEnableKind?: (kind: ResourceRefKind) => void;
}) {
  const [navOutlet, setNavOutlet] = useState<HTMLDivElement | null>(null);
  const [resOutlet, setResOutlet] = useState<HTMLDivElement | null>(null);
  const retainedKeepAliveKeys = useRetainedKeepAliveKeys(
    snapshot,
    registry,
    null,
    now ? { now } : undefined,
  );
  const firstPane = resourcePanes(snapshot.effectiveLayout.resources)[0];
  const resourceSlot = firstPane
    ? resourceOutletSlot(0, firstPane.id)
    : resourceOutletSlot(0, DEFAULT_RESOURCES_PANE_ID);
  const outlets = new Map<LayoutOutletSlot, HTMLElement | null>([
    ["navigation", navOutlet],
    [resourceSlot, resOutlet],
  ]);
  const placements = resolveKeepAlivePlacements({
    snapshot,
    anchorViewRef: null,
    activeActivityView: null,
    outlets,
    effectivePresentation: "dock",
    retainedKeepAliveKeys,
  });

  return (
    <div style={{ width: 800, height: 600 }}>
      <div ref={setNavOutlet} style={{ width: 400, height: 300 }} />
      <div ref={setResOutlet} style={{ width: 400, height: 300 }} />
      <KeepAliveViewHost
        controller={controller}
        placements={placements}
        registry={registry}
        viewAvailabilityOverrides={snapshot.viewAvailabilityOverrides}
        onEnableKind={onEnableKind}
      />
    </div>
  );
}

const convView = (id: string) =>
  createViewRef({
    kind: "conversation",
    conversationId: ConversationId.make(id),
    presentation: "timeline",
  });
const termView = (terminalId: string) => createViewRef({ kind: "terminal", terminalId });
const previewView = (sessionId: string) => createViewRef({ kind: "preview", sessionId });
const fileView = (path: string) =>
  createViewRef({ kind: "file", projectId: ProjectId.make("proj-1"), path });

async function preloadAllViews(registry: ReturnType<typeof buildRegistry>) {
  await Promise.all([
    registry.loadView("conversation"),
    registry.loadView("terminal"),
    registry.loadView("preview"),
    registry.loadView("file"),
  ]);
}

function activatePaneResource(store: ReturnType<typeof createSpaceStore>, view: ViewRef) {
  store.updateSavedLayout((layout) => {
    const existingPane = resourcePanes(layout.resources)[0];
    const existingViews = existingPane?.views ?? [];
    const nextViews = existingViews.some((entry) => entry.identityKey === view.identityKey)
      ? existingViews
      : [...existingViews, view];
    return {
      ...layout,
      resources: {
        ...layout.resources,
        collapsed: false,
        root: {
          kind: "pane",
          id: DEFAULT_RESOURCES_PANE_ID,
          views: nextViews,
          activeKey: view.identityKey,
        },
      },
    };
  });
}

it("enforces bounded per-kind hidden-warm LRU limits (3 conversations, 2 terminals, 1 preview)", async () => {
  const registry = buildRegistry();
  await preloadAllViews(registry);
  const store = createSpaceStore({ storage: null });
  const controller = createKeepAliveController();

  try {
    const c1 = convView("c1");
    const c2 = convView("c2");
    const c3 = convView("c3");
    const c4 = convView("c4");
    const c5 = convView("c5");
    await act(() => activatePaneResource(store, c1));
    await using screen = await render(
      <HostHarness snapshot={store.getSnapshot()} controller={controller} registry={registry} />,
      { router: false },
    );

    const rerenderLatest = () =>
      screen.rerender(
        <HostHarness snapshot={store.getSnapshot()} controller={controller} registry={registry} />,
      );

    for (const view of [c2, c3, c4, c5]) {
      await act(() => activatePaneResource(store, view));
      await rerenderLatest();
    }

    // c5 visible; c2, c3, c4 hidden-warm (3 max); c1 evicted -> unmounted-snapshotted.
    expect(controller.getLifecycleState?.(c5.identityKey)).toBe("visible");
    expect(controller.getLifecycleState?.(c2.identityKey)).toBe("hidden-warm");
    expect(controller.getLifecycleState?.(c3.identityKey)).toBe("hidden-warm");
    expect(controller.getLifecycleState?.(c4.identityKey)).toBe("hidden-warm");
    expect(controller.getLifecycleState?.(c1.identityKey)).toBe("unmounted-snapshotted");

    const t1 = termView("t1");
    const t2 = termView("t2");
    const t3 = termView("t3");
    const t4 = termView("t4");
    for (const view of [t1, t2, t3, t4]) {
      await act(() => activatePaneResource(store, view));
      await rerenderLatest();
    }
    expect(controller.getLifecycleState?.(t4.identityKey)).toBe("visible");
    expect(controller.getLifecycleState?.(t2.identityKey)).toBe("hidden-warm");
    expect(controller.getLifecycleState?.(t3.identityKey)).toBe("hidden-warm");
    expect(controller.getLifecycleState?.(t1.identityKey)).toBe("unmounted-snapshotted");

    const p1 = previewView("p1");
    const p2 = previewView("p2");
    const p3 = previewView("p3");
    for (const view of [p1, p2, p3]) {
      await act(() => activatePaneResource(store, view));
      await rerenderLatest();
    }
    expect(controller.getLifecycleState?.(p3.identityKey)).toBe("visible");
    expect(controller.getLifecycleState?.(p2.identityKey)).toBe("hidden-warm");
    expect(controller.getLifecycleState?.(p1.identityKey)).toBe("unmounted-snapshotted");
  } finally {
    store.dispose();
  }
});

it("expires idle hidden-warm views after 5m TTL, uses content-visibility: hidden without TreeWalker, and restores unmounted scroll snapshots", async () => {
  const registry = buildRegistry();
  await preloadAllViews(registry);
  const store = createSpaceStore({
    storage: null,
  });
  const controller = createKeepAliveController();
  const walkerSpy = vi.spyOn(document, "createTreeWalker");

  let fakeNow = 10_000;

  try {
    const f1 = fileView("f1.ts");
    const f2 = fileView("f2.ts");
    const f3 = fileView("f3.ts");
    const f4 = fileView("f4.ts");

    await act(() => activatePaneResource(store, f1));
    await using screen = await render(
      <HostHarness
        snapshot={store.getSnapshot()}
        controller={controller}
        registry={registry}
        now={() => fakeNow}
      />,
      { router: false },
    );

    const rerenderAtNow = async () => {
      await screen.rerender(
        <HostHarness
          snapshot={store.getSnapshot()}
          controller={controller}
          registry={registry}
          now={() => fakeNow}
        />,
      );
    };

    const scrollF1 = screen.getByTestId("scroll-f1.ts").element() as HTMLElement;
    scrollF1.scrollTop = 180;

    // Switch to f2 so f1 parks in hidden-warm with content-visibility: hidden and 0x0 parking box.
    await act(() => activatePaneResource(store, f2));
    await rerenderAtNow();

    expect(controller.getLifecycleState?.(f1.identityKey)).toBe("hidden-warm");
    const f1Portal = scrollF1.closest<HTMLElement>("[data-ex-keepalive-portal]")!;
    expect(f1Portal.style.contentVisibility).toBe("hidden");
    const parking = document.querySelector<HTMLElement>("[data-ex-keepalive-parking]")!;
    expect(parking.inert).toBe(true);
    expect(parking.getBoundingClientRect().width).toBe(0);
    expect(parking.getBoundingClientRect().height).toBe(0);

    // Just before 5 minutes, f1 stays hidden-warm.
    fakeNow += KEEP_ALIVE_IDLE_TTL_MS - 1;
    await act(() => activatePaneResource(store, f3));
    await rerenderAtNow();
    expect(controller.getLifecycleState?.(f1.identityKey)).toBe("hidden-warm");

    // Reaching 5 minutes expires f1 -> unmounted-snapshotted while preserving scroll snapshot.
    fakeNow += 1;
    await rerenderAtNow();
    await vi.waitFor(() => {
      expect(controller.getLifecycleState?.(f1.identityKey)).toBe("unmounted-snapshotted");
    });
    expect(controller.getScrollSnapshot?.(f1.identityKey)).toEqual([
      { target: "testid:scroll-f1.ts", top: 180, left: 0 },
    ]);

    // Flagging background-alive reflects client-runtime ownership while unmounted.
    controller.setBackgroundAliveKeys?.(new Set([f1.identityKey]));
    expect(controller.getLifecycleState?.(f1.identityKey)).toBe("background-alive");
    controller.setBackgroundAliveKeys?.(new Set());

    // Evict past default cap 2 as well, then reopen f1: fresh portal restores scrollTop = 180!
    await act(() => activatePaneResource(store, f4));
    await rerenderAtNow();
    await act(() => activatePaneResource(store, f1));
    await rerenderAtNow();

    const remountedScroll = screen.getByTestId("scroll-f1.ts").element() as HTMLElement;
    expect(remountedScroll).not.toBe(scrollF1);
    await expect.poll(() => remountedScroll.scrollTop).toBe(180);
    const remountedPortal = remountedScroll.closest<HTMLElement>("[data-ex-keepalive-portal]")!;
    expect(remountedPortal.style.contentVisibility).toBe("");
    expect(controller.getLifecycleState?.(f1.identityKey)).toBe("visible");
    expect(walkerSpy).not.toHaveBeenCalled();
  } finally {
    walkerSpy.mockRestore();
    store.dispose();
  }
});

it("restores keyed scrollers after a reordered remount when overflow becomes available", async () => {
  const controller = createKeepAliveController();
  const host = document.createElement("div");
  const outlet = document.createElement("div");
  outlet.style.cssText = "width:320px;height:240px";
  const parking = document.createElement("div");
  host.append(outlet, parking);
  document.body.append(host);
  controller.setParkingHost(parking);
  const portal = document.createElement("div");
  const makeScroller = (key: string, width: number) => {
    const el = document.createElement("div");
    el.dataset.exScrollKey = key;
    el.dataset.slot = "scroll-area-viewport";
    el.dataset.testid = "repeated";
    el.style.cssText = "width:100px;height:80px;overflow:auto";
    const body = document.createElement("div");
    body.style.cssText = `width:${width}px;height:400px`;
    el.append(body);
    return el;
  };
  const key = "nested-scrollers";
  try {
    const first = makeScroller("first", 500);
    const second = makeScroller("second", 500);
    portal.append(first, second);
    controller.registerPortal(key, portal);
    controller.moveToOutlet(key, outlet);
    first.scrollTop = 65;
    second.scrollTop = 90;
    second.scrollLeft = 180;
    controller.moveToOutlet(key, null);
    portal.replaceChildren();
    controller.moveToOutlet(key, outlet);

    // Fixed-size outlet and portal can remain unchanged while lazy content arrives.
    const firstNext = makeScroller("first", 500);
    const secondNext = makeScroller("second", 100);
    portal.append(secondNext, firstNext);
    await expect.poll(() => firstNext.scrollTop).toBe(65);
    expect(firstNext.scrollLeft).toBe(0);
    expect(secondNext.scrollLeft).toBeLessThan(180);

    // A new scroll in a different restored target must not discard the pending one.
    firstNext.scrollTop = 85;
    firstNext.dispatchEvent(new Event("scroll"));
    secondNext.firstElementChild!.setAttribute("style", "width:500px;height:400px");
    await expect.poll(() => secondNext.scrollLeft).toBe(180);
    expect(secondNext.scrollTop).toBe(90);
    expect(firstNext.scrollTop).toBe(85);
  } finally {
    controller.unregisterPortal(key);
    host.remove();
  }
});

it("hands the activity outlet over before measuring the incoming virtual view", () => {
  const controller = createKeepAliveController();
  const host = document.createElement("div");
  const outlet = document.createElement("div");
  outlet.style.cssText = "display:flex;flex-direction:column;width:320px;height:240px";
  const parking = document.createElement("div");
  parking.hidden = true;
  host.append(outlet, parking);
  document.body.append(host);
  controller.setParkingHost(parking);
  const makeView = () => {
    const portal = document.createElement("div");
    portal.style.cssText = "flex:1 1 0;min-height:0;overflow:auto";
    portal.dataset.exScrollKey = "main";
    const content = document.createElement("div");
    content.style.height = "3000px";
    portal.append(content);
    return portal;
  };
  const outgoing = makeView();
  const incoming = makeView();
  try {
    controller.registerPortal("outgoing", outgoing);
    controller.registerPortal("incoming", incoming);
    controller.moveToOutlet("outgoing", outlet);
    outgoing.scrollTop = 900;
    expect(outgoing.scrollTop).toBe(900);

    // Incoming layout effects can precede the old view's parking effect.
    controller.moveToOutlet("incoming", outlet);
    expect([...outlet.children]).toEqual([incoming]);
    expect(outgoing.parentElement).toBe(parking);
    incoming.scrollTop = 1400;

    controller.moveToOutlet("outgoing", outlet);
    expect([...outlet.children]).toEqual([outgoing]);
    expect(outgoing.scrollTop).toBe(900);
    controller.moveToOutlet("incoming", outlet);
    expect(incoming.scrollTop).toBe(1400);
  } finally {
    controller.unregisterPortal("outgoing");
    controller.unregisterPortal("incoming");
    host.remove();
  }
});
