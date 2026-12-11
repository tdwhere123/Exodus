import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import * as TestClock from "effect/testing/TestClock";

import * as forgeHttp from "../../src/server/forgeHttp.ts";

const isForgeHttpRedirectError = Schema.is(forgeHttp.ForgeHttpRedirectError);

const jsonResponse = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...init.headers },
    ...init,
  });

const makeMockHttpClient = (
  handler: (
    request: Parameters<Parameters<typeof HttpClient.make>[0]>[0],
  ) => Effect.Effect<Response, HttpClientError.HttpClientError>,
) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      handler(request).pipe(
        Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
      ),
    ),
  );

it.effect("executes typed GraphQL POST and decodes response with headers", () =>
  Effect.gen(function* () {
    let seenUrl = "";
    let seenAuth = "";
    let seenBody = "";
    const ViewerSchema = Schema.Struct({
      viewer: Schema.Struct({ login: Schema.String }),
    });

    const result = yield* forgeHttp
      .executeGraphQlResponse({
        url: "https://api.example.com/graphql",
        query: "query Viewer($includeEmail:Boolean!){viewer{login}}",
        operationName: "Viewer",
        variables: { includeEmail: false },
        headers: { authorization: "Bearer test-token" },
        schema: ViewerSchema,
      })
      .pipe(
        Effect.provide(
          makeMockHttpClient((request) => {
            seenUrl = request.url;
            seenAuth = request.headers["authorization"] ?? "";
            seenBody =
              request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
            return Effect.succeed(
              jsonResponse(
                { data: { viewer: { login: "alice" } } },
                { headers: { "x-ratelimit-remaining": "4999" } },
              ),
            );
          }),
        ),
      );

    assert.strictEqual(seenUrl, "https://api.example.com/graphql");
    assert.strictEqual(seenAuth, "Bearer test-token");
    assert.include(seenBody, '"operationName":"Viewer"');
    assert.deepStrictEqual(result.data, { viewer: { login: "alice" } });
    assert.strictEqual(result.status, 200);
    assert.strictEqual(result.headers["x-ratelimit-remaining"], "4999");
  }),
);

it.effect("supports partial GraphQL data when errors are explicitly tolerated", () =>
  Effect.gen(function* () {
    const PullSchema = Schema.Struct({
      repository: Schema.Struct({
        name: Schema.String,
        baseCompare: Schema.NullOr(Schema.String),
      }),
    });

    const result = yield* forgeHttp
      .executeGraphQlResponse({
        url: "https://api.example.com/graphql",
        query: "query PullCore{repository{name}}",
        schema: PullSchema,
        tolerateErrors: (errors) => errors.every((e) => e.type === "NOT_FOUND"),
      })
      .pipe(
        Effect.provide(
          makeMockHttpClient(() =>
            Effect.succeed(
              jsonResponse({
                data: { repository: { name: "web", baseCompare: null } },
                errors: [
                  {
                    type: "NOT_FOUND",
                    message: "No comparison",
                    path: ["repository", "baseCompare"],
                  },
                ],
              }),
            ),
          ),
        ),
      );

    assert.deepStrictEqual(result.data, { repository: { name: "web", baseCompare: null } });
    assert.strictEqual(result.errors.length, 1);

    const rejected = yield* forgeHttp
      .executeGraphQl({
        url: "https://api.example.com/graphql",
        query: "query PullCore{repository{name}}",
        schema: PullSchema,
      })
      .pipe(
        Effect.flip,
        Effect.provide(
          makeMockHttpClient(() =>
            Effect.succeed(
              jsonResponse({
                data: { repository: { name: "web", baseCompare: null } },
                errors: [{ type: "FORBIDDEN", message: "Denied" }],
              }),
            ),
          ),
        ),
      );
    assert.strictEqual(rejected._tag, "ForgeGraphQlError");
    if (rejected._tag === "ForgeGraphQlError") {
      assert.strictEqual(rejected.rateLimited, false);
    }
  }),
);

