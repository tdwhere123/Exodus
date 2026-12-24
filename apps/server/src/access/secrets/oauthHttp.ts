import { ExternalAccountRejected } from "@exodus/contracts/observation";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import {
  credentialOutboundFetch,
  OutboundDnsLookup,
  OutboundHttpExchange,
  OutboundUrlRejected,
} from "../../platform/http/outboundUrlGuard.ts";

const rejected = (reason: ExternalAccountRejected["reason"]) =>
  new ExternalAccountRejected({ reason });

type CredentialHttpRequest = {
  readonly configuredUrl: string;
  readonly url: string;
};

type CredentialGetRequest = CredentialHttpRequest & {
  readonly headers: Readonly<Record<string, string>>;
  readonly statusOnly?: boolean;
};

export class ExternalAccountHttp extends Context.Service<
  ExternalAccountHttp,
  {
    readonly postForm: (
      request: CredentialHttpRequest & { readonly body: string },
    ) => Effect.Effect<
      { readonly status: number; readonly bodyText: string },
      ExternalAccountRejected
    >;
    readonly get: (
      request: CredentialGetRequest,
    ) => Effect.Effect<
      { readonly status: number; readonly bodyText: string },
      ExternalAccountRejected
    >;
  }
>()("@exodus/server/access/secrets/oauthHttp/ExternalAccountHttp") {}

const isOutboundRejection = Schema.is(OutboundUrlRejected);

export const mapOutboundError = (error: unknown) =>
  isOutboundRejection(error) && error.reason !== "dns" && error.reason !== "deadline"
    ? rejected("url_rejected")
    : rejected("connection_failed");

const makeGuardedHttp = (
  lookup: (typeof OutboundDnsLookup)["Service"]["resolve"],
  perform: (typeof OutboundHttpExchange)["Service"]["perform"],
) =>
  ExternalAccountHttp.of({
    postForm: Effect.fn("ExternalAccountHttp.postForm")(function* (
      request: CredentialHttpRequest & { readonly body: string },
    ) {
      const response = yield* credentialOutboundFetch({
        url: request.url,
        configuredUrl: request.configuredUrl,
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: request.body,
        lookup,
        fetchImpl: perform,
      }).pipe(Effect.mapError(mapOutboundError));
      return { status: response.status, bodyText: new TextDecoder().decode(response.body) };
    }),
    get: Effect.fn("ExternalAccountHttp.get")(function* (request: CredentialGetRequest) {
      const response = yield* credentialOutboundFetch({
        url: request.url,
        configuredUrl: request.configuredUrl,
        method: "GET",
        headers: request.headers,
        lookup,
        fetchImpl: perform,
      }).pipe(Effect.mapError(mapOutboundError));
      return {
        status: response.status,
        bodyText: request.statusOnly ? "" : new TextDecoder().decode(response.body),
      };
    }),
  });

export const guardedHttpLayer = Layer.effect(
  ExternalAccountHttp,
  Effect.gen(function* () {
    const lookup = (yield* OutboundDnsLookup).resolve;
    const exchange = yield* OutboundHttpExchange;
    return makeGuardedHttp(lookup, exchange.perform);
  }),
);
