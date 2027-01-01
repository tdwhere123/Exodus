import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  type PersonalReadFolderRequest,
  type PersonalReadFolderResponse,
  type ExecutionCallerContext,
} from "@exodus/contracts/access";
import {
  ExecutionBindingProjection,
  RequestId,
  type BotId,
  type EnvironmentId,
  type Revision,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import { isPathWithin, isExcludedPersonalReadRelativePath } from "@exodus/shared/devHome";
import { readCurrentMainBindingInTx } from "../../main/mainStore.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Result from "effect/Result";
import * as Option from "effect/Option";
import * as DateTime from "effect/DateTime";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import {
  isLiveLocalDesktopOwnerSession,
  isLocalDesktopOwnerHost,
} from "../../../access/session/localDesktopOwner.ts";
import type { AuthenticatedSession } from "../../../protocol/auth/EnvironmentAuthTag.ts";
import { ServerConfig } from "../../../platform/config/ServerConfig.ts";
import { ServerEnvironment } from "../../../platform/identity/ServerEnvironmentTag.ts";
import { CommandAdmission } from "../../../execution/binding/CommandAdmission.ts";
import { canonicalJsonDigest } from "../../../protocol/command/UnifiedCommandReceiptStore.ts";
import {
  matchesPersonalRootIdentity,
  verifyPersonalReadRoot,
  type PersonalRootIdentity,
} from "./personalReadFolderPolicy.ts";

type ScopeRow = PersonalRootIdentity & {
  scopeId: string;
  status: "active" | "revoked";
  revision: Revision;
};

const readRows = Effect.fn("PersonalReadFolders.readRows")(function* (
  botId: BotId,
  environmentId: EnvironmentId,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<ScopeRow>`
    SELECT scope_id AS scopeId, root_path AS realPath, device, inode, birthtime, status, revision
    FROM exodus_personal_read_folders WHERE bot_id=${botId} AND environment_id=${environmentId}
    ORDER BY scope_id`;
});

const stateDigest = (rows: readonly ScopeRow[]) => canonicalJsonDigest(rows);
const candidateDigest = (
  environmentId: EnvironmentId,
  botId: BotId,
  target: PersonalRootIdentity,
) =>
  canonicalJsonDigest([
    environmentId,
    botId,
    target.realPath,
    target.device,
    target.inode,
    target.birthtime,
  ]);
const refused = (reason: Extract<PersonalReadFolderResponse, { kind: "rejected" }>["reason"]) =>
  ({ kind: "rejected", reason }) as const;

const authorizeOwner = Effect.fn("PersonalReadFolders.requireOwner")(function* (
  session: AuthenticatedSession | undefined,
  botId: BotId,
  mode: "grant" | "inspect",
) {
  const config = yield* ServerConfig;
  const now = DateTime.formatIso(yield* DateTime.now);
  if (
    !session ||
    !session.scopes.includes(AuthAccessWriteScope) ||
    !session.scopes.includes(AuthFilesystemReadScope) ||
    !(yield* isLiveLocalDesktopOwnerSession(config, session, now))
  )
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  const sql = yield* SqlClient.SqlClient;
  const [active] = yield* sql`SELECT 1 FROM exodus_bots
    WHERE bot_id=${botId} AND deletion_barrier_at IS NULL
      AND (lifecycle='active' OR (${mode}='inspect' AND lifecycle='archived'))
      AND EXISTS (
        SELECT 1 FROM auth_sessions WHERE session_id=${session.sessionId}
          AND EXISTS(SELECT 1 FROM json_each(scopes) WHERE value=${AuthAccessWriteScope})
          AND EXISTS(SELECT 1 FROM json_each(scopes) WHERE value=${AuthFilesystemReadScope})
      )`;
  if (!active) return yield* Effect.fail({ _tag: "permission_denied" } as const);
});

const toState = Effect.fn("PersonalReadFolders.toState")(function* (
  environmentId: EnvironmentId,
  rows: readonly ScopeRow[],
) {
  const path = yield* Path.Path;
  return {
    kind: "state",
    environmentId,
    stateDigest: stateDigest(rows),
    folders: rows.map((row) => ({
      scopeId: row.scopeId,
      path: row.realPath,
      title: path.basename(row.realPath),
      status: row.status,
      revision: row.revision,
    })),
  } satisfies PersonalReadFolderResponse;
});

const decodeBindingProjection = Schema.decodeUnknownEffect(ExecutionBindingProjection);

const invalidateReadBindings = Effect.fn("PersonalReadFolders.invalidateBindings")(function* (
  botId: BotId,
  scopeId: string,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`UPDATE exodus_execution_bindings
    SET status='invalidated',invalidation_reason='grant_revoked',version=version+1,updated_at=${now}
    WHERE bot_id=${botId} AND status='valid'
      AND binding_id IN (SELECT binding_id FROM exodus_binding_personal_read_dependencies WHERE scope_id=${scopeId})
    RETURNING binding_id AS bindingId,conversation_id AS conversationId,bot_id AS botId,kind,generation,
      project_id AS projectId,matter_id AS matterId,thread_id AS threadId,status,version,
      invalidation_reason AS invalidationReason,created_at AS createdAt,updated_at AS updatedAt`;
  return yield* Effect.forEach(rows, (row) =>
    decodeBindingProjection(row).pipe(
      Effect.orDie,
      Effect.map(
        (value) =>
          ({
            kind: "upsert",
            entity: { entity: "binding", value },
          }) satisfies DomainProjectionChange,
      ),
    ),
  );
});

const readOwnerRows = Effect.fn("PersonalReadFolders.ownerRows")(function* (
  session: AuthenticatedSession | undefined,
  botId: BotId,
  environmentId: EnvironmentId,
  mode: "grant" | "inspect" = "inspect",
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* authorizeOwner(session, botId, mode);
      return yield* readRows(botId, environmentId);
    }),
  );
});

