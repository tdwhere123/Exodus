import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import { AuthSessionId, BotId } from "@exodus/contracts/protocol/identity";
import {
  EXODUS_OBSERVATION_QUERY_METHODS,
  ExodusQueryRpcGroup,
  RpcScopeAuthorization,
} from "@exodus/contracts/protocol/rpc";
import type { DocumentExtensionRequest } from "@exodus/contracts/observation";
import { buildDocumentPackage } from "@exodus/observation-core/documentPackage";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcTest from "effect/rpc/RpcTest";
import { PolicyEngine } from "../../src/access/policy/PolicyEngine.ts";
import {
  verifyHumanOperatePrincipal,
  verifyHumanReadPrincipal,
} from "../../src/access/session/HumanPrincipal.ts";
import { ObservationQuery } from "../../src/observation/awareness/observationQuery.ts";
import {
  DocumentExecutor,
  makeDocumentExecutor,
  manageDocumentExtensions,
} from "../../src/observation/documentExtensions.ts";
import {
  documentPackageDigest,
  listDocumentExtensions,
} from "../../src/observation/documentRegistry.ts";
import * as Sqlite from "../../src/platform/sqlite/Sqlite.ts";
import { makeObservationQueryHandlers } from "../../src/transport/ws/handlers/queries/observationQueryHandlers.ts";

const method = EXODUS_OBSERVATION_QUERY_METHODS.documentExtensions;
type Tag = RpcGroup.Rpcs<typeof ExodusQueryRpcGroup>["_tag"];
const group = ExodusQueryRpcGroup.omit(
  ...[...ExodusQueryRpcGroup.requests.keys()].filter(
    (tag): tag is Exclude<Tag, typeof method> => tag !== method,
  ),
).middleware(RpcScopeAuthorization);
const session = {
  sessionId: AuthSessionId.make("catalog-reader"),
  subject: "owner",
  method: "browser-session-cookie",
  scopes: [AuthOrchestrationReadScope],
} as const;

it.live(
  "lists only installed metadata over read-authorized RPC and denies every package effect without both write scopes",
  () =>
    Effect.gen(function* () {
      const owner = verifyHumanOperatePrincipal({
        ...session,
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, AuthSettingsWriteScope],
      });
      const executor = yield* makeDocumentExecutor();
      const json = buildDocumentPackage({
        manifest: {
          apiVersion: 1,
          id: "local.catalog",
          version: "1.0.0",
          provides: { name: "local.catalog", major: 1 },
          input: "document",
        },
        title: "Installed catalog",
        permissions: ["selection"],
        program: { apiVersion: 1, steps: [{ op: "uppercase" }] },
        tests: [{ input: "a", expected: "A" }],
      });
      const digest = documentPackageDigest(json);
      expect(
        yield* manageDocumentExtensions(
          owner,
          { action: "installLocal", id: "local.catalog", json, digest, expectedRevision: 0 },
          executor,
        ),
      ).toMatchObject({ kind: "catalog" });
      const draft = json.replaceAll("local.catalog", "local.private");
      yield* manageDocumentExtensions(
        owner,
        {
          action: "publish",
          id: "local.private",
          json: draft,
          digest: documentPackageDigest(draft),
          expectedRevision: 0,
        },
        executor,
      );
      const before = yield* listDocumentExtensions();
      const catalogOnly = yield* makeObservationQueryHandlers(
        { _tag: "internal_fault" },
        Effect.succeed(session),
      ).pipe(Effect.provide(Layer.mock(ObservationQuery)({})));
      expect(yield* catalogOnly[method]({ action: "list" })).toMatchObject({
        kind: "catalog",
        extensions: [{ id: "local.catalog" }],
      });
      const effects: DocumentExtensionRequest[] = [
        { action: "discover" },
        { action: "export", digest },
        { action: "inspect", json },
        { action: "installLocal", id: "local.catalog", json, digest, expectedRevision: 1 },
        { action: "enable", id: "local.catalog", expectedRevision: 1 },
        { action: "disable", id: "local.catalog", expectedRevision: 1 },
        { action: "uninstall", id: "local.catalog", expectedRevision: 1 },
        { action: "install", id: "local.catalog", digest, expectedRevision: 1 },
        { action: "publish", id: "local.catalog", json, digest, expectedRevision: 1 },
        { action: "withdraw", id: "local.catalog", digest, expectedRevision: 1 },
        { action: "grant", id: "local.catalog", botId: BotId.make("reader"), expectedRevision: 1 },
        { action: "revoke", id: "local.catalog", botId: BotId.make("reader"), expectedRevision: 1 },
        {
          action: "preview",
          id: "local.catalog",
          digest,
          expectedRevision: 1,
          text: "private input",
        },
        { action: "requests" },
        { action: "decide", requestId: "pending", digest, decision: "approve" },
      ];
      for (const scopes of [
        [AuthOrchestrationReadScope],
        [AuthOrchestrationReadScope, AuthSettingsWriteScope],
        [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      ]) {
        const verified = { ...session, scopes };
        const handlers = yield* makeObservationQueryHandlers(
          { _tag: "internal_fault" },
          Effect.succeed(verified),
        ).pipe(
          Effect.provideService(DocumentExecutor, executor),
          Effect.provide(Layer.mock(ObservationQuery)({})),
        );
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(
              group.toLayer({ [method]: handlers[method] }),
              PolicyEngine.rpc.layer(scopes),
            ),
          ),
        );
        const catalog = yield* client[method]({ action: "list" });
        expect(catalog).toMatchObject({
          kind: "catalog",
          extensions: [{ id: "local.catalog", botIds: [], releases: [{ digest }] }],
        });
        if (catalog.kind !== "catalog") throw new Error("Expected catalog");
        expect(catalog.extensions).toHaveLength(1);
        expect(catalog.extensions[0]).not.toHaveProperty("grantValidFrom");
        expect(catalog).not.toHaveProperty("sources");
        for (const input of effects) {
          const rpc = yield* client[method](input).pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                expect(error).toMatchObject({ _tag: "EnvironmentAuthorizationError" });
                return { kind: "rejected", reason: "permission_denied" } as const;
              }),
            ),
          );
          expect(rpc).toEqual({ kind: "rejected", reason: "permission_denied" });
          expect(yield* handlers[method](input)).toEqual({
            kind: "rejected",
            reason: "permission_denied",
          });
          expect(
            yield* manageDocumentExtensions(verifyHumanReadPrincipal(verified), input, executor),
          ).toEqual({ kind: "rejected", reason: "permission_denied" });
        }
      }
      expect(yield* listDocumentExtensions()).toEqual(before);
      expect(yield* manageDocumentExtensions(undefined, { action: "list" }, executor)).toEqual({
        kind: "rejected",
        reason: "permission_denied",
      });
    }).pipe(Effect.provide(Sqlite.layerMemory), Effect.scoped),
);
