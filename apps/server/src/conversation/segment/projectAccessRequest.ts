import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  BotProjectGrant,
  ProjectGrantRequestId,
  ProjectId,
  RequestId,
  TrimmedNonEmptyString,
} from "@exodus/contracts/protocol/identity";
import * as HostProcess from "@exodus/shared/HostProcess";
import { isPathWithin, isProtectedStatePath, RELEASE_HOME_NAME } from "@exodus/shared/devHome";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { readGrant } from "../../access/project-grants/ProjectGrants.ts";
import {
  createProjectGrantRequestInTx,
  type PendingProjectAccessPayload,
} from "../../access/project-grants/projectGrantRequestStore.ts";
import { readBotById } from "../../bot/identity/botStore.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import { identifyProjectRoot } from "../../platform/filesystem/projectDirectory.ts";
import { ManagedProjectFolders } from "../../workspace/project/store/ManagedProjectFolders.ts";
import { ProjectService } from "../../workspace/project/store/ProjectService.ts";
import { projectWorkspaceRejection } from "../../workspace/project/store/projectWorkspaceAdmission.ts";
import { readCurrentMainBindingInTx } from "../main/mainStore.ts";

export const RequestProjectAccessResult = Schema.Struct({
  status: Schema.Literals(["pending_approval", "already_accessible"]),
  requestId: Schema.NullOr(ProjectGrantRequestId),
  projectId: Schema.NullOr(ProjectId),
  workspaceRoot: Schema.String,
  requestedAccess: BotProjectGrant.fields.access,
  alreadyRegistered: Schema.Boolean,
  message: Schema.String,
});
export type RequestProjectAccessResult = typeof RequestProjectAccessResult.Type;

export type ProjectAccessDirectoryError =
  | { readonly code: "invalid_request"; readonly message: string }
  | { readonly code: "permission_denied"; readonly message: string }
  | { readonly code: "unavailable"; readonly message: string };

const encodeRequestResult = Schema.encodeEffect(RequestProjectAccessResult);
const decodeRequestResult = Schema.decodeUnknownEffect(RequestProjectAccessResult);
const decodeTrimmed = Schema.decodeUnknownSync(TrimmedNonEmptyString);

const checkStateDirProtection = Effect.fn("ProjectAccessRequest.checkStateDirProtection")(
  function* (candidatePath: string) {
    const path = yield* Path.Path;
    const home = yield* HostProcess.HomeDirectory;
    if (yield* isProtectedStatePath(candidatePath, home, true)) {
      return "Protected host state directories cannot be requested.";
    }
    const releaseHome = path.resolve(home, RELEASE_HOME_NAME);
    if (isPathWithin(path, releaseHome, candidatePath)) {
      return "Protected Exodus state directories cannot be requested.";
    }
    const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
    if (config && isPathWithin(path, config.baseDir, candidatePath)) {
      return "Active Exodus runtime state directories cannot be requested.";
    }
    return undefined;
  },
);

export const validateDirectoryAccessPath = Effect.fn("ProjectAccessRequest.validateDirectoryPath")(
  function* (rawPath: string) {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const trimmed = rawPath.trim();
    if (trimmed.length === 0 || !path.isAbsolute(trimmed)) {
      return yield* Effect.fail<ProjectAccessDirectoryError>({
        code: "invalid_request",
        message: "Provide an absolute local directory path.",
      });
    }
    const initialRejection =
      (yield* projectWorkspaceRejection(trimmed)) ?? (yield* checkStateDirProtection(trimmed));
    if (initialRejection !== undefined) {
      return yield* Effect.fail<ProjectAccessDirectoryError>({
        code: "permission_denied",
        message: initialRejection,
      });
    }
    const target = yield* identifyProjectRoot(trimmed, fs).pipe(
      Effect.mapError((): ProjectAccessDirectoryError => ({
        code: "invalid_request",
        message: "Directory does not exist or is not accessible on this host.",
      })),
    );
    if (
      target.realPath.trim() !== target.realPath ||
      path.dirname(target.realPath) === target.realPath
    ) {
      return yield* Effect.fail<ProjectAccessDirectoryError>({
        code: "permission_denied",
        message: "Choose a specific project folder instead of the filesystem root.",
      });
    }
    const canonicalRejection =
      (yield* projectWorkspaceRejection(target.realPath)) ??
      (yield* checkStateDirProtection(target.realPath));
    if (canonicalRejection !== undefined) {
      return yield* Effect.fail<ProjectAccessDirectoryError>({
        code: "permission_denied",
        message: canonicalRejection,
      });
    }
    return target;
  },
);

