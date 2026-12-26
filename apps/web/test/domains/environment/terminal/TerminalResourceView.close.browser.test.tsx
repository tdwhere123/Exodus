import {
  currentBindingKey,
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import {
  EMPTY_TERMINAL_BUFFER_STATE,
  EMPTY_TERMINAL_SESSION_STATE,
  combineTerminalSessionState,
  type KnownTerminalSession,
  type TerminalSessionState,
} from "@exodus/client-runtime/workspace";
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
import type { TerminalAttachInput, TerminalSummary } from "@exodus/contracts/workspace";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { useSyncExternalStore } from "react";

import { useMessages } from "gt-react";
import { defaultSpaceStore } from "~/space/spaceStore";
import { useWorkspaceViewOptions } from "~/shell/workspace/useExodusWorkspaceActions";
import { useSpaceViewCloseConfirmation } from "~/space/connected-panel/terminalCloseConfirmation";
import { registerConfirmTerminalCloseReader } from "~/environments/settings/confirmTerminalClosePreference";
import TerminalResourceView from "~/domains/environment/terminal/TerminalResourceView";
import { render } from "../../../render";

const ENV_ID = EnvironmentId.make("env-e25");
const THREAD_ID = ThreadId.make("thread-e25");
const PROJECT_ID = ProjectId.make("project-e25");
const BOT_ID = BotId.make("bot-e25");
const CONVERSATION_ID = ConversationId.make("conv-e25");
const BINDING_ID = BindingId.make("binding-e25");
const TERMINAL_ID = "terminal-e25";

const mocks = vi.hoisted(() => ({
  envId: "env-e25" as EnvironmentId,
  threadId: "thread-e25" as ThreadId,
  projectId: "project-e25" as ProjectId,
  activeTarget: { conversationId: "conv-e25" as ConversationId },
  projects: [
    {
      id: "project-e25" as ProjectId,
      environmentId: "env-e25" as EnvironmentId,
      workspaceRoot: "/tmp/proj-e25",
      name: "proj-e25",
    },
  ],
  quietThreadShells: [
    {
      id: "thread-e25" as ThreadId,
      environmentId: "env-e25" as EnvironmentId,
      projectId: "project-e25" as ProjectId,
      worktreePath: null,
    },
  ],
  openToken: Symbol("terminal.open"),
  closeToken: Symbol("terminal.close"),
  noopToken: Symbol("terminal.noop"),
  knownSessions: [] as ReadonlyArray<KnownTerminalSession> | null,
  openSpy: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
  closeSpy: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
  noopSpy: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
  attachAtomCalls: [] as Array<TerminalAttachInput>,
  sessionState: null as TerminalSessionState | null,
  domainProjection: {
    state: null as DomainProjectionState | null,
    status: "ready" as const,
    error: null,
  },
  getSessionAtom: null as null | (() => Atom.Atom<TerminalSessionState>),
}));

const sessionAtom = Atom.make(() => mocks.sessionState ?? EMPTY_TERMINAL_SESSION_STATE);
mocks.getSessionAtom = () => sessionAtom;

vi.mock("~/environments/environments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/environments")>();
  return {
    ...actual,
    usePrimaryEnvironmentId: () => mocks.envId,
    readPrimaryEnvironmentId: () => mocks.envId,
  };
});

vi.mock("~/environments/workspace/terminalSessions", () => ({
  USER_TERMINAL_THREAD_ID: "user-shell" as ThreadId,
  terminalEnvironment: {
    open: mocks.openToken,
    close: mocks.closeToken,
    write: mocks.noopToken,
    resize: mocks.noopToken,
    clear: mocks.noopToken,
    observe: mocks.noopToken,
    observeSnapshot: mocks.noopToken,
  },
  useKnownTerminalSessions: () => mocks.knownSessions,
  attachedTerminalSessionAtom: (
    _envId: EnvironmentId | null,
    input: TerminalAttachInput | null,
  ) => {
    if (input !== null) mocks.attachAtomCalls.push(input);
    return mocks.getSessionAtom!();
  },
}));

vi.mock("~/environments/exodus", () => ({
  useExodusDomainProjection: () => mocks.domainProjection,
}));

vi.mock("~/domains/interaction/target/useInteractionTarget", () => ({
  useActiveInteractionTarget: () => mocks.activeTarget,
}));

vi.mock("~/environments/entities", () => ({
  useProjects: () => mocks.projects,
  useQuietThreadShells: () => mocks.quietThreadShells,
}));

vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: (token: unknown) => {
    if (token === mocks.closeToken) return mocks.closeSpy;
    if (token === mocks.openToken) return mocks.openSpy;
    return mocks.noopSpy;
  },
  useAtomQueryRunner: () => mocks.noopSpy,
}));