it.effect(
  "maps 429, Linear RATELIMITED 400, and GitHub 403 secondary rate limits with retryAt",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(10_000);
      const SchemaOk = Schema.Struct({ ok: Schema.Boolean });

      const rest429 = yield* forgeHttp
        .executeRestJson({
          url: "https://api.example.com/rest",
          schema: SchemaOk,
        })
        .pipe(
          Effect.flip,
          Effect.provide(
            makeMockHttpClient(() =>
              Effect.succeed(
                new Response("slow down", {
                  status: 429,
                  headers: { "retry-after": "30" },
                }),
              ),
            ),
          ),
        );
      assert.strictEqual(rest429._tag, "ForgeHttpStatusError");
      if (rest429._tag === "ForgeHttpStatusError") {
        assert.strictEqual(rest429.rateLimited, true);
        assert.strictEqual(rest429.retryAt, 40_000);
      }

      const linear400 = yield* forgeHttp
        .executeGraphQl({
          url: "https://api.linear.app/graphql",
          query: "query T3Viewer{viewer{id}}",
          schema: SchemaOk,
        })
        .pipe(
          Effect.flip,
          Effect.provide(
            makeMockHttpClient(() =>
              Effect.succeed(
                jsonResponse(
                  { errors: [{ message: "ratelimited", extensions: { code: "RATELIMITED" } }] },
                  {
                    status: 400,
                    headers: { "x-ratelimit-requests-reset": "55000" },
                  },
                ),
              ),
            ),
          ),
        );
      assert.strictEqual(linear400._tag, "ForgeGraphQlError");
      if (linear400._tag === "ForgeGraphQlError") {
        assert.strictEqual(linear400.rateLimited, true);
        assert.strictEqual(linear400.retryAt, 55_000);
      }

      const secondary403 = yield* forgeHttp
        .executeRestJson({
          url: "https://api.github.com/repos/a/b",
          schema: SchemaOk,
        })
        .pipe(
          Effect.flip,
          Effect.provide(
            makeMockHttpClient(() =>
              Effect.succeed(
                jsonResponse(
                  { message: "You have exceeded a secondary rate limit" },
                  {
                    status: 403,
                    headers: {
                      "x-ratelimit-remaining": "0",
                      "x-ratelimit-reset": "100",
                    },
                  },
                ),
              ),
            ),
          ),
        );
      assert.strictEqual(secondary403._tag, "ForgeHttpStatusError");
      if (secondary403._tag === "ForgeHttpStatusError") {
        assert.strictEqual(secondary403.rateLimited, true);
        assert.strictEqual(secondary403.retryAt, 100_000);
      }
    }),
);

it.effect(
  "rejects invalid JSON, schema mismatches, transport errors, and oversized bodies before parsing",
  () =>
    Effect.gen(function* () {
      const TargetSchema = Schema.Struct({ count: Schema.Int });

      const invalidJson = yield* forgeHttp
        .executeRestJson({ url: "https://api.example.com/item", schema: TargetSchema })
        .pipe(
          Effect.flip,
          Effect.provide(
            makeMockHttpClient(() => Effect.succeed(new Response("{not-json", { status: 200 }))),
          ),
        );
      assert.strictEqual(invalidJson._tag, "ForgeHttpDecodeError");

      const schemaMismatch = yield* forgeHttp
        .executeRestJson({ url: "https://api.example.com/item", schema: TargetSchema })
        .pipe(
          Effect.flip,
          Effect.provide(
            makeMockHttpClient(() => Effect.succeed(jsonResponse({ count: "wrong" }))),
          ),
        );
      assert.strictEqual(schemaMismatch._tag, "ForgeHttpDecodeError");

      const oversized = yield* forgeHttp
        .executeGraphQl({
          url: "https://api.example.com/graphql",
          query: "query Big{a}",
          schema: TargetSchema,
          maxResponseBytes: 16,
        })
        .pipe(
          Effect.flip,
          Effect.provide(
            makeMockHttpClient(() => Effect.succeed(jsonResponse({ data: { count: 123456789 } }))),
          ),
        );
      assert.strictEqual(oversized._tag, "ForgeHttpDecodeError");
      if (oversized._tag === "ForgeHttpDecodeError") {
        assert.include(oversized.reason, "max byte limit");
      }

      const transportErr = yield* forgeHttp
        .executeRestJson({ url: "https://api.example.com/down", schema: TargetSchema })
        .pipe(
          Effect.flip,
          Effect.provide(
            makeMockHttpClient((request) =>
              Effect.fail(
                new HttpClientError.HttpClientError({
                  reason: new HttpClientError.TransportError({
                    request,
                    cause: new Error("ECONNREFUSED"),
                  }),
                }),
              ),
            ),
          ),
        );
      assert.strictEqual(transportErr._tag, "ForgeHttpTransportError");
    }),
);

