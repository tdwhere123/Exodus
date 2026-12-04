import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import { BotId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import { step, workflow } from "../../../src/workflow/definition/workflow.ts";
import { HumanWorkflowStart } from "../../../src/workflow/run/humanWorkflowStart.ts";
import * as WorkflowEngine from "../../../src/workflow/run/WorkflowEngine.ts";
import * as Workflows from "../../../src/workflow/run/Workflows.ts";
import { agent } from "../../../src/workflow/step/workflowAgent.ts";
import {
  type AgentResult,
  type AgentTurn,
  WorkflowAgents,
} from "../../../src/workflow/step/WorkflowAgents.ts";

const bot = BotId.make("bot:human-start");
const otherBot = BotId.make("bot:human-other");
const project = ProjectId.make("project:human-start");
const mainThread = ThreadId.make("thread:human-main");
const now = "2026-11-20T00:00:00.000Z";

const workerJob = workflow(
  "worker-job",
  {
    version: 1,
    payload: Schema.Struct({}),
    agent: { botId: bot, projectId: project, target: { kind: "worker" } },
  },
  () => agent("work", { brief: "Do the work." }),
);

const mainJob = workflow(
  "main-job",
  {
    version: 1,
    payload: Schema.Struct({}),
    agent: { botId: bot, projectId: project, target: { kind: "main", threadId: mainThread } },
  },
  () => step("note", { returns: Schema.Void }, Effect.void),
);

it.effect("a human start authorizes the assigned Worker and does not wake Main", () =>
  Effect.gen(function* () {
    const principal = verifyHumanOperatePrincipal({
      sessionId: "human-workflow-start",
      subject: "owner",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    });
    if (principal === undefined) return yield* Effect.die("Expected a verified human principal");
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "human-workflow-start-",
    });
    const database = Layer.effectDiscard(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA journal_mode = WAL`;
        yield* sql`PRAGMA synchronous = NORMAL`;
      }),
    ).pipe(
      Layer.provideMerge(
        NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") }),
      ),
    );
    yield* Effect.provide(runMigrations(), database);
    const starts: Array<{
      readonly thread: string | undefined;
      readonly botId: string | undefined;
    }> = [];
    const agentStarted = yield* Deferred.make<void>();
    const agents = WorkflowAgents.of({
      start: (input) =>
        Effect.gen(function* () {
          starts.push({ thread: input.thread, botId: input.botId });
          yield* Deferred.succeed(agentStarted, undefined);
          const turn: AgentTurn = { threadId: "worker-thread", turnId: "turn-1" };
          return turn;
        }),
      result: () => {
        const done: AgentResult = { ending: "completed", detail: "", reply: "done" };
        return Effect.succeed(done);
      },
      interrupt: () => Effect.succeed("ended"),
    });
    const engine = WorkflowEngine.layer([workerJob, mainJob]).pipe(
      Layer.provide(Layer.succeed(WorkflowAgents, agents)),
      Layer.provideMerge(database),
      Layer.provide(NodeCrypto.layer),
    );
    const clock = yield* Latch.make(true);
    const human = (responsibleBotId: BotId | null, projectId: ProjectId | null) =>
      Effect.provideService(HumanWorkflowStart, { principal, responsibleBotId, projectId });

    yield* Effect.raceFirst(
      Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const workflows = yield* Workflows.Workflows;
          const woken = yield* workflows
            .start("main-job", {}, { idempotencyKey: "main" })
            .pipe(human(bot, project), Effect.flip);
          expect(woken._tag).toBe("WorkflowInputError");
          expect(woken.message).toContain("Worker target");

          const mismatched = yield* workflows
            .start("worker-job", {}, { idempotencyKey: "mismatch" })
            .pipe(human(otherBot, project), Effect.flip);
          expect(mismatched._tag).toBe("WorkflowInputError");
          expect(mismatched.message).toContain("does not match");

          yield* sql`
              INSERT INTO exodus_bots (
                bot_id, name, identity_color, lifecycle, deletion_barrier_at, version, created_at, updated_at
              ) VALUES (${bot}, 'Worker', 'green', 'active', NULL, 1, ${now}, ${now})
            `;
          const ungranted = yield* workflows
            .start("worker-job", {}, { idempotencyKey: "ungranted" })
            .pipe(human(bot, project), Effect.flip);
          expect(ungranted._tag).toBe("WorkflowInputError");
          expect(ungranted.message).toContain("no active grant");
          expect(starts).toEqual([]);

          yield* sql`
              INSERT INTO exodus_bot_project_grants (
                bot_id, project_id, status, revision, created_at, updated_at
              ) VALUES (${bot}, ${project}, 'active', 1, ${now}, ${now})
            `;
          const started = yield* workflows
            .start("worker-job", {}, { idempotencyKey: "granted" })
            .pipe(human(bot, project));
          expect(started.runId.length).toBeGreaterThan(0);
          yield* Deferred.await(agentStarted).pipe(Effect.timeout("15 seconds"), Effect.orDie);
          expect(starts).toEqual([{ thread: undefined, botId: bot }]);
          expect(starts.some((start) => start.thread === mainThread)).toBe(false);
        }).pipe(Effect.provide(engine)),
      ),
      Effect.forever(Effect.andThen(clock.await, TestClock.adjust("1 second"))),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