function makeDomainState(): DomainProjectionState {
  const scope = { kind: "conversation" as const, conversationId: CONVERSATION_ID };
  return {
    ...emptyDomainProjectionState,
    conversations: {
      [CONVERSATION_ID]: {
        conversationId: CONVERSATION_ID,
        kind: "main",
        botId: BOT_ID,
        createdAt: "2026-12-23T00:00:00.000Z",
        updatedAt: "2026-12-23T00:00:00.000Z",
        version: EntityVersion.make(1),
      },
    },
    bindings: {
      [BINDING_ID]: {
        bindingId: BINDING_ID,
        conversationId: CONVERSATION_ID,
        botId: BOT_ID,
        threadId: THREAD_ID,
        projectId: PROJECT_ID,
        kind: "bot_main",
        generation: PositiveInt.make(1),
        status: "valid",
        invalidationReason: null,
        createdAt: "2026-12-23T00:00:00.000Z",
        updatedAt: "2026-12-23T00:00:00.000Z",
        version: EntityVersion.make(1),
      },
    },
    currentBindings: {
      [currentBindingKey(scope)]: {
        scope,
        bindingId: BINDING_ID,
        updatedAt: "2026-12-23T00:00:00.000Z",
        version: EntityVersion.make(1),
      },
    },
  };
}

function makeLiveKnownSession(): KnownTerminalSession {
  const summary: TerminalSummary = {
    threadId: THREAD_ID,
    terminalId: TERMINAL_ID,
    label: "Terminal 1",
    cwd: "/tmp/proj-e25",
    worktreePath: null,
    status: "running",
    pid: 12345,
    processGeneration: "observed-pty",
    exitCode: null,
    exitSignal: null,
    hasRunningSubprocess: false,
    updatedAt: "2026-12-23T00:00:00.000Z",
  };
  return {
    target: { environmentId: ENV_ID, threadId: THREAD_ID, terminalId: TERMINAL_ID },
    state: combineTerminalSessionState(summary, EMPTY_TERMINAL_BUFFER_STATE),
  };
}

function resetMocks() {
  mocks.openSpy.mockClear();
  mocks.closeSpy.mockClear();
  mocks.noopSpy.mockClear();
  mocks.attachAtomCalls = [];
  mocks.domainProjection.state = makeDomainState();
  const live = makeLiveKnownSession();
  mocks.knownSessions = [live];
  mocks.sessionState = {
    ...live.state,
    status: "running",
    version: 1,
    error: null,
  };
}

function WorkspaceCloseHarness(props: {
  readonly onReady?: (api: {
    readonly isTerminalActive: (id: string) => boolean;
    readonly requestCloseTab: (identityKey: string, expectedRevision?: number) => boolean;
  }) => void;
}) {
  const translate = useMessages();
  const space = useSyncExternalStore(
    defaultSpaceStore.subscribe,
    defaultSpaceStore.getSnapshot,
    defaultSpaceStore.getSnapshot,
  );
  const options = useWorkspaceViewOptions({
    activeConversationId: CONVERSATION_ID,
    domainState: mocks.domainProjection.state,
    environmentId: ENV_ID,
    threadId: THREAD_ID,
    projectId: PROJECT_ID,
    space,
    onOpenResource: () => {},
  });
  const closeConfirm = useSpaceViewCloseConfirmation({
    store: defaultSpaceStore,
    freeformDocking: options.freeformDocking,
    translate,
  });
  props.onReady?.({
    isTerminalActive: (id) => options.freeformDocking.isTerminalActive?.(id) ?? true,
    requestCloseTab: (identityKey, expectedRevision) =>
      closeConfirm.requestCloseViews("resources", identityKey, 0, expectedRevision),
  });
  return <div data-testid="workspace-harness">{closeConfirm.dialog}</div>;
}