it.effect("bounds cursor pagination and detects repeated cursors", () =>
  Effect.gen(function* () {
    const pages = new Map<string | null, { items: number[]; nextCursor: string | null }>([
      [null, { items: [1, 2], nextCursor: "c1" }],
      ["c1", { items: [3], nextCursor: "c2" }],
      ["c2", { items: [4], nextCursor: null }],
    ]);

    const full = yield* forgeHttp.paginateCursor({
      fetchPage: (cursor) => Effect.succeed(pages.get(cursor)!),
      extract: (page) => page,
      maxPages: 5,
    });
    assert.deepStrictEqual(full, { items: [1, 2, 3, 4], truncated: false, pagesFetched: 3 });

    const capped = yield* forgeHttp.paginateCursor({
      fetchPage: (cursor) => Effect.succeed(pages.get(cursor)!),
      extract: (page) => page,
      maxPages: 2,
    });
    assert.deepStrictEqual(capped, { items: [1, 2, 3], truncated: true, pagesFetched: 2 });

    const cyclic = yield* forgeHttp.paginateCursor({
      fetchPage: (cursor) => Effect.succeed({ items: [cursor ?? "start"], nextCursor: "loop" }),
      extract: (page) => page,
      maxPages: 10,
    });
    assert.deepStrictEqual(cyclic, {
      items: ["start", "loop"],
      truncated: true,
      pagesFetched: 2,
    });
  }),
);

it.effect("parses Link headers cleanly and bounds Link pagination", () =>
  Effect.gen(function* () {
    assert.strictEqual(
      forgeHttp.parseNextLink(
        '<https://api.example.com/items?page=1>; rel="prev", <https://api.example.com/items?page=3>; title="a, b"; rel="next"',
      ),
      "https://api.example.com/items?page=3",
    );
    assert.isNull(forgeHttp.parseNextLink('<https://api.example.com/items?page=1>; rel="prev"'));

    const paged = yield* forgeHttp.paginateLinkHeader({
      initialUrl: "https://api.example.com/items?page=1",
      fetchUrl: (url) =>
        url.endsWith("page=1")
          ? Effect.succeed({
              data: ["a"],
              headers: { link: '<https://api.example.com/items?page=2>; rel="next"' },
            })
          : Effect.succeed({
              data: ["b"],
              headers: {},
            }),
      extractItems: (page) => page,
      maxPages: 5,
    });
    assert.deepStrictEqual(paged, { items: ["a", "b"], truncated: false, pagesFetched: 2 });

    const loop = yield* forgeHttp.paginateLinkHeader({
      initialUrl: "https://api.example.com/items?page=1",
      fetchUrl: () =>
        Effect.succeed({
          data: ["x"],
          headers: { link: '<https://api.example.com/items?page=1>; rel="next"' },
        }),
      extractItems: (page) => page,
      maxPages: 5,
    });
    assert.deepStrictEqual(loop, { items: ["x"], truncated: true, pagesFetched: 1 });
  }),
);

