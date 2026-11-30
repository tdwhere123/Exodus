import { EnvironmentHttpApi } from "@exodus/contracts/host";
import { withRelayClientTracing } from "@exodus/shared/relayTracing";
import * as ByteSize from "effect/ByteSize";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpTraceContext from "effect/http/HttpTraceContext";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import * as Tracer from "effect/Tracer";

import * as RelayDeliveryProof from "../../../automation/delivery/RelayDeliveryProof.ts";
import { ingestFirstClassWebhook } from "../../../automation/delivery/webhookObservation.ts";
import * as Metrics from "../../../platform/observability/Metrics.ts";
import * as Workflows from "../../../workflow/run/Workflows.ts";

/** The relay enforces the same cap. */
export const WEBHOOK_MAX_BODY_BYTES = 1024 * 1024;
const WEBHOOK_ROUTE_PREFIX = "/api/hooks";
export const WEBHOOK_RATE_LIMIT_PER_MINUTE = 60;

// The relay records this outcome header.
const WEBHOOK_OUTCOME_HEADER = "x-t3-hook-outcome";

const json = (
  status: number,
  body: Record<string, string>,
  outcome: string,
  headers?: Record<string, string>,
) =>
  HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: { ...headers, [WEBHOOK_OUTCOME_HEADER]: outcome },
  });

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "webhooks",
  Effect.fnUntraced(function* (handlers) {
    const relayDeliveryProof = yield* RelayDeliveryProof.RelayDeliveryProof;
    const workflows = yield* Workflows.Workflows;
    const observationContext = yield* Effect.context<
      SqlClient.SqlClient | Digest.Digest | SecureRandom.SecureRandom
    >();
    const startupAt = yield* DateTime.now;
    const rateWindows = yield* Ref.make<ReadonlyMap<string, ReadonlyArray<number>>>(new Map());

    const admitHook = (hookId: string) => (nowMs: number) =>
      Ref.modify(
        rateWindows,
        (windows): readonly [boolean, ReadonlyMap<string, ReadonlyArray<number>>] => {
          const recent = (windows.get(hookId) ?? []).filter((at) => nowMs - at < 60_000);
          if (recent.length >= WEBHOOK_RATE_LIMIT_PER_MINUTE) {
            return [false, new Map(windows).set(hookId, recent)];
          }
          return [true, new Map(windows).set(hookId, [...recent, nowMs])];
        },
      );

    /**
     * The endpoint is raw so the signature is checked over the exact body
     * bytes; the observation connector checks the token and signature.
     */
    // Only verified relay deliveries join a trace; direct requests keep their existing context.
    const handler = Effect.fnUntraced(function* ({
      params,
      request,
    }: {
      readonly params: { readonly hookId: string; readonly token: string };
      readonly request: HttpServerRequest.HttpServerRequest;
    }) {
      // The router answers HEAD with the GET route; link checkers probe with HEAD.
      if (request.method === "HEAD") {
        return json(405, { error: "method_not_allowed" }, "method_not_allowed", {
          allow: "GET, POST, PUT, PATCH",
        });
      }
      const contentLength = Number(request.headers["content-length"] ?? "0");
      if (!Number.isFinite(contentLength) || contentLength > WEBHOOK_MAX_BODY_BYTES) {
        return json(413, { error: "body_too_large" }, "body_too_large");
      }
      // Chunked requests carry no content-length, so the reader itself is capped.
      const body = yield* request.arrayBuffer.pipe(
        Effect.map((buffer) => new Uint8Array(buffer)),
        Effect.provideService(
          HttpIncomingMessage.MaxBodySize,
          ByteSize.bytes(WEBHOOK_MAX_BODY_BYTES),
        ),
        Effect.option,
      );
      const tooLarge = (error: string) =>
        Metrics.increment(Metrics.webhookDeliveriesTotal, {
          outcome: "body_too_large",
          source: request.headers["x-t3-relay-delivery-id"] ? "relay" : "direct",
        }).pipe(Effect.as(json(413, { error }, "body_too_large")));
      if (Option.isNone(body)) return yield* tooLarge("body_too_large_or_unreadable");
      if (body.value.byteLength > WEBHOOK_MAX_BODY_BYTES) {
        return yield* tooLarge("body_too_large");
      }

      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers)) {
        if (typeof value === "string") headers[name.toLowerCase()] = value;
      }
      const queryIndex = request.url.indexOf("?");
      // The relay's delivery id and receive time count only with its signed
      // proof; the URL can also be called directly. The receive time matters
      // for requests the relay held while we were offline.
      const relay = yield* relayDeliveryProof.verify({ headers, hookId: params.hookId });
      const relayDeliveryId = Option.isSome(relay) ? relay.value.deliveryId : undefined;
      const relayReceivedAt = Option.isSome(relay) ? relay.value.receivedAt : undefined;
      const source = relayDeliveryId === undefined ? "direct" : "relay";

      // A relay delivery joins the relay's trace, and goes to the T3 Connect
      // tracer with it. Anyone else's traceparent is never trusted.
      const relayParent = Option.isSome(relay)
        ? HttpTraceContext.fromHeaders(request.headers)
        : Option.none<Tracer.ExternalSpan>();
      if (params.hookId.startsWith(Workflows.HOOK_PREFIX)) {
        // Answered only once the run is stored, so a sender that hears nothing may send again.
        const started = yield* workflows
          .deliver({
            hookId: params.hookId,
            token: params.token,
            request: {
              method: request.method,
              headers,
              query: queryIndex === -1 ? "" : request.url.slice(queryIndex + 1),
              body: new TextDecoder().decode(body.value),
            },
            ...(relayDeliveryId ? { deliveryId: `relay:${relayDeliveryId}` } : {}),
          })
          .pipe(Effect.result);
        if (Result.isFailure(started)) {
          if (started.failure._tag === "WorkflowInputError") {
            return json(
              400,
              { error: "invalid_request", problem: started.failure.problem },
              "invalid",
            );
          }
          yield* Effect.logWarning("Workflow hook delivery failed", { hookId: params.hookId });
          return json(500, { error: "internal_error" }, "error");
        }
        return Option.isNone(started.success)
          ? json(404, { error: "hook_not_found" }, "not_found")
          : json(202, { runId: started.success.value.runId }, "accepted");
      }

      const baseIngest = Effect.context<never>().pipe(
        Effect.flatMap((requestContext) =>
          ingestFirstClassWebhook(
            {
              hookId: params.hookId,
              token: params.token,
              method: request.method,
              path: `${WEBHOOK_ROUTE_PREFIX}/${encodeURIComponent(params.hookId)}`,
              query: queryIndex === -1 ? "" : request.url.slice(queryIndex + 1),
              headers,
              body: body.value,
              bodyText: new TextDecoder().decode(body.value),
              ...(relayDeliveryId ? { relayDeliveryId } : {}),
              ...(relayReceivedAt ? { receivedAt: relayReceivedAt } : {}),
            },
            startupAt,
            admitHook(params.hookId),
          ).pipe(
            // Keep request-scoped Tracer/ParentSpan from withRelayClientTracing over build-time context.
            Effect.provide(Context.merge(observationContext, requestContext)),
          ),
        ),
        Effect.tap(({ outcome, receivedAt, now }) =>
          Effect.gen(function* () {
            yield* Metrics.increment(Metrics.webhookDeliveriesTotal, { outcome, source });
            if (relayReceivedAt !== undefined && receivedAt !== undefined) {
              const heldMs = Math.max(
                0,
                DateTime.toEpochMillis(now) - DateTime.toEpochMillis(receivedAt),
              );
              yield* Metric.update(Metrics.webhookHeldDelay, Duration.millis(heldMs));
            }
          }),
        ),
        Effect.map(({ result }) => result),
        Metrics.withMetrics({ timer: Metrics.webhookDeliveryDuration }),
      );
      const tracedIngest = Option.isSome(relayParent)
        ? baseIngest.pipe(Effect.withParentSpan(relayParent.value), withRelayClientTracing)
        : baseIngest;
      const ingestEffect = tracedIngest.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Webhook delivery failed").pipe(
            Effect.annotateLogs({ hookId: params.hookId }),
            Effect.andThen(Effect.logDebug("Webhook delivery failure cause", { cause })),
            Effect.andThen(
              Metrics.increment(Metrics.webhookDeliveriesTotal, { outcome: "error", source }),
            ),
            Effect.as({ _tag: "error" as const }),
          ),
        ),
      );

      const result = yield* ingestEffect;
      switch (result._tag) {
        case "accepted":
          return json(202, { deliveryId: result.deliveryId }, result.outcome);
        case "not_found":
          return json(404, { error: "hook_not_found" }, "not_found");
        case "rejected_signature":
          return json(401, { error: "invalid_signature" }, "rejected_signature");
        case "rate_limited":
          return json(429, { error: result.outcome }, result.outcome);
        case "expired":
          return json(410, { error: "delivery_too_old" }, "expired");
        case "error":
          return json(500, { error: "internal_error" }, "error");
      }
    });
    return handlers
      .handleRaw("webhookPost", handler)
      .handleRaw("webhookPut", handler)
      .handleRaw("webhookPatch", handler)
      .handleRaw("webhookGet", handler);
  }),
);

export const layerWebhookApiGroup = layer.pipe(Layer.provide(RelayDeliveryProof.layer));
