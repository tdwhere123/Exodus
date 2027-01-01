import { PersonalReadScopeProof } from "../../../conversation/segment/personal-read/personalReadFolders.ts";
import {
  NATIVE_READ_TOOLS,
  NATIVE_SHELL_TOOLS,
  isNativeReadTool,
  isNativeShellTool,
} from "@exodus/provider-core/server/toolCeiling";
import { readTurnDocumentPage } from "../../../execution/context/turnDocument.ts";
import { ChatAttachmentId } from "@exodus/contracts/content";
import { ProjectGrantRequestId } from "@exodus/contracts/protocol/identity";
import {
  checkNativeProjectAccess,
  checkNativeFileTarget,
} from "../../../conversation/segment/nativeProjectAccess.ts";
import { getAuthorizedDocumentPackage } from "../../../observation/documentRegistry.ts";
import {
  EXECUTION_BARRIER_PATH,
  EXECUTION_BOOTSTRAP_PATH,
  EXECUTION_CONTEXT_PATH,
  EXECUTION_CONTEXT_ACK_PATH,
} from "@exodus/provider-core/server/mcpSession";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  readFileTaskReviewProjectScope,
  sameFileTaskReviewProjectScope,
} from "../../../access/project-grants/fileTaskReviewScope.ts";
import { PhysicalResourceAdmission } from "../../../host/admission/resourceAdmission.ts";
import { readExecutionSnapshot } from "../../../execution/binding/executionSnapshots.ts";
import { checkManagedSkillGrants } from "../../../execution/binding/skillResolution.ts";
import { checkNativeToolWorkLocation } from "../../../workspace/location/nativeToolWorkLocation.ts";
import {
  authorizeEditorDisclosure,
  EditorTranslation,
} from "../../../execution/context/editorDisclosure.ts";
import { CurrentFileSource } from "../../../workspace/files/observation/workspaceFilePreview.ts";
import {
  confirmEditorMaterialAttachment,
  recordEditorMaterial,
} from "../../../execution/context/editorMaterialEvidence.ts";
import { parseBearerToken } from "../../../access/session/EnvironmentAuth.ts";
import type { McpThreadCaller } from "../../../protocol/command/McpInvocationContext.ts";
import * as McpSessionRegistry from "../../mcp/server/McpSessionRegistry.ts";
import {
  readPreparedSelectedSources,
  settlePreparedContextEvidence,
} from "../../../execution/context/contextEvidence.ts";
import {
  hasUnsafeHandoffReplay,
  readHandoffConstituentsById,
} from "../../../conversation/handoff/handoffEvidence.ts";
import { lookupFormalSource } from "../../../source/reader/SourceReader.ts";
import * as SourceAuthorization from "../../../access/disclosure/SourceAuthorization.ts";
import {
  readInboundPeerWorkerPermitInTx,
  readInboundPeerWorkerSnapshotInTx,
} from "../../../access/InboundPeerWorkerAuthorization.ts";

const checkProviderCredential = Effect.fn("ExodusExecutionPermit.authorizeCredential")(function* (
  authorization: Option.Option<SourceAuthorization.SourceAuthorization["Service"]>,
  caller: McpThreadCaller,
  maintenanceOperationId?: string,
) {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (caller.execution !== undefined && Option.isSome(sql)) {
    const inbound = yield* readInboundPeerWorkerPermitInTx(caller).pipe(
      Effect.provideService(SqlClient.SqlClient, sql.value),
    );
    if (inbound !== undefined) return inbound !== null && maintenanceOperationId === undefined;
  }
  if (Option.isNone(authorization)) {
    if (caller.execution !== undefined)
      return yield* Effect.fail({ _tag: "internal_fault" } as const);
    return maintenanceOperationId === undefined;
  }
  const check =
    maintenanceOperationId === undefined
      ? authorization.value.authorizeExecution(caller)
      : caller.execution === undefined
        ? undefined
        : authorization.value.authorizeMaintenance?.({
            ...caller,
            execution: caller.execution,
            maintenanceOperationId,
          });
  if (check === undefined) return false;
  return yield* check.pipe(Effect.map((decision) => decision.decision === "allow"));
});

