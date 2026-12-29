import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Crypto has no generateKeyPairSync.
import * as NodeCrypto from "node:crypto";
import { EnvironmentHttpApi } from "@exodus/contracts/host";
import {
  EnvironmentId,
  NonNegativeInt,
  ObservationSubscriptionId,
  ProjectId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import { RELAY_HOOK_DELIVERY_TYP, signRelayJwt } from "@exodus/shared/relayJwt";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../../../../src/access/secrets/ServerSecretStore.ts";
import * as RelayDeliveryProof from "../../../../src/automation/delivery/RelayDeliveryProof.ts";
import {
  WebhookObservationConnector,
  webhookCredentialScopeKey,
  type WebhookDeliveryEvaluationResult,
  type WebhookObservationConnectorContract,
} from "../../../../src/automation/delivery/webhookObservation.ts";
import * as ServerEnvironment from "../../../../src/host/connection/endpoints/ServerEnvironment.ts";
import { createSubscriptionInTx } from "../../../../src/observation/truth/observationStore.ts";
import * as SqlitePersistence from "../../../../src/platform/sqlite/Sqlite.ts";
import * as WebhookRoute from "../../../../src/transport/http/routes/webhookRoute.ts";
import {
  WEBHOOK_MAX_BODY_BYTES,
  WEBHOOK_RATE_LIMIT_PER_MINUTE,
} from "../../../../src/transport/http/routes/webhookRoute.ts";
import * as Workflows from "../../../../src/workflow/run/Workflows.ts";
import { seedObservationProject } from "../../../observation/truth/observationLedger.testkit.ts";

const CLOUD_MINT_PUBLIC_KEY = "cloud-mint-public-key";
const RELAY_ISSUER_SECRET = "relay-issuer";

class WebhookTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.webhooks) {}

const environmentId = EnvironmentId.make("env-1");
const projectId = ProjectId.make("project:webhook-route");
const relayIssuer = "https://relay.example.test";
const mintKeys = NodeCrypto.generateKeyPairSync("ed25519", {
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});
const linkedSecrets: ReadonlyMap<string, string> = new Map([
  [CLOUD_MINT_PUBLIC_KEY, mintKeys.publicKey],
  [RELAY_ISSUER_SECRET, relayIssuer],
]);
const VALID_TOKEN = "tok-0123456789abcdef0123456789abcdef";

const relayProof = Effect.fn("relayProof")(function* (claims: {
  readonly deliveryId: string;
  readonly receivedAt: string;
  readonly hookId: string;
  readonly privateKey?: string;
}) {
  const now = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
  return yield* signRelayJwt({
    privateKey: claims.privateKey ?? mintKeys.privateKey,
    typ: RELAY_HOOK_DELIVERY_TYP,
    payload: {
      iss: relayIssuer,
      aud: `t3-env:${environmentId}`,
      sub: environmentId,
      jti: `proof:${claims.deliveryId}`,
      iat: now,
      exp: now + 3_600,
      environmentId,
      deliveryId: claims.deliveryId,
      receivedAt: claims.receivedAt,
      hookId: claims.hookId,
    },
  }).pipe(Effect.provide(PlatformNodeCrypto.layerSignature));
});

interface RecordedEvaluation {
  readonly hookId: string;
  readonly deliveryId: string;
  readonly relayReceivedAt: string | null;
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly bodyText: string;
}

