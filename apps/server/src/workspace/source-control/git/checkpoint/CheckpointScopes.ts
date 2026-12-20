import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionCheckpoint, ExecutionCheckpointScope } from "@exodus/contracts/execution";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type * as WorkspaceFolders from "../../../files/fs/WorkspaceFolders.ts";

const ROOT_CHECKPOINT_SCOPE_NAME = "root";

export function checkpointIdForScopeOrdinal(
  idAllocator: IdAllocator.IdAllocatorV2["Service"],
  input: { readonly scopeId: CheckpointScopeId; readonly ordinalWithinScope: number },
) {
  return idAllocator.allocate.checkpoint({
    checkpointScopeId: input.scopeId,
    name: String(input.ordinalWithinScope),
  });
}

export const prepareRootRunScope = Effect.fn("CheckpointScopes.prepareRootRunScope")(function* (
  idAllocator: IdAllocator.IdAllocatorV2["Service"],
  input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly rootNodeId: NodeId;
    readonly providerThreadId: ProviderThreadId;
    readonly cwd: string;
    readonly createdAt: DateTime.Utc;
  },
) {
  const scopeId = yield* idAllocator.allocate.checkpointScope({
    threadId: input.threadId,
    name: ROOT_CHECKPOINT_SCOPE_NAME,
  });
  return {
    id: scopeId,
    threadId: input.threadId,
    runId: input.runId,
    nodeId: input.rootNodeId,
    parentScopeId: null,
    providerThreadId: input.providerThreadId,
    kind: "root_run",
    ordinalWithinParent: 0,
    advancesAppRunCount: true,
    cwd: input.cwd,
    createdAt: input.createdAt,
  } satisfies ExecutionCheckpointScope;
});

export function makeCheckpointRecord(input: {
  readonly id: CheckpointId;
  readonly scope: ExecutionCheckpointScope;
  readonly runId: RunId | null;
  readonly nodeId: NodeId;
  readonly parentCheckpointId: CheckpointId | null;
  readonly ordinalWithinScope: number;
  readonly appRunOrdinal: number | null;
  readonly ref: CheckpointRef;
  readonly status: ExecutionCheckpoint["status"];
  readonly files: ExecutionCheckpoint["files"];
  readonly capturedAt: DateTime.Utc;
}): ExecutionCheckpoint {
  return {
    id: input.id,
    threadId: input.scope.threadId,
    scopeId: input.scope.id,
    runId: input.runId,
    nodeId: input.nodeId,
    parentCheckpointId: input.parentCheckpointId,
    ordinalWithinScope: input.ordinalWithinScope,
    appRunOrdinal: input.appRunOrdinal,
    ref: input.ref,
    status: input.status,
    files: input.files,
    capturedAt: input.capturedAt,
  };
}

export const repositoryScopesIfReadable = Effect.fn("CheckpointScopes.repositoryScopes")(
  function* (input: {
    readonly workspaceFolders: WorkspaceFolders.WorkspaceFolders["Service"];
    readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
    readonly rootScope: ExecutionCheckpointScope;
    readonly projectId: ProjectId;
    readonly worktreePath: string | null;
  }) {
    const workspace = yield* input.workspaceFolders.forThread({
      projectId: input.projectId,
      worktreePath: input.worktreePath,
    });
    const submodules = yield* input.workspaceFolders.submodules({
      projectId: input.projectId,
      worktreePath: input.worktreePath,
      folders: workspace.folders,
    });
    return yield* Effect.forEach(
      [...workspace.folders.filter((folder) => folder.isGitRepository), ...submodules],
      (folder) =>
        input.idAllocator.allocate
          .checkpointScope({
            threadId: input.rootScope.threadId,
            name: `repository:${folder.repositoryPath ?? folder.path}`,
          })
          .pipe(
            Effect.map(
              (id) =>
                ({
                  id,
                  threadId: input.rootScope.threadId,
                  runId: input.rootScope.runId,
                  nodeId: input.rootScope.nodeId,
                  parentScopeId: input.rootScope.id,
                  providerThreadId: input.rootScope.providerThreadId,
                  kind: "manual",
                  ordinalWithinParent: 1,
                  advancesAppRunCount: false,
                  cwd: folder.path,
                  label: folder.name,
                  repositoryPath: folder.repositoryPath ?? folder.path,
                  createdAt: input.rootScope.createdAt,
                }) satisfies ExecutionCheckpointScope,
            ),
          ),
    );
  },
  (effect, input) =>
    effect.pipe(
      Effect.catch((cause) =>
        Effect.logWarning("orchestration V2 repository checkpoint scopes unavailable", {
          threadId: input.rootScope.threadId,
          cause,
        }).pipe(Effect.as(null)),
      ),
    ),
);

export const repositoryScopes = (
  input: Parameters<typeof repositoryScopesIfReadable>[0],
): Effect.Effect<ReadonlyArray<ExecutionCheckpointScope>> =>
  repositoryScopesIfReadable(input).pipe(Effect.map((scopes) => scopes ?? []));
