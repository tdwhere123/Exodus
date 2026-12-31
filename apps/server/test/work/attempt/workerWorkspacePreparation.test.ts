import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { BotId, ProviderInstanceId, WorkAttemptId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import { ProviderInstanceRegistry } from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import {
  prepareIsolatedWorkerWorkspace,
  type BotModelEvaluator,
} from "../../../src/work/attempt/workerWorkspacePreparation.ts";

const bot = { botId: BotId.make("workspace-owner"), defaultModel: null };
const attemptId = WorkAttemptId.make("workspace-attempt");
const evaluator: BotModelEvaluator = {
  evaluateBotModelReadiness: () => ({
    botId: bot.botId,
    status: "ready",
    reason: null,
    model: { instanceId: ProviderInstanceId.make("pi"), model: "local/model", effort: "off" },
  }),
};
const prepare = (modelEvaluator = evaluator) =>
  prepareIsolatedWorkerWorkspace(attemptId, bot, undefined, modelEvaluator);

const testLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeSqliteClient.layer({ filename: ":memory:" }),
  Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([]) }),
  Layer.mock(ProviderInstanceRegistry)({
    getInstance: () => Effect.succeed({ driverKind: "pi", enabled: true } as never),
  }),
  ServerConfig.layerTest(process.cwd(), { prefix: "worker-workspace-owner-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
);

const setup = Effect.fn("WorkerWorkspaceTest.setup")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const config = yield* ServerConfig;
  // Only the committed-attempt lookup is needed at this filesystem ownership boundary.
  yield* sql`CREATE TABLE exodus_work_attempts (attempt_id TEXT PRIMARY KEY)`;
  const root = path.join(config.stateDir, "exodus-isolated-workers");
  const cwd = path.join(root, attemptId);
  return { fs, sql, root, cwd };
});

it.effect("releases an isolated workspace when model preparation fails", () =>
  Effect.gen(function* () {
    const { fs, cwd } = yield* setup();
    const result = yield* Effect.scoped(
      prepare({
        evaluateBotModelReadiness: () => ({
          botId: bot.botId,
          status: "unready",
          reason: "model_unavailable",
          model: null,
        }),
      }),
    ).pipe(Effect.result);
    expect(result).toEqual(Result.fail({ _tag: "configuration_unavailable" }));
    expect(yield* fs.exists(cwd)).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("does not bind a different model when a concrete Worker selection becomes an alias", () =>
  Effect.gen(function* () {
    const { fs, cwd } = yield* setup();
    const result = yield* Effect.scoped(
      prepareIsolatedWorkerWorkspace(
        attemptId,
        bot,
        { instanceId: ProviderInstanceId.make("pi"), model: "local/retired", effort: "off" },
        evaluator,
      ),
    ).pipe(Effect.result);
    expect(result).toEqual(Result.fail({ _tag: "configuration_unavailable" }));
    expect(yield* fs.exists(cwd)).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("releases a real canonical cwd after admission rolls back", () =>
  Effect.gen(function* () {
    const { fs, sql, cwd } = yield* setup();
    const result = yield* Effect.scoped(
      Effect.gen(function* () {
        const prepared = yield* prepare();
        expect(prepared.cwd).toBe(yield* fs.realPath(cwd));
        expect((yield* fs.stat(prepared.cwd)).type).toBe("Directory");
        expect(prepared.workspaceIdentity).toMatchObject({ trackedRoots: [], extraRoots: [] });
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`INSERT INTO exodus_work_attempts VALUES (${attemptId})`;
            return yield* Effect.fail("permission_denied");
          }),
        );
      }),
    ).pipe(Effect.result);
    expect(result).toEqual(Result.fail("permission_denied"));
    expect(yield* sql`SELECT * FROM exodus_work_attempts`).toEqual([]);
    expect(yield* fs.exists(cwd)).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("retains a committed attempt workspace when its response fails", () =>
  Effect.gen(function* () {
    const { fs, sql, cwd } = yield* setup();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* prepare();
        yield* sql.withTransaction(sql`INSERT INTO exodus_work_attempts VALUES (${attemptId})`);
        return yield* Effect.fail("response_unknown");
      }),
    ).pipe(Effect.result);
    expect(yield* fs.exists(cwd)).toBe(true);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("retains an isolated workspace when committed state cannot be read", () =>
  Effect.gen(function* () {
    const { fs, sql, cwd } = yield* setup();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* prepare();
        yield* sql`DROP TABLE exodus_work_attempts`;
      }),
    );
    expect(yield* fs.exists(cwd)).toBe(true);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("retains files written into an uncommitted workspace", () =>
  Effect.gen(function* () {
    const { fs, cwd } = yield* setup();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* prepare();
        yield* fs.writeFileString(`${cwd}/keep.txt`, "user content");
      }),
    );
    expect(yield* fs.readFileString(`${cwd}/keep.txt`)).toBe("user content");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("does not claim or remove an existing attempt directory", () =>
  Effect.gen(function* () {
    const { fs, cwd } = yield* setup();
    yield* fs.makeDirectory(cwd, { recursive: true });
    const result = yield* Effect.scoped(prepare()).pipe(Effect.result);
    expect(result).toEqual(Result.fail({ _tag: "configuration_unavailable" }));
    expect(yield* fs.exists(cwd)).toBe(true);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("retains a replacement directory at the prepared path", () =>
  Effect.gen(function* () {
    const { fs, cwd } = yield* setup();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* prepare();
        yield* fs.rename(cwd, `${cwd}-original`);
        yield* fs.makeDirectory(cwd);
      }),
    );
    expect(yield* fs.exists(cwd)).toBe(true);
    expect(yield* fs.exists(`${cwd}-original`)).toBe(true);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("releases its empty workspace when admission is interrupted", () =>
  Effect.gen(function* () {
    const { fs, cwd } = yield* setup();
    yield* Effect.scoped(prepare().pipe(Effect.andThen(Effect.interrupt))).pipe(Effect.exit);
    expect(yield* fs.exists(cwd)).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);
