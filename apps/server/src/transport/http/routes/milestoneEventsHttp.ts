import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import { MilestoneEvent, MilestoneFilter } from "@exodus/contracts/workflow";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../../../access/session/EnvironmentAuth.ts";
import * as SessionStore from "../../../access/session/store/SessionStore.ts";
import * as MilestoneHub from "../../../execution/engine/milestones/MilestoneHub.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import { eventStreamResponse } from "../../../platform/http/eventStreamResponse.ts";
import * as McpInvocationContext from "../../../protocol/command/McpInvocationContext.ts";

export const MILESTONES_POLL_ROUTE = "/api/milestones";
export const MILESTONES_STREAM_ROUTE = "/api/milestones/stream";

const MAX_EVENTS = 1_000;
const DEFAULT_EVENTS = 100;
const NO_STORE = { "cache-control": "no-store" } as const;

const MilestonePollResponse = Schema.Struct({
  events: Schema.Array(
    Schema.Struct({
      cursor: Schema.String,
      event: MilestoneEvent,
    }),
  ),
  cursor: Schema.String,
  truncated: Schema.Boolean,
  hasMore: Schema.Boolean,
});

const MilestoneStreamFrame = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("active"),
    cursor: Schema.String,
    truncated: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("milestone"),
    cursor: Schema.String,
    event: MilestoneEvent,
  }),
  Schema.Struct({
    type: Schema.Literal("position"),
    cursor: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("gap"),
    cursor: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("terminated"),
    reason: Schema.Literal("access_revoked"),
  }),
]);
type MilestoneStreamFrame = typeof MilestoneStreamFrame.Type;

const encodePollResponse = Schema.encodeEffect(Schema.toCodecJson(MilestonePollResponse));
const encodeStreamFrame = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(MilestoneStreamFrame)),
);
const decodeMilestoneFilter = Schema.decodeUnknownEffect(MilestoneFilter);

const failureResponse = (status: number, error: string, message?: string) =>
  HttpServerResponse.jsonUnsafe(message === undefined ? { error } : { error, message }, {
    status,
    headers: NO_STORE,
  });

const withLinkExpiry = (
  response: HttpServerResponse.HttpServerResponse,
  linkExpiresAt: DateTime.Utc | undefined,
) =>
  linkExpiresAt === undefined
    ? response
    : HttpServerResponse.setHeader(
        response,
        McpInvocationContext.LINK_EXPIRES_AT_HEADER,
        DateTime.formatIso(linkExpiresAt),
      );

const listQueryValues = (
  params: URLSearchParams,
  key: string,
): ReadonlyArray<string> | undefined => {
  const values = params
    .getAll(key)
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return values.length === 0 ? undefined : values;
};

const parseNonNegativeInt = (raw: string | null): number | undefined | null => {
  if (raw === null || raw.length === 0) return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
};

const parseBooleanParam = (raw: string | null): boolean | undefined | null => {
  if (raw === null || raw.length === 0) return undefined;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return null;
};

const parseMilestoneQuery = Effect.fn("MilestoneEventsHttp.parseQuery")(function* (
  request: HttpServerRequest.HttpServerRequest,
  options: { readonly allowLimit: boolean },
) {
  const queryIndex = request.url.indexOf("?");
  const params = new URLSearchParams(queryIndex === -1 ? "" : request.url.slice(queryIndex + 1));
  const rawCursor = params.get("cursor");
  const cursor = rawCursor !== null && rawCursor.length > 0 ? rawCursor : null;

  const maxAgeMs = parseNonNegativeInt(params.get("maxAgeMs"));
  if (maxAgeMs === null) {
    return failureResponse(400, "invalid_request", "Invalid maxAgeMs query parameter.");
  }

  let limit = DEFAULT_EVENTS;
  if (options.allowLimit) {
    const parsedLimit = parseNonNegativeInt(params.get("limit"));
    if (parsedLimit === null || parsedLimit === 0) {
      return failureResponse(400, "invalid_request", "Invalid limit query parameter.");
    }
    if (parsedLimit !== undefined) {
      limit = Math.min(parsedLimit, MAX_EVENTS);
    }
  }

  const includeSubagentChildren = parseBooleanParam(params.get("includeSubagentChildren"));
  if (includeSubagentChildren === null) {
    return failureResponse(
      400,
      "invalid_request",
      "Invalid includeSubagentChildren query parameter.",
    );
  }

  const types = listQueryValues(params, "type");
  const projectIds = listQueryValues(params, "projectId");
  const threadIds = listQueryValues(params, "threadId");
  const workflows = listQueryValues(params, "workflow");
  const workflowRunIds = listQueryValues(params, "workflowRunId");
  const rawFilter = {
    ...(types === undefined ? {} : { types }),
    ...(projectIds === undefined ? {} : { projectIds }),
    ...(threadIds === undefined ? {} : { threadIds }),
    ...(workflows === undefined ? {} : { workflows }),
    ...(workflowRunIds === undefined ? {} : { workflowRunIds }),
    ...(includeSubagentChildren === undefined ? {} : { includeSubagentChildren }),
  };
  const filter = yield* decodeMilestoneFilter(rawFilter).pipe(Effect.option);
  if (Option.isNone(filter)) {
    return failureResponse(400, "invalid_request", "Invalid milestone filter query parameters.");
  }

  return {
    cursor,
    maxAgeMs,
    limit,
    filter: filter.value,
  };
});

