import type { WorkbenchFolderCommand, WorkbenchFolderResult } from "@exodus/contracts/workspace";
import { CommandId, ProjectId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import { identifyProjectRoot } from "../../../platform/filesystem/projectDirectory.ts";
import { canonicalJsonDigest } from "../../../protocol/command/CommandReceipts.ts";
import { validDocumentName } from "../../files/fs/documentPath.ts";
import { projectWorkspaceRejection } from "./projectWorkspaceAdmission.ts";
import { ProjectService } from "./ProjectService.ts";
import { ProjectStoreV2 } from "./ProjectStore.ts";

const choose = Effect.fn("Workbench.chooseFolder")(function* (
  sessionId: string,
  input: WorkbenchFolderCommand,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const projects = yield* ProjectService;
  const store = yield* ProjectStoreV2;
  if (
    !path.isAbsolute(input.path) ||
    (input.childName !== undefined && !validDocumentName(input.childName))
  )
    return { kind: "invalid" } as const;
  if (yield* projectWorkspaceRejection(input.path)) return { kind: "denied" } as const;
  const parent = yield* identifyProjectRoot(input.path, fs);
  const workspaceRoot =
    input.childName === undefined ? parent.realPath : path.join(parent.realPath, input.childName);
  if (yield* projectWorkspaceRejection(workspaceRoot)) return { kind: "denied" } as const;
  const identity = canonicalJsonDigest({ sessionId, parent, child: input.childName ?? null });
  if (input.action === "inspect") return { kind: "preview", identity, workspaceRoot } as const;
  if (input.identity !== identity) return { kind: "conflict" } as const;
  if (input.childName !== undefined) {
    const made = yield* Effect.result(fs.makeDirectory(workspaceRoot, { recursive: false }));
    if (made._tag === "Failure")
      return {
        kind: made.failure.reason._tag === "AlreadyExists" ? "conflict" : "failed",
      } as const;
  }
  // Registering a folder neither initializes Git nor selects it for any conversation.
  return yield* Effect.gen(function* () {
    const target = yield* identifyProjectRoot(workspaceRoot, fs);
    if (target.realPath !== workspaceRoot) return { kind: "conflict" } as const;
    const owners = [];
    for (const row of yield* store.list()) {
      const root = yield* fs
        .realPath(row.workspaceRoot)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (root === workspaceRoot) owners.push(row.projectId);
    }
    if (owners.length > 1) return { kind: "conflict" } as const;
    if (owners[0])
      return { kind: "registered", projectId: owners[0], workspaceRoot, created: false } as const;
    const { project, created } = yield* projects.bootstrap({
      commandId: CommandId.make(uuidV4Unsafe()),
      projectId: ProjectId.make(uuidV4Unsafe()),
      title: path.basename(workspaceRoot) || workspaceRoot,
      workspaceRoot,
    });
    return { kind: "registered", projectId: project.id, workspaceRoot, created } as const;
  }).pipe(
    Effect.orElseSucceed(
      () => ({ kind: input.childName === undefined ? "failed" : "created_unregistered" }) as const,
    ),
  );
});
export const workbenchFolder = Effect.fn("Workbench.folder")(function* (
  sessionId: string,
  input: WorkbenchFolderCommand,
) {
  return yield* choose(sessionId, input).pipe(
    Effect.orElseSucceed((): WorkbenchFolderResult => ({ kind: "failed" })),
  );
});