const seedWebhookSubscription = Effect.fn("webhookRouteTest.seedSubscription")(function* (input: {
  readonly hookId: string;
  readonly token: string;
}) {
  const credentialScopeKey = yield* webhookCredentialScopeKey(input.token);
  const now = "2026-10-04T09:00:00.000Z";
  yield* createSubscriptionInTx({
    subscriptionId: ObservationSubscriptionId.make(`sub:${input.hookId}`),
    sourceKind: "webhook",
    targetKey: `hook:${input.hookId}`,
    credentialScopeKey,
    filterDigest: "all",
    ownerKind: "project",
    ownerId: projectId,
    projectId,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
});

const defaultConnector = (
  evaluate: (
    input: Parameters<WebhookObservationConnectorContract["evaluateSubscriptionDelivery"]>[0],
  ) => WebhookDeliveryEvaluationResult,
): WebhookObservationConnectorContract => ({
  normalizeWebhookTarget: (hookId) => `hook:${hookId}`,
  evaluateSubscriptionDelivery: evaluate,
});

const acceptedEvaluation = (
  input: Parameters<WebhookObservationConnectorContract["evaluateSubscriptionDelivery"]>[0],
  dedupeKey?: string,
): WebhookDeliveryEvaluationResult => ({
  outcome: "accepted",
  fact: {
    dedupeKey: dedupeKey ?? input.deliveryId,
    occurredAt: input.relayReceivedAt ?? input.now,
    receivedAt: input.now,
    relayReceivedAt: input.relayReceivedAt,
    summary: `Webhook ${input.hookId}`,
    payload: { bodyText: input.request.bodyText },
  },
  nextCursorToken: input.deliveryId,
  coverageInterval: {
    subscriptionId: input.subscription.subscriptionId,
    cursorVersion: Revision.make(1),
    intervalOrdinal: NonNegativeInt.make(0),
    coverageMode: "latest_snapshot",
    coveredFromAt: null,
    coveredThroughAt: input.now,
    historyGap: input.historyGap,
    recordedAt: input.now,
  },
  coalesceKey: "",
  coalesceWindowMs: undefined,
  maxDeliveryAgeMinutes: null,
});

const handlerFor = (options?: {
  readonly connector?: WebhookObservationConnectorContract;
  readonly secrets?: ReadonlyMap<string, string>;
  readonly seedHooks?: ReadonlyArray<{ readonly hookId: string; readonly token: string }>;
  readonly sqlLayer?: Layer.Layer<SqlClient.SqlClient>;
  readonly workflowDeliveries?: Array<Parameters<Workflows.Workflows["Service"]["deliver"]>[0]>;
}) => {
  const secrets = options?.secrets ?? linkedSecrets;
  const workflowDeliveries = options?.workflowDeliveries ?? [];
  const seedHooks = options?.seedHooks ?? [{ hookId: "id", token: VALID_TOKEN }];
  const baseSqlLayer = options?.sqlLayer ?? SqlitePersistence.layerMemory;
  const seededSqlLayer =
    options?.sqlLayer !== undefined
      ? baseSqlLayer
      : Layer.effectDiscard(
          seedObservationProject(projectId).pipe(
            Effect.andThen(
              Effect.forEach(seedHooks, (hook) => seedWebhookSubscription(hook), { discard: true }),
            ),
          ),
        ).pipe(Layer.provideMerge(baseSqlLayer), Layer.provide(PlatformNodeCrypto.layer));

  const hooks = Layer.mock(Workflows.Workflows)({
    deliver: (delivery) =>
      Effect.sync(() => {
        workflowDeliveries.push(delivery);
        return delivery.token === "tok" ? Option.some({ runId: "run-1" }) : Option.none();
      }),
  });

  return HttpRouter.toWebHandler(
    HttpApiBuilder.layer(WebhookTestApi).pipe(
      Layer.provide(WebhookRoute.layer),
      Layer.provide(RelayDeliveryProof.layer),
      Layer.provide(
        Layer.succeed(
          WebhookObservationConnector,
          options?.connector ?? defaultConnector((input) => acceptedEvaluation(input)),
        ),
      ),
      Layer.provide(seededSqlLayer),
      Layer.provide(hooks),
      Layer.provide(
        Layer.mock(ServerSecretStore.ServerSecretStore)({
          get: (name) =>
            Effect.succeed(
              Option.map(Option.fromUndefinedOr(secrets.get(name)), (value) =>
                new TextEncoder().encode(value),
              ),
            ),
        }),
      ),
      Layer.provide(
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(environmentId),
        }),
      ),
      Layer.provide(
        HttpPlatform.layer.pipe(
          Layer.provideMerge(NodeServices.layer),
          Layer.provideMerge(Etag.layerWeak),
        ),
      ),
      Layer.provide([NodeServices.layer, PlatformNodeCrypto.layer]),
    ),
    { disableLogger: true },
  );
};

