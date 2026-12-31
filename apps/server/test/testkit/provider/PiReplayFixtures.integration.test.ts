import { assert, describe, it } from "@effect/vitest";

import { ORCHESTRATOR_REPLAY_FIXTURES } from "./replays/index.ts";
import { PiOrchestratorReplayHarness } from "./PiAdapterV2.testkit.ts";
import { itRunsReplayFixtures, runReplayFixture } from "./ProviderReplayFixtures.ts";

describe("Pi replay fixtures", () => {
  itRunsReplayFixtures("pi", (input) =>
    runReplayFixture({ ...input, harness: PiOrchestratorReplayHarness }),
  );
});

it.effect.each([
  { name: "simple", first: ["fi"], final: ["fixture simple ok"] },
  {
    name: "provider_thread_resume",
    first: ["provider thread resume fixture", "provider thread resume"],
    final: [
      "provider thread resume fixture first turn complete",
      "provider thread resume fixture first turn complete\nprovider thread resume fixture second turn complete",
    ],
  },
])(
  "commits first and final Pi text snapshots for each $name replay message",
  ({ name, first, final }) => {
    const fixture = ORCHESTRATOR_REPLAY_FIXTURES.find((item) => item.name === name)!;
    const driver = fixture.providers[0]!;
    return runReplayFixture({
      fixtureName: fixture.name,
      buildInput: fixture.buildInput,
      driver: {
        ...driver,
        assertOutput(result, transcript) {
          driver.assertOutput(result, transcript);
          const messages = Map.groupBy(
            result.domainEvents.flatMap((event) =>
              event.type === "message.updated" && event.payload.role === "assistant"
                ? [event.payload]
                : [],
            ),
            (message) => message.id,
          );
          assert.deepEqual(
            [...messages.values()].map(([head]) => head?.streaming && head.text),
            first,
          );
          assert.deepEqual(
            [...messages.values()].map((snapshots) => {
              const tail = snapshots.at(-1);
              return tail && !tail.streaming && tail.text;
            }),
            final,
          );
        },
      },
      responseStreamingMode: "continuous",
      harness: PiOrchestratorReplayHarness,
    });
  },
);
