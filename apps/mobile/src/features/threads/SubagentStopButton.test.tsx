import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2Subagent } from "@exodus/contracts/execution";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  grantedScopes: new Set<string>(),
  interruptTurn: vi.fn(),
  confirm: vi.fn(),
  alert: vi.fn(),
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/Dialog", () => ({
  confirm: (request: { onConfirm: () => void }) => {
    harness.confirm(request);
  },
  alert: (...args: unknown[]) => {
    harness.alert(...args);
  },
}));
vi.mock("../../components/ui/IconButton", () => ({
  IconButton: (props: {
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      disabled={props.disabled}
      onClick={props.onPress}
    />
  ),
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: (_environmentId: EnvironmentId, scope: string) =>
    harness.grantedScopes.has(scope),
}));
vi.mock("../../state/threads", () => ({
  threadEnvironment: { interruptTurn: {} },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => harness.interruptTurn,
}));

import { SubagentStopButton } from "./SubagentStopButton";

const environmentId = EnvironmentId.make("env-1");

function makeSubagent(overrides: Partial<OrchestrationV2Subagent> = {}): OrchestrationV2Subagent {
  return {
    id: NodeId.make("subagent-1"),
    threadId: ThreadId.make("thread-parent"),
    childThreadId: ThreadId.make("thread-child"),
    status: "running",
    origin: "app_owned",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    runId: RunId.make("run-1"),
    nativeTaskRef: null,
    title: "Inspect auth",
    prompt: "Inspect auth permissions",
    result: null,
    ...overrides,
  } as unknown as OrchestrationV2Subagent;
}

describe("SubagentStopButton", () => {
  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    harness.grantedScopes.clear();
    harness.interruptTurn.mockResolvedValue({ _tag: "Success", value: undefined });
  });

  it("dispatches interruptTurn for an active app-owned child when orchestration operate scope is granted", async () => {
    harness.grantedScopes.add(AuthOrchestrationOperateScope);
    const subagent = makeSubagent();
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };

    act(() => {
      root.render(<SubagentStopButton environmentId={environmentId} subagent={subagent} />);
    });

    const button = container.querySelector("button");
    expect(button).not.toBeNull();
    expect(button?.getAttribute("aria-label")).toBe("Stop agent Inspect auth");

    act(() => {
      button?.click();
    });
    expect(harness.confirm).toHaveBeenCalledTimes(1);
    const confirmRequest = harness.confirm.mock.calls[0]?.[0] as {
      title: string;
      message: string;
      onConfirm: () => void;
    };
    expect(confirmRequest.title).toBe("Stop agent?");
    expect(confirmRequest.message).toBe("Stop Inspect auth?");

    await act(async () => {
      confirmRequest.onConfirm();
    });
    expect(harness.interruptTurn).toHaveBeenCalledWith({
      environmentId,
      input: {
        threadId: subagent.threadId,
        subagentId: subagent.id,
      },
    });
    expect(harness.alert).not.toHaveBeenCalled();
  });

  it("renders nothing and does not interrupt when orchestration operate scope is denied", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };

    act(() => {
      root.render(<SubagentStopButton environmentId={environmentId} subagent={makeSubagent()} />);
    });

    expect(container.querySelector("button")).toBeNull();
    expect(harness.confirm).not.toHaveBeenCalled();
    expect(harness.interruptTurn).not.toHaveBeenCalled();
  });

  it("hides the stop button for workflow subagents even when authorized", () => {
    harness.grantedScopes.add(AuthOrchestrationOperateScope);
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };

    act(() => {
      root.render(
        <SubagentStopButton
          environmentId={environmentId}
          subagent={makeSubagent({
            origin: "provider_native",
            driver: ProviderDriverKind.make("claudeAgent"),
            childThreadId: null,
            workflow: { name: "Review", phases: [], agents: [] },
          })}
        />,
      );
    });

    expect(container.querySelector("button")).toBeNull();
    expect(harness.interruptTurn).not.toHaveBeenCalled();
  });

  it("alerts when interrupting the child agent fails", async () => {
    harness.grantedScopes.add(AuthOrchestrationOperateScope);
    harness.interruptTurn.mockResolvedValue({ _tag: "Failure" });
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };

    act(() => {
      root.render(<SubagentStopButton environmentId={environmentId} subagent={makeSubagent()} />);
    });

    act(() => {
      container.querySelector("button")?.click();
    });
    const confirmRequest = harness.confirm.mock.calls[0]?.[0] as { onConfirm: () => void };
    await act(async () => {
      confirmRequest.onConfirm();
    });

    expect(harness.alert).toHaveBeenCalledWith("Could not stop agent");
  });
});
