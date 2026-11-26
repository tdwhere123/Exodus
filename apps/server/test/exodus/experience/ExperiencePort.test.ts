import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as Experience from "../../../src/exodus/experience/ExperiencePort.ts";

describe("disabled experience port", () => {
  it("exposes only retrieve and no tools", () => {
    expect(Object.keys(Experience.DisabledExperiencePort)).toEqual(["retrieve"]);
    expect("tools" in Experience.DisabledExperiencePort).toBe(false);
  });

  it.effect("returns disabled without spawning a process, exposing tools, or leaving work", () => {
    const spawned: Array<unknown> = [];
    return Effect.gen(function* () {
      const port = yield* Experience.ExperiencePort;
      const first = yield* port.retrieve({ query: "what happened in the last room" });
      const second = yield* port.retrieve({ query: "anything at all" });
      expect(first).toEqual({ kind: "disabled" });
      expect(second).toEqual({ kind: "disabled" });
      expect(first).not.toEqual({ kind: "retrieved", fragments: [] });
      expect(spawned).toEqual([]);
      expect("tools" in port).toBe(false);
    }).pipe(
      Effect.provide(Experience.layerDisabled),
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
