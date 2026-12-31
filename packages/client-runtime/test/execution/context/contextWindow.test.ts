import {
  DEFAULT_SERVER_SETTINGS,
  type ServerProvider,
  type ServerSettings,
} from "@exodus/contracts/host";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  compactBeforeSendTokens,
  selectActiveContextUsage,
  shouldOfferResumeCompaction,
} from "../../../src/execution/context/contextWindow.ts";
import type { ThreadStructure } from "../../../src/execution/projection/models.ts";
import { v2Projection } from "../../testkit/executionTestFixtures.ts";

const pi = ProviderInstanceId.make("pi");
const piWork = ProviderInstanceId.make("pi_work");
const piOtherHome = ProviderInstanceId.make("pi_other_home");
const codex = ProviderInstanceId.make("codex");
const lastTurnAt = "2026-10-30T14:23:02.000Z";
const returnedAt = "2026-10-30T23:03:21.000Z";
const defaultTtlMs = 60 * 60_000;
const defaultMaxTokens = 200_000;

function sendInput(
  overrides: {
    readonly usedTokens?: number;
    readonly maxTokens?: number | null;
    readonly autoCompactThreshold?: number;
    readonly promptCacheTtlMs?: number | null;
    readonly now?: string;
    readonly settings?: Partial<ServerSettings>;
    readonly source?: ProviderInstanceId;
    readonly selected?: ProviderInstanceId;
    readonly onlyEarlierConversationUsage?: boolean;
    readonly unstartedFork?: boolean;
    readonly slashCommands?: ReadonlyArray<string>;
    readonly heldQueue?: boolean;
    readonly pendingRequest?: boolean;
    readonly onlyCompactMessages?: boolean;
    readonly promptOutsideWindow?: boolean;
    readonly text?: string;
    readonly threadIdle?: boolean;
  } = {},
) {
  const source = overrides.source ?? pi;
  const sourceSelection = {
    instanceId: source,
    model: source === codex ? "gpt-5.4" : "pi-default",
  };
  const providers = [
    { instanceId: pi, driver: "pi", groupKey: "pi:home:/default" },
    { instanceId: piWork, driver: "pi", groupKey: "pi:home:/default" },
    { instanceId: piOtherHome, driver: "pi", groupKey: "pi:home:/other" },
    { instanceId: codex, driver: "codex", groupKey: "codex:~/.codex" },
  ].map(({ instanceId, driver, groupKey }) => ({
    instanceId,
    driver: ProviderDriverKind.make(driver),
    continuation: { groupKey },
    slashCommands: (overrides.slashCommands ?? ["compact"]).map((name) => ({ name })),
  })) as unknown as ReadonlyArray<ServerProvider>;
  const providerThread = (id: string) => ({
    id: ProviderThreadId.make(id),
    driver: providers.find((provider) => provider.instanceId === source)!.driver,
    providerInstanceId: source,
    contextUsage: null,
    updatedAt: DateTime.makeUnsafe(lastTurnAt),
  });
  const visibleTurnItems =
    overrides.promptOutsideWindow === true
      ? [{ item: { type: "assistant_message", text: "Build fixed" } }]
      : [
          {
            item: {
              type: "user_message",
              runId: RunId.make("run-1"),
              text: overrides.onlyCompactMessages === true ? "/compact" : "Fix the build",
              attachments: [],
            },
          },
        ];
  const resolvedTtl =
    overrides.promptCacheTtlMs === undefined ? defaultTtlMs : overrides.promptCacheTtlMs;
  const resolvedMaxTokens =
    overrides.maxTokens === undefined ? defaultMaxTokens : overrides.maxTokens;
  const tokenUsage = {
    usedTokens: overrides.usedTokens ?? 193_611,
    ...(resolvedMaxTokens === null ? {} : { maxTokens: resolvedMaxTokens }),
    ...(overrides.autoCompactThreshold === undefined
      ? {}
      : { autoCompactThreshold: overrides.autoCompactThreshold }),
    updatedAt: lastTurnAt,
    ...(resolvedTtl === null ? {} : { promptCacheTtlMs: resolvedTtl }),
  };
  const projection = {
    ...v2Projection,
    thread: {
      ...v2Projection.thread,
      providerInstanceId: source,
      modelSelection: sourceSelection,
      activeProviderThreadId: ProviderThreadId.make("provider-thread-current"),
    },
    providerThreads: [
      providerThread("provider-thread-earlier"),
      providerThread("provider-thread-current"),
    ],
    providerTurns: [
      {
        providerThreadId: ProviderThreadId.make(
          overrides.onlyEarlierConversationUsage === true
            ? "provider-thread-earlier"
            : "provider-thread-current",
        ),
        tokenUsage,
      },
    ],
    runs: [
      {
        id: RunId.make("run-1"),
        ordinal: 1,
        providerInstanceId: source,
        modelSelection: sourceSelection,
        status: "completed",
        startedAt: "2026-10-30T14:20:00.000Z",
        contextHandoffId: null,
      },
      ...(overrides.heldQueue === true
        ? [{ id: RunId.make("queued-run"), status: "queued", queueHeld: true, startedAt: null }]
        : []),
    ],
    runtimeRequests:
      overrides.pendingRequest === true ? [{ kind: "approval", status: "pending" }] : [],
    visibleTurnItems,
  } as unknown as ThreadStructure;
  if (overrides.unstartedFork === true) {
    Object.assign(projection, {
      thread: {
        ...projection.thread,
        activeProviderThreadId: null,
        forkedFrom: { type: "run", threadId: "source-thread", runId: "source-run" },
      },
      runs: [],
      providerThreads: [],
      providerTurns: [],
      contextTransfers: [
        {
          type: "fork",
          targetThreadId: projection.thread.id,
          sourceThreadId: "source-thread",
          sourcePoint: { runId: "source-run" },
          sourceProviderInstanceId: source,
          status: "pending",
          sourceTokenUsage: tokenUsage,
        },
      ],
    });
  }
  const selected = overrides.selected ?? pi;
  return {
    projection,
    visibleTurnItems: visibleTurnItems as never,
    selection: {
      instanceId: selected,
      model: selected === codex ? "gpt-5.4" : "pi-default",
    },
    providers,
    settings: { ...DEFAULT_SERVER_SETTINGS, ...overrides.settings },
    text: overrides.text ?? "back again",
    threadIdle: overrides.threadIdle ?? true,
    now: overrides.now ?? returnedAt,
  };
}

