import { DEFAULT_CLIENT_SETTINGS } from "@exodus/contracts/host";
import { __setClientSettingsForTests } from "~/environments/settings/clientSettings";
import { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";
import type { TerminalSurfaceConnection } from "~/domains/environment/terminal/KeepAliveTerminalSurface";
import { resolveTerminalThemeFromTokens } from "~/domains/environment/terminal/terminalTheme";
import { ConnectedTerminalWorkspace } from "~/domains/environment/terminal/TerminalResourceView";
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
