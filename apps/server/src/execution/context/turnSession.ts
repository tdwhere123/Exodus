import {
  hasLeadingProviderCommand,
  withMessageSenderNote,
  type ExecutionSnapshot,
} from "@exodus/contracts/execution";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import { ProviderAdapterTurnStartError } from "../policy/runtime/providerRuntimeErrors.ts";
import type {
  ProviderAdapterV2SessionRuntime,
  ProviderAdapterV2SteerInput,
  ProviderAdapterV2TurnInput,
} from "../policy/runtime/providerRuntimeTypes.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";

import * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import {
  readFileTaskReviewProjectScope,
  sameFileTaskReviewProjectScope,
} from "../../access/project-grants/fileTaskReviewScope.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import {
  mainMessageDigest,
  mainMessageOwner,
  mainMessageSourceId,
} from "../../source/reader/mainMessageSources.ts";
import { ContextAssembler } from "./ContextAssembler.ts";
import { authorizeEditorDisclosure } from "./editorDisclosure.ts";
import type { ContextBudget, ContextReferenceMaterial } from "./contextMaterial.ts";
import { persistContextEvidence, settlePreparedContextEvidence } from "./contextEvidence.ts";
import {
  ExodusTurnPrepareError,
  assembleExodusTurn,
  assembledTurnInput,
  rejectedTurnEvidence,
} from "./turnContext.ts";

export class WorkerSnapshotAccess extends Context.Reference<{
  readonly verify: (
    sql: SqlClient.SqlClient,
    threadId: ThreadId,
    now: string,
  ) => Effect.Effect<boolean>;
}>("@exodus/server/execution/context/turnSession", {
  defaultValue: () => ({ verify: () => Effect.succeed(false) }),
}) {}

type Session = ProviderAdapterV2SessionRuntime;
type TurnInput = ProviderAdapterV2TurnInput;
type SteerInput = ProviderAdapterV2SteerInput;

export const getExodusTurnServices = Effect.fn("ExodusTurnContext.getServices")(function* () {
  return {
    workerAccess: yield* WorkerSnapshotAccess,
    assembler: Option.getOrUndefined(yield* Effect.serviceOption(ContextAssembler)),
    authorization: Option.getOrUndefined(
      yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization),
    ),
    sql: Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient)),
    fileSystem: Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem)),
    path: Option.getOrUndefined(yield* Effect.serviceOption(Path.Path)),
  };
});

type TurnServices = Effect.Success<ReturnType<typeof getExodusTurnServices>>;

function currentRequest(message: TurnInput["message"]) {
  const sender = hasLeadingProviderCommand(message.text) ? withMessageSenderNote(message, "") : "";
  return {
    author: {
      kind:
        message.createdBy === "user" &&
        message.senderThreadId === undefined &&
        message.linkedSender === undefined
          ? ("user" as const)
          : ("system" as const),
    },
    text: sender === "" ? message.text : `${sender}\n\n${message.text}`,
  };
}

const readMainUserMessageSource = Effect.fn("ExodusTurnContext.readMainMessageSource")(function* (
  caller: ExecutionCallerContext,
  turn: TurnInput | SteerInput,
) {
  const { messageId, text } = turn.message;
  const source = yield* lookupFormalSource(mainMessageSourceId(messageId));
  if (source === undefined) return undefined;
  const owner = mainMessageOwner(caller.botId, caller.projectId);
  const sameOwner =
    owner.kind === "project"
      ? source.owner.kind === "project" && source.owner.projectId === owner.projectId
      : owner.kind === "bot_private" &&
        source.owner.kind === "bot_private" &&
        source.owner.botId === owner.botId;
  return sameOwner &&
    source.deletedAt === null &&
    source.publicationStatus === "committed" &&
    source.author.kind === "user" &&
    source.locator.kind === "thread_message" &&
    source.locator.threadId === turn.threadId &&
    source.locator.messageId === messageId &&
    source.digest === mainMessageDigest(text)
    ? source
    : undefined;
});

