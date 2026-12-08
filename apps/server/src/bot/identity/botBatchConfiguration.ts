import {
  BUILT_IN_BOT_PORTRAIT_IDS,
  BOT_MODEL_LIST_PAGE_SIZE,
  BotModelListEffortId,
  BotModelListEntry,
  type BotModelListInput,
  type BotModelListResult,
  isBuiltInBotPortraitId,
  type BotBatchCreateItem,
} from "@exodus/contracts/bot";
import type { ServerProvider } from "@exodus/contracts/host";
import { BotId, type PiModelSelection } from "@exodus/contracts/protocol/identity";
import {
  listExplicitBotModelEfforts,
  selectionWithPersistableEffort,
} from "@exodus/shared/exodusModelReadiness";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { evaluateBotModelReadiness } from "../readiness/botModelReadiness.ts";

const validationBotId = BotId.make("bot-batch-validation");

function invalidInput(message: string) {
  return { _tag: "invalid_input" as const, message };
}

export const resolveBotBatchConfiguration = Effect.fn("BotBatch.resolveConfiguration")(function* (
  item: BotBatchCreateItem,
  providers: ReadonlyArray<ServerProvider>,
  portraitIndex: number,
) {
  const requested = item.avatar?.trim().toLowerCase() ?? "";
  if (requested.length > 0 && !isBuiltInBotPortraitId(requested)) {
    return yield* Effect.fail(
      invalidInput("Use a built-in Bot portrait ID, or omit avatar to use a built-in portrait."),
    );
  }
  const avatar =
    requested || BUILT_IN_BOT_PORTRAIT_IDS[portraitIndex % BUILT_IN_BOT_PORTRAIT_IDS.length]!;
  let defaultModel: PiModelSelection | null = null;
  if (item.defaultModel != null) {
    const validated = checkBotBatchModel(item.defaultModel, providers);
    if (!validated.ok) {
      return yield* Effect.fail(
        invalidInput(
          validated.reason === "effort_unavailable"
            ? "The configured model does not support that reasoning effort."
            : "Use the exact model ID and instance from a configured Pi provider, or omit defaultModel.",
        ),
      );
    }
    defaultModel = validated.selection;
  }
  return { avatar, defaultModel };
});

function checkBotBatchModel(input: PiModelSelection, providers: ReadonlyArray<ServerProvider>) {
  const selection = selectionWithPersistableEffort(providers, input);
  const readiness = evaluateBotModelReadiness(
    { botId: validationBotId, defaultModel: selection },
    providers,
  );
  return readiness.status === "ready" && readiness.model.model === selection.model
    ? ({ ok: true, selection } as const)
    : ({ ok: false, reason: readiness.reason } as const);
}

const fitsEntry = Schema.is(BotModelListEntry);
const fitsEffort = Schema.is(BotModelListEffortId);
const canonicalOrder = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

export function listBotBatchModels(
  input: BotModelListInput,
  providers: ReadonlyArray<ServerProvider>,
): BotModelListResult {
  const offset = input.offset ?? 0;
  const limit = input.limit ?? BOT_MODEL_LIST_PAGE_SIZE / 2;
  const terms = input.query?.toLowerCase().trim().split(/\s+/).filter(Boolean) ?? [];
  const identities = new Map<ServerProvider["instanceId"], ServerProvider>();
  for (const provider of providers) {
    if (!identities.has(provider.instanceId)) identities.set(provider.instanceId, provider);
  }
  const instances = [...identities.values()].sort((a, b) =>
    canonicalOrder(a.instanceId, b.instanceId),
  );
  const entries: Array<BotModelListResult["models"][number]> = [];
  let seen = 0;
  for (const provider of instances) {
    const choices = new Map<string, ServerProvider["models"][number]>();
    for (const model of provider.models) {
      if (!choices.has(model.slug)) choices.set(model.slug, model);
    }
    for (const slug of [...choices.keys()].sort(canonicalOrder)) {
      const searchable = `${provider.instanceId} ${slug}`.toLowerCase();
      if (!terms.every((term) => searchable.includes(term))) continue;
      const model = choices.get(slug)!;
      const candidate = { instanceId: provider.instanceId, model: slug, effort: null };
      const entry = { instanceId: candidate.instanceId, model: slug, allowedEfforts: [] };
      if (!fitsEntry(entry)) continue;
      const modelProvider = { ...provider, models: [model] };
      if (!checkBotBatchModel(candidate, [modelProvider]).ok) continue;
      if (seen++ < offset) continue;
      if (entries.length >= limit) return { models: entries, nextOffset: offset + entries.length };
      const allowedEfforts = [...new Set(listExplicitBotModelEfforts(model))]
        .filter((effort) => fitsEffort(effort) && effort.toLowerCase() !== "default")
        .filter((effort) => checkBotBatchModel({ ...candidate, effort }, [modelProvider]).ok)
        .slice(0, BOT_MODEL_LIST_PAGE_SIZE);
      entries.push({ ...entry, allowedEfforts });
    }
  }
  return { models: entries, nextOffset: null };
}