const findContainingRegisteredProject = Effect.fn("ProjectAccessRequest.findRegisteredProject")(
  function* (realPath: string) {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const projects = yield* ProjectService;
    const managed = Option.getOrUndefined(yield* Effect.serviceOption(ManagedProjectFolders));
    const snapshot = yield* projects.snapshot.pipe(
      Effect.mapError((): ProjectAccessDirectoryError => ({
        code: "unavailable",
        message: "Could not inspect registered projects.",
      })),
    );
    let best: {
      readonly projectId: ProjectId;
      readonly workspaceRoot: string;
      readonly realRoot: string;
    } | null = null;
    for (const project of snapshot.projects) {
      if (project.deletedAt !== null) continue;
      if (managed && (yield* managed.isScratchProject(project.id))) continue;
      const projectReal = yield* fs
        .realPath(project.workspaceRoot)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (projectReal === undefined) continue;
      if (projectReal === realPath || isPathWithin(path, projectReal, realPath)) {
        if (best === null || projectReal.length > best.realRoot.length) {
          best = {
            projectId: project.id,
            workspaceRoot: project.workspaceRoot,
            realRoot: projectReal,
          };
        }
      }
    }
    return best;
  },
);

const resolveGrantTarget = Effect.fn("ProjectAccessRequest.resolveGrantTarget")(function* (input: {
  readonly caller: ExecutionCallerContext;
  readonly rawPath: string;
  readonly requestedAccess: "read" | "work";
}) {
  const fs = yield* FileSystem.FileSystem;
  const target = yield* validateDirectoryAccessPath(input.rawPath);
  const matched = yield* findContainingRegisteredProject(target.realPath);
  if (matched === null) {
    return {
      projectId: null,
      workspaceRoot: decodeTrimmed(target.realPath),
      targetIdentity: target,
      alreadyRegistered: false,
    } as const;
  }
  const projectTarget = yield* identifyProjectRoot(matched.workspaceRoot, fs).pipe(
    Effect.mapError((): ProjectAccessDirectoryError => ({
      code: "unavailable",
      message: "The registered project folder could not be verified on disk.",
    })),
  );
  return {
    projectId: matched.projectId,
    workspaceRoot: decodeTrimmed(projectTarget.realPath),
    targetIdentity: projectTarget,
    alreadyRegistered: true,
  } as const;
});

const precheckExistingProjectAccess = Effect.fn("ProjectAccessRequest.precheck")(function* (input: {
  readonly caller: ExecutionCallerContext;
  readonly resolvedProjectId: ProjectId | null;
  readonly requestedAccess: "read" | "work";
  readonly switchMainConversation: boolean;
}) {
  const bot = yield* readBotById(input.caller.botId);
  if (bot?.lifecycle !== "active") return { kind: "inactive_bot" } as const;
  const existingGrant =
    input.resolvedProjectId === null
      ? undefined
      : yield* readGrant(input.caller.botId, input.resolvedProjectId);
  const currentBinding = input.switchMainConversation
    ? yield* readCurrentMainBindingInTx(input.caller.conversationId)
    : undefined;
  const accessSufficient =
    existingGrant?.status === "active" &&
    (input.requestedAccess === "read" || existingGrant.access === "work");
  const bindingSufficient =
    !input.switchMainConversation || currentBinding?.projectId === input.resolvedProjectId;
  if (input.resolvedProjectId !== null && accessSufficient && bindingSufficient) {
    return { kind: "already_accessible", access: existingGrant.access } as const;
  }
  return { kind: "request", grantRevision: existingGrant?.revision ?? null } as const;
});

