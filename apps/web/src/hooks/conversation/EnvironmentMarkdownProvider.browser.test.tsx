import { MISSING_FILE_ACCESS_MESSAGE } from "@exodus/client-runtime/content";
import { AuthOrchestrationOperateScope, type AuthEnvironmentScope } from "@exodus/contracts/access";
import { EnvironmentId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { EditorId, ThreadPullRequestLink } from "@exodus/contracts/workspace";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import type { AssetUrlState } from "~/assets/assetUrls";
import { ToastProvider, toastManager } from "~/components/ui/toast";
import { ProposedPlanCard } from "~/domains/conversation/rows/ProposedPlanCard";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { useRightPanelStore } from "~/rightPanelStore";

import { EnvironmentHtmlRenderFrame } from "./EnvironmentDocumentFrames";
import { EnvironmentMarkdownProvider } from "./EnvironmentMarkdownProvider";
import { EnvironmentTimelineRowsBridge } from "./EnvironmentTimelineRowsBridge";

const state = vi.hoisted(() => ({
  allowed: true,
  listeners: new Set<() => void>(),
  openEditor: vi.fn(),
  writeFile: vi.fn(),
  refreshAssetUrl: vi.fn(),
  link: vi.fn(),
  unlink: vi.fn(),
  search: vi.fn(),
  choose: vi.fn(),
  openFile: vi.fn(),
  openExternal: vi.fn(),
  copy: vi.fn(),
  assetUrlState: null as AssetUrlState | null,
  longLivedAssetUrl: { _tag: "Success" as const, url: "https://asset.example/report-1.html" },
  pullRequests: [] as ThreadPullRequestLink[],
}));

vi.mock(import("~/state/use-atom-query-runner"), async (original) => ({
  ...(await original()),
  useAtomQueryRunner: (() => state.search) as never,
}));
vi.mock(import("~/state/projects"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  return {
    ...actual,
    projectEnvironment: {
      ...actual.projectEnvironment,
      writeFile: { ...actual.projectEnvironment.writeFile, permissionAtom: () => allowed },
    },
  };
});
vi.mock(import("~/state/use-atom-command"), async (original) => {
  const { threadEnvironment } = await import("~/state/threads");
  const { projectEnvironment } = await import("~/state/projects");
  return {
    ...(await original()),
    useAtomCommand: ((command: unknown) =>
      command === projectEnvironment.writeFile
        ? state.writeFile
        : command === threadEnvironment.linkPullRequest
          ? state.link
          : command === threadEnvironment.unlinkPullRequest
            ? state.unlink
            : state.openEditor) as never,
  };
});
vi.mock(import("~/state/session"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const readEnvironmentScope = (id: EnvironmentId | null, scope: AuthEnvironmentScope) =>
    id !== null &&
    (scope !== AuthOrchestrationOperateScope || id !== threadRef.environmentId || state.allowed);
  return {
    ...(await original()),
    readEnvironmentScope,
    useEnvironmentScope: (id: EnvironmentId | null, scope: AuthEnvironmentScope) =>
      useSyncExternalStore(
        (listener) => {
          state.listeners.add(listener);
          return () => state.listeners.delete(listener);
        },
        () => readEnvironmentScope(id, scope),
      ),
  };
});
vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const config = Atom.make(() => serverConfig);
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: (() => config) as never },
    environmentServerConfigsAtom: Atom.make(
      () => new Map([[threadRef.environmentId, serverConfig]]),
    ) as never,
  };
});
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  readThreadShell: (() => ({ pullRequests: state.pullRequests })) as never,
  useProjects: (() => [{ id: projectId, environmentId: threadRef.environmentId }]) as never,
}));
vi.mock(import("~/remoteOpen"), async (original) => ({
  ...(await original()),
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }) as never,
}));
vi.mock(import("~/hooks/useLocalStorage"), async (original) => ({
  ...(await original()),
  useLocalStorage: (() => ["vscode", vi.fn()]) as never,
  getLocalStorageItem: (() => "vscode") as never,
}));
vi.mock(import("~/localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: () =>
    ({
      contextMenu: { show: state.choose },
      shell: { openExternal: state.openExternal },
    }) as never,
}));
vi.mock(import("~/assets/assetUrls"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAssetUrlRefresh: () => state.refreshAssetUrl,
    useAssetUrlState: (...args: Parameters<typeof actual.useAssetUrlState>) => {
      const real = actual.useAssetUrlState(...args);
      return state.assetUrlState ?? real;
    },
  };
});
vi.mock(import("~/assets/longLivedAssetUrls"), async (original) => ({
  ...(await original()),
  useLongLivedAssetUrl: () => state.longLivedAssetUrl as never,
}));

