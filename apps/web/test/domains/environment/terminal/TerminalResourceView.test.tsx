// @effect-diagnostics nodeBuiltinImport:off - verifies terminal stylesheet token contract on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { AsyncResult } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  currentBindingKey,
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { KnownTerminalSession } from "@exodus/client-runtime/workspace";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  PositiveInt,
  ProjectId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { TerminalSurfaceConnection } from "~/domains/environment/terminal/KeepAliveTerminalSurface";
import {
  attachUserShellTerminal,
  resolveTerminalWorkspaceTarget,
  USER_TERMINAL_THREAD_ID,
} from "~/domains/environment/terminal/terminalSessionAdapter";
import TerminalResourceView, {
  ConnectedTerminalWorkspace,
} from "~/domains/environment/terminal/TerminalResourceView";

const mockHooks = vi.hoisted(() => ({
  environmentId: null as EnvironmentId | null,
  knownSessions: null as ReadonlyArray<KnownTerminalSession> | null,
  activeConversationId: null as string | null,
  domainState: null as DomainProjectionState | null,
  domainLoading: false,
  quietThreadShells: [] as ReadonlyArray<{
    readonly id: ThreadId;
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId | null;
    readonly worktreePath: string | null;
  }>,
  projects: [] as ReadonlyArray<{
    readonly id: ProjectId;
    readonly environmentId: EnvironmentId;
    readonly workspaceRoot: string;
    readonly name: string;
    readonly isScratch?: true;
  }>,
  homeResult: { _tag: "Initial" } as AsyncResult.AsyncResult<
    { readonly parentPath: string },
    never
  >,
  commandSpy: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
}));

vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  return {
    ...actual,
    useAtomValue: () => mockHooks.homeResult,
  };
});

vi.mock("~/state/environments", () => ({
  usePrimaryEnvironmentId: () => mockHooks.environmentId,
}));

vi.mock("~/state/terminalSessions", () => ({
  useKnownTerminalSessions: () => mockHooks.knownSessions,
  attachedTerminalSessionAtom: vi.fn(),
}));

vi.mock("~/state/exodus", () => ({
  useExodusDomainProjection: () => ({
    state: mockHooks.domainState ?? emptyDomainProjectionState,
    status: mockHooks.domainLoading ? ("loading" as const) : ("ready" as const),
    error: null,
  }),
}));

vi.mock("~/domains/interaction/target/useInteractionTarget", () => ({
  useActiveInteractionTarget: () =>
    mockHooks.activeConversationId ? { conversationId: mockHooks.activeConversationId } : null,
}));

vi.mock("~/state/entities", () => ({
  useProjects: () => mockHooks.projects,
  useQuietThreadShells: () => mockHooks.quietThreadShells,
}));

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: () => mockHooks.commandSpy,
}));

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

const resource = { kind: "terminal" as const, terminalId: "terminal-1" };

const noopConnect = (): TerminalSurfaceConnection => ({
  options: {
    onData() {},
    onBinary() {},
    onReply() {},
    onResize() {},
    onSelectionChange() {},
    beforeKey: () => false,
    onLinkActivate() {},
  },
  attach(_surface, onDispose) {
    onDispose(() => {});
  },
});

function renderSsr(element: React.ReactNode): string {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {element}
    </GTProvider>,
  );
}

