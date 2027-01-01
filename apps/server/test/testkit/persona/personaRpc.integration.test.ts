import { assert, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import {
  RpcScopeAuthorization,
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  EXODUS_EXTERNAL_ACCOUNT_METHODS,
  EXODUS_EXTERNAL_MCP_METHODS,
  EXODUS_INBOX_NOTIFICATION_METHODS,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MATTER_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_OBSERVATION_SOURCE_QUERY_METHODS,
  EXODUS_PUBLIC_FEED_GRANT_METHOD,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_PERSONAL_READ_FOLDER_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  EXODUS_VOICE_METHODS,
  EXODUS_WS_METHODS,
  ExodusRpcGroup,
} from "@exodus/contracts/protocol/rpc";
import {
  EditAboutMeCommand,
  ResetPersonaDocumentCommand,
  RevertPersonaDocumentCommand,
} from "@exodus/contracts/bot";
import { RequestId, Revision } from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import {
  blobRelativePath,
  PERSONA_DIRECTORY,
} from "../../../src/bot/persona/storage/PersonaFiles.ts";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { PolicyEngine } from "../../../src/access/policy/PolicyEngine.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import {
  botId,
  operatorPrincipal,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";
import { PersonaDocuments } from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { makePersonaQuery } from "../../../src/bot/persona/service/PersonaQuery.ts";
import { layer as personaRuntimeLayer } from "./personaRuntime.testkit.ts";

const unavailable = () => Effect.fail({ _tag: "internal_fault" as const });

type PersonaRpcCommandTag =
  | typeof EditAboutMeCommand
  | typeof RevertPersonaDocumentCommand
  | typeof ResetPersonaDocumentCommand;

const envelope = <K extends PersonaRpcCommandTag>(
  command: K,
  requestId: string,
  payload: CommandEnvelope<K>["payload"],
) =>
  ({
    requestId: RequestId.make(requestId),
    command,
    payload,
  }) as CommandEnvelope<K>;

const clients = Effect.fn("PersonaRpc.clients")(function* () {
  yield* seedMainBot();
  const query = yield* makePersonaQuery(yield* PersonaDocuments);
  const dispatch = yield* makeCommandDispatch(operatorPrincipal);
  const group = ExodusRpcGroup.middleware(RpcScopeAuthorization);
  const handlers = group.toLayer({
    [EXODUS_WS_METHODS.subscribeProjection]: () => Stream.fail({ _tag: "internal_fault" as const }),
    [EXODUS_WS_METHODS.dispatchCommand]: (envelope) => dispatch(envelope),
    [EXODUS_WS_METHODS.queryEvidence]: unavailable,
    [EXODUS_WS_METHODS.readRemoteWorkerDiff]: unavailable,
    [EXODUS_PERSONA_QUERY_METHODS.current]: query.current,
    [EXODUS_PERSONA_QUERY_METHODS.history]: query.history,
    [EXODUS_TIMELINE_QUERY_METHODS.ruler]: unavailable,
    [EXODUS_TIMELINE_QUERY_METHODS.windowAround]: unavailable,
    [EXODUS_TIMELINE_QUERY_METHODS.search]: unavailable,
    [EXODUS_TIMELINE_QUERY_METHODS.roomHistory]: unavailable,
    [EXODUS_TIMELINE_QUERY_METHODS.editorMaterialSummary]: unavailable,
    [EXODUS_TIMELINE_QUERY_METHODS.sourceRead]: unavailable,
    [EXODUS_RICH_CONTENT_QUERY_METHODS.list]: unavailable,
    [EXODUS_RICH_CONTENT_QUERY_METHODS.replay]: unavailable,
    [EXODUS_RICH_CONTENT_QUERY_METHODS.listSaved]: unavailable,
    [EXODUS_RICH_CONTENT_QUERY_METHODS.save]: unavailable,
    [EXODUS_RICH_CONTENT_QUERY_METHODS.reuse]: unavailable,
    [EXODUS_OBSERVATION_QUERY_METHODS.snapshot]: unavailable,
    [EXODUS_OBSERVATION_QUERY_METHODS.subscribe]: () =>
      Stream.fail({ _tag: "internal_fault" as const }),
    [EXODUS_OBSERVATION_QUERY_METHODS.summary]: unavailable,
    [EXODUS_OBSERVATION_QUERY_METHODS.history]: unavailable,
    [EXODUS_OBSERVATION_QUERY_METHODS.subscriptionGet]: unavailable,
    [EXODUS_OBSERVATION_QUERY_METHODS.subscriptionList]: unavailable,
    [EXODUS_OBSERVATION_QUERY_METHODS.ruleGet]: unavailable,
    [EXODUS_OBSERVATION_QUERY_METHODS.ruleList]: unavailable,
    [EXODUS_OBSERVATION_QUERY_METHODS.workspaceFilePreview]: unavailable,
    [EXODUS_OBSERVATION_QUERY_METHODS.currentFile]: unavailable,
    [EXODUS_OBSERVATION_QUERY_METHODS.documentExtensions]: unavailable,
    [EXODUS_OBSERVATION_QUERY_METHODS.workspaceFileStatus]: unavailable,
    [EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.catalog]: unavailable,
    [EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.news]: unavailable,
    [EXODUS_PUBLIC_FEED_GRANT_METHOD]: unavailable,
    [EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.forge]: unavailable,
    [EXODUS_INBOX_NOTIFICATION_METHODS.list]: () =>
      Effect.succeed({ kind: "unavailable" as const }),
    [EXODUS_INBOX_NOTIFICATION_METHODS.setArchived]: () =>
      Effect.succeed({ kind: "unavailable" as const }),
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.list]: unavailable,
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.listGmailLabels]: unavailable,
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.get]: unavailable,
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.create]: unavailable,
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.revoke]: unavailable,
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.beginAuthorization]: unavailable,
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.completeAuthorization]: unavailable,
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.testConnection]: unavailable,
    [EXODUS_WS_METHODS.readWorkDetail]: unavailable,
    [EXODUS_WS_METHODS.readWorkHistory]: unavailable,
    [EXODUS_WS_METHODS.readWorkBatch]: unavailable,
    [EXODUS_WS_METHODS.readWorkDeliveryHistory]: unavailable,
    [EXODUS_PERSONAL_READ_FOLDER_METHODS.list]: unavailable,
    [EXODUS_PERSONAL_READ_FOLDER_METHODS.manage]: unavailable,
    [EXODUS_EXTERNAL_MCP_METHODS.list]: unavailable,
    [EXODUS_EXTERNAL_MCP_METHODS.oauth]: unavailable,
    [EXODUS_EXTERNAL_MCP_METHODS.change]: unavailable,
    [EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.snapshot]: unavailable,
    [EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.subscribe]: () =>
      Stream.fail({ _tag: "internal_fault" as const }),
    [EXODUS_MATTER_METHODS.query]: unavailable,
    [EXODUS_MATTER_METHODS.change]: unavailable,
    [EXODUS_USAGE_QUERY_METHODS.query]: unavailable,
    [EXODUS_USAGE_QUERY_METHODS.export]: unavailable,
    [EXODUS_VOICE_METHODS.synthesize]: unavailable,
    [EXODUS_VOICE_METHODS.cancel]: unavailable,
    [EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact]: unavailable,
    [EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob]: unavailable,
    [EXODUS_MILESTONE_DEEP_LINK_METHODS.open]: unavailable,
  });
  const readOnly = yield* RpcTest.makeClient(group).pipe(
    Effect.provide(Layer.merge(handlers, PolicyEngine.rpc.layer([AuthOrchestrationReadScope]))),
  );
  const operator = yield* RpcTest.makeClient(group).pipe(
    Effect.provide(
      Layer.merge(
        handlers,
        PolicyEngine.rpc.layer([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]),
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
        expectedRevision: null,
        content: "I prefer terse answers.",
      }),
    ).pipe(Effect.flip);
    assert.equal(denied._tag, "EnvironmentAuthorizationError");

    const edited = yield* operator[EXODUS_WS_METHODS.dispatchCommand](
      envelope(EditAboutMeCommand, "request-about-edit", {
        expectedRevision: null,
        content: "I prefer terse answers.",
      }),
    );
    expect(edited.outcome).toMatchObject({
      kind: "success",
      value: { kind: "committed", selector: { kind: "about_me" }, revision: 1 },
    });
    const current = yield* readOnly[EXODUS_PERSONA_QUERY_METHODS.current]({
      selector: { kind: "about_me" },
    });
    expect(current).toMatchObject({ content: "I prefer terse answers.", revision: 1 });

    yield* operator[EXODUS_WS_METHODS.dispatchCommand](
      envelope(EditAboutMeCommand, "request-about-edit-2", {
        expectedRevision: Revision.make(1),
        content: "I prefer tables.",
      }),
    );
    const reverted = yield* operator[EXODUS_WS_METHODS.dispatchCommand](
      envelope(RevertPersonaDocumentCommand, "request-about-revert", {
        selector: { kind: "about_me" },
        expectedRevision: Revision.make(2),
        targetRevision: Revision.make(1),
      }),
    );
    expect(reverted.outcome).toMatchObject({
      kind: "success",
      value: { kind: "committed", selector: { kind: "about_me" }, revision: 3 },
    });
    const reset = yield* operator[EXODUS_WS_METHODS.dispatchCommand](
      envelope(ResetPersonaDocumentCommand, "request-about-reset", {
        selector: { kind: "about_me" },
        expectedRevision: Revision.make(3),
      }),
    );
    expect(reset.outcome).toMatchObject({
      kind: "success",
      value: { kind: "committed", selector: { kind: "about_me" }, revision: 4 },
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

it.effect("refuses public Bot writes, seeds and reads at the authenticated RPC boundary", () =>
  Effect.gen(function* () {
    const dispatchRpc = ExodusRpcGroup.requests.get(EXODUS_WS_METHODS.dispatchCommand);
    if (dispatchRpc === undefined) return yield* Effect.die("Missing exodus dispatchCommand RPC");
    const decodeDispatchPayload = Schema.decodeUnknownExit(dispatchRpc.payloadSchema, {
      onExcessProperty: "error",
    });
    const dispatch = yield* makeCommandDispatch();
    for (const command of [
      "persona.self_agreement.update",
      "persona.self_habits.update",
      "persona.self_agreement.seed",
      "persona.read",
      "persona.history",
    ]) {
      const forgedWire = {
        requestId: RequestId.make(`request:${command}`),
        command,
        payload: {
          actor: { kind: "bot" },
          botId,
          expectedRevision: null,
          change: "forged",
        },
      };
      assert.isTrue(Exit.isFailure(decodeDispatchPayload(forgedWire)));
      const denied = yield* dispatch(forgedWire as never).pipe(Effect.flip);
      expect(denied._tag).toBe("configuration_unavailable");
    }
  }).pipe(Effect.provide(personaRuntimeLayer)),
);

it.effect("returns only receipt metadata on replay and reports integrity through read RPC", () =>
  Effect.gen(function* () {
    const { operator } = yield* clients();
    const dispatch = operator[EXODUS_WS_METHODS.dispatchCommand];
    const request = envelope(EditAboutMeCommand, "private-body", {
      expectedRevision: null,
      content: "A private body.",
    });
    const receipt = yield* dispatch(request);
    const documents = yield* PersonaDocuments;
    const { digest } = yield* documents.readDocument({ kind: "about_me" });
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.writeFileString(
      path.join(
        stateDir,
        PERSONA_DIRECTORY,
        blobRelativePath({ kind: "user" }, "about_me", digest!),
      ),
      "A tampered body.",
    );
    expect(yield* dispatch(request)).toEqual(receipt);
    expect(JSON.stringify(receipt)).not.toContain("body.");
    expect(
      yield* Effect.flip(
        operator[EXODUS_PERSONA_QUERY_METHODS.current]({
          selector: { kind: "about_me" },
        }),
      ),
    ).toMatchObject({ _tag: "PersonaIntegrityError", anomaly: "tampered", revision: 1 });
  }).pipe(Effect.provide(personaRuntimeLayer)),
);