const threadRef = {
  environmentId: EnvironmentId.make("selected"),
  threadId: ThreadId.make("thread"),
};
const projectId = ProjectId.make("project");
const linkedPullRequest: ThreadPullRequestLink = {
  host: "github.com",
  repository: "example/repo",
  number: 42,
  url: "https://github.com/example/repo/pull/42",
  source: "manual",
  linkedAt: "2026-09-08T00:00:00.000Z",
  snapshot: null,
  stack: null,
};
const serverConfig = {
  availableEditors: ["vscode", "file-manager"] as readonly EditorId[],
  shellRevealInFileManager: true,
  shellRevealInFileManagerKind: "xdg-open",
  environment: { platform: { os: "linux" }, capabilities: {} },
};

function setup() {
  using stack = new DisposableStack();
  state.allowed = true;
  state.listeners.clear();
  state.pullRequests = [];
  state.assetUrlState = null;
  state.longLivedAssetUrl = { _tag: "Success", url: "https://asset.example/report-1.html" };
  state.writeFile.mockReset();
  state.refreshAssetUrl.mockReset();
  state.openEditor.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.link.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.unlink.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.search.mockReset().mockResolvedValue(AsyncResult.success({ entries: [] }));
  state.choose.mockReset().mockResolvedValue(null);
  state.openFile.mockReset();
  state.openExternal.mockReset().mockResolvedValue(undefined);
  state.copy.mockReset().mockResolvedValue(undefined);
  const { openFile } = useRightPanelStore.getState();
  useRightPanelStore.setState({ openFile: state.openFile });
  stack.defer(() => useRightPanelStore.setState({ openFile }));
  stack.use(vi.spyOn(navigator.clipboard, "writeText").mockImplementation(state.copy));
  stack.use(
    vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      const item = items[0]!;
      await state.copy(await (await item.getType("text/plain")).text());
    }),
  );
  return stack.move();
}

async function renderMarkdown(text: string) {
  const screen = await render(
    <EnvironmentMarkdownProvider>
      <ChatMarkdown cwd="/work" threadRef={threadRef} text={text} />
    </EnvironmentMarkdownProvider>,
  );
  const anchor = () => screen.container.querySelector("a")!;
  return Object.assign(screen, {
    anchor,
    openContextMenu: () =>
      act(async () => {
        anchor().dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 10,
            clientY: 10,
          }),
        );
      }),
  });
}

function offeredActions() {
  return state.choose.mock.lastCall![0].map((item: { id: string }) => item.id);
}

async function setAllowed(allowed: boolean) {
  await act(async () => {
    state.allowed = allowed;
    for (const listener of state.listeners) listener();
  });
}

it("removes host actions after revocation while keeping file preview and copying", async () => {
  using _setup = setup();
  await using screen = await renderMarkdown("[Readme](docs/readme.md)");
  await screen.openContextMenu();
  expect(offeredActions()).toEqual(["open", "reveal", "copy-relative", "copy-full"]);
  await setAllowed(false);
  state.choose.mockResolvedValue("copy-full");
  await screen.openContextMenu();
  expect(offeredActions()).toEqual(["copy-relative", "copy-full"]);
  await vi.waitFor(() => expect(state.copy).toHaveBeenCalledWith("/work/docs/readme.md"));
  await act(async () => screen.anchor().click());
  expect(state.openFile).toHaveBeenCalledWith(threadRef, "docs/readme.md", undefined);
  expect(state.openEditor).not.toHaveBeenCalled();
});