const post = (
  path: string,
  body: string | Uint8Array<ArrayBuffer>,
  headers: Record<string, string> = {},
) => new Request(`http://env.local${path}`, { method: "POST", body, headers });

describe("webhook route", () => {
  it.live("a workflow's hook starts a run and never reaches observation webhook ingress", () =>
    Effect.gen(function* () {
      let observationCalls = 0;
      const workflowDeliveries: Array<Parameters<Workflows.Workflows["Service"]["deliver"]>[0]> =
        [];
      const { handler, dispose } = handlerFor({
        workflowDeliveries,
        connector: defaultConnector((input) => {
          observationCalls += 1;
          return acceptedEvaluation(input);
        }),
      });
      const send = (token: string) =>
        Effect.promise(() =>
          handler(post(`/api/hooks/wf-inbound.push/${token}?a=1`, "hello", { "X-Delivery": "d1" })),
        );
      const accepted = yield* send("tok");
      expect(accepted.status).toBe(202);
      expect(yield* Effect.promise(() => accepted.json())).toEqual({ runId: "run-1" });
      expect((yield* send("wrong")).status).toBe(404);
      expect(observationCalls).toBe(0);
      expect(workflowDeliveries[0]).toMatchObject({
        hookId: "wf-inbound.push",
        request: { method: "POST", query: "a=1", body: "hello", headers: { "x-delivery": "d1" } },
      });
      yield* Effect.promise(dispose);
    }),
  );

  it.live("trusts the relay's delivery id and receive time only with its signed proof", () =>
    Effect.gen(function* () {
      const received: Array<RecordedEvaluation> = [];
      const { handler, dispose } = handlerFor({
        seedHooks: [
          { hookId: "id", token: VALID_TOKEN },
          { hookId: "other", token: VALID_TOKEN },
        ],
        connector: defaultConnector((input) => {
          received.push({
            hookId: input.hookId,
            deliveryId: input.deliveryId,
            relayReceivedAt: input.relayReceivedAt,
            method: input.request.method,
            path: input.request.path,
            query: input.request.query,
            bodyText: input.request.bodyText,
          });
          return acceptedEvaluation(input);
        }),
      });
      const send = (path: string, headers: Record<string, string>) =>
        Effect.promise(() => handler(post(path, "{}", headers)));
      const receivedAt = "2026-10-04T10:00:00.000Z";
      const relayHeaders = {
        "x-t3-relay-delivery-id": "relay-1",
        "x-t3-relay-received-at": receivedAt,
      };
      const forged = NodeCrypto.generateKeyPairSync("ed25519", {
        privateKeyEncoding: { format: "pem", type: "pkcs8" },
        publicKeyEncoding: { format: "pem", type: "spki" },
      });
      const proof = yield* relayProof({ deliveryId: "relay-1", receivedAt, hookId: "id" });
      const forgedProof = yield* relayProof({
        deliveryId: "relay-1",
        receivedAt,
        hookId: "id",
        privateKey: forged.privateKey,
      });
      yield* send(`/api/hooks/id/${VALID_TOKEN}`, {
        ...relayHeaders,
        "x-t3-relay-delivery": proof,
      });
      yield* send(`/api/hooks/id/${VALID_TOKEN}`, relayHeaders);
      yield* send(`/api/hooks/id/${VALID_TOKEN}`, {
        ...relayHeaders,
        "x-t3-relay-delivery": forgedProof,
      });
      yield* send(`/api/hooks/id/${VALID_TOKEN}`, {
        ...relayHeaders,
        "x-t3-relay-delivery-id": "relay-2",
        "x-t3-relay-delivery": proof,
      });
      yield* send(`/api/hooks/other/${VALID_TOKEN}`, {
        ...relayHeaders,
        "x-t3-relay-delivery": proof,
      });
      yield* Effect.promise(() => dispose());
      expect(received[0]?.deliveryId).toBe("delivery:relay:relay-1");
      expect(received[0]?.relayReceivedAt).toBe(receivedAt);
      expect(
        received.slice(1).every((entry) => !entry.deliveryId.startsWith("delivery:relay:")),
      ).toBe(true);
      expect(received.slice(1).every((entry) => entry.relayReceivedAt === null)).toBe(true);
    }),
  );

  it.live("trusts no relay headers on an environment not linked to T3 Connect", () =>
    Effect.gen(function* () {
      const received: Array<RecordedEvaluation> = [];
      const { handler, dispose } = handlerFor({
        secrets: new Map(),
        connector: defaultConnector((input) => {
          received.push({
            hookId: input.hookId,
            deliveryId: input.deliveryId,
            relayReceivedAt: input.relayReceivedAt,
            method: input.request.method,
            path: input.request.path,
            query: input.request.query,
            bodyText: input.request.bodyText,
          });
          return acceptedEvaluation(input);
        }),
      });
      const receivedAt = "2026-10-04T10:00:00.000Z";
      const proof = yield* relayProof({ deliveryId: "relay-1", receivedAt, hookId: "id" });
      yield* Effect.promise(() =>
        handler(
          post(`/api/hooks/id/${VALID_TOKEN}`, "{}", {
            "x-t3-relay-delivery-id": "relay-1",
            "x-t3-relay-received-at": receivedAt,
            "x-t3-relay-delivery": proof,
          }),
        ),
      );
      yield* Effect.promise(() => dispose());
      expect(received[0]?.deliveryId.startsWith("delivery:relay:")).toBe(false);
      expect(received[0]?.relayReceivedAt).toBeNull();
    }),
  );

  it("maps first-class observation outcomes to status codes and names each outcome for the relay", async () => {
    const outcomes: ReadonlyArray<{
      readonly name: string;
      readonly path?: string;
      readonly evaluate?: (
        input: Parameters<WebhookObservationConnectorContract["evaluateSubscriptionDelivery"]>[0],
      ) => WebhookDeliveryEvaluationResult;
      readonly status: number;
      readonly outcome: string;
    }> = [
      {
        name: "accepted",
        evaluate: (input) => acceptedEvaluation(input, "dedupe-accepted"),
        status: 202,
        outcome: "accepted",
      },
      {
        name: "filtered",
        evaluate: () => ({ outcome: "filtered_out" }),
        status: 202,
        outcome: "filtered",
      },
      {
        name: "not_found",
        path: `/api/hooks/missing/${VALID_TOKEN}`,
        status: 404,
        outcome: "not_found",
      },
      {
        name: "rejected_signature",
        evaluate: () => ({ outcome: "rejected_signature" }),
        status: 401,
        outcome: "rejected_signature",
      },
      {
        name: "expired",
        evaluate: () => ({ outcome: "expired_delivery" }),
        status: 410,
        outcome: "expired",
      },
    ];
    for (const testCase of outcomes) {
      const { handler, dispose } = handlerFor({
        connector: defaultConnector(testCase.evaluate ?? ((input) => acceptedEvaluation(input))),
      });
      try {
        const response = await handler(post(testCase.path ?? `/api/hooks/id/${VALID_TOKEN}`, "{}"));
        expect(response.status, testCase.name).toBe(testCase.status);
        expect(response.headers.get("x-t3-hook-outcome"), testCase.name).toBe(testCase.outcome);
      } finally {
        await dispose();
      }
    }

    // Duplicate dedupe key returns 202 with outcome "duplicate".
    const duplicate = handlerFor({
      connector: defaultConnector((input) => acceptedEvaluation(input, "fixed-dedupe")),
    });
    try {
      const first = await duplicate.handler(post(`/api/hooks/id/${VALID_TOKEN}`, "{}"));
      expect(first.status).toBe(202);
      expect(first.headers.get("x-t3-hook-outcome")).toBe("accepted");
      const second = await duplicate.handler(post(`/api/hooks/id/${VALID_TOKEN}`, "{}"));
      expect(second.status).toBe(202);
      expect(second.headers.get("x-t3-hook-outcome")).toBe("duplicate");
    } finally {
      await duplicate.dispose();
    }

    // Sliding-window rate limit returns 429 once WEBHOOK_RATE_LIMIT_PER_MINUTE is reached.
    const limited = handlerFor();
    try {
      for (let index = 0; index < WEBHOOK_RATE_LIMIT_PER_MINUTE; index += 1) {
        const res = await limited.handler(post(`/api/hooks/id/${VALID_TOKEN}`, `{"i":${index}}`));
        expect(res.status).toBe(202);
      }
      const blocked = await limited.handler(post(`/api/hooks/id/${VALID_TOKEN}`, '{"over":true}'));
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get("x-t3-hook-outcome")).toBe("rate_limited");
      expect(await blocked.json()).toEqual({ error: "rate_limited" });
    } finally {
      await limited.dispose();
    }
  });

  it("rejects oversized bodies and malformed paths before reaching observation delivery", async () => {
    let calls = 0;
    const { handler, dispose } = handlerFor({
      connector: defaultConnector((input) => {
        calls += 1;
        return acceptedEvaluation(input);
      }),
    });
    try {
      const big = new Uint8Array(WEBHOOK_MAX_BODY_BYTES + 1);
      expect((await handler(post(`/api/hooks/id/${VALID_TOKEN}`, big))).status).toBe(413);
      expect((await handler(post("/api/hooks/id", "{}"))).status).toBe(404);
      expect((await handler(post(`/api/hooks/id/${VALID_TOKEN}/extra`, "{}"))).status).toBe(404);
      expect((await handler(post(`/api/hooks/%E0/${VALID_TOKEN}`, "{}"))).status).toBe(404);
      const chunked = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let sent = 0; sent <= WEBHOOK_MAX_BODY_BYTES; sent += 64 * 1024) {
            controller.enqueue(new Uint8Array(64 * 1024));
          }
          controller.close();
        },
      });
      const streamed = await handler(
        new Request(`http://env.local/api/hooks/id/${VALID_TOKEN}`, {
          method: "POST",
          body: chunked,
          // Node's fetch needs duplex for streamed bodies.
          duplex: "half",
        }),
      );
      expect(streamed.status).toBe(413);
      expect(calls).toBe(0);
    } finally {
      await dispose();
    }
  });

  it("refuses HEAD probes without triggering the hook", async () => {
    let calls = 0;
    const { handler, dispose } = handlerFor({
      connector: defaultConnector((input) => {
        calls += 1;
        return acceptedEvaluation(input);
      }),
    });
    try {
      const response = await handler(
        new Request(`http://env.local/api/hooks/id/${VALID_TOKEN}`, { method: "HEAD" }),
      );
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, POST, PUT, PATCH");
      expect(response.headers.get("x-t3-hook-outcome")).toBe("method_not_allowed");
      expect(calls).toBe(0);
      const get = await handler(new Request(`http://env.local/api/hooks/id/${VALID_TOKEN}`));
      expect(get.status).toBe(202);
      expect(calls).toBe(1);
    } finally {
      await dispose();
    }
  });

  it("hides internal failures and defects behind a fixed 500", async () => {
    const { handler, dispose } = handlerFor({
      connector: defaultConnector(() => {
        throw new Error("connector exploded");
      }),
    });
    try {
      const response = await handler(post(`/api/hooks/id/${VALID_TOKEN}`, "{}"));
      expect(response.status).toBe(500);
      expect(response.headers.get("x-t3-hook-outcome")).toBe("error");
      expect(await response.json()).toEqual({ error: "internal_error" });
    } finally {
      await dispose();
    }
  });
});