const commitProjectAccessRequest = Effect.fn("ProjectAccessRequest.commit")(function* (input: {
  readonly caller: ExecutionCallerContext;
  readonly projectId: ProjectId | null;
  readonly workspaceRoot: typeof TrimmedNonEmptyString.Type;
  readonly access: "read" | "work";
  readonly reason: string;
  readonly alreadyRegistered: boolean;
  readonly pendingPayload: PendingProjectAccessPayload;
}) {
  const admission = yield* CommandAdmission;
  const receipt = yield* admission
    .admitInternal<RequestProjectAccessResult>(
      {
        requestId: RequestId.make(`project-access:${input.caller.bindingId}:${uuidV4Unsafe()}`),
        command: "access.requestProjectAccess",
        payload: {
          botId: input.caller.botId,
          conversationId: input.caller.conversationId,
          workspaceRoot: input.workspaceRoot,
          access: input.access,
          reason: input.reason,
        },
        encodeValue: (value) =>
          encodeRequestResult(value).pipe(Effect.map((encoded) => encoded as Schema.Json)),
      },
      Effect.gen(function* () {
        const created = yield* createProjectGrantRequestInTx({
          targetKind: "project_access",
          botId: input.caller.botId,
          projectId: input.projectId,
          requestedWorkspaceRoot: input.workspaceRoot,
          requestedAccess: input.access,
          reason: input.reason,
          conversationId: input.caller.conversationId,
          workItemId: null,
          pendingPayload: input.pendingPayload,
        });
        const value: RequestProjectAccessResult = {
          status: "pending_approval",
          requestId: created.request.requestId,
          projectId: created.request.projectId,
          workspaceRoot: input.workspaceRoot,
          requestedAccess: input.access,
          alreadyRegistered: input.alreadyRegistered,
          message:
            "Sent a folder access request to the user. Wait for their approval before reading or modifying files there.",
        };
        return { value, changes: created.changes, effects: [] as const };
      }),
    )
    .pipe(
      Effect.mapError((): ProjectAccessDirectoryError => ({
        code: "unavailable",
        message: "Could not record the folder access request.",
      })),
    );
  if (receipt.outcome.kind === "error") {
    return yield* Effect.fail<ProjectAccessDirectoryError>({
      code: "unavailable",
      message: `Folder access request rejected (${receipt.outcome.error._tag}).`,
    });
  }
  return yield* decodeRequestResult(receipt.outcome.value).pipe(
    Effect.mapError((): ProjectAccessDirectoryError => ({
      code: "unavailable",
      message: "Could not read back the folder access request result.",
    })),
  );
});

export const requestBotProjectAccess = Effect.fn("ProjectAccessRequest.request")(function* (input: {
  readonly caller: ExecutionCallerContext;
  readonly path: string;
  readonly access: "read" | "work";
  readonly reason: string;
}) {
  if (input.caller.kind !== "bot_main" && input.caller.kind !== "room_member") {
    return yield* Effect.fail<ProjectAccessDirectoryError>({
      code: "permission_denied",
      message: "Only direct or Room Bot conversations may request local folder access.",
    });
  }
  const trimmedReason = input.reason.trim();
  if (trimmedReason.length === 0) {
    return yield* Effect.fail<ProjectAccessDirectoryError>({
      code: "invalid_request",
      message: "Provide a concise reason for requesting folder access.",
    });
  }
  const resolved = yield* resolveGrantTarget({
    caller: input.caller,
    rawPath: input.path,
    requestedAccess: input.access,
  });
  const sql = yield* SqlClient.SqlClient;
  const switchMainConversation = input.caller.kind === "bot_main";
  const precheck = yield* precheckExistingProjectAccess({
    caller: input.caller,
    resolvedProjectId: resolved.projectId,
    requestedAccess: input.access,
    switchMainConversation,
  }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError((): ProjectAccessDirectoryError => ({
      code: "unavailable",
      message: "Could not check current folder permissions.",
    })),
  );
  if (precheck.kind === "inactive_bot") {
    return yield* Effect.fail<ProjectAccessDirectoryError>({
      code: "permission_denied",
      message: "This Bot is not active.",
    });
  }
  if (precheck.kind === "already_accessible") {
    return {
      status: "already_accessible",
      requestId: null,
      projectId: resolved.projectId,
      workspaceRoot: resolved.workspaceRoot,
      requestedAccess: precheck.access ?? "read",
      alreadyRegistered: true,
      message: "This folder is already bound and accessible in this conversation.",
    } satisfies RequestProjectAccessResult;
  }
  return yield* commitProjectAccessRequest({
    caller: input.caller,
    projectId: resolved.projectId,
    workspaceRoot: resolved.workspaceRoot,
    access: input.access,
    reason: trimmedReason,
    alreadyRegistered: resolved.alreadyRegistered,
    pendingPayload: {
      kind: "project_access",
      botId: input.caller.botId,
      conversationId: input.caller.conversationId,
      projectId: resolved.projectId,
      requestedWorkspaceRoot: resolved.workspaceRoot,
      requestedAccess: input.access,
      switchMainConversation,
      target: {
        ...resolved.targetIdentity,
        grantRevision: precheck.grantRevision,
      },
    },
  });
});
