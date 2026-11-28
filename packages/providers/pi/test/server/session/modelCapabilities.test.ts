import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { readPiExecutionAdoption } from "../../../src/server/session/modelCapabilities.ts";

it.effect("accepts a valid empty command catalog and rejects malformed adoption evidence", () =>
  Effect.gen(function* () {
    const observe = (commands: unknown) =>
      readPiExecutionAdoption(Effect.void, (request) =>
        Effect.succeed(
          request["type"] === "get_state"
            ? { model: { provider: "local", id: "small" }, thinkingLevel: "off" }
            : { commands },
        ),
      );
    expect((yield* observe([])).skills).toEqual([]);
    expect((yield* Effect.result(observe(null)))._tag).toBe("Failure");
    expect((yield* Effect.result(observe([{ source: "skill" }])))._tag).toBe("Failure");
  }),
);
