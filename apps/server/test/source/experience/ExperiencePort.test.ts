import { describe, expect, it } from "@effect/vitest";
import { BotId, ConversationId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as Experience from "../../../src/source/experience/ExperiencePort.ts";

describe("disabled experience port", () => {
  it("exposes only retrieve and no tools", () => {
    expect(Object.keys(Experience.DisabledExperiencePort)).toEqual(["retrieve"]);
    expect("tools" in Experience.DisabledExperiencePort).toBe(false);
  });

  it.effect("returns disabled without spawning a process, exposing tools, or leaving work", () => {
    const spawned: Array<unknown> = [];
    return Effect.gen(function* () {
      const port = yield* Experience.ExperiencePort;
      const scope = {
        botId: BotId.make("bot:experience"),
        conversationId: ConversationId.make("conversation:experience"),
        kind: "main",
        maxFragments: 2,
        maxChars: 1_000,
      } as const;
      const first = yield* port.retrieve({
        ...scope,
        query: "what happened in the last room",
        allowedOwners: [{ kind: "bot_private", botId: scope.botId }],
      });
      expect(yield* Experience.ExperienceRetrievalPolicy).toBe("degrade");
      const second = yield* port.retrieve({ ...scope, query: "anything at all" });
      expect(port).toBe(Experience.DisabledExperiencePort);
      expect(first).toEqual({ kind: "disabled" });
      expect(second).toEqual({ kind: "disabled" });
      expect(first).not.toEqual({ kind: "retrieved", fragments: [] });
      expect(spawned).toEqual([]);
      expect("tools" in port).toBe(false);
    }).pipe(
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make((command) => {
          spawned.push(command);
          return Effect.die("experience retrieval must not spawn a process");
        }),
      ),
    );
  });
});
