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
      shellLabel="repo"
      fontFamily="monospace"
      fontSize={13}
      connect={connect}
      onClear={onClear}
      onRestart={onRestart}
      onTerminate={onTerminate}
    />,
  );

  await expect.element(screen.getByText("Interactive shell")).toBeInTheDocument();
  expect(onTerminate).not.toHaveBeenCalled();

  await screen.rerender(
    <ConnectedTerminalWorkspace
      resource={resource}
      visible={false}
      status="live"
      label="Interactive shell"
      shellLabel="repo"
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
      shellLabel="repo"
      fontFamily="monospace"
      fontSize={13}
      connect={connect}
      onClear={onClear}
      onRestart={onRestart}
      onTerminate={onTerminate}
    />,
  );

  await screen.getByRole("button", { name: /^Clear$/i }).click();
  expect(onClear).toHaveBeenCalledTimes(1);
  expect(onTerminate).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: /^Terminate session$/i }).click();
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

  await expect.element(screen.getByRole("button", { name: /^Terminate session$/i })).toBeEnabled();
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