const prepareFolders = Effect.fn("PersonalReadFolders.prepare")(function* (
  session: AuthenticatedSession | undefined,
  botId: BotId,
  environmentId: EnvironmentId,
  input: Extract<PersonalReadFolderRequest, { action: "prepare" }>,
) {
  const before = yield* readOwnerRows(session, botId, environmentId, "grant");
  const path = yield* Path.Path;
  const candidates: Extract<
    PersonalReadFolderResponse,
    { kind: "prepared" }
  >["candidates"][number][] = [];
  const rejected: Extract<PersonalReadFolderResponse, { kind: "prepared" }>["rejected"][number][] =
    [];
  for (const request of input.paths) {
    const outcome = yield* Effect.result(verifyPersonalReadRoot(request.path));
    const label = request.label === undefined ? {} : { label: request.label };
    if (Result.isFailure(outcome)) {
      rejected.push({ ...label, reason: outcome.failure.reason });
      continue;
    }
    const identity = outcome.success;
    if (!candidates.some((candidate) => candidate.path === identity.realPath)) {
      candidates.push({
        ...label,
        path: identity.realPath,
        title: path.basename(identity.realPath),
        candidateDigest: candidateDigest(environmentId, botId, identity),
      });
    }
  }
  const after = yield* readOwnerRows(session, botId, environmentId, "grant");
  if (stateDigest(before) !== stateDigest(after)) return refused("conflict");
  return {
    kind: "prepared",
    environmentId,
    stateDigest: stateDigest(after),
    candidates,
    rejected,
  } satisfies PersonalReadFolderResponse;
});

const invalidated = { _tag: "target_invalidated" } as const;
const confirmIdentities = Effect.fn("PersonalReadFolders.confirmIdentities")(function* (
  input: Extract<PersonalReadFolderRequest, { action: "confirm" }>,
  environmentId: EnvironmentId,
) {
  const out: PersonalRootIdentity[] = [];
  for (const selection of input.selected) {
    const target = yield* verifyPersonalReadRoot(selection.path).pipe(
      Effect.mapError(() => invalidated),
    );
    if (
      target.realPath !== selection.path ||
      candidateDigest(environmentId, input.botId, target) !== selection.candidateDigest ||
      out.some((row) => row.realPath === target.realPath)
    )
      return yield* Effect.fail(invalidated);
    out.push(target);
  }
  return out;
});

