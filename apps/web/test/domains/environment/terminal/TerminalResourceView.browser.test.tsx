import { DEFAULT_CLIENT_SETTINGS } from "@exodus/contracts/host";
import { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import { TerminalSessionLookupError } from "@exodus/contracts/workspace";
import {
  EnvironmentRpcUnavailableError,
  type AtomCommandResult,
} from "@exodus/client-runtime/transport/rpc";
import {
  EMPTY_TERMINAL_BUFFER_STATE,
  type TerminalBufferState,
} from "@exodus/client-runtime/workspace";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import type { TerminalSurfaceConnection } from "~/domains/environment/terminal/KeepAliveTerminalSurface";
import { resolveTerminalThemeFromTokens } from "~/domains/environment/terminal/terminalTheme";
import type { TerminalWorkspaceStatus } from "~/domains/environment/terminal/terminalTakeover";
import { ConnectedTerminalWorkspace } from "~/domains/environment/terminal/TerminalResourceView";
import { useTerminalTermination } from "~/domains/environment/terminal/terminalTermination";
import { __setClientSettingsForTests } from "~/environments/settings/clientSettings";
import { render } from "../../../render";

function stubConnection(events: {
  attach: number;
  dispose: number;
}): () => TerminalSurfaceConnection {
  return () => ({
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
      events.attach += 1;
      onDispose(() => {
        events.dispose += 1;
      });
    },
  });
}

const resource = { kind: "terminal" as const, terminalId: "terminal-keepalive" };

it("does not terminate the PTY session on hide or unmount and invokes termination only on explicit action", async () => {
  const onClear = vi.fn();
  const onInterrupt = vi.fn();
  const onTerminate = vi.fn();
  const onRestart = vi.fn();
  const lifecycle = { attach: 0, dispose: 0 };
  const connect = stubConnection(lifecycle);

  await using screen = await render(
    <ConnectedTerminalWorkspace
      resource={resource}
      visible={true}
      status="live"
      label="Interactive shell"
      fontFamily="monospace"
      fontSize={13}
      connect={connect}
      onClear={onClear}
      onRestart={onRestart}
      onTerminate={onTerminate}
    />,
  );

  const terminal = screen.getByRole("region", { name: /Interactive shell/ });
  await expect.element(terminal).toBeInTheDocument();
  expect(onTerminate).not.toHaveBeenCalled();

  await screen.rerender(
    <ConnectedTerminalWorkspace
      resource={resource}
      visible={false}
      status="live"
      label="Interactive shell"
      fontFamily="monospace"
      fontSize={13}
      connect={connect}
      onClear={onClear}
      onRestart={onRestart}
      onTerminate={onTerminate}
    />,
  );

  const rootSection = screen.container.querySelector('[data-slot="terminal-resource-view"]');
  expect(rootSection?.getAttribute("data-visible")).toBe("false");
  expect(onTerminate).not.toHaveBeenCalled();

  await screen.rerender(
    <ConnectedTerminalWorkspace
      resource={resource}
      visible={true}
      status="live"
      label="Interactive shell"
      fontFamily="monospace"
      fontSize={13}
      connect={connect}
      onClear={onClear}
      onRestart={onRestart}
      onTerminate={onTerminate}
      onInterrupt={onInterrupt}
    />,
  );

  expect(screen.container.textContent).not.toContain("Interrupt terminal process");
  await terminal.click({ button: "right" });
  await screen.getByRole("menuitem", { name: "Interrupt terminal process" }).click();
  expect(onInterrupt).toHaveBeenCalledTimes(1);
  expect(onTerminate).not.toHaveBeenCalled();

  await terminal.click({ button: "right" });
  await screen.getByRole("menuitem", { name: /^Clear$/i }).click();
  expect(onClear).toHaveBeenCalledTimes(1);
  expect(onTerminate).not.toHaveBeenCalled();

  await terminal.click({ button: "right" });
  await screen.getByRole("menuitem", { name: /^Terminate session$/i }).click();
  expect(onTerminate).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(onTerminate).not.toHaveBeenCalled();
  await terminal.click({ button: "right" });
  await screen.getByRole("menuitem", { name: "Terminate session" }).click();
  await screen.getByRole("button", { name: "Terminate session" }).click();
  expect(onTerminate).toHaveBeenCalledTimes(1);

  await screen.unmount();
  // Unmount must still never call terminate a second time.
  expect(onTerminate).toHaveBeenCalledTimes(1);
});