export const allowProviderCredential = Effect.fn("ExodusExecutionPermit.allowProviderCredential")(
  (...args: Parameters<typeof checkProviderCredential>) =>
    checkProviderCredential(...args).pipe(Effect.orDie),
);

const internalFailure = HttpServerResponse.empty({ status: 500 });
const permitFailure = (cause: unknown) =>
  Effect.logError("Execution permit check failed", cause).pipe(Effect.as(internalFailure));

const forbidden = HttpServerResponse.empty({ status: 403 });
const serviceUnavailable = HttpServerResponse.jsonUnsafe(
  { reason: "busy" },
  { status: 503, headers: { "cache-control": "no-store" } },
);
const permitted = HttpServerResponse.empty({ status: 204 });

const projectOperation = Schema.Struct({
  id: Schema.String.check(Schema.isUUID(4)),
  tool: Schema.Literals([...NATIVE_READ_TOOLS, "edit", "write", ...NATIVE_SHELL_TOOLS]),
  path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  summary: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4500))),
  requestId: Schema.optionalKey(ProjectGrantRequestId),
  personalReadScope: Schema.optionalKey(PersonalReadScopeProof),
});
const permitBody = Schema.Union([
  Schema.Struct({
    phase: Schema.Literal("resource"),
    action: Schema.Literal("project"),
    operation: projectOperation,
  }),
  Schema.Struct({
    phase: Schema.Literal("resource"),
    action: Schema.Literal("filesystem"),
    operation: Schema.optionalKey(projectOperation),
    tool: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    path: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096))),
    document: Schema.optionalKey(
      Schema.Struct({
        id: ChatAttachmentId,
        sheet: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
        offset: Schema.optionalKey(
          Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_001 })),
        ),
        limit: Schema.optionalKey(
          Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10000 })),
        ),
        column: Schema.optionalKey(
          Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 512 })),
        ),
      }),
    ),
    file: Schema.optionalKey(
      Schema.Struct({
        phase: Schema.Literals(["preview", "open", "verify"]),
        toolCallId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
        resourceId: Schema.String.check(Schema.isUUID(4)),
        inputSha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
      }),
    ),
  }),
  Schema.Struct({ phase: Schema.Literal("authorize") }),
  Schema.Struct({
    phase: Schema.Literal("resource"),
    action: Schema.Literals(["reserve", "launch", "confirm", "renew", "finish"]),
    operation: Schema.optionalKey(projectOperation),
    shellTool: Schema.optionalKey(Schema.Literals(NATIVE_SHELL_TOOLS)),
    shell: Schema.optionalKey(
      Schema.Struct({
        tool: Schema.optionalKey(Schema.Literals([...NATIVE_SHELL_TOOLS])),
        toolCallId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
        command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16384)),
      }),
    ),
    operationId: Schema.String.check(Schema.isUUID(4)),
    epoch: Schema.optionalKey(Schema.String.check(Schema.isUUID(4))),
    pid: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
    exitSignal: Schema.optionalKey(Schema.Literal("SIGKILL")),
    cwd: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  }),
  Schema.Struct({
    phase: Schema.Literal("maintenance"),
    operationId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  }),
  Schema.Struct({
    phase: Schema.Literal("send"),
    editorMaterialId: Schema.optionalKey(Schema.String.check(Schema.isUUID(4))),
    assemblyIds: Schema.Array(Schema.String.check(Schema.isUUID(4))).check(
      Schema.isMaxLength(1024),
    ),
  }),
]);
const decodePermit = Schema.decodeUnknownEffect(permitBody, { onExcessProperty: "error" });

