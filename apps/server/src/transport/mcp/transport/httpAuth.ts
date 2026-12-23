import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Types from "effect/Types";
import { McpProtocol } from "effect/ai";
import {
  HttpBody,
  HttpEffect,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { AuthSessionId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  ExecutionLinkedSender,
  ProviderInteractionMode,
  RuntimeMode,
} from "@exodus/contracts/execution";
import { resolveToolCeiling } from "@exodus/provider-core/server/toolCeiling";

import { parseBearerToken } from "../../../access/session/EnvironmentAuth.ts";
import * as SessionStore from "../../../access/session/store/SessionStore.ts";
import * as ExecutionPermitHttp from "../../http/auth/ExecutionPermitHttp.ts";
import * as SourceAuthorization from "../../../access/disclosure/SourceAuthorization.ts";
import * as ProjectionStore from "../../../execution/projection/ProjectionStore.ts";
import * as PullRequestService from "../../../workspace/source-control/pull-request/core/PullRequestService.ts";
import { requestUrl } from "../../../platform/http/requestUrl.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import * as McpInvocationContext from "../../../protocol/command/McpInvocationContext.ts";
import * as McpSessionRegistry from "../server/McpSessionRegistry.ts";

class InvalidToolCeilingError extends Schema.TaggedError<
  InvalidToolCeilingError,
  { readonly brand: unique symbol }
>()("InvalidToolCeilingError", {
  cause: Schema.Defect(),
}) {}

const mcpResourceMetadataUrl = (request: HttpServerRequest.HttpServerRequest) =>
  requestUrl(request).pipe(
    Option.map((url) => `${url.origin}/.well-known/oauth-protected-resource/mcp`),
  );

/** Launched agents cannot open OAuth browsers; OAuth would mint credentials outliving their session. */
const unauthorized = (input: {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly presentedToken: boolean;
  readonly offerOAuth: boolean;
}) => {
  const metadataUrl = input.offerOAuth
    ? Option.getOrUndefined(mcpResourceMetadataUrl(input.request))
    : undefined;
  const challenge = [
    "Bearer",
    [
      ...(metadataUrl === undefined ? [] : [`resource_metadata="${metadataUrl}"`]),
      ...(input.presentedToken ? ['error="invalid_token"'] : []),
    ].join(", "),
  ]
    .filter((part) => part.length > 0)
    .join(" ");
  return HttpServerResponse.jsonUnsafe(
    {
      error: "invalid_mcp_credential",
      message: "A valid Exodus MCP credential is required.",
    },
    {
      status: 401,
      headers: {
        "cache-control": "no-store",
        "www-authenticate": challenge,
      },
    },
  );
};

export class McpClientAuthenticator extends Context.Service<
  McpClientAuthenticator,
  {
    readonly authenticate: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<McpInvocationContext.McpInvocationScope | undefined>;
  }
>()("@exodus/server/transport/mcp/transport/httpAuth/McpClientAuthenticator") {}

type AuthenticatedHttpEffect = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  McpInvocationContext.McpInvocationContext
>;

type McpAuthMiddleware = (
  httpEffect: AuthenticatedHttpEffect,
) => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  HttpServerRequest.HttpServerRequest
>;

const normalizeMcpHttpResponse = (
  response: HttpServerResponse.HttpServerResponse,
): HttpServerResponse.HttpServerResponse => {
  const bodyIsEmpty =
    response.body._tag === "Empty" ||
    (response.body._tag === "Uint8Array" && response.body.contentLength === 0) ||
    (response.body._tag === "Raw" && response.body.contentLength === 0);
  return response.status === 200 && bodyIsEmpty
    ? HttpServerResponse.setStatus(response, 202)
    : response;
};

// The first protocol is the fallback for clients that offer an unknown version.
export const mcpProtocols = [McpProtocol.v2025_06_18, McpProtocol.v2026_07_28] as const;

/**
 * Effect answers 400 to a notification a sessionless protocol does not define, because it requires
 * `_meta` before it checks the method. The Go MCP SDK still sends `notifications/roots/list_changed`
 * there and closes its connection on that 400. Remove once Effect ignores undefined notifications.
 */
const isUndefinedNotification = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const method = request.headers["mcp-method"];
  const protocol = mcpProtocols.find(
    (candidate) => candidate.protocolVersion === request.headers["mcp-protocol-version"],
  );
  if (
    request.method !== "POST" ||
    protocol?.runtime._tag !== "Stateless" ||
    !method?.startsWith("notifications/") ||
    protocol.clientRpcs.requests.has(method)
  ) {
    return false;
  }
  const message = yield* Effect.orElseSucceed(request.json, () => undefined);
  return (
    Predicate.isReadonlyObject(message) &&
    message.jsonrpc === "2.0" &&
    message.method === method &&
    !Predicate.hasProperty(message, "id")
  );
});