it("renders aliased GraphQL batches and splits responses + path errors per slice", () => {
  const rendered = forgeHttp.renderAliasedGraphQl([
    {
      rootField: "repository",
      variables: { owner: "acme", name: "web", number: 7 },
      variableTypes: { owner: "String!", name: "String!", number: "Int!" },
      renderSelection: (v) =>
        `repository(owner:${v("owner")} name:${v("name")}){pullRequest(number:${v("number")}){id}}`,
    },
    {
      rootField: "repository",
      variables: { owner: "acme", name: "web", number: 8 },
      variableTypes: { owner: "String!", name: "String!", number: "Int!" },
      renderSelection: (v) =>
        `repository(owner:${v("owner")} name:${v("name")}){pullRequest(number:${v("number")}){id}}`,
    },
  ]);

  assert.include(
    rendered.query,
    "_0_repository:repository(owner:$_0_owner name:$_0_name){pullRequest(number:$_0_number){id}}",
  );
  assert.include(
    rendered.query,
    "_1_repository:repository(owner:$_1_owner name:$_1_name){pullRequest(number:$_1_number){id}}",
  );
  assert.deepStrictEqual(rendered.variables, {
    _0_owner: "acme",
    _0_name: "web",
    _0_number: 7,
    _1_owner: "acme",
    _1_name: "web",
    _1_number: 8,
  });

  const slots = forgeHttp.splitAliasedGraphQlResponse(
    {
      _0_repository: { pullRequest: { id: "PR_7" } },
      _1_repository: { pullRequest: null },
    },
    [
      {
        message: "Could not resolve",
        type: "NOT_FOUND",
        path: ["_1_repository", "pullRequest"],
      },
    ],
    [{ rootField: "repository" }, { rootField: "repository" }],
  );

  assert.deepStrictEqual(slots[0], {
    data: { repository: { pullRequest: { id: "PR_7" } } },
    errors: [],
  });
  assert.deepStrictEqual(slots[1], {
    data: { repository: { pullRequest: null } },
    errors: [
      { message: "Could not resolve", type: "NOT_FOUND", path: ["repository", "pullRequest"] },
    ],
  });

  const mut = forgeHttp.renderAliasedGraphQl(
    [
      {
        rootField: "markFileAsViewed",
        rootFields: ["markFileAsViewed", "unmarkFileAsViewed"],
        variables: { id: "PR_1", viewed: true },
        variableTypes: { id: "ID!", viewed: "Boolean!" },
        renderSelection: (v, alias) =>
          `${alias("markFileAsViewed")}:markFileAsViewed(id:${v("id")}){clientMutationId}`,
      },
    ],
    { operationKind: "mutation" },
  );
  assert.isTrue(mut.query.startsWith("mutation ("));
  const mutSlots = forgeHttp.splitAliasedGraphQlResponse(
    { _0_markFileAsViewed: { clientMutationId: null } },
    [],
    [{ rootField: "markFileAsViewed", rootFields: ["markFileAsViewed", "unmarkFileAsViewed"] }],
  );
  assert.deepStrictEqual(mutSlots[0], {
    data: { markFileAsViewed: { clientMutationId: null } },
    errors: [],
  });
});

it.effect(
  "returns REST response metadata via executeRestJsonResponse and normalizes rate-limit headers",
  () =>
    Effect.gen(function* () {
      const Payload = Schema.Struct({ ok: Schema.Boolean, accepted: Schema.Boolean });
      const response = yield* forgeHttp
        .executeRestJsonResponse({
          url: "https://api.example.com/rest-meta",
          method: "POST",
          body: { check: true },
          acceptStatuses: [202],
          schema: Payload,
        })
        .pipe(
          Effect.provide(
            makeMockHttpClient(() =>
              Effect.succeed(
                jsonResponse(
                  { ok: true, accepted: true },
                  { status: 202, headers: { "X-RateLimit-Remaining": "42" } },
                ),
              ),
            ),
          ),
        );
      assert.strictEqual(response.status, 202);
      assert.deepStrictEqual(response.data, { ok: true, accepted: true });
      assert.strictEqual(forgeHttp.headerValue(response.headers, "X-RATELIMIT-REMAINING"), "42");
      assert.strictEqual(
        forgeHttp.retryAtFromHeaders({ headers: { "Retry-After": "15" }, now: 1_000 }),
        16_000,
      );
      assert.strictEqual(
        forgeHttp.retryAtFromHeaders({
          headers: { "X-RateLimit-Reset": "120" },
          now: 10_000,
          resetEpochSecondsHeaders: ["x-ratelimit-reset"],
        }),
        120_000,
      );
    }),
);