const resolveRun = Effect.fn("ExodusExecutionPermit.resolveLoopbackRun")(function* (
  purpose: "mcp" | "barrier",
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const peer = Option.getOrUndefined(request.peerAddress);
  if (
    request.headers.origin !== undefined ||
    (peer !== "127.0.0.1" && peer !== "::ffff:127.0.0.1" && peer !== "::1")
  )
    return undefined;
  const token = parseBearerToken(request);
  if (token == null) return undefined;
  const registry = Option.getOrUndefined(
    yield* Effect.serviceOption(McpSessionRegistry.McpSessionRegistry),
  );
  if (registry === undefined) return yield* Effect.fail({ _tag: "internal_fault" } as const);
  const scope = yield* purpose === "mcp"
    ? registry.resolve(token)
    : (registry.resolveBarrier?.(token) ?? Effect.undefined);
  if (scope?.thread.execution === undefined) return undefined;
  const authorization = yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization);
  return {
    registry,
    caller: scope.thread,
    execution: scope.thread.execution,
    request,
    authorization,
  };
});

const resolveAuthorizedRun = Effect.fn("ExodusExecutionPermit.resolveAuthorizedRun")(function* (
  purpose: "mcp" | "barrier",
) {
  const run = yield* resolveRun(purpose);
  return run !== undefined && (yield* checkProviderCredential(run.authorization, run.caller))
    ? run
    : undefined;
});

const readPermit = (request: HttpServerRequest.HttpServerRequest) =>
  request.json.pipe(
    Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.kibibytes(64)),
    Effect.flatMap(decodePermit),
    Effect.orElseSucceed(() => undefined),
  );

const checkMaintenance = (
  run: NonNullable<Effect.Success<ReturnType<typeof resolveRun>>>,
  operationId: string,
) =>
  run.registry.authorizeMaintenance?.(
    run.caller,
    operationId,
    checkProviderCredential(run.authorization, run.caller, operationId),
  ) ?? Effect.succeed(false);

const bootstrap = Effect.fn("ExodusExecutionPermit.bootstrap")(function* () {
  const run = yield* resolveRun("barrier");
  if (run === undefined) return forbidden;
  if (yield* checkProviderCredential(run.authorization, run.caller)) return permitted;
  const body = yield* readPermit(run.request);
  return body?.phase === "maintenance" && (yield* checkMaintenance(run, body.operationId))
    ? permitted
    : forbidden;
});

const editorMaterial = Effect.fn("ExodusExecutionPermit.editorMaterial")(function* (
  authorization: Option.Option<SourceAuthorization.SourceAuthorization["Service"]>,
  caller: McpThreadCaller,
  run: NonNullable<McpThreadCaller["execution"]>,
  mode: "validate" | "assemble",
  frozen?: NonNullable<Effect.Success<ReturnType<typeof readExecutionSnapshot>>>,
) {
  const snapshot = frozen ?? (yield* readExecutionSnapshot({ runId: run.runId }));
  if (!snapshot?.editorDisclosure) return undefined;
  const source = yield* Effect.serviceOption(CurrentFileSource);
  if (
    Option.isNone(authorization) ||
    Option.isNone(source) ||
    snapshot.bindingId !== run.bindingId ||
    snapshot.bindingGeneration !== run.bindingGeneration
  )
    return null;
  const live = yield* authorization.value.readLiveCallerByThread(caller.threadId);
  if (!live) return null;
  const target = snapshot.editorDisclosure.target;
  const { botId } = snapshot.editorDisclosure;
  const grant = authorizeEditorDisclosure(snapshot, live, authorization.value);
  if (!(yield* grant)) return null;
  if ("documentId" in target) {
    const material = yield* source.value.readDisclosure(target);
    return material && (yield* grant) ? material : null;
  }
  const pins = [target.extractor, target.provider].filter((pin) => pin !== undefined);
  const read = Effect.forEach(pins, (pin) => getAuthorizedDocumentPackage({ ...pin, botId }));
  const programs = yield* read;
  if (programs.some((json) => !json)) return null;
  const authorized = Effect.gen(function* () {
    if (!(yield* grant)) return false;
    return (yield* read).every((json, i) => json === programs[i]);
  });
  const transform = target.translateSelection || target.extractor;
  const service = yield* Effect.serviceOption(EditorTranslation);
  const runTool =
    transform && Option.isSome(service)
      ? service.value.prepare(programs[0], programs[1], target.translateSelection === true)
      : null;
  if (transform && !runTool) return null;
  const material = yield* source.value.readDisclosure(target);
  if (!material || !(yield* authorized)) return null;
  if (!runTool || mode === "validate") return material;
  if (material.selection === undefined) return null;
  const { selection, ...rest } = material;
  const processedSelection = yield* runTool(selection, authorized);
  return processedSelection === null ? null : { ...rest, processedSelection };
});

