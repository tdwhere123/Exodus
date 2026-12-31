import {
  botAppearanceKey,
  formatBotLook,
  normalizeBotLook,
  parseBotLook,
} from "@exodus/contracts/bot";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Retire the pre-release reserve portraits once. Never rewrite custom image URLs,
// other characters, Bot identity, conversations, or receipts.
function replacementId(avatar: string) {
  const token = avatar.trim().toLowerCase();
  const id =
    /^(lan|hugo)$/.exec(token)?.[1] ??
    /^look1:(lan|hugo):[0-9a-z]{7}$/.exec(token)?.[1] ??
    /^look[23]:(lan|hugo):[0-9a-z]{11}$/.exec(token)?.[1];
  return id === "lan" ? "nila" : id === "hugo" ? "ellis" : null;
}

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ bot_id: string; avatar: string; lifecycle: string }>`
    SELECT bot_id, avatar, lifecycle FROM exodus_bots WHERE avatar IS NOT NULL
    ORDER BY created_at, bot_id`;
  const occupied = new Set(
    rows
      .filter((row) => row.lifecycle === "active" && !replacementId(row.avatar))
      .map((row) => botAppearanceKey(row.avatar))
      .filter((key) => key !== null),
  );
  for (const row of rows) {
    const id = replacementId(row.avatar);
    if (!id) continue;
    const base = normalizeBotLook(parseBotLook(id)!);
    const outfits = [
      base.outfit,
      ...[19, 20, 21, 22, 23].filter((outfit) => outfit !== base.outfit),
    ];
    const candidates = [0, 1, 2].flatMap((skin) =>
      [0, 5, 7, 8, 11, 12].flatMap((color) =>
        outfits.map((outfit) => formatBotLook({ ...base, outfit, skin, color })),
      ),
    );
    // If every replacement is occupied, clear only the optional portrait. The
    // Bot remains usable and the normal name-initial avatar offers a fallback.
    const avatar =
      candidates.find((candidate) => row.lifecycle !== "active" || !occupied.has(candidate)) ??
      null;
    if (row.lifecycle === "active" && avatar) occupied.add(avatar);
    yield* sql`UPDATE exodus_bots SET avatar = ${avatar} WHERE bot_id = ${row.bot_id}`;
  }
});
