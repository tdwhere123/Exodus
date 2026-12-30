import type { InternalFault } from "@exodus/contracts/protocol/command";
import type {
  ExternalMcpChange,
  ExternalMcpOAuthRequest,
  ExternalMcpOAuthResponse,
  ExternalMcpChanged,
  ExternalMcpListResponse,
  ExternalMcpRejected,
} from "@exodus/contracts/protocol/mcp";
import { EXODUS_EXTERNAL_MCP_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import {
  CodeGraphManagedLaunchPort,
  type PrepareCodeGraphLaunch,
} from "../../../access/external-mcp/codeGraph.ts";
import { ExternalMcpRegistry } from "../../../access/external-mcp/registry.ts";
import {
  ManagedLaunchError,
  prepareManagedLaunch,
} from "../../../host/admission/managedLaunch.ts";
import { PhysicalResourceAdmission } from "../../../host/admission/resourceAdmission.ts";

const makeCodeGraphLaunchPort = (
  admission: Option.Option<PhysicalResourceAdmission["Service"]>,
  fs: Option.Option<FileSystem.FileSystem>,
  path: Option.Option<Path.Path>,
): PrepareCodeGraphLaunch | undefined => {
  if (Option.isNone(admission)) return undefined;
  return (input) =>
    Option.isSome(fs) && Option.isSome(path)
      ? prepareManagedLaunch(admission.value, fs.value, path.value, input)
      : Effect.fail(new ManagedLaunchError({ reason: "containment_unavailable" }));
};

export const makeExternalMcpHandlers = Effect.fn("ws.handlers.externalMcp")(function* () {
  const registry = Option.getOrUndefined(yield* Effect.serviceOption(ExternalMcpRegistry));
  const configuredAdmission = yield* Effect.serviceOption(PhysicalResourceAdmission);
  const configuredFs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const configuredPath = yield* Effect.serviceOption(Path.Path);
  const missing = Effect.fail({ _tag: "internal_fault" } as const);
  return {
    [EXODUS_EXTERNAL_MCP_METHODS.list]: (): Effect.Effect<
      typeof ExternalMcpListResponse.Type,
      InternalFault | ExternalMcpRejected
    > => registry?.list() ?? missing,
    [EXODUS_EXTERNAL_MCP_METHODS.oauth]: (
      input: ExternalMcpOAuthRequest,
    ): Effect.Effect<ExternalMcpOAuthResponse, InternalFault | ExternalMcpRejected> =>
      registry?.oauth(input) ?? missing,
    [EXODUS_EXTERNAL_MCP_METHODS.change]: Effect.fn("ws.externalMcp.change")(function* (
      input: ExternalMcpChange,
    ): Effect.fn.Return<ExternalMcpChanged, InternalFault | ExternalMcpRejected> {
      if (!registry) return yield* missing;
      if ((yield* CodeGraphManagedLaunchPort) !== undefined) return yield* registry.change(input);
      const admission = Option.isSome(configuredAdmission)
        ? configuredAdmission
        : yield* Effect.serviceOption(PhysicalResourceAdmission);
      const fs = Option.isSome(configuredFs)
        ? configuredFs
        : yield* Effect.serviceOption(FileSystem.FileSystem);
      const path = Option.isSome(configuredPath)
        ? configuredPath
        : yield* Effect.serviceOption(Path.Path);
      const launchPort = makeCodeGraphLaunchPort(admission, fs, path);
      return yield* launchPort === undefined
        ? registry.change(input)
        : registry
            .change(input)
            .pipe(Effect.provideService(CodeGraphManagedLaunchPort, launchPort));
    }),
  };
});
