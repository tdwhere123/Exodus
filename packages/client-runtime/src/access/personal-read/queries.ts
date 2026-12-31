import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentQueryAtomFamily,
} from "../../transport/rpc/runtime.ts";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { EXODUS_PERSONAL_READ_FOLDER_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";

export function createPersonalReadFolderAccess<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const manage = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:personal-read-folders:manage",
    tag: EXODUS_PERSONAL_READ_FOLDER_METHODS.manage,
  });

  const readPersonalReadFolders = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:personal-read-folders:read",
    tag: EXODUS_PERSONAL_READ_FOLDER_METHODS.list,
  });

  // Like other private, guarded reads, use the checked command inside a non-persisted query.
  const listPersonalReadFolders = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:personal-read-folders:list",
    execute: Effect.fn("PersonalReadFolders.list")(function* (target: {
      readonly environmentId: EnvironmentId;
      readonly botId: BotId;
    }) {
      const registry = yield* AtomRegistry.AtomRegistry;
      return yield* readPersonalReadFolders.run(registry, {
        environmentId: target.environmentId,
        input: { botId: target.botId },
      });
    }),
    idleTtlMs: 0,
    staleTimeMs: 0,
  });

  const list = (environmentId: EnvironmentId, botId: BotId) =>
    listPersonalReadFolders({ environmentId, input: { environmentId, botId } });

  return { list, manage };
}