it("unmounting a mounted terminal view without clicking Terminate never invokes termination", async () => {
  const onTerminate = vi.fn();
  const lifecycle = { attach: 0, dispose: 0 };
  const connect = stubConnection(lifecycle);

  await using screen = await render(
    <ConnectedTerminalWorkspace
      resource={resource}
      visible={true}
      status="live"
      label={`Session ${EnvironmentId.make("env-1")}:${ThreadId.make("thread-1")}`}
      fontFamily="monospace"
      fontSize={13}
      connect={connect}
      onTerminate={onTerminate}
    />,
  );

  await expect
    .element(screen.getByRole("button", { name: /^Terminate session$/i }))
    .not.toBeInTheDocument();
  await screen.unmount();
  expect(onTerminate).not.toHaveBeenCalled();
});

it("displays exit code and triggers restart from exited state, and derives 16 token colors", async () => {
  const onRestart = vi.fn();
  await using screen = await render(
    <ConnectedTerminalWorkspace
      resource={resource}
      visible={true}
      status="exited"
      label="Server task"
      exitCode={2}
      fontFamily="monospace"
      fontSize={13}
      connect={null}
      onRestart={onRestart}
    />,
  );

  await expect.element(screen.getByText(/Session exited with code 2/i)).toBeInTheDocument();
  await screen
    .getByRole("button", { name: /^Restart$/i })
    .first()
    .click();
  expect(onRestart).toHaveBeenCalledTimes(1);

  const viewEl = screen.container.querySelector('[data-slot="terminal-resource-view"]');
  expect(viewEl).toBeInstanceOf(HTMLElement);
  const theme = resolveTerminalThemeFromTokens(viewEl as HTMLElement);
  expect(theme.palette).toHaveLength(16);
});

it("terminates directly when confirmation is disabled and never offers termination after exit", async ({
  onTestFinished,
}) => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, confirmTerminalClose: false });
  onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
  const onTerminate = vi.fn();
  const workspace = (status: "live" | "exited") => (
    <ConnectedTerminalWorkspace
      resource={resource}
      visible
      status={status}
      label="Shell"
      fontFamily="monospace"
      fontSize={13}
      connect={null}
      onTerminate={onTerminate}
      onRestart={() => {}}
    />
  );
  await using screen = await render(workspace("live"));
  const terminal = screen.getByRole("region", { name: /Shell/ });
  await terminal.click({ button: "right" });
  await screen.getByRole("menuitem", { name: "Terminate session" }).click();
  expect(onTerminate).toHaveBeenCalledTimes(1);
  await screen.rerender(workspace("exited"));
  await terminal.click({ button: "right" });
  await expect.element(screen.getByRole("menuitem", { name: "Restart" })).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "Terminate session" }).query()).toBeNull();
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function TerminationHarness(props: {
  readonly closeTerminal: (
    value: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly threadId: ThreadId; readonly terminalId: string };
    },
    call?: { readonly signal?: AbortSignal | undefined },
  ) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly observeTerminal: (
    value: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly threadId: ThreadId; readonly terminalId: string };
    },
    call?: { readonly signal?: AbortSignal | undefined },
  ) => Promise<AtomCommandResult<TerminalBufferState, unknown>>;
  readonly connect: () => TerminalSurfaceConnection;
  readonly closeTimeoutMs?: number;
  readonly observeTimeoutMs?: number;
  readonly terminalId?: string;
}) {
  const activeTerminalId = props.terminalId ?? resource.terminalId;
  const targetKey = JSON.stringify(["env-1", "thread-1", activeTerminalId]);
  const [commandErrorRecord, setCommandErrorRecord] = useState<{
    readonly key: string;
    readonly message: string;
  } | null>(null);
  const commandError = commandErrorRecord?.key === targetKey ? commandErrorRecord.message : null;
  const termination = useTerminalTermination({
    target: {
      key: targetKey,
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("thread-1"),
      terminalId: activeTerminalId,
    },
    closeTerminal: props.closeTerminal,
    observeTerminal: props.observeTerminal,
    onCloseFailed: (message, key) => setCommandErrorRecord({ key, message }),
    messages: {
      timedOut: "Termination request timed out.",
      stillRunning: "Termination timed out. The original session is still running.",
      unableToConfirm: "Could not verify whether the terminal exited.",
    },
    closeTimeoutMs: props.closeTimeoutMs,
    observeTimeoutMs: props.observeTimeoutMs,
  });

  const status: TerminalWorkspaceStatus =
    termination.phase.kind === "exited"
      ? "exited"
      : termination.phase.kind === "closing"
        ? "closing"
        : termination.phase.kind === "unknown"
          ? "close_unknown"
          : commandError !== null
            ? "error"
            : "live";

  const activeConnect =
    termination.phase.kind === "idle" ||
    (termination.phase.kind === "closing" && !termination.phase.fromUnknown)
      ? props.connect
      : null;

  return (
    <ConnectedTerminalWorkspace
      resource={resource}
      visible
      status={status}
      label="Interactive shell"
      errorMessage={termination.phase.kind === "unknown" ? termination.phase.message : commandError}
      checkingCloseStatus={
        termination.phase.kind === "unknown" ? termination.phase.checking : undefined
      }
      closeCheckResult={
        termination.phase.kind === "unknown" ? termination.phase.checkResult : undefined
      }
      onCheckCloseStatus={termination.checkStatus}
      onReconnect={() => {
        setCommandErrorRecord(null);
        termination.reset();
      }}
      onRestart={() => {
        setCommandErrorRecord(null);
        termination.reset();
      }}
      onTerminate={() => {
        setCommandErrorRecord(null);
        termination.terminate();
      }}
      fontFamily="monospace"
      fontSize={13}
      connect={activeConnect}
    />
  );
}

