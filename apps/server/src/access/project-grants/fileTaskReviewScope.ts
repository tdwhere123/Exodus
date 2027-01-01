import type { ExecutionSnapshot, ToolId } from "@exodus/contracts/execution";
import type { BotId, ProjectId } from "@exodus/contracts/protocol/identity";
import { canonicalizeToolId, NATIVE_READ_TOOLS } from "@exodus/provider-core/server/toolCeiling";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";

import { identifyProjectRoot } from "../../platform/filesystem/projectDirectory.ts";
import { FileDraftToolName, TOOL_SEARCH_NAME } from "../tool-policy/toolCatalog.ts";
import { readStoredGrant } from "./ProjectGrants.ts";

type FileTaskReview = NonNullable<ExecutionSnapshot["fileTaskReview"]>;
export type FileTaskReviewProjectScope = Omit<FileTaskReview, "messageId">;

// Intersect with previously admitted tools. This never creates a new capability.
const reviewTools = new Set<string>([
  ...NATIVE_READ_TOOLS,
  TOOL_SEARCH_NAME,
  `mcp__exodus__${TOOL_SEARCH_NAME}`,
  `mcp__exodus__${FileDraftToolName}`,
]);

export const restrictFileTaskReviewTools = (tools: readonly ToolId[]) =>
  tools.filter((id) => reviewTools.has(canonicalizeToolId(id)));

export const sameFileTaskReviewProjectScope = (
  left: FileTaskReviewProjectScope,
  right: FileTaskReviewProjectScope,
) =>
  left.grantRevision === right.grantRevision &&
  left.rootIdentity.device === right.rootIdentity.device &&
  left.rootIdentity.inode === right.rootIdentity.inode &&
  left.rootIdentity.birthtime === right.rootIdentity.birthtime;

// The selected project is existing, live, and explicitly work-authorized.
// The restriction itself never upgrades a grant, registers a folder or opens a workspace.
export const readFileTaskReviewProjectScope = Effect.fn("FileTaskReview.readProjectScope")(
  function* (
    botId: BotId,
    projectId: ProjectId,
    cwd: string,
    fileSystem: FileSystem.FileSystem | undefined,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const grant = yield* readStoredGrant(botId, projectId);
    if (grant?.status !== "active" || grant.access !== "work") return undefined;
    const [row] = yield* sql<{ cwd: string }>`
      SELECT workspace_root AS cwd FROM exodus_projects
      WHERE project_id = ${projectId} AND archived_at IS NULL AND deleted_at IS NULL
    `;
    if (!row || row.cwd !== cwd) return undefined;
    const root = yield* identifyProjectRoot(cwd, fileSystem).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    if (!root || root.realPath !== cwd) return undefined;
    return {
      grantRevision: grant.revision,
      rootIdentity: { device: root.device, inode: root.inode, birthtime: root.birthtime },
    } satisfies FileTaskReviewProjectScope;
  },
);
