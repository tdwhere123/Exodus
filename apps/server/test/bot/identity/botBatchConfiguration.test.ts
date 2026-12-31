import { expect, it } from "@effect/vitest";
import { BUILT_IN_BOT_PORTRAIT_IDS } from "@exodus/contracts/bot";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";

import {
  listBotBatchModels,
  resolveBotBatchConfiguration,
} from "../../../src/bot/identity/botBatchConfiguration.ts";

const instanceId = ProviderInstanceId.make("pi-fixture");
const model = "fixture/model";
const provider: ServerProvider = {
  instanceId,
  driver: PI_DRIVER_KIND,
  enabled: true,
  installed: true,
  version: "1.8.0",
  status: "ready",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: "2026-12-08T00:00:00.000Z",
  slashCommands: [],
  skills: [],
  models: [{ slug: model, name: "Fixture Model", isCustom: false, capabilities: null }],
};
const base = { itemKey: "item", name: "New Bot", identityColor: "blue" };

it.effect("saves a stable built-in portrait and leaves an omitted model unconfigured", () =>
  Effect.gen(function* () {
    const bySlot = yield* Effect.forEach(BUILT_IN_BOT_PORTRAIT_IDS, (_, slot) =>
      resolveBotBatchConfiguration(base, [], slot),
    );
    expect(bySlot.map((bot) => bot.avatar)).toEqual([...BUILT_IN_BOT_PORTRAIT_IDS]);
    expect(bySlot.every((bot) => bot.defaultModel === null)).toBe(true);
    expect(
      (yield* resolveBotBatchConfiguration({ ...base, avatar: "LOOK1:ELLIS:1101223" }, [], 0))
        .avatar,
    ).toBe("look1:ellis:1101223");
    expect(yield* resolveBotBatchConfiguration({ ...base, avatar: " ELLIS " }, [], 0)).toEqual({
      avatar: "ellis",
      defaultModel: null,
    });
  }),
);
it.effect("rejects unknown portrait IDs without loading remote or file URLs", () =>
  Effect.gen(function* () {
    for (const avatar of [
      "look1:mira:0000080",
      "hugo",
      "lan",
      "look1:hugo:1101223",
      "made-up",
      "https://example.test/photo.webp",
      "file:///external/photo.png",
    ]) {
      const failure = yield* resolveBotBatchConfiguration({ ...base, avatar }, [], 0).pipe(
        Effect.flip,
      );
      expect(failure).toMatchObject({
        _tag: "invalid_input",
        message: expect.stringContaining("built-in"),
      });
    }
  }),
);
it.effect("accepts exact configured model IDs only, and keeps automatic effort nullable", () =>
  Effect.gen(function* () {
    const selected = { instanceId, model, effort: null };
    expect(
      yield* resolveBotBatchConfiguration({ ...base, defaultModel: selected }, [provider], 0),
    ).toEqual({ avatar: "xi", defaultModel: selected });
    for (const bad of [
      { ...selected, model: "Fixture Model" },
      { ...selected, model: "fixture/unavailable" },
      { ...selected, effort: "invalid" },
      { ...selected, instanceId: ProviderInstanceId.make("pi-unknown") },
    ]) {
      expect(
        yield* resolveBotBatchConfiguration({ ...base, defaultModel: bad }, [provider], 0).pipe(
          Effect.flip,
        ),
      ).toMatchObject({ _tag: "invalid_input" });
    }
    expect(
      yield* resolveBotBatchConfiguration(
        { ...base, defaultModel: selected },
        [{ ...provider, installed: false }],
        0,
      ).pipe(Effect.flip),
    ).toMatchObject({ _tag: "invalid_input" });
  }),
);

it.effect(
  "lists bounded canonical choices only and every emitted effort can configure the Bot",
  () =>
    Effect.gen(function* () {
      const restricted = {
        ...provider.models[0]!,
        slug: "fixture/reasoned",
        capabilities: {
          optionDescriptors: [
            {
              id: "thinking",
              label: "Reasoning",
              type: "select" as const,
              options: [
                { id: "high", label: "High" },
                { id: "medium", label: "Medium" },
              ],
            },
          ],
        },
      };
      const fixtures = [
        {
          ...provider,
          auth: { ...provider.auth, endpoint: "https://never-return.example/secret-endpoint" },
          models: [
            restricted,
            ...provider.models,
            { ...provider.models[0]!, slug: "https://never-return.example/model" },
          ],
        },
        {
          ...provider,
          instanceId: ProviderInstanceId.make("not-ready"),
          auth: { status: "unauthenticated" as const, type: "pi" },
        },
        {
          ...provider,
          instanceId: ProviderInstanceId.make("another-pi"),
        },
      ];
      const page = listBotBatchModels({ limit: 2 }, fixtures);
      expect(page.nextOffset).toBe(2);
      expect(page.models.map(({ instanceId, model }) => [instanceId, model])).toEqual([
        ["another-pi", "fixture/model"],
        ["pi-fixture", "fixture/model"],
      ]);
      const next = listBotBatchModels({ limit: 2, offset: page.nextOffset! }, fixtures);
      expect(next).toEqual({
        models: [{ instanceId, model: restricted.slug, allowedEfforts: ["high", "medium"] }],
        nextOffset: null,
      });
      expect(JSON.stringify([...page.models, ...next.models])).not.toContain("never-return");
      expect(listBotBatchModels({ query: "PI-FIXTURE reasoned" }, fixtures)).toEqual(next);
      expect(listBotBatchModels({ query: "not-ready" }, fixtures)).toEqual({
        models: [],
        nextOffset: null,
      });
      for (const { instanceId, model, allowedEfforts } of [...page.models, ...next.models]) {
        for (const effort of [null, ...allowedEfforts]) {
          const selected = { instanceId, model, effort };
          expect(
            (yield* resolveBotBatchConfiguration({ ...base, defaultModel: selected }, fixtures, 0))
              .defaultModel,
          ).toEqual(selected);
        }
      }
    }),
);
