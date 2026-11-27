import { describe, expect, it } from "@effect/vitest";

import {
  decodeScanCache,
  makeScanCacheWriter,
  type CachedFile,
  type ScanCache,
} from "../../../src/execution/usage/usageScanCache.ts";
import type { UsageRecord } from "@exodus/provider-core/server/usage";

import { TEST_FORMAT_MAP } from "../../testkit/harness/usageTestFormats.ts";

const parse = (parts: Iterable<string>) => JSON.parse([...parts].join(""));

function record(overrides: Partial<UsageRecord> = {}): UsageRecord {
  return {
    provider: "pi",
    timestampMs: 1_786_000_000_000,
    model: "gpt-6.1-sol",
    sessionId: "session-a",
    totals: {
      uncachedInputTokens: 2,
      cachedInputTokens: 1000,
      cacheCreationTokens: 10,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    reportedCostUsd: null,
    speed: "standard",
    dedupeKey: "msg_1:",
    ...overrides,
  };
}

function position(overrides: Partial<CachedFile["position"]> = {}): CachedFile["position"] {
  return {
    resumeOffset: 120,
    guardLength: 64,
    guardHash: 0xdeadbeef,
    state: { sessionId: "session-a" },
    ...overrides,
  };
}

function cacheWith(entries: readonly [string, number, readonly UsageRecord[]][]): ScanCache {
  const cache: ScanCache = new Map();
  for (const [path, mtimeMs, records] of entries) {
    cache.set(path, {
      size: records.length * 10,
      mtimeMs,
      provider: "pi",
      records,
      tailRecords: [],
      malformedRecords: [],
      position: position(),
    });
  }
  return cache;
}

describe("scan cache round trip", () => {
  it("restores cached Pi history unchanged", () => {
    const original = cacheWith([
      [
        "/a.jsonl",
        100,
        [
          record(),
          record({
            dedupeKey: "msg_2:",
            model: "anthropic/claude-fable-5",
            speed: "fast",
          }),
        ],
      ],
      [
        "/b.jsonl",
        200,
        [
          record({
            sessionId: "session-b",
            reportedCostUsd: 1.5,
            totals: {
              uncachedInputTokens: 0,
              cachedInputTokens: 0,
              cacheCreationTokens: 0,
              outputTokens: 0,
              reasoningTokens: 0,
            },
          }),
        ],
      ],
    ]);
    original.set("/a.jsonl", {
      ...original.get("/a.jsonl")!,
      tailRecords: [record({ dedupeKey: "msg_tail:", incomplete: true })],
    });

    const restored = decodeScanCache(parse(makeScanCacheWriter()(original, {})), TEST_FORMAT_MAP);
    expect(restored.size).toBe(2);
    expect(restored).toEqual(original);
  });

  it("re-parses an undated entry while keeping its history", () => {
    const original = cacheWith([["/a.jsonl", 100, [record()]]]);
    original.set("/a.jsonl", {
      ...original.get("/a.jsonl")!,
      malformedRecords: [1, 2],
    });
    const encoded = parse(makeScanCacheWriter()(original, {}));
    const { mt: _dates, ...undated } = encoded.files["/a.jsonl"]!;
    const reparsed = decodeScanCache(
      { ...encoded, files: { ...encoded.files, "/a.jsonl": undated } },
      TEST_FORMAT_MAP,
    ).get("/a.jsonl")!;
    expect(reparsed.size).toBe(-1);
    expect(reparsed.position.resumeOffset).toBe(0);
    expect(reparsed.records).toEqual(original.get("/a.jsonl")!.records);
    expect(reparsed.malformedRecords).toEqual([]);
  });

  it.each([5, 6, 13, 17])(
    "retains v%s Pi history across saves and reparses live transcripts",
    (version) => {
      const measured = record();
      const uncertain = record({ totals: { ...measured.totals, outputTokens: 0 } });
      const original = cacheWith([["/gone-pi.jsonl", 100, [measured, uncertain]]]);
      original.set("/gone-pi.jsonl", {
        ...original.get("/gone-pi.jsonl")!,
        size: 256,
        malformedRecords: [1, 2, 3],
        position: position({ state: { sessionId: "session-a" } }),
      });
      const encoded = parse(makeScanCacheWriter()(original, {}));
      const restored = decodeScanCache({ ...encoded, version }, TEST_FORMAT_MAP);
      expect(restored.get("/gone-pi.jsonl")).toEqual({
        ...original.get("/gone-pi.jsonl"),
        records: [measured, { ...uncertain, incomplete: true }],
        size: -1,
        position: { resumeOffset: 0, guardLength: 0, guardHash: 0, state: null },
      });
      const saved = parse(makeScanCacheWriter()(restored, {}));
      expect(decodeScanCache(saved, TEST_FORMAT_MAP)).toEqual(restored);
    },
  );

  it("rewrites only changed entries and still restores the whole cache", () => {
    const write = makeScanCacheWriter();
    const cache = cacheWith([
      ["/a.jsonl", 100, [record()]],
      ["/b.jsonl", 200, [record({ sessionId: "session-b" })]],
    ]);
    cache.set("/b.jsonl", { ...cache.get("/b.jsonl")!, malformedRecords: [1, 2] });
    const sources = { "pi\u0000/sessions": { dir: "/sessions", volumeId: "1:2" } };
    expect(decodeScanCache(parse(write(cache, { sources })), TEST_FORMAT_MAP)).toEqual(cache);

    cache.set("/b.jsonl", {
      ...cache.get("/b.jsonl")!,
      size: 30,
      malformedRecords: [1, 2, 3, 4],
      records: [record({ sessionId: "session-c", model: "gpt-6.1-sol", dedupeKey: "msg_3:" })],
    });
    const document = parse(write(cache, { sources }));
    expect(decodeScanCache(document, TEST_FORMAT_MAP)).toEqual(cache);
    expect(document.sources).toEqual(sources);
  });

  it("treats a corrupt or foreign document as an empty cache", () => {
    expect(decodeScanCache(null, TEST_FORMAT_MAP).size).toBe(0);
    expect(decodeScanCache("nonsense", TEST_FORMAT_MAP).size).toBe(0);
    expect(
      decodeScanCache({ version: 999, models: [], sessions: [], files: {} }, TEST_FORMAT_MAP).size,
    ).toBe(0);
  });

  it("skips malformed file entries but keeps good ones", () => {
    const encoded = parse(makeScanCacheWriter()(cacheWith([["/good.jsonl", 100, [record()]]]), {}));
    const withJunk = {
      ...encoded,
      files: { ...encoded.files, "/bad.jsonl": { s: "nope", m: 1, p: "pi", r: [] } },
    };

    const restored = decodeScanCache(JSON.parse(JSON.stringify(withJunk)), TEST_FORMAT_MAP);
    expect([...restored.keys()]).toEqual(["/good.jsonl"]);
  });

  it("drops the whole entry when any row is corrupt, forcing a cold re-parse", () => {
    const encoded = parse(
      makeScanCacheWriter()(
        cacheWith([["/a.jsonl", 100, [record(), record({ dedupeKey: "msg_2:" })]]]),
        {},
      ),
    );
    const rows = encoded.files["/a.jsonl"]!.r;
    const poisoned = {
      ...encoded,
      files: {
        "/a.jsonl": {
          ...encoded.files["/a.jsonl"]!,
          r: [rows[0]!, [...rows[1]!.slice(0, 3), "not-a-number", ...rows[1]!.slice(4)]],
        },
      },
    };

    const restored = decodeScanCache(JSON.parse(JSON.stringify(poisoned)), TEST_FORMAT_MAP);
    expect(restored.has("/a.jsonl")).toBe(false);
  });

  it("skips entries whose provider is not in the format map", () => {
    const encoded = parse(makeScanCacheWriter()(cacheWith([["/pi.jsonl", 100, [record()]]]), {}));
    const mixed = {
      ...encoded,
      files: {
        ...encoded.files,
        "/claude.jsonl": {
          ...encoded.files["/pi.jsonl"]!,
          p: "claude",
        },
      },
    };
    const restored = decodeScanCache(mixed, TEST_FORMAT_MAP);
    expect([...restored.keys()]).toEqual(["/pi.jsonl"]);
  });
});
