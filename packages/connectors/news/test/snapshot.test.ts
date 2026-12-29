import { expect, it } from "@effect/vitest";
import {
  NEWS_SOURCE_KIND,
  NewsSubscriptionConfig,
  normalizeNewsFilterDigest,
  normalizeNewsTarget,
} from "../src/definition.ts";
import { makeNewsCollectorDriver, previewNews, type NewsFeedExchange } from "../src/collector.ts";
import { EntityVersion, PositiveInt } from "@exodus/contracts/protocol/identity";
import {
  ObservationCollectBudget,
  type ObservationFactBatch,
  ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

const decodeConfig = Schema.decodeUnknownSync(NewsSubscriptionConfig, {
  onExcessProperty: "error",
});
const decodeSubscription = Schema.decodeUnknownSync(ScopedObservationSubscription, {
  onExcessProperty: "error",
});
const decodeBudget = Schema.decodeUnknownSync(ObservationCollectBudget);

const monthDays = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function utcDay(index: number): string {
  let day = index + 1;
  let month = 0;
  while (month < monthDays.length && day > (monthDays[month] ?? 0)) {
    day -= monthDays[month] ?? 0;
    month += 1;
  }
  return `2020-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}T00:00:00.000Z`;
}

function rssItem(id: string, title: string, published: string | undefined): string {
  const when = published === undefined ? "" : `<pubDate>${published}</pubDate>`;
  return `<item><title>${title}</title><link>http://example.com/${id}</link><guid>${id}</guid>${when}<description>${title}</description></item>`;
}

function rss(items: ReadonlyArray<string>): string {
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>${items.join("")}</channel></rss>`;
}

function exchange(
  documents: ReadonlyArray<{
    readonly type: string;
    readonly body: string;
    readonly status?: number;
    readonly etag?: string;
    readonly finalUrl?: string;
  }>,
): NewsFeedExchange {
  const pending = [...documents];
  return {
    get: ({ url }) => {
      const next = pending.shift();
      if (next === undefined) return Effect.die("the scripted feed has no further response");
      return Effect.succeed({
        finalUrl: next.finalUrl ?? url,
        status: next.status ?? 200,
        headers: { "content-type": next.type, ...(next.etag ? { etag: next.etag } : {}) },
        body: new TextEncoder().encode(next.body),
      });
    },
  };
}

function scope(
  feedUrl: string,
  maxItems: number,
  keywords?: ReadonlyArray<string>,
  selection?: { listKey: string } | { regionKey: string },
) {
  const config = decodeConfig({
    feedUrl,
    ...selection,
    ...(keywords === undefined ? {} : { keywords }),
    pollIntervalSeconds: 900,
    maxItems,
  });
  return decodeSubscription({
    hostScope: {
      owner: { kind: "user_private" },
      credentialScopeKey: "user:news",
      projectId: null,
      exclusiveBotId: null,
    },
    subscriptionId: "news-snapshot",
    sourceKind: NEWS_SOURCE_KIND,
    trustTier: "external_untrusted",
    configVersion: PositiveInt.make(1),
    config,
    normalizedTarget: normalizeNewsTarget(config),
    normalizedFilter: normalizeNewsFilterDigest(config),
    audience: { kind: "user_private" },
    cursor: null,
    version: EntityVersion.make(1),
  });
}

const budget = decodeBudget({ maxFacts: 20, timeoutMs: 5_000 });
const noArticles = () => Effect.succeed(new Map<string, string>());
const articleState = Schema.decodeUnknownSync(Schema.Struct({ dedupeKey: Schema.String }), {
  onExcessProperty: "error",
});

function rememberArticles(known: Map<string, string>, batch: ObservationFactBatch) {
  for (const entity of batch.baselineSnapshot?.entities ?? []) {
    known.set(entity.entityKey, articleState(entity.state).dedupeKey);
  }
  for (const fact of batch.facts)
    if (fact.entityKey) known.set(fact.entityKey, articleState(fact.stateSnapshot).dedupeKey);
}

it.effect(
  "indexes only the missing identities beyond the visible list and ignores reordering",
  () =>
    Effect.gen(function* () {
      const feedUrl = "https://example.org/updates";
      const list = (...ids: string[]) => ({
        type: "text/html",
        body: `<ul>${ids.map((id) => `<li><a href="/posts/${id}">${id}</a></li>`).join("")}</ul>`,
      });
      const page = list("a", "b");
      const preview = yield* previewNews(exchange([page]), {
        feedUrl,
        examples: ["https://example.org/posts/a", "https://example.org/posts/b"],
      });
      const listKey = preview.candidates[0]?.listKey;
      if (!listKey) return yield* Effect.die("missing static list");
      const subscription = scope(feedUrl, 1, undefined, { listKey });
      const known = new Map<string, string>();
      const driver = makeNewsCollectorDriver(
        exchange([page, list("b", "a"), list("c", "b", "a")]),
        () => Effect.succeed(known),
      );
      const first = yield* driver.collect(subscription, null, budget);
      expect(first.facts.map((fact) => fact.summary)).toEqual(["a"]);
      expect(first.baselineSnapshot?.entities).toHaveLength(1);
      rememberArticles(known, first);
      const moved = yield* driver.collect(subscription, first.nextCursor, budget);
      expect(moved.facts).toMatchObject([{ summary: "b", payload: { change: "snapshot" } }]);
      expect(moved.baselineSnapshot).toBeUndefined();
      const next = yield* driver.collect(subscription, moved.nextCursor, budget);
      expect(next.facts).toMatchObject([{ summary: "c", payload: { change: "added" } }]);
      expect(next.baselineSnapshot).toBeUndefined();
    }),
);

it.effect.each([200, 304])(
  "requires a new feed selection before accepting redirected HTTP %i",
  (status) =>
    Effect.gen(function* () {
      const feedUrl = "https://example.org/rss";
      const page = {
        type: "application/rss+xml",
        etag: '"original"',
        body: rss([rssItem("a", "First", undefined)]),
      };
      const moved = {
        ...page,
        finalUrl: "https://other.example.org/rss",
        etag: '"other"',
        body: rss([rssItem("b", "Unconfirmed", undefined)]),
      };
      const preview = yield* previewNews(exchange([moved]), { feedUrl });
      expect(preview.candidates.map((candidate) => candidate.targetKey)).toEqual([moved.finalUrl]);
      const driver = makeNewsCollectorDriver(
        exchange([
          page,
          { ...moved, status, body: status === 304 ? "" : moved.body },
          { ...page, finalUrl: "https://EXAMPLE.ORG:443/rss#feed", status: 304, body: "" },
        ]),
        noArticles,
      );
      const subscription = scope(feedUrl, 2);
      const first = yield* driver.collect(subscription, null, budget);
      const error = yield* Effect.flip(driver.collect(subscription, first.nextCursor, budget));
      expect(error).toMatchObject({ _tag: "invalid_config", field: "feedUrl" });
      const restored = yield* driver.collect(subscription, first.nextCursor, budget);
      expect(restored.facts).toEqual([]);
    }),
);

it.effect.each([200, 304])(
  "rejects redirected static list refreshes before accepting HTTP %i",
  (status) =>
    Effect.gen(function* () {
      const feedUrl = "https://example.org/updates";
      const page = {
        type: "text/html",
        etag: '"unchanged"',
        body: '<ul><li><a href="/posts/a">a</a></li><li><a href="/posts/b">b</a></li></ul>',
      };
      const selected = yield* previewNews(exchange([page]), {
        feedUrl,
        examples: ["https://example.org/posts/a", "https://example.org/posts/b"],
      });
      const listKey = selected.candidates[0]?.listKey;
      if (!listKey) return yield* Effect.die("missing static list");
      const redirect = {
        ...page,
        status,
        finalUrl: "https://other.example.org/updates",
        body: status === 304 ? "" : page.body,
      };
      const driver = makeNewsCollectorDriver(exchange([page, redirect]), noArticles);
      const subscription = scope(feedUrl, 2, undefined, { listKey });
      const first = yield* driver.collect(subscription, null, budget);
      const error = yield* Effect.flip(driver.collect(subscription, first.nextCursor, budget));
      expect(error).toMatchObject({ _tag: "invalid_config", field: "listKey" });
      expect(yield* previewNews(exchange([redirect]), { feedUrl, listKey }, false)).toEqual({
        status: "drift",
        candidates: [],
      });
    }),
);

it.effect("rebuilds a visible-only article index once before classifying filtered revisions", () =>
  Effect.gen(function* () {
    const article = (title: string) => ({
      type: "application/rss+xml",
      body: rss([rssItem("a", "match a", undefined), rssItem("b", title, undefined)]),
      etag: '"cached"',
    });
    const source = exchange([article("hidden"), article("hidden"), article("match b")]);
    const headers: Array<string | undefined> = [];
    const known = new Map<string, string>();
    const subscription = scope("https://example.org/rss", 2, ["match"]);
    const driver = makeNewsCollectorDriver(
      {
        get: (input) => {
          headers.push(input.headers["if-none-match"]);
          return source.get(input);
        },
      },
      () => Effect.succeed(known),
    );
    const first = yield* driver.collect(subscription, null, budget);
    for (const fact of first.facts) if (fact.entityKey) known.set(fact.entityKey, fact.dedupeKey);
    const legacy = {
      ...first.nextCursor,
      cursorToken: JSON.stringify({
        articleIndex: true,
        continuity: ":1",
        etag: '"cached"',
        lastModified: null,
      }),
    };
    const seeded = yield* driver.collect(subscription, legacy, budget);
    expect(seeded.facts[0]?.offlineBatch).toBeDefined();
    expect(seeded.baselineSnapshot?.entities).toHaveLength(1);
    rememberArticles(known, seeded);
    const revised = yield* driver.collect(subscription, seeded.nextCursor, budget);
    expect(headers).toEqual([undefined, undefined, '"cached"']);
    expect(revised.facts[1]?.payload).toMatchObject({ change: "revised" });
    expect(revised.baselineSnapshot).toBeUndefined();
  }),
);

it.effect(
  "keeps partial coverage through 304 and requires a publication time for unknown IDs",
  () =>
    Effect.gen(function* () {
      const type = "application/rss+xml";
      const small = decodeBudget({ maxFacts: 2, timeoutMs: 5_000 });
      const subscription = scope("https://example.org/rss", 1);
      const known = new Map<string, string>();
      const tail = ["a", "b", "c"].map((id) => rssItem(id, id, undefined));
      const published = "2026-12-01T04:30:00Z";
      const driver = makeNewsCollectorDriver(
        exchange([
          { type, body: rss(tail), etag: '"v1"' },
          { type, body: "", status: 304 },
          { type, body: rss([...tail].reverse()) },
          {
            type: "application/feed+json",
            body: JSON.stringify({
              items: ["x", "y", "z"].map((id) => ({
                id,
                title: id,
                date_modified: "2026-12-01T03:30:00Z",
              })),
            }),
          },
          { type, body: rss([...tail, rssItem("fresh", "Fresh", published)]) },
          { type, body: rss([rssItem("old", "Old", "bad date")]) },
          { type, body: rss([rssItem("new", "New", undefined)]) },
        ]),
        (_, keys) => {
          expect(keys.length).toBeLessThanOrEqual(small.maxFacts);
          return Effect.succeed(known);
        },
      );
      yield* TestClock.setTime(Date.parse("2026-12-01T00:00:00Z"));
      const first = yield* driver.collect(subscription, null, small);
      expect(first.baselineSnapshot?.entities).toHaveLength(1);
      expect(first.coverageInterval.historyGap?.reason).toBe("news_article_index_partial");
      rememberArticles(known, first);
      const unchanged = yield* driver.collect(subscription, first.nextCursor, small);
      expect(unchanged.nextCursor.historyGap).not.toBeNull();
      yield* TestClock.setTime(Date.parse("2026-12-01T03:00:00Z"));
      const reordered = yield* driver.collect(subscription, unchanged.nextCursor, small);
      expect(reordered.facts[0]?.payload).toMatchObject({ title: "c", change: "snapshot" });
      expect(reordered.baselineSnapshot).toBeUndefined();
      yield* TestClock.setTime(Date.parse("2026-12-01T04:00:00Z"));
      const edited = yield* driver.collect(subscription, reordered.nextCursor, small);
      expect(edited.facts[0]?.payload).toMatchObject({ title: "x", change: "snapshot" });
      yield* TestClock.setTime(Date.parse("2026-12-01T05:00:00Z"));
      const fresh = yield* driver.collect(subscription, edited.nextCursor, small);
      expect(fresh.facts[0]?.payload).toMatchObject({ change: "added" });
      expect(fresh.facts[0]?.offlineBatch).toBeUndefined();
      const shrinking = yield* driver.collect(subscription, fresh.nextCursor, small);
      expect(shrinking.facts[0]?.payload).toMatchObject({ change: "snapshot" });
      const resumed = yield* driver.collect(subscription, shrinking.nextCursor, small);
      expect(resumed.facts[0]?.payload).toMatchObject({ change: "added" });
      expect(resumed.coverageInterval.historyGap).toBeNull();
    }),
);

it.effect(
  "identifies revisions by GUID or safe link and keeps unidentifiable entries as snapshots",
  () =>
    Effect.gen(function* () {
      const type = "application/rss+xml";
      const document = (title: string) =>
        rss([
          rssItem("stable", title, undefined),
          `<item><link>https://example.org/post</link><title>${title}</title></item>`,
          `<item><link>javascript:void(0)</link><title>${title}</title></item>`,
        ]);
      const known = new Map<string, string>();
      const driver = makeNewsCollectorDriver(
        exchange([
          { type, body: document("First") },
          { type, body: document("Edited") },
        ]),
        () => Effect.succeed(known),
      );
      const subscription = scope("https://example.org/rss", 5);
      const first = yield* driver.collect(subscription, null, budget);
      rememberArticles(known, first);
      expect(known.size).toBe(2);
      expect(first.facts.every((fact) => fact.offlineBatch !== undefined)).toBe(true);
      const second = yield* driver.collect(subscription, first.nextCursor, budget);
      expect(second.facts.map((fact) => fact.entityKey)).toEqual(
        first.facts.map((fact) => fact.entityKey),
      );
      expect(second.facts.map((fact) => fact.dedupeKey)).not.toEqual(
        first.facts.map((fact) => fact.dedupeKey),
      );
      expect(second.facts.map((fact) => fact.payload)).toMatchObject([
        { change: "revised" },
        { change: "revised" },
        { change: "snapshot" },
      ]);
    }),
);