const reauthorizePreparedSendSources = Effect.fn("ExodusExecutionPermit.reauthorizePreparedSend")(
  function* (
    authorization: Option.Option<SourceAuthorization.SourceAuthorization["Service"]>,
    caller: McpThreadCaller,
    run: NonNullable<McpThreadCaller["execution"]>,
    assemblyIds: readonly string[],
  ) {
    const inbound = yield* readInboundPeerWorkerPermitInTx(caller);
    if (inbound !== undefined) {
      return (
        inbound !== null &&
        (assemblyIds.length === 0 ||
          (assemblyIds.length === 1 && assemblyIds[0] === `inbound-peer-worker:${run.runId}`))
      );
    }
    const prepared = yield* readPreparedSelectedSources(run.runId, assemblyIds);
    if (!prepared.ok) return false;
    const snapshot = yield* readExecutionSnapshot({ runId: run.runId });
    if (!snapshot || !(yield* checkManagedSkillGrants(snapshot))) return false;
    // A retry may have already submitted its evidence. Revalidate the pinned file
    // and grant on every provider send, including when no prepared rows remain.
    if (assemblyIds.length > 0) {
      const material = yield* editorMaterial(authorization, caller, run, "validate", snapshot).pipe(
        Effect.catchTags({ EditorTranslationBusyError: () => Effect.succeed(null) }),
      );
      if (material === null || (material !== undefined && assemblyIds.length !== 1)) return false;
    }
    if (prepared.sources.length === 0) return true;
    if (Option.isNone(authorization)) {
      return yield* Effect.fail({ _tag: "internal_fault" } as const);
    }
    const liveCaller = yield* authorization.value.readLiveCallerByThread(caller.threadId);
    if (
      liveCaller === undefined ||
      liveCaller.bindingId !== run.bindingId ||
      liveCaller.generation !== run.bindingGeneration
    ) {
      return false;
    }
    const verifiedSources = new Set<string>();
    const verifySource = Effect.fn("ExodusExecutionPermit.verifySource")(function* (
      sourceId: (typeof prepared.sources)[number]["sourceId"],
      revision: (typeof prepared.sources)[number]["revision"],
    ) {
      const key = `${sourceId}\u0000${revision}`;
      if (verifiedSources.has(key)) return true;
      const source = yield* lookupFormalSource(sourceId);
      if (source === undefined || source.deletedAt !== null || source.revision !== revision) {
        return false;
      }
      const decision = yield* authorization.value.authorizeSourceRead(liveCaller, source);
      if (decision.decision !== "allow") return false;
      verifiedSources.add(key);
      return true;
    });
    const checkedHandoffs = new Set<string>();
    for (const selected of prepared.sources) {
      if (!(yield* verifySource(selected.sourceId, selected.revision))) return false;
      const handoffId = selected.handoffId;
      if (handoffId !== undefined && !checkedHandoffs.has(handoffId)) {
        checkedHandoffs.add(handoffId);
        const constituents = yield* readHandoffConstituentsById(handoffId);
        if (constituents === undefined) return false;
        if (!constituents.droppedMixedSummary) {
          for (const item of constituents.constituentSources) {
            if (!(yield* verifySource(item.sourceId, item.revision))) return false;
          }
        }
      }
    }
    if (checkedHandoffs.size > 0) {
      const unsafe = yield* hasUnsafeHandoffReplay(run.bindingId);
      if (unsafe) return false;
    }
    return true;
  },
);