const toStreamFrame = (item: MilestoneHub.MilestoneFollowItem): MilestoneStreamFrame => {
  switch (item._tag) {
    case "Milestone":
      return { type: "milestone", cursor: item.cursor, event: item.event };
    case "Position":
      return { type: "position", cursor: item.cursor };
    case "Gap":
      return { type: "gap", cursor: item.cursor };
  }
};

/** Standard HTTP poll and SSE milestone streams for external OAuth and environment clients. */
export const layer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const hub = yield* MilestoneHub.MilestoneHub;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    const sessions = yield* Effect.serviceOption(SessionStore.SessionStore);

    const authenticate = Effect.fn("MilestoneEventsHttp.authenticate")(function* (
      request: HttpServerRequest.HttpServerRequest,
    ) {
      if (request.headers.origin === undefined) {
        const mcpClient = yield* auth.authenticateMcpClient(request).pipe(Effect.result);
        if (mcpClient._tag === "Success") {
          if (mcpClient.success.peerLink) {
            const linksEnabled = Option.isNone(settings)
              ? false
              : yield* settings.value.getSettings.pipe(
                  Effect.map((current) => current.linkedEnvironmentsEnabled),
                  Effect.orElseSucceed(() => false),
                );
            if (!linksEnabled) {
              return failureResponse(
                403,
                "linked_environments_off",
                "Linked environments is off on this machine. Turn it on in its Settings → Labs.",
              );
            }
          }
          return {
            sessionId: mcpClient.success.sessionId,
            linkExpiresAt: mcpClient.success.linkExpiresAt,
          };
        }
        if (EnvironmentAuth.isServerAuthInternalError(mcpClient.failure)) {
          return failureResponse(500, "internal_error");
        }
      }

      const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.result);
      if (session._tag === "Failure") {
        return EnvironmentAuth.isServerAuthInternalError(session.failure)
          ? failureResponse(500, "internal_error")
          : failureResponse(401, "unauthorized");
      }
      if (!session.success.scopes.includes(AuthOrchestrationReadScope)) {
        return failureResponse(403, "insufficient_scope");
      }
      return {
        sessionId: session.success.sessionId,
        linkExpiresAt: undefined,
      };
    });

    yield* router.add(
      "GET",
      MILESTONES_POLL_ROUTE,
      Effect.fn("MilestoneEventsHttp.poll")(function* (request) {
        const admitted = yield* authenticate(request);
        if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
        const query = yield* parseMilestoneQuery(request, { allowLimit: true });
        if (HttpServerResponse.isHttpServerResponse(query)) return query;
        const page = yield* hub.read({
          cursor: query.cursor,
          maxAgeMs: query.maxAgeMs,
          filter: query.filter,
          limit: query.limit,
        });
        const encoded = yield* encodePollResponse(page).pipe(Effect.option);
        if (Option.isNone(encoded)) return failureResponse(500, "internal_error");
        return withLinkExpiry(
          HttpServerResponse.jsonUnsafe(encoded.value, { headers: NO_STORE }),
          admitted.linkExpiresAt,
        );
      }),
    );

    yield* router.add(
      "GET",
      MILESTONES_STREAM_ROUTE,
      Effect.fn("MilestoneEventsHttp.stream")(function* (request) {
        const admitted = yield* authenticate(request);
        if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
        const query = yield* parseMilestoneQuery(request, { allowLimit: false });
        if (HttpServerResponse.isHttpServerResponse(query)) return query;

        const frames = Stream.unwrap(
          Effect.gen(function* () {
            const { cursor, truncated, items } = yield* hub.follow({
              cursor: query.cursor,
              maxAgeMs: query.maxAgeMs,
              filter: query.filter,
            });
            return Stream.succeed<MilestoneStreamFrame>({ type: "active", cursor, truncated }).pipe(
              Stream.concat(items.pipe(Stream.map(toStreamFrame))),
            );
          }),
        );

        const stream = Option.isNone(sessions)
          ? frames
          : frames.pipe(
              Stream.merge(
                Stream.fromEffect(
                  sessions.value.awaitInvalidation(admitted.sessionId).pipe(Effect.ignore),
                ).pipe(
                  Stream.map((): MilestoneStreamFrame => ({
                    type: "terminated",
                    reason: "access_revoked",
                  })),
                ),
                { haltStrategy: "left" },
              ),
              Stream.takeUntil((frame) => frame.type === "terminated"),
            );

        return withLinkExpiry(
          eventStreamResponse(stream, encodeStreamFrame),
          admitted.linkExpiresAt,
        );
      }),
    );
  }),
);