it.each(["[Docs](https://example.com/docs)", "[Readme](docs/readme.md)"])(
  "tells the native menu for %s whether the keyboard opened it",
  async (text) => {
    using _setup = setup();
    await using screen = await renderMarkdown(text);
    screen.anchor().focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await vi.waitFor(() => expect(state.choose.mock.lastCall?.[2]).toBe("keyboard"));
    await userEvent.click(screen.anchor(), { button: "right" });
    await vi.waitFor(() => expect(state.choose.mock.lastCall?.[2]).toBe("mouse"));
  },
);

it("does not launch an editor after revocation during a native context menu", async () => {
  using _setup = setup();
  let choose: (action: string) => void = () => {
    throw new Error("Menu not opened");
  };
  state.choose.mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        choose = resolve;
      }),
  );
  await using screen = await renderMarkdown("[Readme](docs/readme.md)");
  await screen.openContextMenu();
  expect(offeredActions()).toContain("open");
  await act(async () => {
    state.allowed = false;
    choose("open");
  });
  expect(state.openEditor).not.toHaveBeenCalled();
});

it("does not reveal a file after revocation during its workspace lookup", async () => {
  using _setup = setup();
  let finishLookup: () => void = () => {
    throw new Error("Lookup not started");
  };
  state.search.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishLookup = () => resolve(AsyncResult.success({ entries: [] }));
      }),
  );
  state.choose.mockResolvedValue("reveal");
  await using screen = await renderMarkdown("[Readme](readme.md)");
  await screen.openContextMenu();
  expect(state.search).toHaveBeenCalledOnce();
  await act(async () => {
    state.allowed = false;
    finishLookup();
  });
  expect(state.openEditor).not.toHaveBeenCalled();
});

it.each(["link-to-thread", "unlink-from-thread"])(
  "rechecks %s after a native context menu returns",
  async (action) => {
    using _setup = setup();
    state.pullRequests = action === "unlink-from-thread" ? [linkedPullRequest] : [];
    const command = action === "link-to-thread" ? state.link : state.unlink;
    let choose: (action: string) => void = () => {
      throw new Error("Menu not opened");
    };
    state.choose.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          choose = resolve;
        }),
    );
    await using screen = await renderMarkdown(`[Review](${linkedPullRequest.url})`);
    await screen.openContextMenu();
    expect(offeredActions()).toContain(action);
    await act(async () => {
      state.allowed = false;
      choose(action);
    });
    expect(command).not.toHaveBeenCalled();

    await setAllowed(true);
    state.choose.mockResolvedValue(action);
    await screen.openContextMenu();
    await vi.waitFor(() =>
      expect(command).toHaveBeenCalledExactlyOnceWith({
        environmentId: threadRef.environmentId,
        input: expect.objectContaining({
          threadId: threadRef.threadId,
          repository: "example/repo",
          number: 42,
        }),
      }),
    );
  },
);

it("keeps EnvironmentHtmlRenderFrame pinned to the first signed URL across renewals", async () => {
  using _setup = setup();
  const htmlRender = {
    attachmentId: "report-1",
    title: "Revenue report",
    width: 640,
    height: 360,
  };
  await using screen = await render(
    <EnvironmentMarkdownProvider>
      <EnvironmentHtmlRenderFrame
        environmentId={threadRef.environmentId}
        htmlRender={htmlRender}
        threadRef={threadRef}
      />
    </EnvironmentMarkdownProvider>,
  );

  const iframe = screen.container.querySelector("iframe")!;
  expect(iframe.getAttribute("src")?.split("#", 1)[0]).toBe("https://asset.example/report-1.html");

  state.longLivedAssetUrl = { _tag: "Success", url: "https://asset.example/report-2.html" };
  await screen.rerender(
    <EnvironmentMarkdownProvider>
      <EnvironmentHtmlRenderFrame
        environmentId={threadRef.environmentId}
        htmlRender={htmlRender}
        threadRef={threadRef}
      />
    </EnvironmentMarkdownProvider>,
  );
  expect(iframe.getAttribute("src")?.split("#", 1)[0]).toBe("https://asset.example/report-1.html");
});

