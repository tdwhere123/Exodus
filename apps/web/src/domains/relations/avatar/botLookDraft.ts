import { selectActiveBots } from "@exodus/client-runtime/bot";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  botAppearanceKey,
  formatBotLook,
  normalizeBotLook,
  parseBotLook,
  type BotLook,
} from "@exodus/contracts/bot";
import type { BotId } from "@exodus/contracts/protocol/identity";
import { SELECTABLE_NEIGHBOR_AVATARS, type NeighborAvatarId } from "~/assets/avatars/avatarCatalog";

export interface NeighborPortraitDraft {
  readonly kind: "neighbor";
  readonly id: NeighborAvatarId;
  readonly style?: Omit<BotLook, "id">;
}

export function draftFromLook(look: BotLook): NeighborPortraitDraft {
  const { id, ...style } = normalizeBotLook(look);
  return { kind: "neighbor", id, style };
}

export function lookFromDraft({ id, style }: NeighborPortraitDraft): BotLook {
  return normalizeBotLook(style ? { id, ...style } : parseBotLook(id)!);
}

/** Selecting a new character preserves an explicit wardrobe choice, not the previous
 * sitter's implicit default. Each illustration has its own natural starting outfit. */
export function retargetBotLook(look: BotLook, id: NeighborAvatarId): BotLook {
  const current = normalizeBotLook(look);
  if (id === current.id) return current;
  const previousDefault = normalizeBotLook(parseBotLook(current.id)!);
  const nextDefault = normalizeBotLook(parseBotLook(id)!);
  return normalizeBotLook({
    ...current,
    id,
    outfit: current.outfit === previousDefault.outfit ? nextDefault.outfit : current.outfit,
  });
}

export function occupiedBotLooks(
  state: DomainProjectionState,
  except?: BotId,
): ReadonlySet<string> {
  const occupied = new Set<string>();
  for (const bot of selectActiveBots(state)) {
    if (bot.botId === except) continue;
    const key = botAppearanceKey(bot.avatar);
    if (key) occupied.add(key);
  }
  return occupied;
}

export function isLookTaken(look: BotLook, occupied?: ReadonlySet<string>): boolean {
  return occupied?.has(botAppearanceKey(formatBotLook({ ...look, habit: 0 })) ?? "") ?? false;
}

export function initialPortrait(
  occupied?: ReadonlySet<string>,
  preferred: NeighborAvatarId = SELECTABLE_NEIGHBOR_AVATARS[0]!.id,
): NeighborPortraitDraft {
  if (!occupied?.has(preferred)) return { kind: "neighbor", id: preferred };
  const firstFree = SELECTABLE_NEIGHBOR_AVATARS.find(({ id }) => !occupied.has(id));
  return { kind: "neighbor", id: firstFree?.id ?? preferred };
}
