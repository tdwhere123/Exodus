import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import type { ServerSettings } from "@exodus/contracts/host";
import { isExodusMcpToolAllowed } from "@exodus/provider-core/server/toolCeiling";
import * as Effect from "effect/Effect";
import { SourceAuthorization } from "../../../../../access/disclosure/SourceAuthorization.ts";
import { PublicFeedToolName } from "../../../../../access/tool-policy/toolCatalog.ts";
import { followPublicFeed } from "../../../../../automation/rule/delegatedFeed.ts";
import { readToolExecutionCaller } from "../../../../../source/reader/personaAccess.ts";
import * as Environment from "../../../../../host/connection/endpoints/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../../../execution/kernel/ThreadCommandExecutor.ts";
import * as Settings from "../../../../../host/settings/serverSettings.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import * as McpToolAccess from "../../../access/McpToolAccess.ts";
import { readCaller, unavailable } from "../../../access/threadAccess.ts";
import { EnvironmentToolkit } from "./tools.ts";

export function preferences(settings: ServerSettings) {
  const {
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    enableProviderUpdateChecks,
    backgroundActivity,
    sourceControlWritingStyle,
  } = settings;
  const characters = Array.from(sourceControlWritingStyle.customInstructions);
  return {
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    enableProviderUpdateChecks,
    backgroundActivity: { profile: backgroundActivity.profile },
    sourceControlWritingStyle: {
      ...sourceControlWritingStyle,
      customInstructions: characters.slice(0, 4000).join(""),
      truncated: characters.length > 4000,
    },
  };
}
const access = Effect.gen(function* () {
  const context = yield* readCaller();
  const environment = yield* Environment.ServerEnvironment;
  const descriptor = yield* environment.getDescriptor;
  if (descriptor.environmentId !== context.scope.environmentId)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential belongs to another environment.",
    });
  return { ...context, descriptor, settings: yield* Settings.ServerSettingsService };
});
const followDenied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "Ask the user to confirm this public feed manually.",
});

export const layer = McpToolAccess.toLayer(EnvironmentToolkit, {
  [PublicFeedToolName]: McpToolAccess.actsAsCaller(() =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = scope;
      if (
        !thread?.execution ||
        thread.subagent ||
        scope.client ||
        scope.executionKind !== "bot_main" ||
        !scope.executionToolIds ||
        !isExodusMcpToolAllowed(scope.executionToolIds, PublicFeedToolName)
      )
        return yield* followDenied;
      // Resolve the current run and its frozen tool again on every check, including after preview.
      const verifyCaller = readToolExecutionCaller(
        yield* SourceAuthorization,
        {
          threadId: thread.threadId,
          providerInstanceId: thread.providerInstanceId,
          execution: thread.execution,
        },
        PublicFeedToolName,
      ).pipe(
        Effect.map((caller) =>
          caller?.kind === "bot_main" && caller.threadId === thread.threadId
            ? { botId: caller.botId, bindingId: caller.bindingId, generation: caller.generation }
            : undefined,
        ),
        Effect.orElseSucceed(() => undefined),
      );
      return yield* followPublicFeed({ runId: thread.execution.runId, verifyCaller }).pipe(
        Effect.mapError(() => followDenied),
      );
    }),
  ),
  exodus_environment_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const { descriptor, settings } = yield* access;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      return {
        environmentId: descriptor.environmentId,
        label: descriptor.label,
        serverVersion: descriptor.serverVersion,
        platform: descriptor.platform,
        preferences: preferences(current),
      };
    }),
  ),
  exodus_environment_preferences_update: McpToolAccess.writesEnvironment((patch, check) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const update = Effect.gen(function* () {
        // The turn may have ended, or the thread's modes changed, while this waited for the lock.
        yield* check;
        const { settings } = yield* access;
        return preferences(
          yield* settings.updateSettings(patch).pipe(Effect.mapError(unavailable)),
        );
      });
      return yield* scope.thread === undefined
        ? update
        : executor.withLock(scope.thread.threadId, update);
    }),
  ),
});
