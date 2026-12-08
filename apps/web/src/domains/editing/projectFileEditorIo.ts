import { createFormatConversionCommands } from "@exodus/client-runtime/content";
import {
  createEnvironmentRpcCommand,
  runAtomCommand,
  type AtomCommandResult,
} from "@exodus/client-runtime/transport/rpc";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Cause from "effect/Cause";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import type { ProjectFileEditorIo } from "./editingTypes";

// A preflight read needs its own RPC, even when a preview query is already in flight.
const readCurrentFile = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "project-file-editor:read-current-file",
  tag: WS_METHODS.projectsReadFile,
});

const conversionCommands = createFormatConversionCommands(connectionAtomRuntime);

function unwrapResult<A, E>(result: AtomCommandResult<A, E>): A {
  if (result._tag === "Failure") throw Cause.squash(result.cause);
  return result.value;
}

export function createProjectFileEditorIo(environmentId: EnvironmentId): ProjectFileEditorIo {
  return {
    readFile: (input, signal) =>
      runAtomCommand(appAtomRegistry, readCurrentFile, { environmentId, input }, { signal }).then(
        unwrapResult,
      ),
    writeFile: (input) =>
      runAtomCommand(appAtomRegistry, projectEnvironment.writeFile, { environmentId, input }).then(
        unwrapResult,
      ),
    conversion: {
      convert: (input) =>
        runAtomCommand(appAtomRegistry, conversionCommands.convert, {
          environmentId,
          input,
        }).then(unwrapResult),
      probeConverters: () =>
        runAtomCommand(appAtomRegistry, conversionCommands.probeConverters, {
          environmentId,
          input: {},
        }).then(unwrapResult),
      readOutput: (input) =>
        runAtomCommand(appAtomRegistry, readCurrentFile, {
          environmentId,
          input: { ...input, allowMissing: true },
        }).then(unwrapResult),
      writeOutput: (input) =>
        runAtomCommand(appAtomRegistry, projectEnvironment.writeFile, { environmentId, input }).then(
          unwrapResult,
        ),
    },
  };
}
