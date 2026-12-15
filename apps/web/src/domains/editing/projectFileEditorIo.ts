import { createFormatConversionCommands } from "@exodus/client-runtime/content";
import {
  createEnvironmentRpcCommand,
  environmentConnectionAtom,
  runAtomCommand,
  type AtomCommandResult,
} from "@exodus/client-runtime/transport/rpc";
import { AuthFilesystemReadScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { EXODUS_OBSERVATION_QUERY_METHODS, WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSession, sessionHasScope } from "~/environments/access";
import { environmentProjects, projectEnvironment } from "~/environments/workspace/projects";
import type { ProjectFileEditorIo } from "./editingTypes";

// A preflight read needs its own RPC, even when a preview query is already in flight.
const readCurrentFile = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "project-file-editor:read-current-file",
  tag: WS_METHODS.projectsReadFile,
});

const currentFile = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "project-file-editor:disk-state",
  tag: EXODUS_OBSERVATION_QUERY_METHODS.currentFile,
});

const conversionCommands = createFormatConversionCommands(connectionAtomRuntime);

function unwrapResult<A, E>(result: AtomCommandResult<A, E>): A {
  if (result._tag === "Failure") throw Cause.squash(result.cause);
  return result.value;
}

export function createProjectFileEditorIo(environmentId: EnvironmentId): ProjectFileEditorIo {
  return {
    draftAccess(projectId, cwd) {
      const authority = Atom.make((get) => {
        const project = get(environmentProjects.projectAtom({ environmentId, projectId }));
        if (
          project?.workspaceRoot !== cwd ||
          !sessionHasScope(
            get(environmentSession.sessionStateAtom(environmentId)),
            AuthFilesystemReadScope,
          )
        )
          return null;
        const transport = get(environmentConnectionAtom(connectionAtomRuntime, environmentId));
        const connection = transport._tag === "Success" ? transport.value : null;
        return connection?.[0].phase === "connected" ? Option.getOrNull(connection[1]) : null;
      });
      return {
        current: () => appAtomRegistry.get(authority),
        subscribe: (check) => appAtomRegistry.subscribe(authority, check),
      };
    },
    currentFile: (input, signal) =>
      runAtomCommand(appAtomRegistry, currentFile, { environmentId, input }, { signal }).then(
        unwrapResult,
      ),
    readFile: (input, signal) =>
      runAtomCommand(appAtomRegistry, readCurrentFile, { environmentId, input }, { signal }).then(
        unwrapResult,
      ),
    writeFile: (input, maySend) =>
      runAtomCommand(appAtomRegistry, projectEnvironment.writeFile, {
        environmentId,
        input: { ...input, maySend },
      }).then(unwrapResult),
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
        runAtomCommand(appAtomRegistry, projectEnvironment.writeFile, {
          environmentId,
          input,
        }).then(unwrapResult),
    },
  };
}