it.effect("executes text requests with redirect policies, 204 bodies, and truncation flags", () =>
  Effect.gen(function* () {
    const requestedUrls: string[] = [];
    const client = Layer.build(
      makeMockHttpClient((request) => {
        requestedUrls.push(request.url);
        if (request.url === "https://api.example.com/start") {
          return Effect.succeed(
            new Response(null, { status: 302, headers: { location: "/moved" } }),
          );
        }
        if (request.url === "https://api.example.com/moved") {
          return Effect.succeed(new Response("diff-body", { status: 200 }));
        }
        if (request.url === "https://api.example.com/empty") {
          return Effect.succeed(new Response(null, { status: 204 }));
        }
        if (request.url === "https://api.example.com/external-redirect") {
          return Effect.succeed(
            new Response(null, { status: 302, headers: { location: "https://evil.test/steal" } }),
          );
        }
        return Effect.succeed(new Response("abcdefghij", { status: 200 }));
      }),
    );

    yield* Effect.scoped(
      Effect.gen(function* () {
        const services = yield* client;
        const followed = yield* forgeHttp
          .executeRestText({
            url: "https://api.example.com/start",
            maxRedirects: 2,
            resolveRedirect: ({ location, currentUrl }) => new URL(location, currentUrl).toString(),
          })
          .pipe(Effect.provide(services));
        assert.strictEqual(followed.bodyText, "diff-body");
        assert.deepStrictEqual(requestedUrls, [
          "https://api.example.com/start",
          "https://api.example.com/moved",
        ]);

        const noContent = yield* forgeHttp
          .executeRestText({ url: "https://api.example.com/empty" })
          .pipe(Effect.provide(services));
        assert.strictEqual(noContent.status, 204);
        assert.strictEqual(noContent.bodyText, "");

        const truncatedPreview = yield* forgeHttp
          .executeRestText({
            url: "https://api.example.com/big",
            maxResponseBytes: 4,
            allowTruncated: true,
          })
          .pipe(Effect.provide(services));
        assert.strictEqual(truncatedPreview.truncated, true);
        assert.strictEqual(truncatedPreview.bodyText, "abcd");

        const rejected = yield* forgeHttp
          .executeRestText({
            url: "https://api.example.com/external-redirect",
            maxRedirects: 2,
            resolveRedirect: () => "reject",
          })
          .pipe(Effect.flip, Effect.provide(services));
        assert.strictEqual(rejected._tag, "ForgeHttpTransportError");
        if (rejected._tag === "ForgeHttpTransportError") {
          assert.isTrue(isForgeHttpRedirectError(rejected.cause));
        }
      }),
    );
  }),
);

it.effect("supports paginatePageNumber, early until stop, and CLI header splitting", () =>
  Effect.gen(function* () {
    const paged = yield* forgeHttp.paginatePageNumber({
      fetchPage: (page) =>
        Effect.succeed({
          items: [page * 10, page * 10 + 1],
          next: page < 4 ? page + 1 : null,
        }),
      extract: (res) => ({ items: res.items, nextPage: res.next }),
      until: (items) => items.length >= 4,
    });
    assert.deepStrictEqual(paged, {
      items: [10, 11, 20, 21],
      truncated: true,
      pagesFetched: 2,
    });

    const split = forgeHttp.splitHttpResponseHeaders(
      'HTTP/1.1 100 Continue\r\n\r\nHTTP/2 200 OK\r\nX-Next-Page: 3\r\nLink: <https://g.test/?page=3>; rel="next"\r\n\r\n[{"id":1}]',
    );
    assert.strictEqual(split.hasHeaders, true);
    assert.strictEqual(split.body, '[{"id":1}]');
    assert.strictEqual(forgeHttp.parseNextPageHeader(split.headers), 3);
    assert.strictEqual(forgeHttp.parseNextPageHeader({ "x-next-page": "" }), null);
    assert.strictEqual(forgeHttp.parseNextPageHeader({}), undefined);
  }),
);

it("decodes tolerant lists and envelopes while dropping malformed entries", () => {
  const Item = Schema.Struct({ id: Schema.Int });
  const Envelope = Schema.Struct({
    next: Schema.optionalKey(Schema.String),
    values: Schema.Array(Schema.Unknown),
  });

  const withIdx = forgeHttp.collectValidItemsWithIndexes(Item, [
    { id: 1 },
    { id: "bad" },
    { id: 3 },
  ]);
  assert.deepStrictEqual(withIdx, [
    { item: { id: 1 }, index: 0 },
    { item: { id: 3 }, index: 2 },
  ]);

  assert.deepStrictEqual(forgeHttp.decodeTolerantList(Item, '[{"id":2},{"oops":true}]'), [
    { id: 2 },
  ]);
  assert.isNull(forgeHttp.decodeTolerantList(Item, "not-json"));

  const env = forgeHttp.decodeTolerantEnvelope({
    envelopeSchema: Envelope,
    itemSchema: Item,
    pickEntries: (e) => e.values,
    data: { next: "https://api.example.com/p2", values: [{ id: 5 }, null, { id: 8 }] },
  });
  assert.deepStrictEqual(env?.items, [{ id: 5 }, { id: 8 }]);
  assert.strictEqual(env?.envelope.next, "https://api.example.com/p2");
});