it.effect(
  "preserves a validated resume baseline and keeps a clock rollback from admitting old articles",
  () =>
    Effect.gen(function* () {
      const type = "application/rss+xml";
      const article = (id: string, when?: string) => ({ type, body: rss([rssItem(id, id, when)]) });
      const driver = makeNewsCollectorDriver(
        exchange([
          { ...article("before"), etag: '"v1"' },
          { type, body: "", status: 304 },
          article("new"),
          article("restart"),
          article("rollback", "2026-12-03T00:00:00Z"),
          article("rolled-in", "2026-12-02T00:00:00Z"),
          article("recovered"),
          { type, body: "", status: 304 },
        ]),
        noArticles,
      );
      const subscription = scope("https://example.org/rss", 1);
      const resumed = { ...subscription, version: EntityVersion.make(3) };
      const restarted = { ...resumed, processGeneration: "restarted" };
      yield* TestClock.setTime(Date.parse("2026-12-03T00:00:00Z"));
      const first = yield* driver.collect(subscription, null, budget);
      const unchanged = yield* driver.collect(resumed, first.nextCursor, budget);
      expect(unchanged.facts).toEqual([]);
      const live = yield* driver.collect(resumed, unchanged.nextCursor, budget);
      expect(live.facts[0]?.offlineBatch).toBeUndefined();
      expect(live.facts[0]?.payload).toMatchObject({ change: "added" });
      const restart = yield* driver.collect(restarted, live.nextCursor, budget);
      expect(restart.facts[0]?.offlineBatch).toBeDefined();
      yield* TestClock.setTime(Date.parse("2026-12-01T00:00:00Z"));
      const rollback = yield* driver.collect(restarted, restart.nextCursor, budget);
      expect(rollback.facts[0]?.offlineBatch).toBeDefined();
      yield* TestClock.setTime(Date.parse("2026-12-04T00:00:00Z"));
      const old = yield* driver.collect(restarted, rollback.nextCursor, budget);
      expect(old.facts[0]?.offlineBatch).toBeDefined();
      const recovered = yield* driver.collect(restarted, old.nextCursor, budget);
      expect(recovered.facts[0]?.offlineBatch).toBeUndefined();
      // The last complete response omitted validators. A stray 304 cannot
      // advance coverage using an ETag from the original representation.
      const stray = yield* driver
        .collect(restarted, recovered.nextCursor, budget)
        .pipe(Effect.flip);
      expect(stray._tag).toBe("transient_unavailable");
    }),
);

