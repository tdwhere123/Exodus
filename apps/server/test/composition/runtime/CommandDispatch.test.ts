import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  GrantBotProjectCommand,
  RevokeBotProjectCommand,
} from "@exodus/contracts/access";
import {
  AutomationGrantId,
  BotId,
  RequestId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import {
  AutomationPutGrantCommand,
  GrantSourceDisclosureCommand,
} from "@exodus/contracts/automation";
import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { RichViewActionCommand, RichViewServerActionEnvelope } from "@exodus/contracts/content";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  verifyHumanOperatePrincipal,
  verifyHumanReadPrincipal,
} from "../../../src/access/session/HumanPrincipal.ts";
import { AutomationGrants } from "../../../src/automation/grant/automationGrants.ts";
import { RichContentService } from "../../../src/content/rich/richContentService.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import {
  botId,
  layer as authorizationLayer,
  operatorPrincipal,
  projectA,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";

const decodeServerEnvelope = Schema.decodeUnknownSync(RichViewServerActionEnvelope);
const decodeCommandEnvelope = Schema.decodeUnknownSync(CommandEnvelope);

const action: CommandEnvelope<typeof RichViewActionCommand> = {
  requestId: RequestId.make("action-version"),
  command: RichViewActionCommand,
  payload: {
    envelope: decodeServerEnvelope({
      channel: "server",
      actionId: "action",
      viewId: "view",
      sourceVersion: 1,
      componentId: "form",
      actionKind: "submit",
      payload: { values: {} },
    }),
  },
};

it("rejects unknown command tags, unexpected preconditions, and spoofed actor fields at Schema decode", () => {
  expect(() =>
    decodeCommandEnvelope({
      requestId: "req-unknown",
      command: "example.create",
      payload: {},
    }),
  ).toThrow();
  expect(() =>
    decodeCommandEnvelope({
      ...action,
      expectedVersion: 2,
    }),
  ).toThrow();
  expect(() =>
    decodeCommandEnvelope({
      requestId: "req-spoof-actor",
      command: GrantSourceDisclosureCommand,
      payload: {
        targetBotId: "bot-main",
        sourceId: "src-1",
        sourceRevision: 1,
        actor: { kind: "user" },
      },
    }),
  ).toThrow();
});

it.effect("preserves the stale view reason and the identity of a conflicting action", () =>
  Effect.gen(function* () {
    let stale = true;
    const principal = verifyHumanReadPrincipal({
      sessionId: "verified-session",
      subject: "human",
      scopes: [AuthOrchestrationReadScope],
    });
    const dispatch = yield* makeCommandDispatch(principal).pipe(
      Effect.provide(
        Layer.mock(RichContentService)({
          submitAction: ({ envelope: input, principal: received }) => {
            const envelope = decodeServerEnvelope(input);
            expect(received).toBeDefined();
            expect(received).toBe(principal);
            return stale
              ? Effect.fail({
                  _tag: "view_invalidated",
                  viewId: envelope.viewId,
                  reason: "view_deleted",
                } as const)
              : Effect.fail({
                  _tag: "action_payload_conflict",
                  actionId: envelope.actionId,
                  viewId: envelope.viewId,
                } as const);
          },
        }),
      ),
    );
    expect(yield* Effect.flip(dispatch(action))).toMatchObject({
      _tag: "target_invalidated",
      detail: { viewId: "view", reason: "view_deleted" },
    });
    stale = false;
    expect(yield* Effect.flip(dispatch(action))).toMatchObject({
      _tag: "request_conflict",
      requestId: action.requestId,
      detail: { actionId: "action", viewId: "view" },
    });
  }).pipe(
    Effect.provide(
      Layer.merge(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        Layer.mock(CommandAdmission)({}),
      ),
    ),
  ),
);

it.effect("requires a verified operator before writing or replaying project grant commands", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    const unauthenticated = yield* makeCommandDispatch();
    const operator = yield* makeCommandDispatch(operatorPrincipal);
    const readOnly = yield* makeCommandDispatch(
      verifyHumanReadPrincipal({
        sessionId: "project-grant-reader",
        subject: "owner",
        scopes: [AuthOrchestrationReadScope],
      }),
    );
    const commands = [
      {
        command: GrantBotProjectCommand,
        requestId: RequestId.make("dispatch-project-grant"),
        expectedVersion: null,
        payload: { botId, projectId: projectA, reason: "Grant project access" },
      },
      {
        command: RevokeBotProjectCommand,
        requestId: RequestId.make("dispatch-project-revoke"),
        expectedVersion: Revision.make(1),
        payload: { botId, projectId: projectA, reason: "Revoke project access" },
      },
    ] as const satisfies ReadonlyArray<CommandEnvelope>;

    for (const envelope of commands) {
      expect(yield* Effect.flip(unauthenticated(envelope))).toEqual({
        _tag: "permission_denied",
      });
      const receipt = yield* operator(envelope);
      expect(receipt.outcome.kind).toBe("success");
      expect(yield* Effect.flip(unauthenticated(envelope))).toEqual({
        _tag: "permission_denied",
      });
      expect(yield* Effect.flip(readOnly(envelope))).toEqual({ _tag: "permission_denied" });
      expect(yield* operator(envelope)).toEqual(receipt);
    }
  }).pipe(Effect.provide(authorizationLayer)),
);