describe("ConnectedTerminalWorkspace and TerminalResourceView", () => {
  it("renders connecting, live, exited, unavailable, and error states without title attributes", () => {
    const connectingHtml = renderSsr(
      <ConnectedTerminalWorkspace
        resource={resource}
        visible={true}
        status="connecting"
        label="Main shell"
        fontFamily="monospace"
        fontSize={13}
        connect={null}
      />,
    );
    expect(connectingHtml).toContain("Main shell");
    expect(connectingHtml).toContain("Connecting terminal");
    expect(connectingHtml).not.toMatch(/\stitle=/);

    const liveHtml = renderSsr(
      <ConnectedTerminalWorkspace
        resource={resource}
        visible={true}
        status="live"
        label="Build runner"
        shellLabel="exodus"
        fontFamily="monospace"
        fontSize={13}
        connect={noopConnect}
        onClear={() => {}}
        onTerminate={() => {}}
      />,
    );
    expect(liveHtml).toContain("Build runner");
    expect(liveHtml).toContain("exodus");
    expect(liveHtml).toContain("Live");
    expect(liveHtml).toContain("Clear");
    expect(liveHtml).toContain("Terminate session");
    expect(liveHtml).toContain('data-terminal-surface="terminal-1"');
    expect(liveHtml).not.toMatch(/\stitle=/);

    const exitedHtml = renderSsr(
      <ConnectedTerminalWorkspace
        resource={resource}
        visible={true}
        status="exited"
        label="Build runner"
        exitCode={137}
        fontFamily="monospace"
        fontSize={13}
        connect={noopConnect}
        onRestart={() => {}}
        onTerminate={() => {}}
      />,
    );
    expect(exitedHtml).toContain("Exited");
    expect(exitedHtml).toContain("137");
    expect(exitedHtml).toContain("Restart");
    expect(exitedHtml).not.toMatch(/\stitle=/);

    const shellDirectoryHtml = renderSsr(
      <ConnectedTerminalWorkspace
        resource={resource}
        visible={true}
        status="unavailable"
        unavailableReason="shell_directory"
        fontFamily="monospace"
        fontSize={13}
        connect={null}
      />,
    );
    expect(shellDirectoryHtml).toContain("The host could not open your home directory.");
    expect(shellDirectoryHtml).not.toContain("Attach a project folder");
    expect(shellDirectoryHtml).not.toContain("Workspace folder required");
    expect(shellDirectoryHtml).not.toContain('data-terminal-surface="terminal-1"');

    const errorHtml = renderSsr(
      <ConnectedTerminalWorkspace
        resource={resource}
        visible={true}
        status="error"
        errorMessage="Spawn failed (ENOENT)"
        fontFamily="monospace"
        fontSize={13}
        connect={null}
        onRestart={() => {}}
      />,
    );
    expect(errorHtml).toContain("Terminal error");
    expect(errorHtml).toContain("Spawn failed (ENOENT)");
    expect(errorHtml).toContain("Restart");
  });

  it("opens a user shell without a project and uses the project directory when one is bound", () => {
    const envId = EnvironmentId.make("env-1");
    const convId = ConversationId.make("conv-projectless");
    const botId = BotId.make("bot-1");
    const state: DomainProjectionState = {
      ...emptyDomainProjectionState,
      conversations: {
        [convId]: {
          kind: "main",
          conversationId: convId,
          botId,
          version: EntityVersion.make(1),
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      },
    };
    const projectlessResolution = resolveTerminalWorkspaceTarget({
      environmentId: envId,
      resource,
      knownSessions: [],
      domainState: state,
      domainLoading: false,
      activeConversationId: convId,
      quietThreadShells: [],
      projects: [],
    });
    expect(projectlessResolution).toEqual({
      kind: "user-shell",
      threadId: USER_TERMINAL_THREAD_ID,
      terminalId: "terminal-1",
      label: "Terminal 1",
    });
    expect(
      attachUserShellTerminal({
        threadId: USER_TERMINAL_THREAD_ID,
        terminalId: "terminal-1",
        label: "Terminal 1",
        directory: "/home/tester/",
      }),
    ).toMatchObject({
      kind: "resolved",
      cwd: "/home/tester",
      worktreePath: null,
    });
    expect(
      attachUserShellTerminal({
        threadId: USER_TERMINAL_THREAD_ID,
        terminalId: "terminal-1",
        label: "Terminal 1",
        directory: "/srv/exodus/.do-it",
      }),
    ).toMatchObject({ kind: "unavailable", reason: "shell_directory" });

    const projectId = ProjectId.make("proj-bound");
    const threadId = ThreadId.make("thread-bound");
    const bindingId = BindingId.make("bind-bound");
    const boundState: DomainProjectionState = {
      ...state,
      bindings: {
        [bindingId]: {
          bindingId,
          conversationId: convId,
          botId,
          kind: "bot_main",
          generation: PositiveInt.make(1),
          projectId,
          threadId,
          version: EntityVersion.make(1),
          status: "valid",
          invalidationReason: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      },
      currentBindings: {
        [currentBindingKey({ kind: "conversation", conversationId: convId })]: {
          scope: { kind: "conversation", conversationId: convId },
          bindingId,
          version: EntityVersion.make(1),
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      },
    };
    const boundResolution = resolveTerminalWorkspaceTarget({
      environmentId: envId,
      resource,
      knownSessions: [],
      domainState: boundState,
      domainLoading: false,
      activeConversationId: convId,
      quietThreadShells: [],
      projects: [
        {
          id: projectId,
          environmentId: envId,
          workspaceRoot: "/repo/exodus",
          title: "Exodus",
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    expect(boundResolution).toMatchObject({
      kind: "resolved",
      cwd: "/repo/exodus",
      threadId,
    });

    const scratchResolution = resolveTerminalWorkspaceTarget({
      environmentId: envId,
      resource,
      knownSessions: [],
      domainState: boundState,
      domainLoading: false,
      activeConversationId: convId,
      quietThreadShells: [],
      projects: [
        {
          id: projectId,
          environmentId: envId,
          workspaceRoot: "/srv/exodus/.do-it/scratch",
          title: "No project",
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          isScratch: true,
        },
      ],
    });
    expect(scratchResolution.kind).toBe("user-shell");
    expect(scratchResolution).not.toMatchObject({ cwd: "/srv/exodus/.do-it/scratch" });

    mockHooks.environmentId = envId;
    mockHooks.knownSessions = [];
    mockHooks.domainState = state;
    mockHooks.activeConversationId = convId;
    mockHooks.projects = [];
    mockHooks.homeResult = { _tag: "Initial" } as AsyncResult.AsyncResult<
      { readonly parentPath: string },
      never
    >;
    const defaultExportHtml = renderSsr(
      <TerminalResourceView resource={resource} container="resources" visible={true} />,
    );
    expect(defaultExportHtml).not.toContain("Workspace folder required");
    expect(defaultExportHtml).not.toContain("Attach a project folder");
    expect(defaultExportHtml).toContain("Connecting");
  });

  it("keeps terminal sources free of legacy imports, hardcoded colors, and manual memoization", () => {
    const dir = NodePath.resolve(
      NodePath.dirname(new URL(import.meta.url).pathname),
      "../../../../src/domains/environment/terminal",
    );
    const tsFiles = ["TerminalResourceView.tsx", "terminalSessionAdapter.ts", "terminalTheme.ts"];
    for (const file of tsFiles) {
      const source = NodeFS.readFileSync(NodePath.join(dir, file), "utf8");
      expect(source).not.toMatch(/~\/components\//);
      expect(source).not.toMatch(/~\/index\.css/);
      expect(source).not.toMatch(/(?:composerDraft|rightPanel|terminalUiState|uiState)Store/);
      expect(source).not.toMatch(/\buseMemo\b|\buseCallback\b/);
      expect(source).not.toMatch(/\stitle=/);
      expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }

    const css = NodeFS.readFileSync(NodePath.join(dir, "terminal-view.css"), "utf8");
    expect(css).toContain("--ex-");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(|\boklch\s*\(/);
  });
});