// Session tokens are `<payload>.<signature>`; registry tokens are a bare base64url secret.
const looksLikeProviderToken = (token: string) => token.length > 0 && !token.includes(".");

const decodeModeLimit = Schema.decodeUnknownOption(
  Schema.Struct({ runtimeMode: RuntimeMode, interactionMode: ProviderInteractionMode }),
);
const parseModeLimit = (value: string) => {
  const [runtimeMode, interactionMode, ...rest] = value.trim().split("/");
  return rest.length === 0 ? decodeModeLimit({ runtimeMode, interactionMode }) : Option.none();
};

const invalidModeLimit = HttpServerResponse.jsonUnsafe(
  {
    error: "invalid_mode_limit",
    message: "T3-Mode-Limit must be <runtimeMode>/<interactionMode>, e.g. auto/default.",
  },
  { status: 400, headers: { "cache-control": "no-store" } },
);

/** Applies a client's requested mode limit; undefined when the header is malformed. */
const withModeLimit = (
  invocation: McpInvocationContext.McpInvocationScope,
  request: HttpServerRequest.HttpServerRequest,
): McpInvocationContext.McpInvocationScope | undefined => {
  const header = request.headers[McpInvocationContext.MODE_LIMIT_HEADER];
  if (header === undefined || invocation.client === undefined) return invocation;
  const limit = parseModeLimit(header);
  return Option.isNone(limit)
    ? undefined
    : { ...invocation, client: { ...invocation.client, narrowedTo: limit.value } };
};

const decodeSenderThread = Schema.decodeUnknownOption(ExecutionLinkedSender);

/** Records the thread a linked environment calls for; a malformed header only loses the name. */
const withSenderThread = (
  invocation: McpInvocationContext.McpInvocationScope,
  request: HttpServerRequest.HttpServerRequest,
): McpInvocationContext.McpInvocationScope => {
  const header = request.headers[McpInvocationContext.SENDER_THREAD_HEADER];
  if (header === undefined || invocation.client?.linked !== true) return invocation;
  const [environmentId, threadId, title, ...rest] = header.trim().split("/");
  if (environmentId === undefined || threadId === undefined || title === undefined)
    return invocation;
  if (rest.length > 0) return invocation;
  let decoded: Option.Option<ExecutionLinkedSender>;
  try {
    decoded = decodeSenderThread({
      environmentId: decodeURIComponent(environmentId),
      threadId: decodeURIComponent(threadId),
      title: decodeURIComponent(title),
    });
  } catch {
    return invocation;
  }
  return Option.isNone(decoded)
    ? invocation
    : { ...invocation, client: { ...invocation.client, senderThread: decoded.value } };
};

// The Linked environments beta is off here: links wait until it is on again.
const linkedEnvironmentsOff = HttpServerResponse.jsonUnsafe(
  {
    error: "linked_environments_off",
    message: "Linked environments is off on this machine. Turn it on in its Settings → Labs.",
  },
  { status: 403, headers: { "cache-control": "no-store" } },
);

export const makeForgeCapabilityCache = <E>(
  lookup: (id: ThreadId) => Effect.Effect<boolean | undefined, E>,
) =>
  Cache.makeWith(lookup, {
    capacity: 1_000,
    // The forge service may optimistically report support on host lookup failure.
    timeToLive: (exit) =>
      Exit.isSuccess(exit) && exit.value === false ? Duration.minutes(1) : Duration.zero,
  });