it.effect(
  "refuses human-privileged observation commands without a verified human operate principal",
  () =>
    Effect.gen(function* () {
      let dispatchedCalls = 0;
      const readOnlyPrincipal = verifyHumanReadPrincipal({
        sessionId: "read-session",
        subject: "human",
        scopes: [AuthOrchestrationReadScope],
      });
      const operatePrincipal = verifyHumanOperatePrincipal({
        sessionId: "operate-session",
        subject: "human",
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      });
      expect(readOnlyPrincipal).toBeDefined();
      expect(operatePrincipal).toBeDefined();

      const envLayer = Layer.mergeAll(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        Layer.mock(CommandAdmission)({}),
        Layer.mock(AutomationGrants)({
          dispatchCommand: (envelope) =>
            Effect.sync(() => {
              dispatchedCalls += 1;
              return {
                requestId: envelope.requestId,
                receiptId: "rcpt-ok" as never,
                command: AutomationPutGrantCommand,
                outcome: {
                  kind: "success",
                  value: {
                    grantId: AutomationGrantId.make("grant-auth"),
                    revision: Revision.make(1),
                  },
                },
                createdAt: "2026-11-26T00:00:00.000Z" as never,
              } as never;
            }),
        }),
      );

      const putGrantEnvelope: CommandEnvelope<typeof AutomationPutGrantCommand> = {
        requestId: RequestId.make("req-put-auth"),
        expectedVersion: null,
        command: AutomationPutGrantCommand,
        payload: {
          grantId: AutomationGrantId.make("grant-auth"),
          botId: BotId.make("bot-main"),
          projectId: null,
          ceiling: {
            schemaVersion: 1,
            sourceSelectors: [{ ownerKind: "user_private" }],
            triggers: ["webhook"],
            allowedActions: [],
            allowedToolIds: [],
            runtimeCeiling: { maxRuntimeMode: "approval-required" },
            allowedAudiences: [],
            minIntervalMs: 0,
            quotaWindowMs: 60_000,
            maxRunsPerWindow: 1,
            maxCostUnitsPerWindow: null,
            maxConcurrency: 1,
            maxDepth: 0,
            maxFanOut: 1,
            allowWebhook: true,
            allowOfflineCatchup: false,
          },
        },
      };
      const disclosureEnvelope: CommandEnvelope<typeof GrantSourceDisclosureCommand> = {
        requestId: RequestId.make("req-disc-auth"),
        command: GrantSourceDisclosureCommand,
        payload: {
          targetBotId: BotId.make("bot-main"),
          sourceId: SourceId.make("src-auth"),
          sourceRevision: Revision.make(1),
        },
      };

      const unauthenticatedDispatch = yield* makeCommandDispatch().pipe(Effect.provide(envLayer));
      expect(yield* Effect.flip(unauthenticatedDispatch(putGrantEnvelope))).toEqual({
        _tag: "permission_denied",
      });
      expect(yield* Effect.flip(unauthenticatedDispatch(disclosureEnvelope))).toEqual({
        _tag: "permission_denied",
      });

      const readOnlyDispatch = yield* makeCommandDispatch(readOnlyPrincipal).pipe(
        Effect.provide(envLayer),
      );
      expect(yield* Effect.flip(readOnlyDispatch(putGrantEnvelope))).toEqual({
        _tag: "permission_denied",
      });
      expect(yield* Effect.flip(readOnlyDispatch(disclosureEnvelope))).toEqual({
        _tag: "permission_denied",
      });
      expect(dispatchedCalls).toBe(0);

      const operatorDispatch = yield* makeCommandDispatch(operatePrincipal).pipe(
        Effect.provide(envLayer),
      );
      expect((yield* operatorDispatch(putGrantEnvelope)).outcome.kind).toBe("success");
      expect(dispatchedCalls).toBe(1);
    }),
);

it.effect(
  "requires a human with both operate and file read access to disclose an editor selection",
  () =>
    Effect.gen(function* () {
      const input = {
        requestId: "editor-selection",
        expectedVersion: null,
        command: "main.send",
        payload: {
          botId,
          text: "Explain",
          editorDisclosure: {
            projectId: projectA,
            directory: "/project",
            relativePath: "example.json",
            revision: { digest: "a".repeat(64), mtimeNs: "123", byteSize: 64 },
            selection: { from: 0, to: 6 },
            includeName: false,
            diagnostics: false,
          },
        },
      };
      const envelope = decodeCommandEnvelope(input);
      for (const principal of [undefined, operatorPrincipal]) {
        const dispatch = yield* makeCommandDispatch(principal);
        expect(yield* Effect.flip(dispatch(envelope))).toEqual({ _tag: "permission_denied" });
      }
      for (const change of [
        { text: "hidden body" },
        { selection: { from: 0, to: 4097 } },
        { selection: { from: 3, to: 3 } },
      ]) {
        expect(() =>
          decodeCommandEnvelope({
            ...input,
            payload: {
              ...input.payload,
              editorDisclosure: { ...input.payload.editorDisclosure, ...change },
            },
          }),
        ).toThrow();
      }
    }).pipe(Effect.provide(authorizationLayer)),
);