const verifyFileTaskReviewTurn = Effect.fn("ExodusTurnContext.verifyFileTaskReviewTurn")(function* (
  services: TurnServices,
  snapshot: ExecutionSnapshot,
  caller: ExecutionCallerContext,
  turn: TurnInput | SteerInput,
  hasSource: boolean,
) {
  if (!snapshot.fileTaskReview) return true;
  const sql = services.sql;
  if (!sql) return false;
  const pin = snapshot.fileTaskReview;
  if (
    caller.kind !== "bot_main" ||
    caller.projectId === null ||
    caller.projectId !== snapshot.projectId ||
    !hasSource ||
    pin.messageId !== turn.message.messageId ||
    "providerTurnId" in turn ||
    turn.resume ||
    turn.restartContinuationOfRunId !== undefined
  )
    return false;
  const scope = yield* readFileTaskReviewProjectScope(
    caller.botId,
    caller.projectId,
    snapshot.workspaceIdentity.cwd,
    services.fileSystem,
  ).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.orElseSucceed(() => undefined),
  );
  return !!scope && sameFileTaskReviewProjectScope(scope, pin);
});

const prepareBoundTurn = Effect.fn("ExodusTurnContext.prepareBoundTurn")(function* (
  services: TurnServices,
  snapshot: ExecutionSnapshot,
  turn: TurnInput | SteerInput,
  references: ReadonlyArray<ContextReferenceMaterial>,
  budget?: ContextBudget,
) {
  const { assembler, authorization, sql } = services;
  if (assembler === undefined || authorization === undefined || sql === undefined) {
    return yield* new ExodusTurnPrepareError({ reason: "services_unavailable" });
  }
  const caller = yield* authorization.readLiveCallerByThread(turn.threadId);
  if (
    caller?.bindingId !== snapshot.bindingId ||
    caller.generation !== snapshot.bindingGeneration
  ) {
    return yield* new ExodusTurnPrepareError({ reason: "caller_unavailable" });
  }
  const authorized = yield* authorization.authorizeExecution({
    threadId: turn.threadId,
    providerInstanceId: snapshot.modelSelection.instanceId,
    execution: {
      runId: turn.runId,
      bindingId: caller.bindingId,
      bindingGeneration: caller.generation,
    },
  });
  if (authorized.decision !== "allow") {
    return yield* new ExodusTurnPrepareError({ reason: authorized.reason });
  }
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  if (caller.kind === "ephemeral_worker") {
    if (!(yield* services.workerAccess.verify(sql, turn.threadId, nowIso))) {
      return yield* new ExodusTurnPrepareError({ reason: "source_scope_denied" });
    }
  } else if (snapshot.disclosures !== undefined && snapshot.disclosures.length > 0) {
    for (const pinned of snapshot.disclosures) {
      const [row] = yield* sql`
        SELECT 1 FROM exodus_source_disclosure_grants
        WHERE disclosure_id = ${pinned.disclosureId}
          AND target_bot_id = ${caller.botId}
          AND revision = ${pinned.revision}
          AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > ${nowIso})
        LIMIT 1
      `.pipe(Effect.orElseSucceed(() => []));
      if (row === undefined) {
        return yield* new ExodusTurnPrepareError({ reason: "source_scope_denied" });
      }
    }
  }
  const message = currentRequest(turn.message);
  const source =
    (caller.kind === "bot_main" || caller.kind === "bot_fork") && message.author.kind === "user"
      ? yield* readMainUserMessageSource(caller, turn).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
        )
      : undefined;
  if (!(yield* verifyFileTaskReviewTurn(services, snapshot, caller, turn, source !== undefined)))
    return yield* new ExodusTurnPrepareError({ reason: "source_scope_denied" });
  if (snapshot.editorDisclosure !== undefined) {
    if (
      !source ||
      snapshot.editorDisclosure.messageId !== turn.message.messageId ||
      "providerTurnId" in turn ||
      turn.resume ||
      turn.restartContinuationOfRunId !== undefined ||
      !(yield* authorizeEditorDisclosure(snapshot, caller, authorization).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.orElseSucceed(() => false),
      ))
    ) {
      return yield* new ExodusTurnPrepareError({ reason: "source_scope_denied" });
    }
  }
  // A new Main segment does not inherit the old transcript. Expose only an
  // execution-derived owned Matter ID so Pi can retrieve the current notes.
  const [owned] =
    caller.kind === "bot_main" &&
    snapshot.allowedToolIds.some((id) => String(id) === "mcp__exodus__exodus_matters")
      ? yield* sql<{ matterId: string }>`
        SELECT m.matter_id AS matterId FROM exodus_execution_bindings b
          JOIN exodus_matters m ON m.matter_id=b.matter_id
        WHERE b.binding_id=${caller.bindingId} AND b.generation=${caller.generation}
          AND b.bot_id=${caller.botId} AND b.kind='bot_main' AND b.status='valid'
          AND m.manager_bot_id=${caller.botId} AND m.status IN ('active','ongoing')
      `.pipe(Effect.orElseSucceed(() => []))
      : [];
  return yield* assembleExodusTurn({
    caller,
    ...(owned === undefined ? {} : { ownedMatterId: owned.matterId }),
    personaVersionRefs: snapshot.personaVersionRefs,
    allowedToolIds: snapshot.allowedToolIds,
    current: source === undefined ? message : { text: message.text, source },
    references,
    ...(budget === undefined ? {} : { budget }),
  }).pipe(Effect.provideService(ContextAssembler, assembler));
});

