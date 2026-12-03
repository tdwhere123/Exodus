import { ProjectId } from "@exodus/contracts/protocol/identity";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { createSubscriptionInTx } from "../../../src/observation/truth/observationStore.ts";
import { makeWorkflowWaitCollector } from "../../../src/composition/runtime/workflowWaitCollector.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { unavailable } from "../../../src/workflow/observation/WorkflowForge.ts";
import {
  WorkflowStore,
  layer as workflowStoreLayer,
} from "../../../src/workflow/run/WorkflowStore.ts";
import { pullRequestWaitSubscriptionId } from "../../../src/workflow/observation/pullRequestFeedWait.ts";

const services = Layer.merge(workflowStoreLayer, Layer.mock(ProjectService)({})).pipe(
  Layer.provideMerge(Sqlite.layerMemory),
);

it.effect.each(["active", "paused", "deleted", "wrong project"] as const)(
  "reads the forge only for an active pull request wait subscription (%s)",
  (scenario) =>
    Effect.gen(function* () {
      const store = yield* WorkflowStore;
      const runId = "waiting-run";
      const name = "checks";
      const projectId = ProjectId.make("watch-project");
      const host = "github.com";
      const repository = "owner/repo";
      const number = 42;
      const at = "2026-11-26T00:00:00.000Z";
      yield* store.runStarted({
        runId,
        workflow: "verify",
        version: 1,
        engineTag: "verify@1",
        idempotencyKey: "run",
        input: {},
      });
      yield* store.waitOpened({
        runId,
        name,
        workflow: "verify",
        key: undefined,
        token: "wait-token",
        schemaJson: "{}",
        requestJson: null,
        deadline: null,
        watchJson: JSON.stringify({
          kind: "pullRequest",
          until: "checks",
          pullRequest: {
            projectId,
            host,
            repository,
            number,
          },
        }),
      });
      yield* store.runStatus(runId, "waiting", null);
      const owner = scenario === "wrong project" ? ProjectId.make("other-project") : projectId;
      yield* createSubscriptionInTx({
        subscriptionId: pullRequestWaitSubscriptionId(runId, name),
        sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.pullRequest,
        targetKey: `https://${host}/${repository}/pull/${number}`,
        credentialScopeKey: owner,
        filterDigest: "workflow-wait",
        ownerKind: "project",
        ownerId: owner,
        projectId: owner,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: scenario === "wrong project" ? "active" : scenario,
        createdAt: at,
        updatedAt: at,
      });
      let forgeReads = 0;
      const collect = makeWorkflowWaitCollector({
        ...unavailable,
        pullRequests: {
          ...unavailable.pullRequests,
          read: (address) => {
            forgeReads += 1;
            return unavailable.pullRequests.read(address);
          },
        },
      });
      yield* collect();
      assert.equal(forgeReads, scenario === "active" ? 1 : 0);
    }).pipe(Effect.provide(services)),
);

it.effect("uses the earliest per-watch deadline when another wait joins mid-interval", () =>
  Effect.gen(function* () {
    const store = yield* WorkflowStore;
    const projectId = ProjectId.make("staggered-project");
    const begin = (runId: string, number: number) =>
      Effect.gen(function* () {
        yield* store.runStarted({
          runId,
          workflow: "verify",
          version: 1,
          engineTag: "verify@1",
          idempotencyKey: runId,
          input: {},
        });
        yield* store.waitOpened({
          runId,
          name: "checks",
          workflow: "verify",
          key: undefined,
          token: runId,
          schemaJson: "{}",
          requestJson: null,
          deadline: null,
          watchJson: JSON.stringify({
            kind: "pullRequest",
            until: "checks",
            pullRequest: { projectId, host: "github.com", repository: "owner/repo", number },
          }),
        });
        yield* store.runStatus(runId, "waiting", null);
      });
    let reads = 0;
    const collect = makeWorkflowWaitCollector({
      ...unavailable,
      pullRequests: {
        ...unavailable.pullRequests,
        read: (address) => {
          reads++;
          return unavailable.pullRequests.read(address);
        },
      },
    });

    const now = Date.parse("2026-11-26T00:00:00Z");
    yield* TestClock.setTime(now);
    yield* begin("first", 42);
    assert.equal(yield* collect(), now + 60_000);
    assert.equal(reads, 1);
    yield* TestClock.adjust(45_000);
    yield* begin("second", 43);
    assert.equal(yield* collect(), now + 60_000);
    assert.equal(reads, 2);
    yield* TestClock.adjust(15_000);
    assert.equal(yield* collect(), now + 105_000);
    assert.equal(reads, 3);
  }).pipe(Effect.provide(services)),
);
