import { assert, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  RpcScopeAuthorization,
} from "@t3tools/contracts";
import {
  EditAboutMeCommand,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_WS_METHODS,
  ExodusRpcGroup,
  RequestId,
  ResetPersonaDocumentCommand,
  RevertPersonaDocumentCommand,
  Revision,
  type CommandEnvelope,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Stream from "effect/Stream";

import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import { makeCommandDispatch } from "../admission/CommandDispatch.ts";
import { botId, seedMainBot } from "../authorization/Authorization.testkit.ts";
import { PersonaDocuments } from "../persona/PersonaDocuments.ts";
import { makePersonaQuery } from "../persona/PersonaQuery.ts";
import { layer as personaRuntimeLayer } from "./personaRuntime.testkit.ts";

const unavailable = () => Effect.fail({ _tag: "internal_fault" as const });

const envelope = (command: string, requestId: string, payload: CommandEnvelope["payload"]) =>
  ({
    requestId: RequestId.make(requestId),
    expectedVersion: null,
    command,
    payload,
  }) satisfies CommandEnvelope;

const clients = Effect.fn("PersonaRpc.clients")(function* () {
  yield* seedMainBot();
  const query = yield* makePersonaQuery(yield* PersonaDocuments);
  const dispatch = yield* makeCommandDispatch();
  const group = ExodusRpcGroup.middleware(RpcScopeAuthorization);
  const handlers = group.toLayer({
    [EXODUS_WS_METHODS.subscribeProjection]: () => Stream.fail({ _tag: "internal_fault" as const }),
    [EXODUS_WS_METHODS.dispatchCommand]: dispatch,
    [EXODUS_WS_METHODS.queryEvidence]: unavailable,
    [EXODUS_PERSONA_QUERY_METHODS.current]: query.current,
    [EXODUS_PERSONA_QUERY_METHODS.history]: query.history,
  });
  const readOnly = yield* RpcTest.makeClient(group).pipe(
    Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([AuthOrchestrationReadScope]))),
  );
  const operator = yield* RpcTest.makeClient(group).pipe(
    Effect.provide(
      Layer.merge(
        handlers,
        RpcAuthorization.layer([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]),
      ),
    ),
  );
  return { readOnly, operator };
});

it.effect("reads persona current and history and dispatches user persona commands over RPC", () =>
  Effect.gen(function* () {
    const { readOnly, operator } = yield* clients();
    const denied = yield* readOnly[EXODUS_WS_METHODS.dispatchCommand](
      envelope(EditAboutMeCommand, "request-about-denied", {
        actor: { kind: "user" },
        expectedRevision: null,
        content: "I prefer terse answers.",
      }),
    ).pipe(Effect.flip);
    assert.equal(denied._tag, "EnvironmentAuthorizationError");

    const edited = yield* operator[EXODUS_WS_METHODS.dispatchCommand](
      envelope(EditAboutMeCommand, "request-about-edit", {
        actor: { kind: "user" },
        expectedRevision: null,
        content: "I prefer terse answers.",
      }),
    );
    expect(edited.outcome).toMatchObject({
      kind: "success",
      value: { kind: "committed", document: { content: "I prefer terse answers.", revision: 1 } },
    });
    const current = yield* readOnly[EXODUS_PERSONA_QUERY_METHODS.current]({
      selector: { kind: "about_me" },
    });
    expect(current).toMatchObject({ content: "I prefer terse answers.", revision: 1 });

    yield* operator[EXODUS_WS_METHODS.dispatchCommand](
      envelope(EditAboutMeCommand, "request-about-edit-2", {
        actor: { kind: "user" },
        expectedRevision: Revision.make(1),
        content: "I prefer tables.",
      }),
    );
    const reverted = yield* operator[EXODUS_WS_METHODS.dispatchCommand](
      envelope(RevertPersonaDocumentCommand, "request-about-revert", {
        actor: { kind: "user" },
        selector: { kind: "about_me" },
        expectedRevision: Revision.make(2),
        targetRevision: Revision.make(1),
      }),
    );
    expect(reverted.outcome).toMatchObject({
      kind: "success",
      value: { kind: "committed", document: { content: "I prefer terse answers.", revision: 3 } },
    });
    const reset = yield* operator[EXODUS_WS_METHODS.dispatchCommand](
      envelope(ResetPersonaDocumentCommand, "request-about-reset", {
        actor: { kind: "user" },
        selector: { kind: "about_me" },
        expectedRevision: Revision.make(3),
      }),
    );
    expect(reset.outcome).toMatchObject({
      kind: "success",
      value: { kind: "committed", document: { content: "", revision: 4 } },
    });
    const history = yield* readOnly[EXODUS_PERSONA_QUERY_METHODS.history]({
      selector: { kind: "about_me" },
    });
    expect(
      history.entries.map((entry) => [entry.revision, entry.content, entry.triggerSource]),
    ).toEqual([
      [4, "", "user_reset"],
      [3, "I prefer terse answers.", "user_revert"],
      [2, "I prefer tables.", "user_edit"],
      [1, "I prefer terse answers.", "user_edit"],
    ]);
    for (const entry of history.entries) {
      expect(entry.createdAt).toEqual(expect.any(String));
    }
    const bot = yield* operator[EXODUS_PERSONA_QUERY_METHODS.current]({ botId });
    expect(bot).toMatchObject({
      aboutMe: { content: "", revision: 4 },
      selfHabits: { content: "", revision: null },
    });
  }).pipe(Effect.provide(personaRuntimeLayer)),
);
