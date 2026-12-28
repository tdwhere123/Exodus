import { parseBotLook, type BotLook } from "@exodus/contracts/bot";

import { getNeighborAvatarById, NEIGHBOR_AVATARS } from "./avatarCatalog";
import { hasPastime } from "./portraitDetails";

const artwork = import.meta.glob<string>("./turns/**/*.{webp,webm}", {
  eager: true,
  query: "?url",
  import: "default",
});

export function portraitMedia(look: BotLook, solo: boolean) {
  const path = `./turns/${hasPastime(look) ? "daily/" : solo ? "solo/" : ""}${look.id}`;
  return { still: artwork[`${path}.webp`]!, motion: artwork[`${path}.webm`]! };
}

const bySource = new Map(
  NEIGHBOR_AVATARS.flatMap(({ id, headshot, halfBody }) => [
    [headshot.src, id] as const,
    [halfBody.src, id] as const,
  ]),
);

// Projections may carry a Bot identifier, a saved appearance, or the URL
// of a catalog painting. Never interpret an uploaded image's fragment as a look.
export function resolveBotPortrait(
  source: string | null | undefined,
  variant: "headshot" | "half-body",
) {
  const value = source?.trim();
  if (!value) return undefined;
  const hash = value.lastIndexOf("#");
  const id = bySource.get(hash < 0 ? value : value.slice(0, hash));
  if (hash >= 0 && !id) return undefined;
  const token = hash < 0 ? (id ?? value) : value.slice(hash + 1);
  const look = parseBotLook(token);
  if (!look || (id && id !== look.id)) return undefined;
  const entry = getNeighborAvatarById(token)!;
  return {
    src: (variant === "headshot" ? entry.headshot : entry.halfBody).src,
    look,
    customized: token.toLowerCase() !== look.id,
  };
}