const applyConfirmation = Effect.fn("PersonalReadFolders.confirm")(function* (
  botId: BotId,
  environmentId: EnvironmentId,
  rows: readonly ScopeRow[],
  targets: readonly PersonalRootIdentity[],
  now: string,
) {
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const changes: DomainProjectionChange[] = [];
  const allPaths = [
    ...new Set([
      ...rows.filter((row) => row.status === "active").map((row) => row.realPath),
      ...targets.map((target) => target.realPath),
    ]),
  ];
  if (
    rows.length +
      targets.filter((target) => !rows.some((row) => row.realPath === target.realPath)).length >
      128 ||
    allPaths.some((a) => allPaths.some((b) => a !== b && isPathWithin(path, a, b)))
  )
    return yield* Effect.fail(invalidated);
  for (const target of targets) {
    const row = rows.find((row) => row.realPath === target.realPath);
    if (row?.status === "active" && matchesPersonalRootIdentity(row, target)) continue;
    if (row) {
      changes.push(...(yield* invalidateReadBindings(botId, row.scopeId, now)));
      yield* sql`UPDATE exodus_personal_read_folders
        SET device=${target.device},inode=${target.inode},birthtime=${target.birthtime},
            status='active',revision=revision+1,updated_at=${now}
        WHERE scope_id=${row.scopeId} AND revision=${row.revision}`;
    } else {
      yield* sql`INSERT INTO exodus_personal_read_folders(
        scope_id,environment_id,bot_id,root_path,device,inode,birthtime,status,revision,created_at,updated_at
      ) VALUES(
        ${uuidV4Unsafe()},${environmentId},${botId},${target.realPath},${target.device},${target.inode},
        ${target.birthtime},'active',1,${now},${now}
      )`;
    }
  }
  return changes;
});

const applyRevocation = Effect.fn("PersonalReadFolders.revoke")(function* (
  botId: BotId,
  rows: readonly ScopeRow[],
  scopeId: string,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const row = rows.find((row) => row.scopeId === scopeId);
  if (!row) return yield* Effect.fail(invalidated);
  if (row.status === "revoked") return [];
  yield* sql`UPDATE exodus_personal_read_folders SET status='revoked',revision=revision+1,updated_at=${now}
    WHERE scope_id=${scopeId} AND revision=${row.revision}`;
  return yield* invalidateReadBindings(botId, scopeId, now);
});

const writeOwnerChange = Effect.fn("PersonalReadFolders.write")(function* (
  input: Extract<PersonalReadFolderRequest, { action: "confirm" | "revoke" }>,
  session: AuthenticatedSession,
  environmentId: EnvironmentId,
) {
  const config = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const admission = yield* CommandAdmission;
  const checkOwner = authorizeOwner(
    session,
    input.botId,
    input.action === "confirm" ? "grant" : "inspect",
  ).pipe(Effect.provideService(ServerConfig, config));
  const payload = {
    action: input.action,
    botId: input.botId,
    environmentId,
    expectedStateDigest: input.expectedStateDigest,
    ...(input.action === "confirm"
      ? { digests: input.selected.map((selection) => selection.candidateDigest).toSorted() }
      : { scopeId: input.scopeId }),
  };
  const receipt = yield* admission.admitInternal(
    {
      requestId: RequestId.make(
        "personal-read:" + canonicalJsonDigest([session.sessionId, payload]),
      ),
      command: "personalReadFolders." + input.action,
      payload,
      encodeValue: () => Effect.succeed(true),
    },
    Effect.gen(function* () {
      const rows = yield* readRows(input.botId, environmentId);
      if (stateDigest(rows) !== input.expectedStateDigest) return yield* Effect.fail(invalidated);
      const now = DateTime.formatIso(yield* DateTime.now);
      const changes =
        input.action === "confirm"
          ? yield* applyConfirmation(
              input.botId,
              environmentId,
              rows,
              yield* confirmIdentities(input, environmentId),
              now,
            )
          : yield* applyRevocation(input.botId, rows, input.scopeId, now);
      return { value: true, changes, effects: [] as const };
    }).pipe(
      Effect.provideService(ServerConfig, config),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    ),
    checkOwner,
  );
  if (receipt.outcome.kind === "error") {
    return refused(
      receipt.outcome.error._tag === "permission_denied" ? "permission_denied" : "conflict",
    );
  }
  return yield* toState(environmentId, yield* readOwnerRows(session, input.botId, environmentId));
});

