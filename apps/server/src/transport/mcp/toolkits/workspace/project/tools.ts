import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@exodus/contracts/protocol/mcp";
import { ProjectId } from "@exodus/contracts/protocol/identity";
import {
  Project,
  ProjectUpdatePayload,
  SourceControlCloneRepositoryInput,
  SourceControlCloneRepositoryResult,
} from "@exodus/contracts/workspace";
import * as FileSystem from "effect/FileSystem";
import * as DocumentText from "../../../../../content/attachment/DocumentText.ts";
import * as ServerConfig from "../../../../../platform/config/ServerConfig.ts";
import * as ProviderRegistry from "../../../../../execution/provider/registry/ProviderRegistry.ts";
import * as ServerSettings from "../../../../../host/settings/serverSettings.ts";
import * as ThreadLaunchService from "../../../../../execution/engine/threads/ThreadLaunchService.ts";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as ProjectService from "../../../../../workspace/project/store/ProjectService.ts";
import * as ProjectCloneTracker from "../../../../../workspace/project/clone/ProjectCloneTracker.ts";
import * as ManagedProjectFolders from "../../../../../workspace/project/store/ManagedProjectFolders.ts";
import * as ThreadManagementService from "../../../../../execution/engine/threads/ThreadManagementService.ts";
import * as SourceControlRepositoryService from "../../../../../workspace/source-control/forge/SourceControlRepositoryService.ts";
import { ExodusToolCategoryTag } from "../../../../../access/tool-policy/toolExposurePolicy.ts";
import * as GitVcsDriver from "../../../../../workspace/source-control/git/driver/GitVcsDriver.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import {
  ProjectCreateDescription,
  ProjectCreateParameters,
  ProjectCreateSuccess,
  ProjectCreateToolName,
  ProjectListDescription,
  ProjectListParameters,
  ProjectListSuccess,
  ProjectListToolName,
  ThreadLaunchDescription,
  ThreadLaunchParameters,
  ThreadLaunchSuccess,
  ThreadLaunchToolName,
} from "../../../../../protocol/command/remoteProjectTools.ts";

const shared = {
  success: Project,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    ServerSettings.ServerSettingsService,
    SecureRandom.SecureRandom,
  ],
};
const ProjectListTool = Tool.make(ProjectListToolName, {
  ...shared,
  description: ProjectListDescription,
  parameters: ProjectListParameters,
  success: ProjectListSuccess,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(ExodusToolCategoryTag, "project_repository");
const ProjectReadTool = Tool.make("exodus_project_read", {
  ...shared,
  description: "Read one project: workspace and saved scripts.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: ProjectId,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(ExodusToolCategoryTag, "project_repository");
const ProjectCreateTool = Tool.make(ProjectCreateToolName, {
  ...shared,
  description: ProjectCreateDescription,
  parameters: ProjectCreateParameters,
  success: ProjectCreateSuccess,
  dependencies: [...shared.dependencies, ManagedProjectFolders.ManagedProjectFolders],
})
  .annotate(Tool.Destructive, true)
  .annotate(ExodusToolCategoryTag, "project_repository");
const ProjectUpdateTool = Tool.make("exodus_project_update", {
  ...shared,
  description: "Update one project's settings. Omitted fields are unchanged.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: ProjectId,
    ...ProjectUpdatePayload.fields,
  }),
})
  .annotate(Tool.Destructive, true)
  .annotate(ExodusToolCategoryTag, "project_repository");
const ProjectDeleteTool = Tool.make("exodus_project_delete", {
  ...shared,
  description: "Delete one project. Nonempty needs `force: true`. Folder on disk stays.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: ProjectId,
    force: Schema.optionalKey(Schema.Boolean),
  }),
  dependencies: [
    ...shared.dependencies,
    ProjectCloneTracker.ProjectCloneTracker,
    ManagedProjectFolders.ManagedProjectFolders,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(ExodusToolCategoryTag, "project_repository");
const ProjectCloneTool = Tool.make("exodus_project_clone", {
  ...shared,
  description:
    "Clone a repository (`destinationPath` new or empty). Register after with `exodus_project_create`, with the same `environmentId`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...SourceControlCloneRepositoryInput.fields,
  }),
  success: SourceControlCloneRepositoryResult,
  dependencies: [
    ...shared.dependencies,
    SourceControlRepositoryService.SourceControlRepositoryService,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ExodusToolCategoryTag, "project_repository");
const ThreadLaunchTool = Tool.make(ThreadLaunchToolName, {
  ...shared,
  description: ThreadLaunchDescription,
  parameters: ThreadLaunchParameters,
  success: ThreadLaunchSuccess,
  dependencies: [
    ...shared.dependencies,
    ThreadLaunchService.ThreadLaunchService,
    ManagedProjectFolders.ManagedProjectFolders,
    GitVcsDriver.GitVcsDriver,
    FileSystem.FileSystem,
    ServerConfig.ServerConfig,
    ServerSettings.ServerSettingsService,
    ProviderRegistry.ProviderRegistry,
    DocumentText.DocumentText,
    Digest.Digest,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ExodusToolCategoryTag, "project_orchestration");

export const ProjectToolkit = Toolkit.make(
  ThreadLaunchTool,
  ProjectListTool,
  ProjectReadTool,
  ProjectCreateTool,
  ProjectUpdateTool,
  ProjectDeleteTool,
  ProjectCloneTool,
);