it("sends HTML expansion and plan save failures to the legacy toast provider", async () => {
  using _setup = setup();
  using notify = vi.spyOn(toastManager, "add");
  state.refreshAssetUrl.mockResolvedValue(null);
  state.writeFile.mockResolvedValue(AsyncResult.fail(new Error("Workspace is read-only")));
  const noop = () => {};
  await using screen = await render(
    <ToastProvider>
      <EnvironmentMarkdownProvider>
        <EnvironmentHtmlRenderFrame
          environmentId={threadRef.environmentId}
          htmlRender={{ attachmentId: "unavailable", title: "Preview", height: 95 }}
        />
        <EnvironmentTimelineRowsBridge
          sharedState={{
            pendingApprovals: new Map(),
            respondingRequestIds: [],
            canOperateThread: true,
            onRespondToApproval: undefined,
            citationRequest: null,
            onReplyToResponse: undefined,
            listRef: { current: null },
            timestampFormat: "locale",
            routeThreadKey: "thread",
            threadRef,
            markdownCwd: "/work",
            resolvedTheme: "light",
            workspaceRoot: "/work",
            skills: [],
            runs: [],
            activeThreadEnvironmentId: threadRef.environmentId,
            onRevertToTurnCount: noop,
            onUseArtifactTemplate: noop,
            onViewerFullscreenChange: noop,
            onRunShellCommand: undefined,
            findActive: false,
            onImageExpand: noop,
            onOpenToolDiff: undefined,
            onOpenTurnDiff: undefined,
            renderHtmlRender: undefined,
            turnItemSource: undefined,
            onOpenThread: noop,
            workflowOpening: null,
            onForkFromRun: undefined,
            onToggleTurnFold: noop,
            onToggleAttemptFold: noop,
            onFileOpen: noop,
            onFileDownload: noop,
            openPullRequest: noop,
            onToggleWorkGroup: noop,
            onToggleWorkEntry: noop,
            onCancelWorktreeSetup: null,
            retryableWorkspacePreparationRunIds: new Set(),
            onRetryWorkspacePreparation: null,
            onWorktreeSetupWorkLocally: null,
            onOpenWorktreeSetupTerminal: null,
            workGroupViewState: { scrollPositions: new Map(), expandedEntries: new Set() },
          }}
        >
          <ProposedPlanCard
            planMarkdown="# Review plan"
            environmentId={threadRef.environmentId}
            cwd="/work"
            workspaceRoot="/work"
          />
        </EnvironmentTimelineRowsBridge>
      </EnvironmentMarkdownProvider>
    </ToastProvider>,
  );

  await userEvent.click(screen.getByRole("button", { name: "Open full screen" }));
  await expect.element(page.getByText("Page unavailable")).toBeVisible();
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ type: "error", title: "Page unavailable" }),
  );

  await userEvent.click(screen.getByRole("button", { name: "Plan actions" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Save to workspace" }));
  await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
  await expect
    .poll(() => notify.mock.calls.at(-1)?.[0])
    .toMatchObject({
      type: "error",
      title: "Could not save plan",
      description: "Workspace is read-only",
    });
});

it("shows MISSING_FILE_ACCESS_MESSAGE when host image access is revoked", async () => {
  using _setup = setup();
  state.assetUrlState = { _tag: "Failure", reason: "missing-file-access" };
  await using screen = await render(
    <EnvironmentMarkdownProvider>
      <ChatMarkdown cwd="/work" threadRef={threadRef} text="![Shot](assets/shot.png)" />
    </EnvironmentMarkdownProvider>,
  );
  expect(screen.container.textContent).toContain(MISSING_FILE_ACCESS_MESSAGE);
});