describe("shouldOfferResumeCompaction", () => {
  it("evaluates threshold from contextWindow instead of a hardcoded 200k floor", () => {
    expect(
      shouldOfferResumeCompaction({
        provider: "pi",
        usedTokens: 20_000,
        contextWindow: 32_000,
        updatedAt: lastTurnAt,
        promptCacheTtlMs: 5 * 60_000,
        now: returnedAt,
      }),
    ).toBe(true);
    expect(
      shouldOfferResumeCompaction({
        provider: "pi",
        usedTokens: 250_000,
        contextWindow: undefined,
        updatedAt: lastTurnAt,
        promptCacheTtlMs: 5 * 60_000,
        now: returnedAt,
      }),
    ).toBe(false);
    expect(
      shouldOfferResumeCompaction({
        provider: "pi",
        usedTokens: null,
        contextWindow: 128_000,
        updatedAt: lastTurnAt,
        promptCacheTtlMs: 5 * 60_000,
        now: returnedAt,
      }),
    ).toBe(false);
    expect(
      shouldOfferResumeCompaction({
        provider: "pi",
        usedTokens: 190_000,
        contextWindow: 200_000,
        updatedAt: lastTurnAt,
        promptCacheTtlMs: undefined,
        now: returnedAt,
      }),
    ).toBe(false);
  });
});