export const deliverExodusTurn = Effect.fn("ExodusTurnContext.deliver")(function* <
  T extends TurnInput | SteerInput,
  A,
  E,
>(
  services: TurnServices,
  snapshot: ExecutionSnapshot | undefined,
  turn: T,
  send: (input: T) => Effect.Effect<A, E>,
  references: ReadonlyArray<ContextReferenceMaterial> = [],
  budget?: ContextBudget,
) {
  if (snapshot === undefined) return yield* send(turn);
  const { sql } = services;
  if (sql === undefined)
    return yield* new ExodusTurnPrepareError({ reason: "services_unavailable" });
  const persist = (evidence: Parameters<typeof persistContextEvidence>[2], rejection?: string) =>
    persistContextEvidence(turn.runId, snapshot.snapshotId, evidence, rejection).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );
  const preparation = yield* Effect.result(
    prepareBoundTurn(services, snapshot, turn, references, budget),
  );
  if (Result.isFailure(preparation)) {
    const error = preparation.failure;
    const reason = error._tag === "ExodusTurnPrepareError" ? error.reason : error._tag;
    yield* persist(rejectedTurnEvidence(snapshot.personaVersionRefs, budget), reason);
    return yield* Effect.fail(error);
  }
  const result = preparation.success;
  if (result.kind === "rejected") {
    yield* persist(result.evidence, result.rejection.kind);
    return yield* new ExodusTurnPrepareError({ reason: result.rejection.kind });
  }
  yield* persist(result.evidence);
  return yield* Effect.suspend(() => send(assembledTurnInput(turn, result))).pipe(
    Effect.onError(() =>
      settlePreparedContextEvidence(turn.runId, "unknown", [result.evidence.assemblyId]).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.catch((cause) => Effect.logError("Failed to settle Exodus context evidence", cause)),
      ),
    ),
  );
});

export const bindExodusTurnSession = (
  session: Session,
  input: {
    readonly services: TurnServices;
    readonly snapshot: ExecutionSnapshot | undefined;
    readonly threadId: ThreadId;
    readonly references?: ReadonlyArray<ContextReferenceMaterial>;
    readonly budget?: ContextBudget;
  },
): Session => {
  if (input.snapshot === undefined) return session;
  const wrap = (start: Session["startTurn"]): Session["startTurn"] =>
    Effect.fn("ExodusTurnContext.start")(function* (turn) {
      return yield* deliverExodusTurn(
        input.services,
        input.snapshot,
        turn,
        start,
        input.references,
        input.budget,
      ).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterTurnStartError({
              driver: session.driver,
              threadId: input.threadId,
              providerThreadId: turn.providerThread.id,
              runId: turn.runId,
              cause,
            }),
        ),
      );
    });
  return {
    ...session,
    startTurn: wrap(session.startTurn),
  };
};
