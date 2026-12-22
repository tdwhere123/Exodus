import type { AtomCommand } from "@exodus/client-runtime/transport/rpc";
import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
} from "@exodus/contracts/access";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { assert, beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  allowed: new Set<string>(),
  run: vi.fn(),
}));

vi.mock("react", () => ({ useCallback: (callback: unknown) => callback }));
vi.mock("@exodus/client-runtime/access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@exodus/client-runtime/access")>();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    createEnvironmentSessionAtoms: () => ({
      verifiedSessionAtom: (environmentId: string) =>
        Atom.make(() =>
          state.allowed.has(environmentId)
            ? { authenticated: true, permissions: [AuthOrchestrationOperateScope] }
            : null,
        ),
      preparedConnectionValueAtom: () => Atom.make(() => null),
      initialConfigValueAtom: () => Atom.make(() => null),
    }),
  };
});
vi.mock("~/rpc/atomRegistry", () => {
  type GetAtom = (dependency: { read: (get: GetAtom) => unknown }) => unknown;
  return {
    appAtomRegistry: {
      get: (atom: { read: (get: GetAtom) => unknown }) => {
        const get: GetAtom = (dependency) => dependency.read(get);
        return atom.read(get);
      },
    },
  };
});
vi.mock("~/rpc/atomHooks", () => ({ useAtomCommand: () => state.run }));

import { useOrchestrationCommand } from "~/environments/access";

const first = EnvironmentId.make("primary");
const second = EnvironmentId.make("secondary");
type Target = { environmentId: EnvironmentId; input: { threadId: string } };
const command: AtomCommand<Target, string, Error> = { label: "thread mutation", run: state.run };
const target = (environmentId: EnvironmentId): Target => ({
  environmentId,
  input: { threadId: "thread-1" },
});

beforeEach(() => {
  state.allowed.clear();
  state.run.mockReset().mockResolvedValue(AsyncResult.success("receipt"));
});

it("checks the command's environment instead of borrowing the primary grant", async () => {
  state.allowed.add(first);
  const mutate = useOrchestrationCommand(command, { reportFailure: false });
  const result = await mutate(target(second));
  assert(result._tag === "Failure");
  const error = Cause.squash(result.cause);
  expect(error).toBeInstanceOf(EnvironmentAuthorizationError);
  expect(error).toMatchObject({ requiredScope: AuthOrchestrationOperateScope });
  expect(state.run).not.toHaveBeenCalled();

  expect(await mutate(target(first))).toMatchObject({ _tag: "Success", value: "receipt" });
  expect(state.run).toHaveBeenCalledWith(target(first));
});

it("does not dispatch a later mutation after access changes while awaiting a receipt", async () => {
  state.allowed.add(second);
  let finish: (() => void) | undefined;
  state.run.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(AsyncResult.success("first receipt"));
      }),
  );
  const mutate = useOrchestrationCommand(command);
  const pending = mutate(target(second));
  state.allowed.delete(second);
  finish!();
  expect((await pending)._tag).toBe("Success");
  expect((await mutate(target(second)))._tag).toBe("Failure");
  expect(state.run).toHaveBeenCalledTimes(1);
});