describe("compactBeforeSendTokens", () => {
  it.each([
    { name: "a stale Pi thread meeting its context window threshold", expected: true },
    {
      name: "a smaller context window that meets its Pi reserve threshold",
      usedTokens: 20_000,
      maxTokens: 32_000,
      expectedTokens: 20_000,
      expected: true,
    },
    {
      name: "when an explicit autoCompactThreshold is reached",
      usedTokens: 155_000,
      autoCompactThreshold: 150_000,
      expectedTokens: 155_000,
      expected: true,
    },
    {
      name: "when the original prompt is outside the loaded window",
      promptOutsideWindow: true,
      expected: true,
    },
    {
      name: "when the environment compacts before the cache expires",
      settings: { idleCompaction: "beforeCacheExpires" },
      expected: true,
    },
    {
      name: "past a shorter reported prompt cache TTL",
      promptCacheTtlMs: 5 * 60_000,
      now: "2026-10-30T14:30:00.000Z",
      expected: true,
    },
    { name: "when promptCacheTtlMs is missing", promptCacheTtlMs: null, expected: false },
    { name: "when maxTokens is missing", maxTokens: null, expected: false },
    { name: "within the reported TTL", now: "2026-10-30T15:03:02.000Z", expected: false },
    { name: "under the context window threshold", usedTokens: 150_000, expected: false },
    { name: "with idle compaction off", settings: { idleCompaction: "off" }, expected: false },
    {
      name: "with the Pi instance overriding idle compaction to off",
      settings: {
        idleCompaction: "onReturn",
        providerInstances: {
          [pi]: {
            driver: ProviderDriverKind.make("pi"),
            config: { idleCompaction: "off" },
          },
        },
      },
      expected: false,
    },
    { name: "on a Codex thread", source: codex, selected: codex, expected: false },
    {
      name: "after switching a stale Codex thread to Pi",
      source: codex,
      selected: pi,
      expected: false,
    },
    {
      name: "after switching to a Pi instance that continues the conversation",
      selected: piWork,
      expected: true,
    },
    {
      name: "after switching to a Pi instance with another home",
      selected: piOtherHome,
      expected: false,
    },
    {
      name: "when only an earlier conversation reported usage",
      onlyEarlierConversationUsage: true,
      expected: false,
    },
    { name: "an unstarted fork resuming its source instance", unstartedFork: true, expected: true },
    {
      name: "an unstarted fork selecting another Pi home",
      unstartedFork: true,
      selected: piOtherHome,
      expected: false,
    },
    { name: "for a provider without /compact", slashCommands: [], expected: false },
    { name: "while the queue is held", heldQueue: true, expected: false },
    { name: "while a request waits for an answer", pendingRequest: true, expected: false },
    { name: "while the thread is working", threadIdle: false, expected: false },
    { name: "with no conversation but /compact", onlyCompactMessages: true, expected: false },
    { name: "for a typed /compact", text: "/compact keep the plan", expected: false },
    { name: "for an indented /compact", text: "  /COMPACT keep the plan", expected: false },
  ] as const)("$name", ({ name: _name, expected, expectedTokens, ...overrides }) => {
    expect(compactBeforeSendTokens(sendInput(overrides as Parameters<typeof sendInput>[0]))).toBe(
      expected ? (expectedTokens ?? 193_611) : null,
    );
  });
});

it("never carries a last request across a model change, fork, or newer turn without evidence", () => {
  const { projection } = sendInput({ autoCompactThreshold: 172_000 });
  const [turn] = projection.providerTurns;
  const model = projection.thread.modelSelection.model;
  const lastRequest = {
    basis: "provider_payload" as const,
    model,
    estimatedTokens: { messages: 100 },
  };
  const success = {
    ...turn!,
    ordinal: 1,
    status: "completed" as const,
    tokenUsage: { ...turn!.tokenUsage!, lastRequest },
  };
  const p = { ...projection, providerTurns: [success] };
  expect(selectActiveContextUsage(p)).toMatchObject({ autoCompactThreshold: 172_000, lastRequest });
  expect(
    selectActiveContextUsage({
      ...p,
      thread: { ...p.thread, modelSelection: { ...p.thread.modelSelection, model: "elsewhere" } },
    }),
  ).not.toHaveProperty("lastRequest");
  expect(
    selectActiveContextUsage({
      ...p,
      providerTurns: [success, { ...success, ordinal: 2, status: "failed", tokenUsage: undefined }],
    }),
  ).not.toHaveProperty("lastRequest");
  const compacted = DateTime.makeUnsafe(lastTurnAt);
  expect(
    selectActiveContextUsage({
      ...p,
      visibleTurnItems: [
        {
          item: {
            type: "compaction",
            status: "completed",
            completedAt: compacted,
            updatedAt: compacted,
            providerThreadId: success.providerThreadId,
            afterTokenCount: 100,
          },
        },
      ] as unknown as ThreadStructure["visibleTurnItems"],
    }),
  ).not.toHaveProperty("lastRequest");
  expect(
    selectActiveContextUsage({
      ...p,
      providerTurns: [{ ...success, providerThreadId: ProviderThreadId.make("fork-parent") }],
    }),
  ).toBeNull();
});