export const managePersonalReadFolders = Effect.fn("PersonalReadFolders.manage")(
  function* (session: AuthenticatedSession | undefined, input: PersonalReadFolderRequest) {
    const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
    const rows = yield* readOwnerRows(
      session,
      input.botId,
      environmentId,
      input.action === "prepare" || input.action === "confirm" ? "grant" : "inspect",
    );
    if (input.action === "list") return yield* toState(environmentId, rows);
    if (input.action === "prepare")
      return yield* prepareFolders(session, input.botId, environmentId, input);
    if (!session) return refused("permission_denied");
    if (stateDigest(rows) !== input.expectedStateDigest) return refused("conflict");
    if (
      input.action === "confirm" &&
      Result.isFailure(yield* Effect.result(confirmIdentities(input, environmentId)))
    ) {
      return refused("invalid_selection");
    }
    return yield* writeOwnerChange(input, session, environmentId);
  },
  Effect.catch((error) =>
    Effect.succeed(
      refused(
        typeof error === "object" &&
          error !== null &&
          "_tag" in error &&
          error._tag === "permission_denied"
          ? "permission_denied"
          : "unavailable",
      ),
    ),
  ),
);

export const PersonalReadScopeProof = Schema.Struct({
  scopeId: Schema.String.check(Schema.isUUID(4)),
  revision: Schema.Int.check(Schema.isGreaterThan(0)),
  rootDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
});
export type PersonalReadScopeProof = typeof PersonalReadScopeProof.Type;

const readDenied = { _tag: "permission_denied" } as const;

const requireCurrentPersonalMain = Effect.fn("PersonalReadFolders.currentMain")(function* (
  caller: ExecutionCallerContext,
  runId: RunId,
) {
  if (caller.kind !== "bot_main" || caller.projectId !== null)
    return yield* Effect.fail(readDenied);
  if (!isLocalDesktopOwnerHost(yield* ServerConfig)) return yield* Effect.fail(readDenied);
  const sql = yield* SqlClient.SqlClient;
  const current = yield* readCurrentMainBindingInTx(caller.conversationId);
  if (
    !current ||
    current.bindingId !== caller.bindingId ||
    current.generation !== caller.generation ||
    current.botId !== caller.botId ||
    current.projectId !== null ||
    current.threadId !== caller.threadId ||
    current.environmentId !== "local" ||
    current.status !== "valid"
  )
    return yield* Effect.fail(readDenied);
  const [active] =
    yield* sql`SELECT 1 FROM exodus_runs r JOIN exodus_bots b ON b.bot_id=${caller.botId}
      JOIN exodus_messages m ON m.run_id=r.run_id
        AND m.message_id=json_extract(r.payload_json,'$.userMessageId')
      WHERE r.run_id=${runId} AND r.thread_id=${caller.threadId}
        AND r.status IN ('running','waiting') AND r.completed_at IS NULL
        AND b.lifecycle='active' AND b.deletion_barrier_at IS NULL
        AND m.role='user' AND json_extract(m.payload_json,'$.createdBy')='user'
        AND json_extract(m.payload_json,'$.creationSource') IN ('web','mobile')
        AND json_extract(m.payload_json,'$.senderThreadId') IS NULL
        AND json_extract(m.payload_json,'$.linkedSender') IS NULL
        AND json_extract(m.payload_json,'$.idleCompaction') IS NULL
        AND coalesce(json_extract(m.payload_json,'$.workflowScript'),0)=0
        AND json_extract(m.payload_json,'$.delegatedCompletion') IS NULL
        AND json_extract(m.payload_json,'$.notification') IS NULL
        AND json_extract(m.payload_json,'$.workerQuestionOverride') IS NULL`;
  if (!active) return yield* Effect.fail(readDenied);
});

