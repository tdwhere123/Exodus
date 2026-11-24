import { ThreadId } from "@t3tools/contracts";
import type { ExecutionSnapshot } from "@t3tools/contracts/exodus";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as SourceAuthorization from "../authorization/SourceAuthorization.ts";
import { ContextAssembler } from "./ContextAssembler.ts";
import { recordContextSubmission } from "./contextEvidence.ts";
import { ExodusTurnPrepareError, assembledTurnInput, prepareExodusTurn } from "./turnContext.ts";

type Session = ProviderAdapter.ProviderAdapterV2SessionRuntime;
type TurnInput = ProviderAdapter.ProviderAdapterV2TurnInput;
type TurnStart = Session["startTurn"];

const turnStartFault = (session: Session, turn: TurnInput, cause: unknown) =>
  new ProviderAdapter.ProviderAdapterTurnStartError({
    driver: session.driver,
    threadId: turn.threadId,
    providerThreadId: turn.providerThread.id,
    runId: turn.runId,
    cause,
  });

const withSql = <A, E, R>(sql: SqlClient.SqlClient | undefined, effect: Effect.Effect<A, E, R>) =>
  sql === undefined ? effect : effect.pipe(Effect.provideService(SqlClient.SqlClient, sql));

type BoundTurn = {
  readonly session: Session;
  readonly start: TurnStart;
  readonly snapshot: ExecutionSnapshot;
  readonly threadId: ThreadId;
  readonly assembler: ContextAssembler["Service"];
  readonly authorization: SourceAuthorization.SourceAuthorization["Service"];
  readonly sql: SqlClient.SqlClient | undefined;
};

const wrapTurnStart =
  (input: BoundTurn): TurnStart =>
  (turn) =>
    turn.assembledContext !== undefined
      ? input.start(turn)
      : withSql(input.sql, runAssembledTurn(input, turn));

const runAssembledTurn = Effect.fn("ContextAssembler.runAssembledTurn")(function* (
  input: BoundTurn,
  turn: TurnInput,
) {
  const caller = yield* input.authorization
    .readLiveCallerByThread(input.threadId)
    .pipe(Effect.mapError((cause) => turnStartFault(input.session, turn, cause)));
  if (caller === undefined) {
    return yield* turnStartFault(
      input.session,
      turn,
      new ExodusTurnPrepareError({ reason: "caller_unavailable" }),
    );
  }
  const prepared = yield* prepareExodusTurn({
    caller,
    personaVersionRefs: input.snapshot.personaVersionRefs,
    allowedToolIds: input.snapshot.allowedToolIds,
    current: { author: { kind: "user" }, text: turn.message.text },
  }).pipe(
    Effect.provideService(ContextAssembler, input.assembler),
    Effect.mapError((cause) => turnStartFault(input.session, turn, cause)),
  );
  return yield* input.start(assembledTurnInput(turn, prepared)).pipe(
    Effect.tap(() => Effect.sync(() => recordContextSubmission(prepared.evidence, "submitted"))),
    Effect.tapError(() => Effect.sync(() => recordContextSubmission(prepared.evidence, "unknown"))),
  );
});

export const bindExodusTurnSession = Effect.fn("ContextAssembler.bindExodusTurnSession")(function* (
  session: Session,
  input: {
    readonly snapshot: ExecutionSnapshot | undefined;
    readonly threadId: ThreadId;
  },
) {
  const assembler = Option.getOrUndefined(yield* Effect.serviceOption(ContextAssembler));
  const authorization = Option.getOrUndefined(
    yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization),
  );
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  const snapshot = input.snapshot;
  if (snapshot === undefined || assembler === undefined || authorization === undefined) {
    return session;
  }
  const wrap = (start: TurnStart) =>
    wrapTurnStart({
      session,
      start,
      snapshot,
      threadId: input.threadId,
      assembler,
      authorization,
      sql,
    });
  return {
    ...session,
    startTurn: wrap(session.startTurn),
    ...(session.compactThread === undefined ? {} : { compactThread: wrap(session.compactThread) }),
  };
});