it.effect("discovers and reads a declared feed relative to the document base", () =>
  Effect.gen(function* () {
    const source = exchange([
      {
        type: "text/html",
        body: '<base href="/blog/"><link rel="alternate other" type="application/rss+xml" href="rss"><link rel="alternate" type="application/rss+xml" href="rss#dup">',
      },
      { type: "application/rss+xml", body: rss([rssItem("a", "First", undefined)]) },
    ]);
    const result = yield* previewNews(source, {
      feedUrl: "https://example.org/page",
      pollIntervalSeconds: 1234,
      maxItems: 7,
    });
    expect(result).toMatchObject({
      status: "ready",
      candidates: [
        {
          targetKey: "https://example.org/blog/rss",
          maxItems: 7,
          pollIntervalSeconds: 1234,
          samples: ["First"],
        },
      ],
    });
  }),
);

it.effect(
  "keeps newer dated entries across two full responses when older entries exceed the cap",
  () =>
    Effect.gen(function* () {
      const oldItems = Array.from({ length: 201 }, (_, index) =>
        rssItem(`old-${index}`, `Old ${index}`, utcDay(index)),
      );
      const undated = rssItem("missing", "Missing date", "not-a-date");
      const newest = rssItem("new", "Brand new", "2026-12-05T00:00:00.000Z");
      const driver = makeNewsCollectorDriver(
        exchange([
          { type: "application/rss+xml", body: rss([...oldItems, undated]) },
          { type: "application/rss+xml", body: rss([...oldItems, undated, newest]) },
        ]),
        noArticles,
      );
      const subscription = scope("https://example.com/feed.xml", 2);
      const first = yield* driver.collect(subscription, null, budget);
      expect(first.facts.map((fact) => fact.summary)).toEqual(["Old 200", "Old 199"]);
      const second = yield* driver.collect(subscription, first.nextCursor, budget);
      expect(second.facts.map((fact) => fact.summary)).toEqual(["Brand new", "Old 200"]);
    }),
);