const allowsFileTaskReviewResource = Effect.fn("ExodusExecutionPermit.fileTaskReview")(function* (
  run: NonNullable<Effect.Success<ReturnType<typeof resolveRun>>>,
  body: Extract<typeof permitBody.Type, { phase: "resource" }>,
  snapshot: Effect.Success<ReturnType<typeof readExecutionSnapshot>>,
  sql: SqlClient.SqlClient,
) {
  if (!snapshot?.fileTaskReview) return true;
  if (
    body.action !== "filesystem" ||
    !isNativeReadTool(body.tool) ||
    !body.path ||
    body.operation ||
    body.document ||
    body.file ||
    snapshot.projectId === null ||
    Option.isNone(run.authorization)
  )
    return false;
  const caller = yield* run.authorization.value.readLiveCallerByThread(run.caller.threadId);
  if (
    !caller ||
    caller.kind !== "bot_main" ||
    caller.bindingId !== snapshot.bindingId ||
    caller.generation !== snapshot.bindingGeneration ||
    caller.projectId !== snapshot.projectId
  )
    return false;
  const fileSystem = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const scope = yield* readFileTaskReviewProjectScope(
    caller.botId,
    snapshot.projectId,
    snapshot.workspaceIdentity.cwd,
    fileSystem,
  ).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.orElseSucceed(() => undefined),
  );
  return !!scope && sameFileTaskReviewProjectScope(scope, snapshot.fileTaskReview);
});