it("shows closing while waiting and confirms exited only after Host acknowledges terminal.close", async ({
  onTestFinished,
}) => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, confirmTerminalClose: false });
  onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));

  const closeDeferred = createDeferred<AtomCommandResult<unknown, unknown>>();
  const closeTerminal = vi.fn(() => closeDeferred.promise);
  const observeTerminal = vi.fn();
  const lifecycle = { attach: 0, dispose: 0 };

  await using screen = await render(
    <TerminationHarness
      closeTerminal={closeTerminal}
      observeTerminal={observeTerminal}
      connect={stubConnection(lifecycle)}
    />,
  );

  const terminal = screen.getByRole("region", { name: /Interactive shell/ });
  await terminal.click({ button: "right" });
  await screen.getByRole("menuitem", { name: "Terminate session" }).click();

  // Before Host responds: must show closing state, NEVER exited.
  await expect.element(screen.getByText(/Closing terminal session/i)).toBeVisible();
  expect(screen.getByText(/Session exited/i).query()).toBeNull();
  expect(closeTerminal).toHaveBeenCalledTimes(1);

  // Host confirms close -> transitions to exited.
  closeDeferred.resolve(AsyncResult.success(undefined));
  await expect.element(screen.getByText(/Session exited./i)).toBeVisible();
  expect(observeTerminal).not.toHaveBeenCalled();
});

it("keeps the session un-exited and surfaces an error when terminal.close fails", async ({
  onTestFinished,
}) => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, confirmTerminalClose: false });
  onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));

  const closeDeferred = createDeferred<AtomCommandResult<unknown, unknown>>();
  const closeTerminal = vi.fn(() => closeDeferred.promise);
  const observeTerminal = vi.fn();
  const lifecycle = { attach: 0, dispose: 0 };

  await using screen = await render(
    <TerminationHarness
      closeTerminal={closeTerminal}
      observeTerminal={observeTerminal}
      connect={stubConnection(lifecycle)}
    />,
  );

  const terminal = screen.getByRole("region", { name: /Interactive shell/ });
  await terminal.click({ button: "right" });
  await screen.getByRole("menuitem", { name: "Terminate session" }).click();
  await expect.element(screen.getByText(/Closing terminal session/i)).toBeVisible();

  closeDeferred.resolve(AsyncResult.fail(new Error("Host rejected terminate")));
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(screen.getByText(/Host rejected terminate/i)).toBeVisible();
  expect(screen.getByText(/Session exited/i).query()).toBeNull();
  // Original surface remained attached without spawning a new shell.
  expect(lifecycle.attach).toBe(1);
  expect(observeTerminal).not.toHaveBeenCalled();
});