it.effect("keeps document order when no entry has a readable date", () =>
  Effect.gen(function* () {
    const driver = makeNewsCollectorDriver(
      exchange([
        {
          type: "application/rss+xml",
          body: rss([
            rssItem("a", "Alpha", undefined),
            rssItem("b", "Beta", undefined),
            rssItem("c", "Gamma", undefined),
          ]),
        },
      ]),
      noArticles,
    );
    const batch = yield* driver.collect(scope("https://example.com/undated.xml", 2), null, budget);
    expect(batch.facts.map((fact) => fact.summary)).toEqual(["Alpha", "Beta"]);
  }),
);

it.effect("keeps nested Atom text and matches a keyword that appears only inside it", () =>
  Effect.gen(function* () {
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Nested</title>
  <entry>
    <title>Plain headline</title>
    <link href="http://example.com/nested" rel="alternate"/>
    <id>urn:nested:1</id>
    <updated>2026-12-01T00:00:00.000Z</updated>
    <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Hello <em>keyword</em> inside</p><script>alert(1)</script></div></content>
  </entry>
</feed>`;
    const driver = makeNewsCollectorDriver(
      exchange([{ type: "application/atom+xml", body }]),
      noArticles,
    );
    const batch = yield* driver.collect(
      scope("https://example.com/atom.xml", 20, ["keyword"]),
      null,
      budget,
    );
    expect(batch.facts).toHaveLength(1);
    const payload = batch.facts[0]?.payload as { readonly text?: string };
    expect(payload.text).toBe("Hello keyword inside");
    expect(payload.text?.includes("<")).toBe(false);
    expect(payload.text?.includes("alert")).toBe(false);
  }),
);

function atomFeed(publishedFirst: boolean): string {
  const times = (published: string, updated: string) =>
    publishedFirst
      ? `<published>${published}</published><updated>${updated}</updated>`
      : `<updated>${updated}</updated><published>${published}</published>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Dates</title>
  <entry>
    <title>Older</title>
    <id>urn:dates:older</id>
    <link href="http://example.com/older" rel="alternate"/>
    ${times("2020-01-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z")}
  </entry>
  <entry>
    <title>Newer</title>
    <id>urn:dates:newer</id>
    <link href="http://example.com/newer" rel="alternate"/>
    ${times("2024-06-01T00:00:00.000Z", "2024-06-02T00:00:00.000Z")}
  </entry>
</feed>`;
}

it.effect("keeps the same sort and dedupe keys when only published and updated are swapped", () =>
  Effect.gen(function* () {
    const collect = (publishedFirst: boolean) =>
      makeNewsCollectorDriver(
        exchange([{ type: "application/atom+xml", body: atomFeed(publishedFirst) }]),
        noArticles,
      ).collect(scope("https://example.com/dates.xml", 2), null, budget);
    const publishedFirst = yield* collect(true);
    const updatedFirst = yield* collect(false);
    const identity = (
      facts: ReadonlyArray<{
        readonly summary: string;
        readonly dedupeKey: string;
        readonly payload: unknown;
      }>,
    ) =>
      facts.map((fact) => ({
        summary: fact.summary,
        dedupeKey: fact.dedupeKey,
        publishedAt: (fact.payload as { readonly publishedAt?: string }).publishedAt,
      }));
    expect(identity(publishedFirst.facts)).toEqual([
      {
        summary: "Newer",
        dedupeKey: publishedFirst.facts[0]?.dedupeKey,
        publishedAt: "2024-06-01T00:00:00.000Z",
      },
      {
        summary: "Older",
        dedupeKey: publishedFirst.facts[1]?.dedupeKey,
        publishedAt: "2020-01-01T00:00:00.000Z",
      },
    ]);
    expect(identity(updatedFirst.facts)).toEqual(identity(publishedFirst.facts));
  }),
);

it.effect("keeps region identity and content stable across equivalent final URLs", () =>
  Effect.gen(function* () {
    const feedUrl = "https://example.org/status?a=1&b=2";
    const page = { type: "text/html", body: "<p>Online</p>" };
    const preview = yield* previewNews(exchange([page]), { feedUrl, regionText: "Online" });
    const regionKey = preview.candidates[0]?.regionKey;
    if (!regionKey) return yield* Effect.die("missing region");
    const subscription = scope(feedUrl, 1, undefined, { regionKey });
    const known = new Map<string, string>();
    const driver = makeNewsCollectorDriver(
      exchange([page, { ...page, finalUrl: "https://example.org/status?b=2&a=1" }]),
      () => Effect.succeed(known),
    );
    const first = yield* driver.collect(subscription, null, budget);
    expect(first.facts).toMatchObject([{ payload: { change: "snapshot", link: feedUrl } }]);
    rememberArticles(known, first);
    expect((yield* driver.collect(subscription, first.nextCursor, budget)).facts).toEqual([]);
  }),
);

it.effect("only offers complete region text and preserves the exact preview on selection", () =>
  Effect.gen(function* () {
    const feedUrl = "https://example.org/status";
    const preview = (text: string, regionKey?: string) =>
      previewNews(exchange([{ type: "text/html", body: `<p>${text}</p>` }]), {
        feedUrl,
        ...(regionKey && { regionKey }),
      });
    const full = "x".repeat(256);
    const choice = (yield* preview(full)).regions![0]!;
    expect(choice.text).toBe(full);
    for (const long of [full + " OK", "x" + " ".repeat(64_000) + "DOWN"]) {
      expect((yield* preview(long)).regions).toBeUndefined();
      expect((yield* preview(long, choice.regionKey)).status).toBe("drift");
    }
    const mention = (yield* preview("@bot")).regions![0]!;
    expect(mention.text).toBe("@\u2060bot");
    expect((yield* preview("@bot", mention.regionKey)).candidates[0]?.samples).toEqual([
      mention.text,
    ]);
    const price = "Price: $99.00";
    const displayed = (yield* preview(price)).regions![0]!;
    for (const regionText of ["$99.00", displayed.text]) {
      const selected = yield* previewNews(
        exchange([{ type: "text/html", body: `<p>${price}</p>` }]),
        {
          feedUrl,
          regionText,
        },
      );
      expect(selected.candidates[0]?.samples).toEqual([displayed.text]);
    }
  }),
);

it.effect(
  "resolves only a unique visible region and stores its structural key instead of the example text",
  () =>
    Effect.gen(function* () {
      const feedUrl = "https://example.org/status";
      const html = (body: string) => exchange([{ type: "text/html", body }]);
      const page = `<main><p hidden>Internal</p><aside>Ignore</aside>
      <section id="status">Service <b>ready</b><time>10:01</time><span class="ad">Ad</span></section>
      <div role="status">Search ready</div><script>run()</script></main>`;
      const redirect = () => exchange([{ type: "text/html", body: page, finalUrl: feedUrl }]);
      const address = feedUrl + "/old";
      const choices = yield* previewNews(redirect(), { feedUrl: address });
      expect(choices.status).toBe("no_feed");
      expect(choices.pageUrl).toBe(feedUrl);
      expect(choices.regions?.map(({ text }) => text)).toEqual(["Service ready", "Search ready"]);
      const key = choices.regions![0]!.regionKey;
      expect((yield* previewNews(redirect(), { feedUrl: address, regionKey: key })).status).toBe(
        "drift",
      );
      const selected = yield* previewNews(html(page), { feedUrl, regionKey: key });
      expect(selected.candidates[0]).toMatchObject({
        regionKey: key,
        maxItems: 1,
        samples: ["Service ready"],
      });
      expect(selected.candidates[0]?.filterDigest).not.toContain("ready");
      expect(yield* previewNews(html(page), { feedUrl, regionText: "Service ready" })).toEqual(
        selected,
      );
      expect((yield* previewNews(html(page), { feedUrl, regionText: "ready" })).status).toBe(
        "ambiguous",
      );
      expect((yield* previewNews(html(page), { feedUrl, regionText: "Internal" })).status).toBe(
        "invalid_samples",
      );
      for (const invalid of [
        { listKey: key },
        { examples: [feedUrl, feedUrl] as const },
        { keywords: ["service"] },
        { maxItems: 2 },
      ]) {
        expect(
          (yield* previewNews(exchange([]), { feedUrl, regionKey: key, ...invalid })).status,
        ).toBe("invalid");
      }
      for (const drift of [
        page.replace("Service <b>ready</b>", ""),
        page.replace('id="status"', 'id="other"'),
        page + page,
        page.replace("Service", "a".repeat(257)),
      ]) {
        expect((yield* previewNews(html(drift), { feedUrl, regionKey: key })).status).toBe("drift");
      }
      expect(
        yield* previewNews(html('<main id="app"></main><script src="/bundle.js"></script>'), {
          feedUrl,
        }),
      ).toEqual({ status: "no_feed", candidates: [] });
    }),
);

it.effect(
  "distinguishes missing declarations, non-feed JSON, empty feeds and filtered snapshots",
  () =>
    Effect.gen(function* () {
      const config = { feedUrl: "https://example.org/" };
      for (const [type, body, status] of [
        ["text/html", "<html><body>No feed</body></html>", "no_feed"],
        ["application/json", '{"items":[{"title":"Other data"}]}', "parse_error"],
        ["application/json", '{"items":[]}', "parse_error"],
        ["application/rss+xml", "<rss><broken>", "parse_error"],
      ] as const) {
        expect((yield* previewNews(exchange([{ type, body }]), config)).status).toBe(status);
      }
      const empty = yield* previewNews(
        exchange([{ type: "application/rss+xml", body: rss([]) }]),
        config,
      );
      expect(empty.candidates[0]).toMatchObject({
        state: "empty",
        maxItems: 20,
        pollIntervalSeconds: 900,
      });
      const filtered = yield* previewNews(
        exchange([{ type: "application/rss+xml", body: rss([rssItem("a", "A", undefined)]) }]),
        { ...config, keywords: ["B"] },
      );
      expect(filtered.candidates[0]?.state).toBe("filtered");
    }),
);

it.effect(
  "limits declarations, skips insecure targets and never treats partial results as unique",
  () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const html = ["http://example.org/rss", "/a", "/b", "/c", "/d", "/e"]
        .map((href) => `<link type="application/rss+xml" rel="alternate" href="${href}">`)
        .join("");
      const result = yield* previewNews(
        {
          get: ({ url }) => {
            calls.push(url);
            const page = calls.length === 1;
            return Effect.succeed({
              status: page || url.endsWith("/a") ? 200 : 403,
              finalUrl: page ? "https://redirect.example.org/blog/" : url,
              headers: { "content-type": page ? "text/html" : "application/rss+xml" },
              body: new TextEncoder().encode(page ? html : rss([])),
            });
          },
        },
        { feedUrl: "https://example.org" },
      );
      expect(result.status).toBe("incomplete");
      expect(calls).toHaveLength(5);
      expect(result.candidates.map((c) => c.targetKey)).toEqual(["https://redirect.example.org/a"]);
    }),
);