const permit = Effect.fn("ExodusExecutionPermit.send")(function* () {
  const run = yield* resolveRun("barrier");
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  if (run === undefined) return forbidden;
  if (sql === undefined) return internalFailure;
  const body = yield* readPermit(run.request);
  if (body === undefined) return forbidden;
  if (body.phase === "resource") {
    if (body.action !== "finish") {
      if (Option.isNone(run.authorization)) return internalFailure;
      const ids = yield* run.authorization.value.readAuthorizedToolIds({
        ...run.caller,
        execution: run.execution,
      });
      if (!ids) return forbidden;
      const tool =
        body.action === "project"
          ? body.operation.tool
          : body.action === "filesystem"
            ? body.tool
            : (body.shell?.tool ?? body.shellTool ?? "bash");
      if (body.action !== "project" && body.action !== "filesystem" && body.shellTool && body.shell)
        return forbidden;
      const active = yield* (
        run.registry.authorizeExecutionSend?.(run.caller, undefined, () => Effect.succeed(true)) ??
          Effect.succeed(false)
      );
      if (!active) return forbidden;
      const localSnapshot = yield* readExecutionSnapshot({ runId: run.execution.runId }).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      );
      if (!(yield* allowsFileTaskReviewResource(run, body, localSnapshot, sql))) return forbidden;
      if (body.action === "filesystem" && body.document) {
        if (
          tool !== "read" ||
          !ids.some((id) => id === "read") ||
          body.operation ||
          body.path ||
          body.file
        )
          return forbidden;
        if (
          !(yield* Effect.isSuccess(checkNativeToolWorkLocation(run.execution, { tool: "read" })))
        )
          return forbidden;
        const auth = run.authorization.value;
        const { id, ...query } = body.document;
        const document = yield* readTurnDocumentPage(
          { ...run.execution, threadId: run.caller.threadId },
          id,
          query,
        ).pipe(
          Effect.provideService(SourceAuthorization.SourceAuthorization, run.authorization.value),
          Effect.provideService(SqlClient.SqlClient, sql),
        );
        const stillActive =
          document !== undefined &&
          (yield* (
            run.registry.authorizeExecutionSend?.(run.caller, undefined, () =>
              auth
                .readAuthorizedToolIds({
                  ...run.caller,
                  execution: run.execution,
                })
                .pipe(Effect.map((tools) => tools?.some((id) => id === "read") === true)),
            ) ?? Effect.succeed(false)
          ));
        if (!stillActive || !document) return forbidden;
        if (document.page === undefined)
          return HttpServerResponse.jsonUnsafe(
            {
              reason:
                "Cannot read this document. Check the worksheet name, range and supported limits.",
            },
            { status: 422, headers: { "cache-control": "no-store" } },
          );
        return HttpServerResponse.jsonUnsafe(
          { status: 200, page: document.page },
          { headers: { "cache-control": "no-store" } },
        );
      }
      if (body.operation) {
        const op = body.operation;
        if (op.tool !== tool) return forbidden;
        const auth = run.authorization.value;
        if (body.action === "filesystem" && body.path !== op.path) return forbidden;
        const inbound = yield* readInboundPeerWorkerSnapshotInTx(run.execution.runId).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
        );
        if (inbound) {
          const root = inbound.workspaceIdentity.cwd;
          if (
            !isNativeShellTool(tool) &&
            !(yield* Effect.isSuccess(checkNativeFileTarget(op.path, tool, root)))
          )
            return forbidden;
          if (
            op.requestId ||
            op.personalReadScope ||
            !ids.some((id) => id === tool) ||
            (isNativeShellTool(tool) && op.path !== root)
          )
            return forbidden;
          if (body.action === "project")
            return HttpServerResponse.jsonUnsafe({ status: 200, root });
        } else {
          const caller = yield* auth.readLiveCallerByThread(run.caller.threadId);
          if (!caller || caller.bindingId !== run.execution.bindingId) return forbidden;
          const decision = yield* checkNativeProjectAccess(
            caller,
            run.execution.runId,
            op,
            body.action === "project",
          ).pipe(
            Effect.provideService(SourceAuthorization.SourceAuthorization, auth),
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.orElseSucceed(() => undefined),
          );
          if (!decision) return forbidden;
          if (body.action === "project")
            return HttpServerResponse.jsonUnsafe(decision, { status: decision.status });
          if (decision.status !== 200) return forbidden;
        }
      } else if (!ids.some((id) => id === tool)) return forbidden;
      if (body.action === "project") return forbidden;
      const localTarget =
        body.action === "filesystem" &&
        !body.operation &&
        (isNativeReadTool(tool) || tool === "write" || tool === "edit")
          ? body.path
          : undefined;
      if (body.action !== "filesystem" || localTarget !== undefined) {
        const snapshot =
          localSnapshot ??
          (yield* readInboundPeerWorkerSnapshotInTx(run.execution.runId).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          ));
        if (!snapshot) return forbidden;
        const cwd = snapshot.workspaceIdentity.cwd;
        if (body.action !== "filesystem" && cwd !== body.cwd) return forbidden;
        if (
          localTarget !== undefined &&
          !(yield* Effect.isSuccess(checkNativeFileTarget(localTarget, tool, cwd)))
        )
          return forbidden;
      }
      const locationAllowed = yield* checkNativeToolWorkLocation(run.execution, {
        tool,
        ...(body.action !== "filesystem" && body.shell
          ? {
              shell: {
                ...body.shell,
                tool: body.shell.tool ?? "bash",
                phase: body.action,
                resourceId: body.operationId,
                cwd: body.cwd,
              },
            }
          : {}),
        ...(body.action === "filesystem" && body.path !== undefined ? { path: body.path } : {}),
        ...(body.action === "filesystem" && body.file ? { file: body.file } : {}),
      }).pipe(
        Effect.as(true),
        Effect.catchTags({
          permission_denied: () => Effect.succeed(false),
          configuration_unavailable: () => Effect.succeed(false),
        }),
      );
      if (!locationAllowed) return forbidden;
      if (body.action === "filesystem") return HttpServerResponse.jsonUnsafe({ status: 200 });
    }
    const admission = Option.getOrUndefined(yield* Effect.serviceOption(PhysicalResourceAdmission));
    if (admission === undefined) return internalFailure;
    const result = yield* admission.handle({
      operationId: body.operationId,
      runId: run.execution.runId,
      sessionId: run.caller.providerSessionId,
      epoch: body.epoch,
      pid: body.pid,
      exitSignal: body.exitSignal,
      action: body.action,
      cwd: body.cwd,
      workload: { kind: "shell" },
    });
    return HttpServerResponse.jsonUnsafe(result, { status: result.status });
  }
  if (body.phase === "maintenance") {
    const allowed = yield* checkMaintenance(run, body.operationId);
    return allowed ? permitted : forbidden;
  }
  if (run.registry.authorizeExecutionSend === undefined) return internalFailure;
  // The live authorization read joins the writer transaction that records submission.
  const checkLive = (assemblyIds: readonly string[]) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          if (!(yield* checkProviderCredential(run.authorization, run.caller))) return false;
          if (
            !(yield* reauthorizePreparedSendSources(
              run.authorization,
              run.caller,
              run.execution,
              assemblyIds,
            ))
          ) {
            return false;
          }
          if (
            body.phase === "send" &&
            !(yield* confirmEditorMaterialAttachment(
              run.execution.runId,
              assemblyIds,
              body.editorMaterialId,
            ))
          )
            return false;
          yield* settlePreparedContextEvidence(run.execution.runId, "submitted", assemblyIds);
          return true;
        }),
      )
      .pipe(Effect.provideService(SqlClient.SqlClient, sql));
  const steerAssemblyIds = body.phase === "send" ? body.assemblyIds : undefined;
  return (yield* run.registry.authorizeExecutionSend(run.caller, steerAssemblyIds, checkLive))
    ? permitted
    : forbidden;
});