it("queries the original session on timeout without opening a new shell and confirms running vs exited", async ({
  onTestFinished,
}) => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, confirmTerminalClose: false });
  onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));

  const closeTerminal = vi.fn(
    (_value, call?: { readonly signal?: AbortSignal | undefined }) =>
      new Promise<AtomCommandResult<unknown, unknown>>((resolve) => {
        call?.signal?.addEventListener("abort", () => {
          resolve(AsyncResult.failure(Cause.interrupt(1)));
        });
      }),
  );

  const observeTerminal = vi
    .fn<
      (value: {
        readonly environmentId: EnvironmentId;
        readonly input: { readonly threadId: ThreadId; readonly terminalId: string };
      }) => Promise<AtomCommandResult<TerminalBufferState, unknown>>
    >()
    // 1st probe: original session is still running after timeout
    .mockResolvedValueOnce(
      AsyncResult.success({ ...EMPTY_TERMINAL_BUFFER_STATE, status: "running", version: 1 }),
    )
    // 2nd probe: host unreachable -> stays unconfirmed with Check status action
    .mockResolvedValueOnce(
      AsyncResult.fail(
        new EnvironmentRpcUnavailableError({
          environmentId: "env-1",
          message: "Host unreachable",
        }),
      ),
    )
    // 3rd probe: host confirms original session is gone
    .mockResolvedValueOnce(
      AsyncResult.fail(
        new TerminalSessionLookupError({
          threadId: "thread-1",
          terminalId: resource.terminalId,
        }),
      ),
    );

  const lifecycle = { attach: 0, dispose: 0 };

  await using screen = await render(
    <TerminationHarness
      closeTerminal={closeTerminal}
      observeTerminal={observeTerminal}
      connect={stubConnection(lifecycle)}
      closeTimeoutMs={30}
    />,
  );

  expect(lifecycle.attach).toBe(1);
  const terminal = screen.getByRole("region", { name: /Interactive shell/ });
  await terminal.click({ button: "right" });
  await screen.getByRole("menuitem", { name: "Terminate session" }).click();

  // Timeout fires -> queries original session -> reports still running, never exited, never re-attaches/opens new shell.
  await expect.element(screen.getByText(/Terminal still running/i)).toBeVisible();
  expect(screen.getByText(/Session exited/i).query()).toBeNull();
  expect(observeTerminal).toHaveBeenCalledTimes(1);
  expect(lifecycle.attach).toBe(1);

  // Retry terminate -> times out again -> observe fails -> shows unable to confirm + Check status button.
  await screen.getByRole("button", { name: "Terminate session" }).click();
  await expect.element(screen.getByText(/Unable to confirm terminal exit/i)).toBeVisible();
  expect(screen.getByText(/Session exited/i).query()).toBeNull();
  expect(observeTerminal).toHaveBeenCalledTimes(2);
  expect(lifecycle.attach).toBe(1);

  // User clicks Check status -> Host confirms session is gone -> transitions to exited.
  await screen.getByRole("button", { name: "Check status" }).click();
  await expect.element(screen.getByText(/Session exited./i)).toBeVisible();
  expect(observeTerminal).toHaveBeenCalledTimes(3);
  expect(lifecycle.attach).toBe(1);
});

it("stays in unknown state without re-attaching when retrying Terminate from unknown fails definitively", async ({
  onTestFinished,
}) => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, confirmTerminalClose: false });
  onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
  const closeTerminal = vi
    .fn<
      (
        value: {
          readonly environmentId: EnvironmentId;
          readonly input: { readonly threadId: ThreadId; readonly terminalId: string };
        },
        call?: { readonly signal?: AbortSignal | undefined },
      ) => Promise<AtomCommandResult<unknown, unknown>>
    >()
    .mockImplementationOnce(
      (_value, call) =>
        new Promise((resolve) => {
          call?.signal?.addEventListener("abort", () => {
            resolve(AsyncResult.failure(Cause.interrupt(1)));
          });
        }),
    )
    .mockResolvedValueOnce(AsyncResult.fail(new Error("Host refused retry close")));

  const observeTerminal = vi
    .fn<
      (
        value: {
          readonly environmentId: EnvironmentId;
          readonly input: { readonly threadId: ThreadId; readonly terminalId: string };
        },
        call?: { readonly signal?: AbortSignal | undefined },
      ) => Promise<AtomCommandResult<TerminalBufferState, unknown>>
    >()
    .mockResolvedValueOnce(
      AsyncResult.success({ ...EMPTY_TERMINAL_BUFFER_STATE, status: "running", version: 1 }),
    );

  const lifecycle = { attach: 0, dispose: 0 };
  await using screen = await render(
    <TerminationHarness
      closeTerminal={closeTerminal}
      observeTerminal={observeTerminal}
      connect={stubConnection(lifecycle)}
      closeTimeoutMs={25}
    />,
  );

  expect(lifecycle.attach).toBe(1);
  const terminal = screen.getByRole("region", { name: /Interactive shell/ });
  await terminal.click({ button: "right" });
  await screen.getByRole("menuitem", { name: "Terminate session" }).click();

  await expect.element(screen.getByText(/Terminal still running/i)).toBeVisible();
  expect(lifecycle.attach).toBe(1);

  // Retry Terminate from unknown -> definitive host failure -> must stay in unknown, NOT return to idle/attach.
  await screen.getByRole("button", { name: "Terminate session" }).click();
  await expect.element(screen.getByText(/Host refused retry close/i)).toBeVisible();
  expect(screen.getByRole("button", { name: "Return to session" }).query()).not.toBeNull();
  expect(lifecycle.attach).toBe(1);
});

