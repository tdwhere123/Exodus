import { AuthSourceControlWriteScope } from "@exodus/contracts/access";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  scopes: new Map<string, Set<string>>(),
  requests: [] as { action: string; environmentId: string | null }[],
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => ({ operation: null, error: null, isRunning: false }),
}));
vi.mock("~/rpc/atomRegistry", () => ({ appAtomRegistry: {} }));
vi.mock("~/environments/access", () => ({
  useEnvironmentScope: (environmentId: string, scope: string) =>
    state.scopes.get(environmentId)?.has(scope) === true,
  readEnvironmentScope: (environmentId: string, scope: string) =>
    state.scopes.get(environmentId)?.has(scope) === true,
}));
vi.mock("~/rpc/environmentQuery", () => ({ useEnvironmentQuery: () => ({ refresh: () => {} }) }));
vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand:
    (command: { action: string; environmentId?: string }) =>
    async (input: { environmentId?: string }) => {
      state.requests.push({
        action: command.action,
        environmentId: input.environmentId ?? command.environmentId ?? null,
      });
      return AsyncResult.success({});
    },
}));
vi.mock("@exodus/client-runtime/workspace/source-control", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@exodus/client-runtime/workspace/source-control")>();
  return {
    ...actual,
    createVcsEnvironmentAtoms: () => ({ status: () => "status" }),
    createVcsActionManager: () => ({
      stateAtom: () => "state",
      resetError: () => {},
      runStackedAction: (scope: { environmentId: string }) => ({ action: "stack", ...scope }),
    }),
  };
});

import { useGitStackedAction } from "~/environments/workspace/sourceControl";

const primary = EnvironmentId.make("primary");
const secondary = EnvironmentId.make("secondary");
const scope = { environmentId: secondary, cwd: "/repo" };

beforeEach(() => {
  state.scopes = new Map([
    [primary, new Set([AuthSourceControlWriteScope])],
    [secondary, new Set<string>()],
  ]);
  state.requests = [];
});

describe("source control callback grants", () => {
  it("uses the selected environment's permission", async () => {
    const action = useGitStackedAction(scope);
    expect(action.isAllowed).toBe(false);
    expect((await action.run({ actionId: "action", action: "commit" }))._tag).toBe("Failure");
    expect(state.requests).toEqual([]);
  });

  it("rejects a retained callback after revocation", async () => {
    state.scopes.get(secondary)!.add(AuthSourceControlWriteScope);
    const action = useGitStackedAction(scope);
    expect(action.isAllowed).toBe(true);
    state.scopes.get(secondary)!.clear();
    expect((await action.run({ actionId: "action", action: "commit" }))._tag).toBe("Failure");
    expect(state.requests).toEqual([]);
    expect(useGitStackedAction(scope).isAllowed).toBe(false);
  });
});