const getContext = Effect.fn("ExodusExecutionPermit.getContext")(function* () {
  const run = yield* resolveAuthorizedRun("mcp");
  if (run === undefined) return forbidden;
  const context = yield* run.registry.getExecutionContext?.(run.caller) ?? Effect.undefined;
  if (context?.active !== true || context.stablePrefix === null) return forbidden;
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const material =
    Option.isSome(sql) && !context.acked
      ? yield* editorMaterial(run.authorization, run.caller, run.execution, "assemble").pipe(
          Effect.provideService(SqlClient.SqlClient, sql.value),
          Effect.catchTags({ EditorTranslationBusyError: () => Effect.succeed("busy" as const) }),
        )
      : undefined;
  if (material === "busy") return serviceUnavailable;
  if (material === null) return forbidden;
  const materialId =
    material === undefined || Option.isNone(sql)
      ? undefined
      : yield* Effect.gen(function* () {
          const snapshot = yield* readExecutionSnapshot({ runId: run.execution.runId });
          if (!snapshot?.editorDisclosure)
            return yield* Effect.fail({ _tag: "internal_fault" } as const);
          return yield* recordEditorMaterial(
            run.execution.runId,
            context.assemblyId,
            snapshot,
            material,
          );
        }).pipe(Effect.provideService(SqlClient.SqlClient, sql.value));
  return HttpServerResponse.jsonUnsafe(
    {
      deliveryId: context.deliveryId,
      stablePrefix: context.stablePrefix,
      ...(material === undefined ? {} : { editorMaterial: material, editorMaterialId: materialId }),
    },
    { headers: { "cache-control": "no-store" } },
  );
});

const acknowledge = Effect.fn("ExodusExecutionPermit.acknowledgeContext")(function* () {
  const run = yield* resolveAuthorizedRun("mcp");
  if (run === undefined) return forbidden;
  const body = yield* run.request.json.pipe(Effect.orElseSucceed(() => undefined));
  if (
    typeof body !== "object" ||
    body === null ||
    !("deliveryId" in body) ||
    typeof body.deliveryId !== "string"
  )
    return forbidden;
  const confirmed = yield* (
    run.registry.acknowledgeExecutionContext?.(run.caller, body.deliveryId) ?? Effect.succeed(false)
  );
  return confirmed ? permitted : forbidden;
});

export const layer = Layer.mergeAll(
  HttpRouter.add("POST", EXECUTION_BARRIER_PATH, permit().pipe(Effect.catch(permitFailure))),
  HttpRouter.add("POST", EXECUTION_BOOTSTRAP_PATH, bootstrap().pipe(Effect.catch(permitFailure))),
  HttpRouter.add(
    "POST",
    EXECUTION_CONTEXT_PATH,
    getContext().pipe(Effect.provide(SecureRandom.layerWebCrypto), Effect.catch(permitFailure)),
  ),
  HttpRouter.add(
    "POST",
    EXECUTION_CONTEXT_ACK_PATH,
    acknowledge().pipe(Effect.catch(permitFailure)),
  ),
);