it("shows timedOut message while verifying and aborts hanging observe probe on timeout", async ({
  onTestFinished,
}) => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, confirmTerminalClose: false });
  onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
  const closeTerminal = vi.fn(
    (
      _value: {
        readonly environmentId: EnvironmentId;
        readonly input: { readonly threadId: ThreadId; readonly terminalId: string };
      },
      call?: { readonly signal?: AbortSignal | undefined },
    ) =>
      new Promise<AtomCommandResult<unknown, unknown>>((resolve) => {
        call?.signal?.addEventListener("abort", () => {
          resolve(AsyncResult.failure(Cause.interrupt(1)));
        });
      }),
  );

  let observeAborted = false;
  const observeTerminal = vi.fn(
    (
      _value: {
        readonly environmentId: EnvironmentId;
        readonly input: { readonly threadId: ThreadId; readonly terminalId: string };
      },
      call?: { readonly signal?: AbortSignal | undefined },
    ) =>
      new Promise<AtomCommandResult<TerminalBufferState, unknown>>((resolve) => {
        call?.signal?.addEventListener("abort", () => {
          observeAborted = true;
          resolve(AsyncResult.failure(Cause.interrupt(1)));
        });
      }),
  );

  const lifecycle = { attach: 0, dispose: 0 };
  await using screen = await render(
    <TerminationHarness
      closeTerminal={closeTerminal}
      observeTerminal={observeTerminal}
      connect={stubConnection(lifecycle)}
      closeTimeoutMs={20}
      observeTimeoutMs={60}
    />,
  );

  const terminal = screen.getByRole("region", { name: /Interactive shell/ });
  await terminal.click({ button: "right" });
  await screen.getByRole("menuitem", { name: "Terminate session" }).click();

  // timedOut message is visible during checking and persists if observe also times out.
  await expect.element(screen.getByText("Termination request timed out.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Check status" })).toBeVisible();
  expect(observeAborted).toBe(true);
  await expect.element(screen.getByText("Termination request timed out.")).toBeVisible();
});

it("isolates commandError per targetKey when switching terminal targets", async ({
  onTestFinished,
}) => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, confirmTerminalClose: false });
  onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
  const closeTerminal = vi.fn(async () => AsyncResult.fail(new Error("Target A close failed")));
  const observeTerminal = vi.fn();
  const lifecycle = { attach: 0, dispose: 0 };

  await using screen = await render(
    <TerminationHarness
      terminalId="term-a"
      closeTerminal={closeTerminal}
      observeTerminal={observeTerminal}
      connect={stubConnection(lifecycle)}
    />,
  );

  const terminal = screen.getByRole("region", { name: /Interactive shell/ });
  await terminal.click({ button: "right" });
  await screen.getByRole("menuitem", { name: "Terminate session" }).click();
  await expect.element(screen.getByText(/Target A close failed/i)).toBeVisible();

  await screen.rerender(
    <TerminationHarness
      terminalId="term-b"
      closeTerminal={closeTerminal}
      observeTerminal={observeTerminal}
      connect={stubConnection(lifecycle)}
    />,
  );
  expect(screen.getByText(/Target A close failed/i).query()).toBeNull();
});