describe("E25 terminal close and terminate regressions", () => {
  it("sends the observed PTY generation with a toolbar interrupt", async () => {
    resetMocks();
    await using screen = await render(
      <TerminalResourceView
        container="resources"
        resource={{ kind: "terminal", terminalId: TERMINAL_ID }}
        visible={true}
      />,
    );
    await screen.getByRole("region", { name: /Terminal 1/ }).click({ button: "right" });
    await screen.getByRole("menuitem", { name: "Interrupt terminal process" }).click();
    expect(mocks.noopSpy).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: {
        threadId: THREAD_ID,
        terminalId: TERMINAL_ID,
        data: "\u0003",
        binary: true,
        expectedProcessGeneration: "observed-pty",
      },
    });
    expect(mocks.closeSpy).not.toHaveBeenCalled();
  });
  it("does not respawn a new shell via terminal.attach after Terminate session removes metadata, and allows explicit Restart", async () => {
    resetMocks();
    const resource = { kind: "terminal" as const, terminalId: TERMINAL_ID };
    await using screen = await render(
      <TerminalResourceView container="resources" resource={resource} visible={true} />,
    );

    const region = screen.getByRole("region", { name: /Terminal 1/ });
    await expect.element(region).toBeInTheDocument();

    // Open menu -> Terminate session -> confirm
    await region.click({ button: "right" });
    await screen.getByRole("menuitem", { name: "Terminate session" }).click();
    await screen.getByRole("button", { name: "Terminate session" }).click();

    expect(mocks.closeSpy).toHaveBeenCalledTimes(1);
    expect(mocks.closeSpy).toHaveBeenCalledWith(
      {
        environmentId: ENV_ID,
        input: { threadId: THREAD_ID, terminalId: TERMINAL_ID },
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    const attachCallsBeforeRemoval = mocks.attachAtomCalls.length;
    // Simulate server metadata removing the terminated session.
    mocks.knownSessions = [];
    await screen.rerender(
      <TerminalResourceView container="resources" resource={resource} visible={true} />,
    );

    // Must remain exited and must NOT issue a fresh attach with cwd to respawn bash.
    await expect.element(screen.getByText("Session exited.")).toBeInTheDocument();
    const callsAfterRemoval = mocks.attachAtomCalls.slice(attachCallsBeforeRemoval);
    expect(callsAfterRemoval.some((input) => Boolean(input.cwd))).toBe(false);

    // Explicit Restart opens the terminal again.
    await screen.getByRole("button", { name: /^Restart$/i }).click();
    expect(mocks.openSpy).toHaveBeenCalledTimes(1);
  });

  it("calls terminal.close when a terminal tab is explicitly closed in SpaceStore", async () => {
    resetMocks();
    const resource = { kind: "terminal" as const, terminalId: TERMINAL_ID };
    defaultSpaceStore.addViewToResources(resource);
    await using screen = await render(<WorkspaceCloseHarness />);
    await expect.element(screen.getByTestId("workspace-harness")).toBeInTheDocument();

    defaultSpaceStore.closeView("resources", resourceRefIdentityKey(resource));

    expect(mocks.closeSpy).toHaveBeenCalledTimes(1);
    expect(mocks.closeSpy).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: { threadId: THREAD_ID, terminalId: TERMINAL_ID },
    });
  });

  it("distinguishes unloaded terminal metadata (null -> confirm) from terminated/absent session ([] -> no duplicate confirm)", async () => {
    resetMocks();
    registerConfirmTerminalCloseReader(() => true);
    const resource = { kind: "terminal" as const, terminalId: TERMINAL_ID };
    const key = resourceRefIdentityKey(resource);
    defaultSpaceStore.addViewToResources(resource);

    let api:
      | {
          readonly isTerminalActive: (id: string) => boolean;
          readonly requestCloseTab: (identityKey: string, expectedRevision?: number) => boolean;
        }
      | undefined;

    // Case 1: terminalSessions === null (unloaded) -> conservatively treated as active.
    mocks.knownSessions = null;
    await using screen = await render(<WorkspaceCloseHarness onReady={(next) => (api = next)} />);
    await expect.element(screen.getByTestId("workspace-harness")).toBeInTheDocument();
    expect(api?.isTerminalActive(TERMINAL_ID)).toBe(true);

    // Case 2: terminalSessions === [] (loaded, session already terminated) -> NOT active, closes immediately without dialog.
    mocks.knownSessions = [];
    await screen.rerender(<WorkspaceCloseHarness onReady={(next) => (api = next)} />);
    expect(api?.isTerminalActive(TERMINAL_ID)).toBe(false);
    expect(api?.requestCloseTab(key, defaultSpaceStore.getSnapshot().revision)).toBe(true);
    expect(screen.getByRole("button", { name: "Terminate session" }).query()).toBeNull();
  });

  it("relocates and closes the terminal by identityKey when spaceStore.revision changes while confirmation dialog is open", async () => {
    resetMocks();
    registerConfirmTerminalCloseReader(() => true);
    const resource = { kind: "terminal" as const, terminalId: TERMINAL_ID };
    const key = resourceRefIdentityKey(resource);
    defaultSpaceStore.addViewToResources(resource);

    let api:
      | {
          readonly isTerminalActive: (id: string) => boolean;
          readonly requestCloseTab: (identityKey: string, expectedRevision?: number) => boolean;
        }
      | undefined;

    await using screen = await render(<WorkspaceCloseHarness onReady={(next) => (api = next)} />);
    await expect.element(screen.getByTestId("workspace-harness")).toBeInTheDocument();

    const revisionBefore = defaultSpaceStore.getSnapshot().revision;
    expect(api?.requestCloseTab(key, revisionBefore)).toBe(false);
    await expect.element(screen.getByRole("button", { name: "Terminate session" })).toBeVisible();

    // Mutate spaceStore while confirmation dialog is open so snapshot.revision advances.
    defaultSpaceStore.addViewToResources({ kind: "terminal", terminalId: "terminal-other" });
    expect(defaultSpaceStore.getSnapshot().revision).not.toBe(revisionBefore);

    await screen.getByRole("button", { name: "Terminate session" }).click();
    expect(mocks.closeSpy).toHaveBeenCalledTimes(1);
    expect(mocks.closeSpy).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: { threadId: THREAD_ID, terminalId: TERMINAL_ID },
    });
  });
});