const recordReadDependency = Effect.fn("PersonalReadFolders.recordDependency")(function* (
  row: ScopeRow,
  bindingId: ExecutionCallerContext["bindingId"],
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO exodus_binding_personal_read_dependencies(
    scope_id,binding_id,scope_revision,recorded_at
  ) VALUES(
    ${row.scopeId},${bindingId},${row.revision},strftime('%Y-%m-%dT%H:%M:%fZ','now')
  ) ON CONFLICT DO NOTHING`;
});

export const authorizePersonalReadTarget = Effect.fn("PersonalReadFolders.authorizeTarget")(
  function* (
    caller: ExecutionCallerContext,
    runId: RunId,
    input: {
      id: string;
      tool: string;
      path: string;
      requestId?: string;
      personalReadScope?: PersonalReadScopeProof;
    },
    preview: boolean,
  ) {
    if (
      caller.kind !== "bot_main" ||
      caller.projectId !== null ||
      (input.tool !== "read" && input.tool !== "ls") ||
      input.requestId !== undefined ||
      (preview && input.personalReadScope !== undefined)
    )
      return yield* Effect.fail(readDenied);
    const path = yield* Path.Path;
    const env = yield* Effect.serviceOption(ServerEnvironment);
    if (Option.isNone(env)) return yield* Effect.fail(readDenied);
    const environmentId = yield* env.value.getEnvironmentId;
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* requireCurrentPersonalMain(caller, runId);
        const rows = (yield* readRows(caller.botId, environmentId)).filter(
          (row) => row.status === "active" && isPathWithin(path, row.realPath, input.path),
        );
        const row = rows[0];
        if (rows.length !== 1 || !row) return yield* Effect.fail(readDenied);
        const fresh = yield* verifyPersonalReadRoot(row.realPath).pipe(
          Effect.mapError(() => readDenied),
        );
        if (
          !matchesPersonalRootIdentity(row, fresh) ||
          isExcludedPersonalReadRelativePath(path.relative(row.realPath, input.path))
        )
          return yield* Effect.fail(readDenied);
        const proof = {
          scopeId: row.scopeId,
          revision: row.revision,
          rootDigest: canonicalJsonDigest([
            candidateDigest(environmentId, caller.botId, fresh),
            row.scopeId,
            row.revision,
            caller.bindingId,
            caller.generation,
            caller.threadId,
            runId,
            input.id,
            input.tool,
            input.path,
          ]),
        };
        if (!preview) {
          const frozen = input.personalReadScope;
          if (
            !frozen ||
            frozen.scopeId !== proof.scopeId ||
            frozen.revision !== proof.revision ||
            frozen.rootDigest !== proof.rootDigest
          )
            return yield* Effect.fail(readDenied);
          yield* recordReadDependency(row, caller.bindingId);
        }
        return { status: 200, root: row.realPath, once: false, personalReadScope: proof } as const;
      }),
    );
  },
);

export const listPersonalReadRoots = Effect.fn("PersonalReadFolders.discovery")(function* (
  caller: ExecutionCallerContext,
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const path = yield* Path.Path;
  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* requireCurrentPersonalMain(caller, runId);
      const rows = yield* readRows(caller.botId, environmentId);
      const roots: { title: string; path: string; access: "read" }[] = [];
      for (const row of rows) {
        if (row.status !== "active") continue;
        const result = yield* Effect.result(verifyPersonalReadRoot(row.realPath));
        if (Result.isSuccess(result) && matchesPersonalRootIdentity(row, result.success)) {
          // Discovery discloses private path metadata to the model, just like a read.
          yield* recordReadDependency(row, caller.bindingId);
          roots.push({
            title: path.basename(row.realPath),
            path: row.realPath,
            access: "read",
          });
        }
      }
      return roots;
    }),
  );
});
