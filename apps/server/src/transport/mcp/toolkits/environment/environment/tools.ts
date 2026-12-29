import {
  BackgroundActivityProfile,
  BackgroundActivityProfileSelection,
  ExecutionEnvironmentDescriptor,
  ServerSettings,
  ServerSettingsPatch,
} from "@exodus/contracts/host";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@exodus/contracts/protocol/mcp";
import { EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import { SourceAuthorization } from "../../../../../access/disclosure/SourceAuthorization.ts";
import {
  ExodusToolCategoryTag,
  PublicFeedToolName,
} from "../../../../../access/tool-policy/toolCatalog.ts";
import { CommandAdmission } from "../../../../../execution/binding/CommandAdmission.ts";
import { NewsSource } from "../../../../../observation/subscription/newsSource.ts";
import * as ServerEnvironment from "../../../../../host/connection/endpoints/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../../../execution/kernel/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../../../execution/threads/ThreadManagementService.ts";
import * as Settings from "../../../../../host/settings/serverSettings.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";

const PreferenceFields = {
  defaultThreadEnvMode: ServerSettings.fields.defaultThreadEnvMode,
  newWorktreesStartFromOrigin: ServerSettings.fields.newWorktreesStartFromOrigin,
  enableProviderUpdateChecks: ServerSettings.fields.enableProviderUpdateChecks,
  backgroundActivity: Schema.Struct({ profile: BackgroundActivityProfileSelection }),
  sourceControlWritingStyle: Schema.Struct({
    mode: Schema.String,
    followChangeRequestTemplates: Schema.Boolean,
    customInstructions: Schema.String,
    truncated: Schema.Boolean,
  }),
};
const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerEnvironment.ServerEnvironment,
    Settings.ServerSettingsService,
    ThreadCommandExecutor.ThreadCommandExecutor,
  ],
};
const EnvironmentReadTool = Tool.make("exodus_environment_read", {
  ...shared,
  description: "Read this server's identity and preferences.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: Schema.Struct({
    environmentId: ExecutionEnvironmentDescriptor.fields.environmentId,
    label: Schema.String,
    serverVersion: Schema.String,
    platform: ExecutionEnvironmentDescriptor.fields.platform,
    preferences: Schema.Struct(PreferenceFields),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(ExodusToolCategoryTag, "appearance_and_environment");
const EnvironmentPreferencesTool = Tool.make("exodus_environment_preferences_update", {
  ...shared,
  description:
    "Update environment-wide preferences. Live full-access or default caller thread only. Omitted fields are unchanged; `customInstructions: ''` clears it.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    defaultThreadEnvMode: ServerSettingsPatch.fields.defaultThreadEnvMode,
    newWorktreesStartFromOrigin: ServerSettingsPatch.fields.newWorktreesStartFromOrigin,
    enableProviderUpdateChecks: ServerSettingsPatch.fields.enableProviderUpdateChecks,
    backgroundActivity: Schema.optionalKey(Schema.Struct({ profile: BackgroundActivityProfile })),
    sourceControlWritingStyle: ServerSettingsPatch.fields.sourceControlWritingStyle,
  }),
  success: Schema.Struct(PreferenceFields),
})
  .annotate(Tool.Destructive, true)
  .annotate(ExodusToolCategoryTag, "appearance_and_environment");
const PublicFeedTool = Tool.make(PublicFeedToolName, {
  description:
    "Follow the public feed authorized by the user for this Main request. The host supplies the target. If unavailable, ask the user to confirm it manually.",
  // An empty struct accepts non-objects. This tool accepts only an empty argument object.
  parameters: Schema.Record(Schema.String, Schema.Never),
  success: Schema.Struct({ status: Schema.Literal("saved") }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SourceAuthorization,
    SqlClient.SqlClient,
    CommandAdmission,
    NewsSource,
    EnvironmentSourceRegistry,
  ],
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(ExodusToolCategoryTag, "appearance_and_environment")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const EnvironmentToolkit = Toolkit.make(
  EnvironmentReadTool,
  EnvironmentPreferencesTool,
  PublicFeedTool,
);