const makeMcpAuthMiddleware = Effect.gen(function* () {
  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  const sourceAuthorization = yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization);
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const protectedSessions = yield* Cache.make({
    capacity: 10_000,
    timeToLive: Duration.hours(24),
    lookup: (_id: string) =>
      Effect.die(
        "MCP session ownership must be assigned at initialization.",
      ) as Effect.Effect<string>,
  });
  const clients = yield* Effect.serviceOption(McpClientAuthenticator);
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const settingsFlags = serverSettings.getSettings.pipe(
    Effect.map((settings) => ({
      linkedEnvironments: settings.linkedEnvironmentsEnabled,
    })),
    Effect.orElseSucceed(() => ({ linkedEnvironments: false })),
  );
  const pullRequests = yield* Effect.serviceOption(PullRequestService.PullRequestService);
  const projections = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
  const sessions = yield* Effect.serviceOption(SessionStore.SessionStore);
  // Auth runs once per request, so a response that streams on ends when the outside client's
  // session is revoked or expires.
  const endWithSession = (
    response: HttpServerResponse.HttpServerResponse,
    client: McpInvocationContext.McpClientCaller | undefined,
  ) => {
    const body = response.body;
    if (client === undefined || Option.isNone(sessions) || body._tag !== "Stream") return response;
    const invalidated = sessions.value
      .awaitInvalidation(AuthSessionId.make(client.sessionId))
      .pipe(Effect.ignore);
    return HttpServerResponse.setBody(
      response,
      HttpBody.stream(
        Stream.interruptWhen(body.stream, invalidated),
        body.contentType,
        body.contentLength,
      ),
    );
  };
  // Every request reads it, and a remote added mid-thread shows the tools within a minute.
  const forgeOfThread = yield* makeForgeCapabilityCache((threadId: ThreadId) =>
    Option.isNone(pullRequests) || Option.isNone(projections)
      ? Effect.undefined
      : projections.value
          .findThread(threadId)
          .pipe(
            Effect.flatMap((thread) =>
              thread?.deletedAt !== null || thread.projectId === null
                ? Effect.undefined
                : pullRequests.value.servesProject(thread.projectId),
            ),
          ),
  );
  const authenticateRequest = Effect.fn("McpHttpServer.authenticateRequest")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const authorization = request.headers.authorization;
    const token = parseBearerToken(request) ?? "";
    const invocation =
      (yield* registry.resolve(token)) ??
      (Option.isSome(clients) && token.length > 0
        ? yield* clients.value.authenticate(request)
        : undefined);
    if (!invocation) {
      yield* Effect.logWarning("rejected MCP request with an unusable credential", {
        reason:
          authorization === undefined
            ? "missing_authorization_header"
            : authorization.split(" ", 1)[0]?.toLowerCase() !== "bearer"
              ? "unsupported_scheme"
              : token.length === 0
                ? "missing_bearer_token"
                : "unknown_or_expired_token",
      });
      return unauthorized({
        request,
        presentedToken: token.length > 0,
        offerOAuth: Option.isSome(clients) && !looksLikeProviderToken(token),
      });
    }
    const thread = invocation.thread;
    let executionToolIds: ReadonlySet<string> | undefined;
    const executionKind =
      thread === undefined || Option.isNone(sourceAuthorization)
        ? undefined
        : (yield* sourceAuthorization.value
            .readLiveCallerByThread(thread.threadId)
            .pipe(Effect.orElseSucceed(() => undefined)))?.kind;
    if (thread?.execution !== undefined) {
      if (Option.isNone(sourceAuthorization)) return HttpServerResponse.empty({ status: 403 });
      executionToolIds = yield* sourceAuthorization.value
        .readAuthorizedToolIds({ ...thread, execution: thread.execution })
        .pipe(
          Effect.flatMap((allowedToolIds) =>
            allowedToolIds === undefined
              ? Effect.undefined
              : Effect.try({
                  try: () => resolveToolCeiling({ allowedToolIds }),
                  catch: (cause) => new InvalidToolCeilingError({ cause }),
                }).pipe(
                  Effect.tapError((cause) =>
                    Effect.logWarning("Rejected MCP request with invalid frozen tool ceiling.", {
                      cause,
                    }),
                  ),
                ),
          ),
          Effect.orElseSucceed(() => undefined),
        );
      if (executionToolIds === undefined) return HttpServerResponse.empty({ status: 403 });
    } else if (
      thread !== undefined &&
      !(yield* ExecutionPermitHttp.allowProviderCredential(sourceAuthorization, thread))
    ) {
      return HttpServerResponse.empty({ status: 403 });
    }
    const limited = withModeLimit(withSenderThread(invocation, request), request);
    if (limited === undefined) return invalidModeLimit;
    const { linkedEnvironments } = yield* settingsFlags;
    if (limited.client?.linked === true && !linkedEnvironments) return linkedEnvironmentsOff;
    const origin = Option.getOrUndefined(Option.map(requestUrl(request), (url) => url.origin));
    const forge =
      limited.thread === undefined
        ? undefined
        : yield* Cache.get(forgeOfThread, limited.thread.threadId).pipe(
            Effect.orElseSucceed(() => undefined),
          );
    return {
      ...limited,
      ...(executionToolIds === undefined ? {} : { executionToolIds }),
      ...(executionKind === undefined ? {} : { executionKind }),
      linkedEnvironments,
      origin,
      ...(forge === undefined ? {} : { forge }),
      ...(request.headers["t3-tool-call-id"] === undefined
        ? {}
        : { toolCallId: request.headers["t3-tool-call-id"] }),
    };
  });
  // Untraced: a span here would wrap the tool call; the HTTP server span already covers it.
  return Effect.fnUntraced(function* (httpEffect) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    // The transport allows no browser Origin; refuse it before credentials, as the MCP spec requires.
    if (request.headers.origin !== undefined) return HttpServerResponse.empty({ status: 403 });
    const admitted = yield* authenticateRequest(request);
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    const sessionId = request.headers["mcp-session-id"];
    const owner =
      sessionId === undefined
        ? undefined
        : Option.getOrUndefined(yield* Cache.getOption(protectedSessions, sessionId));
    const protectedRun = admitted.thread?.execution !== undefined;
    if (
      sessionId !== undefined &&
      (protectedRun || owner !== undefined) &&
      owner !== admitted.requestNamespace
    ) {
      return HttpServerResponse.empty({ status: 403 });
    }
    if (yield* isUndefinedNotification(request)) return HttpServerResponse.empty({ status: 202 });
    const linkExpiresAt = admitted.client?.linkExpiresAt;
    return yield* httpEffect.pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, admitted),
      (effect) =>
        Option.isSome(sourceAuthorization)
          ? Effect.provideService(
              effect,
              SourceAuthorization.SourceAuthorization,
              sourceAuthorization.value,
            )
          : effect,
      (effect) =>
        Option.isSome(sql) ? Effect.provideService(effect, SqlClient.SqlClient, sql.value) : effect,
      Effect.map(normalizeMcpHttpResponse),
      // Effect's MCP transport adds the new id in its pre-response handler.
      Effect.tap(() =>
        protectedRun
          ? HttpEffect.appendPreResponseHandler((_request, response) => {
              if (response.status >= 300) return Effect.succeed(response);
              if (request.method === "DELETE" && sessionId !== undefined) {
                return Cache.invalidate(protectedSessions, sessionId).pipe(Effect.as(response));
              }
              const issued = response.headers["mcp-session-id"];
              return issued === undefined
                ? Effect.succeed(response)
                : Cache.set(protectedSessions, issued, admitted.requestNamespace).pipe(
                    Effect.as(response),
                  );
            })
          : Effect.void,
      ),
      Effect.map((response) => endWithSession(response, admitted.client)),
      Effect.map((response) =>
        linkExpiresAt === undefined
          ? response
          : HttpServerResponse.setHeader(
              response,
              McpInvocationContext.LINK_EXPIRES_AT_HEADER,
              DateTime.formatIso(linkExpiresAt),
            ),
      ),
    );
  }) satisfies McpAuthMiddleware;
}).pipe(Effect.withSpan("McpHttpServer.makeAuthMiddleware"));

export const layerMcpAuthMiddleware = HttpRouter.middleware<{
  provides: McpInvocationContext.McpInvocationContext;
}>()(makeMcpAuthMiddleware).layer;
