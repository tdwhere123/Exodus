import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Hex from "effect/encoding/Hex";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../../../../access/disclosure/SourceAuthorization.ts";
import {
  ExodusToolCategoryTag,
  FileDraftToolName,
} from "../../../../../access/tool-policy/toolExposurePolicy.ts";
import { readBotById } from "../../../../../bot/identity/botStore.ts";
import { ThreadManagementService } from "../../../../../execution/threads/ThreadManagementService.ts";
import {
  McpInvocationContext,
  hiddenFromOutsideClients,
} from "../../../../../protocol/command/McpInvocationContext.ts";
import { readToolExecutionCaller } from "../../../../../source/reader/personaAccess.ts";
import { WorkspaceFileSystem } from "../../../../../workspace/files/fs/WorkspaceFileSystem.ts";
import { DraftProposalStore } from "../../../../../workspace/files/leases/draftProposalStore.ts";
import { ManagedProjectFolders } from "../../../../../workspace/project/store/ManagedProjectFolders.ts";
import { ProjectService } from "../../../../../workspace/project/store/ProjectService.ts";
import * as McpToolAccess from "../../../access/McpToolAccess.ts";

const limit = 65_536;
const isMcpFailure = Schema.is(OrchestratorMcpFailure);
const Digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const Text = Schema.String.check(Schema.isMaxLength(limit));
const FileDraftInput = Schema.Struct({
  operation: Schema.Literals(["read_base", "submit"]),
  relativePath: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1_024)),
  expectedDigest: Schema.optionalKey(Digest),
  content: Schema.optionalKey(Text),
});
const FileDraftResult = Schema.Union([
  Schema.Struct({
    operation: Schema.Literal("read_base"),
    relativePath: Schema.String,
    digest: Digest,
    contents: Text,
  }),
  Schema.Struct({
    operation: Schema.Literal("submit"),
    relativePath: Schema.String,
    proposalId: Schema.String,
    status: Schema.Literal("pending"),
  }),
]);
const denied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "File drafts require a live Bot run in its authorized shared project root.",
});
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "File proposal unavailable.",
  });

const runFileDraftTool = Effect.fn("ExodusMcp.fileDraft")(function* (
  input: typeof FileDraftInput.Type,
) {
  const scope = yield* McpInvocationContext;
  const thread = scope.thread;
  if (
    !thread?.execution ||
    scope.client !== undefined ||
    scope.executionKind === "ephemeral_worker"
  ) {
    return yield* denied;
  }
  const auth = yield* SourceAuthorization;
  const credential = {
    threadId: thread.threadId,
    providerInstanceId: thread.providerInstanceId,
    execution: thread.execution,
  };
  const readCaller = readToolExecutionCaller(auth, credential, FileDraftToolName).pipe(
    Effect.mapError(unavailable),
  );
  const caller = yield* readCaller;
  if (!caller || caller.kind === "ephemeral_worker" || caller.projectId === null) {
    return yield* denied;
  }
  const projectId = caller.projectId;
  const threads = yield* ThreadManagementService;
  const shell = yield* threads.getThreadShell(caller.threadId).pipe(Effect.mapError(unavailable));
  if (!shell || shell.deletedAt !== null || shell.projectId !== projectId) return yield* denied;
  const projects = yield* ProjectService;
  const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
  const managedFolders = yield* ManagedProjectFolders;
  if (Option.isNone(project) || (yield* managedFolders.isScratchProject(projectId)))
    return yield* denied;
  const cwd = project.value.workspaceRoot;
  // The shell's launch directory can explicitly be the project root. Only a
  // different checkout is ineligible: the review UI always opens the shared root.
  if (shell.worktreePath !== null && shell.worktreePath !== cwd) return yield* denied;
  const files = yield* WorkspaceFileSystem;
  const file = yield* files
    .readFile({ cwd, relativePath: input.relativePath })
    .pipe(Effect.mapError(() => invalid("Select an existing text file in this project.")));
  if (file.exists === false || file.truncated || file.contents.length > limit) {
    return yield* invalid(
      "Only existing, non-truncated text files up to 65536 characters are supported.",
    );
  }
  // Bind the digest to the very bytes delivered as the baseline, not a second disk read.
  const hashed = yield* Effect.tryPromise({
    try: () => crypto.subtle.digest("SHA-256", new TextEncoder().encode(file.contents)),
    catch: unavailable,
  });
  const digest = Hex.encode(new Uint8Array(hashed));
  if (file.digest !== digest) {
    return yield* invalid(
      "The file changed during reading or is not plain UTF-8. Reload the baseline.",
    );
  }
  if (input.operation === "read_base") {
    if (input.content !== undefined || input.expectedDigest !== undefined) {
      return yield* invalid("read_base takes only a relative file path.");
    }
    return {
      operation: "read_base",
      relativePath: file.relativePath,
      digest,
      contents: file.contents,
    } as const;
  }
  const content = input.content;
  if (content === undefined || input.expectedDigest !== digest || content.includes("\0")) {
    return yield* invalid(
      "Read the current baseline before submitting text with its expectedDigest.",
    );
  }
  if (file.contents === content) return yield* invalid("The proposal does not change this file.");
  const sql = yield* SqlClient.SqlClient;
  const drafts = yield* DraftProposalStore;
  return yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const live = yield* readCaller;
        if (live?.botId !== caller.botId || live.projectId !== projectId) return yield* denied;
        const currentProject = yield* projects
          .getById(projectId)
          .pipe(Effect.mapError(unavailable));
        if (Option.isNone(currentProject) || currentProject.value.workspaceRoot !== cwd)
          return yield* denied;
        const bot = yield* readBotById(live.botId).pipe(Effect.mapError(unavailable));
        if (!bot) return yield* denied;
        const proposal = yield* drafts
          .submit({
            resource: { kind: "workspace_file", projectId, cwd, relativePath: file.relativePath },
            baseDigest: digest,
            content,
            authorKind: "bot",
            authorBotId: bot.botId,
            authorLabel: bot.name,
          })
          .pipe(Effect.mapError(unavailable));
        return {
          operation: "submit",
          relativePath: file.relativePath,
          proposalId: proposal.proposalId,
          status: "pending",
        } as const;
      }),
    )
    .pipe(Effect.mapError((error) => (isMcpFailure(error) ? error : unavailable())));
});

const FileDraftTool = Tool.make(FileDraftToolName, {
  description:
    "Propose a non-destructive text edit in the current shared project for human review. First call read_base with relativePath, then submit with the exact digest as expectedDigest and the complete replacement text as content. Nothing is written to the file until a human accepts the proposal.",
  parameters: FileDraftInput,
  success: FileDraftResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext,
    SourceAuthorization,
    ThreadManagementService,
    ProjectService,
    ManagedProjectFolders,
    WorkspaceFileSystem,
    DraftProposalStore,
    SqlClient.SqlClient,
  ],
})
  .annotate(Tool.Title, "Propose a file edit")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(ExodusToolCategoryTag, "project_orchestration")
  .annotate(McpSchema.EnabledWhen, hiddenFromOutsideClients);

export const FileDraftToolkit = Toolkit.make(FileDraftTool);
export const layerFileDraftHandlers = McpToolAccess.toLayer(FileDraftToolkit, {
  [FileDraftToolName]: McpToolAccess.actsAsCaller(runFileDraftTool),
});
