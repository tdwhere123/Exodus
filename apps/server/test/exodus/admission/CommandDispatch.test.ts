import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  PositiveInt,
} from "@exodus/contracts";
import {
  AutomationPutGrantCommand,
  GrantSourceDisclosureCommand,
  RequestId,
  RichViewActionCommand,
  RichViewServerActionEnvelope,
  type CommandEnvelope,
} from "@exodus/contracts/exodus";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  verifyHumanOperatePrincipal,
  verifyHumanReadPrincipal,
} from "../../../src/exodus/authorization/HumanPrincipal.ts";
import { AutomationGrants } from "../../../src/exodus/observation/automationGrants.ts";
import { RichContentService } from "../../../src/exodus/rich-content/richContentService.ts";
import { CommandAdmission } from "../../../src/exodus/admission/CommandAdmission.ts";
import { makeCommandDispatch } from "../../../src/exodus/admission/CommandDispatch.ts";

const decodeServerEnvelope = Schema.decodeUnknownSync(RichViewServerActionEnvelope);

const action: CommandEnvelope = {
  requestId: RequestId.make("action-version"),
  command: RichViewActionCommand,
  expectedVersion: null,
  payload: {
    envelope: {
      channel: "server",
      actionId: "action",
      viewId: "view",
      sourceVersion: 1,
      componentId: "form",
      actionKind: "form_submit",
      payload: { values: {} },
    },
  },
};

it.effect("returns both versions when the command and rich action disagree", () =>
  Effect.gen(function* () {
    const dispatch = yield* makeCommandDispatch();
    const failure = yield* Effect.flip(
      dispatch({ ...action, expectedVersion: PositiveInt.make(2) }),
    );
    expect(failure).toEqual({ _tag: "version_conflict", expectedVersion: 2, actualVersion: 1 });
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        Layer.mock(CommandAdmission)({}),
        Layer.mock(RichContentService)({}),
      ),
    ),
  ),
);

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
                outcome: { kind: "success", value: {} },
                createdAt: "2026-11-26T00:00:00.000Z" as never,
              };
            }),
        }),
      );

      const putGrantEnvelope: CommandEnvelope = {
        requestId: RequestId.make("req-put-auth"),
        expectedVersion: null,
        command: AutomationPutGrantCommand,
        payload: {},
      };
      const disclosureEnvelope: CommandEnvelope = {
        requestId: RequestId.make("req-disc-auth"),
        expectedVersion: null,
        command: GrantSourceDisclosureCommand,
        payload: {},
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
