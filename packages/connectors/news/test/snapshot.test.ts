import { expect, it } from "@effect/vitest";
import {
  NEWS_SOURCE_KIND,
  NewsSubscriptionConfig,
  normalizeNewsFilterDigest,
  normalizeNewsTarget,
} from "../src/definition.ts";
import { makeNewsCollectorDriver, type NewsFeedExchange } from "../src/collector.ts";
import { EntityVersion, PositiveInt } from "@exodus/contracts/protocol/identity";
import {
  ObservationCollectBudget,
  ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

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
  documents: ReadonlyArray<{ readonly type: string; readonly body: string }>,
): NewsFeedExchange {
  const pending = [...documents];
  return {
    get: () => {
      const next = pending.shift();
      if (next === undefined) return Effect.die("the scripted feed has no further response");
      return Effect.succeed({
        status: 200,
        headers: { "content-type": next.type },
        body: new TextEncoder().encode(next.body),
      });
    },
  };
}

function scope(feedUrl: string, maxItems: number, keywords?: ReadonlyArray<string>) {
  const config = decodeConfig({
    feedUrl,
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
    const driver = makeNewsCollectorDriver(exchange([{ type: "application/atom+xml", body }]));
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
