import type { AtomCommandResult } from "@exodus/client-runtime/transport/rpc";
import {
  SpaceLayoutConflictError,
  type SpaceLayoutDocument,
  type SpaceLayoutPutInput,
} from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

import type { SpaceLayoutServerPort } from "./spaceLayoutSync";

const isSpaceLayoutConflict = Schema.is(SpaceLayoutConflictError);
type LayoutCommandResult = Promise<AtomCommandResult<SpaceLayoutDocument, unknown>>;

export function createSpaceLayoutServerPort(commands: {
  readonly read: () => LayoutCommandResult;
  readonly put: (input: SpaceLayoutPutInput) => LayoutCommandResult;
  readonly subscribe: SpaceLayoutServerPort["subscribe"];
}): SpaceLayoutServerPort {
  return {
    read: async () => {
      const result = await commands.read();
      // Only a real empty document authorizes publishing the local cache at revision zero.
      if (result._tag === "Failure") throw Cause.squash(result.cause);
      return result.value;
    },
    subscribe: commands.subscribe,
    put: async (input) => {
      const result = await commands.put({
        expectedRevision: input.expectedRevision,
        layout: { ...input.layout },
        viewOverrides: { ...input.viewOverrides },
      });
      if (result._tag === "Success") return { status: "ok", document: result.value };
      const error = Cause.squash(result.cause);
      return isSpaceLayoutConflict(error)
        ? { status: "conflict", latest: error.latest }
        : { status: "unavailable" };
    },
  };
}
