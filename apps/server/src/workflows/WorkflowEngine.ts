// The workflow service on Effect's workflow engine. Loaded only when workflows are enabled: the
// engine's modules are not worth their load time on a server that registers none.
import * as Cause from "effect/Cause";
import {
  ClusterWorkflowEngine,
  EntityAddress,
  EntityId,
  EntityType,
  MessageStorage,
  Sharding,
  SingleRunner,
} from "effect/cluster";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import { DurableDeferred, WorkflowEngine } from "effect/workflow";

import { AuthorizedObservationWorkflow } from "../exodus/observation/observationExecution.ts";
import { checkOutput, rejectionText } from "../orchestration-v2/policy/messages/runOutput.ts";
import { isMissedFixedTimeRun } from "../scheduledTasks/Schedule.ts";
import { constantTimeEquals } from "../scheduledTasks/webhookVerification.ts";
import {
  END_STEP,
  type EngineWorkflow,
  engineTag,
  engineWorkflow,
  layerDefinition,
  text,
  wakeOf,
  type Woke,
  type WorkflowDefinition,
} from "./workflow.ts";
import { issueReference, noteFor, stepReferences } from "./runReferences.ts";
import {
  EngineLink,
  forStep,
  KeyValues,
  layerEngineLink,
  layerKeyValues,
  layerRunAgents,
  makeTriggerAccounting,
  scheduleCursorCoverage,
} from "./stepServices.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";
import {
  type Issue,
  isSettled,
  type PullRequest,
  type PullRequestAddress,
  type PullRequestWatch,
  pullRequestReferenceOf,
  standingOf,
  unavailable,
  WorkflowForge,
} from "./WorkflowForge.ts";
import {
  analyzeOpenedPoll,
  hookId as hookIdOf,
  initialOpenedCursorCoverage,
  readFromStore,
  WorkflowInputError,
  WorkflowNotRegisteredError,
  WorkflowRunNotFoundError,
  Workflows,
} from "./Workflows.ts";
import * as WorkflowStore from "./WorkflowStore.ts";

const SWEEP_EVERY = Duration.seconds(15);
const LOOK_EVERY = Duration.minutes(1);
const LOOK_AT_MOST = 100;
const DEFAULT_SIGNAL_TTL = Duration.days(7);
const RESUME_LOOK_EVERY = Duration.millis(25);
const RESUME_LOOKS = 80;
const END_TRIES = 5;
// How long a cancelled run's cleanup rests after each failed try before the sweep tries again.
const END_AFTER = ["5 minutes", "20 minutes", "80 minutes", "5 hours"] as const;
// An ended run's engine journal only answers replays that will not come; the run's own rows stay.
const PRUNE_AFTER = Duration.hours(1);
const PRUNE_BATCH = 100;
// Delivery ids that common senders put on a request and keep when they send it again.
const DELIVERY_HEADERS = [
  "x-github-delivery",
  "x-gitea-delivery",
  "x-gitlab-event-uuid",
  "linear-delivery",
  "webhook-id",
  "idempotency-key",
];
const CANCEL_WAITS = Duration.seconds(30);
// Times of day are the server's own, as they are for scheduled tasks.
const localNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);

const make = Effect.fn("WorkflowEngine.make")(function* (
  registered: ReadonlyArray<readonly [WorkflowDefinition, EngineWorkflow]>,
) {
  const store = yield* WorkflowStore.WorkflowStore;
  const sql = yield* SqlClient.SqlClient;
  const keyValues = yield* KeyValues;
  const link = yield* EngineLink;
  const trackers = Option.getOrElse(yield* Effect.serviceOption(WorkflowForge), () => unavailable);
  const messages = yield* Effect.serviceOption(MessageStorage.MessageStorage);
  const sharding = yield* Effect.serviceOption(Sharding.Sharding);
  // The engine reads its own tables as BigInts. The rest of the server's queries must not.
  const plain =
    <Args extends ReadonlyArray<unknown>, A, E>(call: (...args: Args) => Effect.Effect<A, E>) =>
    (...args: Args) =>
      call(...args).pipe(Effect.provideService(SqlClient.SafeIntegers, false));
  const forge = WorkflowForge.of({
    issues: {
      list: plain(trackers.issues.list),
      read: plain(trackers.issues.read),
      comment: plain(trackers.issues.comment),
      setState: plain(trackers.issues.setState),
      create: plain(trackers.issues.create),
    },
    pullRequests: {
      list: plain(trackers.pullRequests.list),
      read: plain(trackers.pullRequests.read),
      comment: plain(trackers.pullRequests.comment),
      act: plain(trackers.pullRequests.act),
    },
  });
  const scope = yield* Scope.Scope;
  const agents = yield* WorkflowAgents;
  const stopTurn = plain(agents.interrupt);
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const context = yield* Effect.context<WorkflowEngine.WorkflowEngine>();
  // The engine keeps 64-bit ids, which this SQLite client only reads when asked for BigInts.
  const withEngine = <A, E>(effect: Effect.Effect<A, E, WorkflowEngine.WorkflowEngine>) =>
    effect.pipe(
      Effect.provideContext(context),
      Effect.provideService(SqlClient.SafeIntegers, true),
    );
  const byTag = new Map(registered.map(([, engine]) => [engine._tag, engine] as const));
  const definitionByTag = new Map(
    registered.map(([definition]) => [engineTag(definition), definition] as const),
  );
  const observations = yield* makeTriggerAccounting(store, definitionByTag);
  const observationError = (error: unknown) =>
    new WorkflowInputError({ problem: `Could not account for workflow trigger: ${text(error)}` });
  const latest = (name: string) =>
    registered
      .filter(([definition]) => definition.name === name)
      .toSorted(([left], [right]) => right.version - left.version)[0];

  /** When the sweep resumes a paused run; undefined once it has used up its tries. */
  const resumesAt = (row: WorkflowStore.RunRow) => {
    if (row.status !== "paused" || Number(row.held) === 1) return undefined;
    const rest = definitionByTag.get(row.engine_tag)?.resumeAfter[Number(row.pauses) - 1];
    return rest === undefined
      ? undefined
      : DateTime.addDuration(DateTime.makeUnsafe(row.updated_at), Duration.fromInputUnsafe(rest));
  };
  const requireRun = Effect.fn("WorkflowEngine.requireRun")(function* (runId: string) {
    const row = yield* store.run(runId);
    if (row === undefined) return yield* new WorkflowRunNotFoundError({ runId });
    return row;
  });
  const send = (wait: WorkflowStore.WaitRow, value: typeof Woke.Type) =>
    withEngine(
      DurableDeferred.succeed(wakeOf(wait.name), {
        token: wait.token as DurableDeferred.Token,
        value,
      }),
    );
  // Runs being resumed now: until the engine has them, the sweep must not take them for paused.
  const resuming = new Set<string>();
  // The engine would replay a paused run for the wake and run its failed step again unasked. The
  // claim keeps the value, and the resume sends it.
  const wake = Effect.fnUntraced(function* (wait: WorkflowStore.WaitRow, value: typeof Woke.Type) {
    if (resuming.has(wait.run_id) || (yield* store.run(wait.run_id))?.status === "paused") return;
    yield* send(wait, value);
  });

  const automationAncestry = Effect.fn("WorkflowEngine.automationAncestry")(function* (parent: string) {
    return yield* sql<{
      workflow: string;
      depth: number | bigint;
      rootRunId: string;
      deliveryId: string | null;
      idempotencyKey: string;
    }>`
      WITH RECURSIVE lineage(run_id, workflow, parent_run_id, idempotency_key, depth) AS (
        SELECT run_id, workflow, parent_run_id, idempotency_key, 1 FROM workflow_runs WHERE run_id = ${parent}
        UNION ALL
        SELECT run.run_id, run.workflow, run.parent_run_id, run.idempotency_key, lineage.depth + 1
        FROM workflow_runs AS run JOIN lineage ON run.run_id = lineage.parent_run_id
        WHERE lineage.depth < 32
      )
      SELECT lineage.workflow, lineage.depth, lineage.run_id AS rootRunId, lineage.idempotency_key AS idempotencyKey,
        delivery.delivery_id AS deliveryId
      FROM lineage LEFT JOIN exodus_observation_deliveries AS delivery
        ON delivery.channel = 'deterministic_execution' AND delivery.execution_ref = lineage.run_id
      ORDER BY lineage.depth DESC
    `;
  });

  const checkChildStartInTx = Effect.fn("WorkflowEngine.checkChildStart")(function* (
    parent: string,
    definition: WorkflowDefinition,
  ) {
    const ancestry = yield* automationAncestry(parent);
    const root = ancestry[0];
    const refused = new WorkflowInputError({ problem: "The workflow child exceeds its causal authority." });
    if (root === undefined || Number(root.depth) >= 32 ||
        ancestry.some((ancestor) => ancestor.workflow === definition.name))
      return yield* refused;
    if (root.deliveryId === null) {
      if (root.idempotencyKey.startsWith("observation:")) return yield* refused;
      return;
    }
    const [allowed] = yield* sql`
      WITH RECURSIVE descendants(run_id) AS (
        SELECT ${root.rootRunId}
        UNION
        SELECT run.run_id FROM workflow_runs AS run JOIN descendants AS parent ON run.parent_run_id = parent.run_id
      )
      SELECT 1 FROM exodus_observation_deliveries AS delivery
      JOIN exodus_automation_grants AS grant ON grant.grant_id = delivery.grant_id
      WHERE delivery.delivery_id = ${root.deliveryId}
        AND grant.revoked_at IS NULL AND grant.revision = delivery.grant_revision
        AND json_extract(delivery.sealed_action_json, '$.causalDepth') + ${Number(root.depth)}
          <= json_extract(grant.ceiling_json, '$.maxDepth')
        AND (SELECT count(*) FROM descendants) < json_extract(grant.ceiling_json, '$.maxFanOut')
        AND EXISTS (SELECT 1 FROM json_each(grant.ceiling_json, '$.allowedActions') AS action
          WHERE json_extract(action.value, '$.executorKind') = 'deterministic_workflow'
            AND json_extract(action.value, '$.workflowName') = ${definition.name}
            AND json_extract(action.value, '$.workflowVersion') = ${definition.version})
    `;
    if (allowed === undefined || definition.agent !== undefined) return yield* refused;
  });

  const start = Effect.fn("Workflows.start")(function* (
    ...[name, input, options]: Parameters<Workflows["Service"]["start"]>
  ) {
    const authorization = yield* AuthorizedObservationWorkflow;
    const admit = authorization?.name === name && authorization.version === options.version &&
      authorization.key === options.idempotencyKey ? authorization.claimInTx : undefined;
    const admitting = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      (admit === undefined && options.parent === undefined ? effect : sql.withTransaction(effect)).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.provideService(SqlClient.SafeIntegers, false),
        Effect.mapError(observationError),
      );
    // A parent written against one version of a child must not get another one's payload.
    const found =
      options.version === undefined
        ? latest(name)
        : registered.find(
            ([candidate]) => candidate.name === name && candidate.version === options.version,
          );
    if (found === undefined) {
      return yield* new WorkflowNotRegisteredError({
        workflow: name,
        ...(options.version === undefined ? {} : { version: options.version }),
      });
    }
    const [definition, engine] = found;
    if (definition.agent?.target.kind === "main") {
      return yield* new WorkflowInputError({
        problem: `Migration required for workflow ${name}@${definition.version}, agent steps. Select an authorized Worker target.`,
      });
    }
    if (admit !== undefined && definition.agent !== undefined) {
      return yield* new WorkflowInputError({
        problem: `Workflow ${name}@${definition.version} is assigned to a Bot and cannot run as a deterministic action.`,
      });
    }
    // A key is one run of the workflow: the engine's own id also counts the version, so a
    // start after a new version would otherwise begin the same work again.
    const checkParent = Effect.fnUntraced(function* (earlier: WorkflowStore.RunRow) {
      if (
        options.parent !== undefined &&
        (earlier.parent_run_id !== options.parent.runId ||
          earlier.parent_wait !== options.parent.wait)
      ) {
        return yield* new WorkflowInputError({
          problem: `Run ${earlier.run_id} of ${name} was started by something else under this key. Give this child run a key of its own.`,
        });
      }
    });
    const other = Effect.fnUntraced(function* (earlier: WorkflowStore.RunRow) {
      yield* checkParent(earlier);
      if (admit !== undefined) yield* admitting(admit(earlier.run_id));
      // A start cut off between its row and the engine left a run nothing executes. Executing
      // one the engine has is a no-op.
      const its = byTag.get(earlier.engine_tag);
      if (earlier.ended_at === null && its !== undefined && earlier.input_json !== null) {
        yield* withEngine(
          its.execute(
            {
              idempotencyKey: earlier.idempotency_key,
              input: WorkflowStore.jsonValue(earlier.input_json),
            },
            { discard: true },
          ),
        );
      }
      return { runId: earlier.run_id };
    });
    const earlier = yield* store.runByKey(name, options.idempotencyKey);
    // An ended run's journal may be pruned, so executing it again would start the work over.
    if (
      earlier !== undefined &&
      (earlier.engine_tag !== engineTag(definition) || earlier.ended_at !== null)
    ) {
      return yield* other(earlier);
    }
    const payloadCodec = Schema.toCodecJson(definition.payload);
    const encode = Schema.encodeUnknownEffect(payloadCodec);
    const encoded = yield* encode(input).pipe(
      Effect.mapError(
        (error) =>
          new WorkflowInputError({
            problem: `The payload does not fit workflow ${name}: ${text(error)}`,
          }),
      ),
    );
    const payload = { idempotencyKey: options.idempotencyKey, input: encoded as Schema.Json };
    // The row is written first, with who waits for it: the run's own first step writes the same
    // row without that, and whichever write lands first is the one that stays.
    const runId = yield* engine.executionId(payload);
    const holder = yield* admitting(
      Effect.gen(function* () {
        const previous = yield* store.runByKey(name, options.idempotencyKey);
        if (previous === undefined && options.parent !== undefined) {
          yield* checkChildStartInTx(options.parent.runId, definition);
        }
        yield* store.runStarted({
          runId,
          workflow: definition.name,
          version: definition.version,
          engineTag: engineTag(definition),
          idempotencyKey: options.idempotencyKey,
          input: payload.input,
          parent: options.parent,
        });
        // The key is unique, including when another version starts it.
        const holder = yield* store.runByKey(name, options.idempotencyKey);
        if (admit !== undefined && holder?.run_id === runId) yield* admit(runId);
        return holder;
      }),
    );
    if (holder !== undefined && holder.run_id !== runId) return yield* other(holder);
    if (holder !== undefined) yield* checkParent(holder);
    yield* withEngine(engine.execute(payload, { discard: true }));
    return { runId };
  });

  const latestDefinitions = [...new Set(registered.map(([definition]) => definition.name))].map(
    (name) => latest(name)![0],
  );
  // A schedule taken out and put back is new again: its first run is one interval away.
  yield* store.triggersKeep(
    latestDefinitions.flatMap((definition) =>
      definition.triggers.flatMap((trigger) =>
        trigger.kind === "webhook" ? [] : [`${definition.name}/${trigger.id}`],
      ),
    ),
  );
  /** Start what each schedule is due for, once, however long ago that was. */
  const fireSchedules = Effect.gen(function* () {
    const now = yield* localNow;
    for (const definition of latestDefinitions) {
      for (const trigger of definition.triggers) {
        if (trigger.kind !== "schedule") continue;
        const id = `${definition.name}/${trigger.id}`;
        const due = yield* store.triggerNext(id);
        const missedFixed =
          due !== undefined &&
          isMissedFixedTimeRun(trigger.schedule, DateTime.makeUnsafe(due), now);
        if (due !== undefined && DateTime.isLessThan(now, DateTime.makeUnsafe(due))) continue;
        const cursor = scheduleCursorCoverage(trigger.schedule, now, due, missedFixed);
        if (cursor !== undefined) {
          const recorded = yield* observations.recordPolled(
            definition.name,
            trigger,
            cursor.coverage,
            due === undefined
              ? undefined
              : {
                  key: due,
                  occurredAt: due,
                  title: "Workflow schedule due",
                  payload: { scheduledAt: due },
                },
          );
          if (!recorded) continue;
        }
        if (due !== undefined) {
          if (!missedFixed) {
            // The key is the time it was due, so a crash before the next line starts no second run.
            const started = yield* start(
              definition.name,
              { scheduledAt: due },
              { idempotencyKey: `trigger:${id}:${due}` },
            ).pipe(
              Effect.as(true),
              Effect.catch((error) =>
                Effect.as(
                  Effect.logWarning("A scheduled workflow run did not start", {
                    trigger: id,
                    error,
                  }),
                  false,
                ),
              ),
            );
            // Not moved past a time it has not started: the next sweep tries that one again.
            if (!started) continue;
          }
        }
        if (cursor !== undefined) yield* store.triggerSet(id, cursor.nextUtc, cursor.coverage);
      }
    }
  }).pipe(Effect.withSpan("Workflows.fireSchedules"));

  // Trackers and hosts count requests, and nothing here is in that much of a hurry.
  const lookedAt = new Map<string, number>();
  // Said once per engine: the same item is in every look until newer ones push it out.
  const turnedDown = new Set<string>();
  const millisOf = (at: string) =>
    Option.match(DateTime.make(at), { onNone: () => undefined, onSome: DateTime.toEpochMillis });
  /**
   * Start a run for each issue or pull request opened since the trigger last looked. The first
   * look only notes the time, so a workflow never starts on everything that was already there.
   */
  const fireOpened = Effect.gen(function* () {
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    for (const definition of latestDefinitions) {
      for (const trigger of definition.triggers) {
        if (trigger.kind !== "issues" && trigger.kind !== "pullRequests") continue;
        const id = `${definition.name}/${trigger.id}`;
        const since = yield* store.triggerNext(id);
        const at = DateTime.toEpochMillis(now);
        if (since === undefined) {
          lookedAt.set(id, at);
          const coverage = initialOpenedCursorCoverage(nowIso);
          if (!(yield* observations.recordPolled(definition.name, trigger, coverage))) continue;
          yield* store.triggerSet(id, nowIso, coverage);
          continue;
        }
        const last = lookedAt.get(id);
        if (last !== undefined && at - last < Duration.toMillis(LOOK_EVERY)) continue;
        lookedAt.set(id, at);
        const found =
          trigger.kind === "issues"
            ? forge.issues.list({
                project: trigger.project,
                // Closed ones too: an item can open and close between two looks.
                state: "all",
                sort: "created",
                limit: LOOK_AT_MOST,
                labels: trigger.labels,
                query: trigger.query,
              })
            : forge.pullRequests.list({
                project: trigger.project,
                state: "all",
                limit: LOOK_AT_MOST,
                query: trigger.query,
              });
        const sinceMillis = millisOf(since) ?? at;
        yield* found.pipe(
          Effect.flatMap(
            Effect.fnUntraced(function* (entries: ReadonlyArray<Issue | PullRequest>) {
              const analysis = analyzeOpenedPoll(entries, since, sinceMillis, nowIso, LOOK_AT_MOST);
              if (analysis.saturated) {
                yield* Effect.logWarning(
                  "More new items than one look reads; older ones among them start no run",
                  { trigger: id, read: entries.length },
                );
              }
              if (analysis.fresh.length === 0) {
                yield* observations.record(definition.name, trigger, analysis.emptyCoverage);
                yield* store.triggerSet(id, since, analysis.emptyCoverage);
                return;
              }
              for (const { entry, created } of analysis.fresh) {
                // The key is the address, so an issue seen twice is still one run. One the
                // workflow turns down is passed over, so it does not hold back the ones after it.
                const key = `trigger:${id}:${entry.url}`;
                const createdIso = DateTime.formatIso(DateTime.makeUnsafe(created));
                const coverage = analysis.coverageFor(createdIso);
                yield* observations.record(definition.name, trigger, coverage, {
                  key,
                  occurredAt: createdIso,
                  title: typeof entry.title === "string" ? entry.title : "",
                  payload: { url: entry.url },
                });
                if (
                  !turnedDown.has(key) &&
                  (yield* store.runByKey(definition.name, key)) === undefined
                ) {
                  yield* start(definition.name, entry, { idempotencyKey: key }).pipe(
                    // What started the run is the first thing it touched.
                    Effect.flatMap(({ runId }) =>
                      noteFor(
                        store,
                        runId,
                        null,
                        "tracker" in entry
                          ? issueReference(entry, entry)
                          : pullRequestReferenceOf(entry, entry),
                      ),
                    ),
                    Effect.catchTags({
                      WorkflowInputError: (error) =>
                        Effect.andThen(
                          Effect.sync(() => turnedDown.add(key)),
                          Effect.logWarning("A workflow turned down an item it was started on", {
                            trigger: id,
                            item: entry.url,
                            error,
                          }),
                        ),
                    }),
                  );
                }
                yield* store.triggerSet(id, createdIso, coverage);
              }
            }),
          ),
          Effect.catch((error) =>
            Effect.logWarning("A workflow could not look for new work", { trigger: id, error }),
          ),
        );
      }
    }
  }).pipe(Effect.withSpan("Workflows.fireOpened"));

  const noChecksSince = new Map<string, number>();
  /** End each wait on a pull request that has got where the wait wanted it. */
  const fireWatches = Effect.gen(function* () {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    for (const wait of yield* store.watches) {
      const id = `watch:${wait.run_id}/${wait.name}`;
      const last = lookedAt.get(id);
      if (last !== undefined && now - last < Duration.toMillis(LOOK_EVERY)) continue;
      lookedAt.set(id, now);
      const watch = WorkflowStore.jsonValue(
        wait.watch_json ?? "null",
      ) as unknown as PullRequestWatch;
      yield* forge.pullRequests.read(watch.pullRequest as PullRequestAddress).pipe(
        // Each look keeps where the pull request stands on the wait's own step.
        Effect.provideContext(stepReferences(store, wait.run_id, wait.name)),
        Effect.flatMap(
          Effect.fnUntraced(function* (detail) {
            const standing = standingOf(detail);
            // How long the host has listed no checks, not how long the wait is open: a push can
            // clear the list for a moment in the middle of a long wait.
            if (standing.checks !== "none") noChecksSince.delete(id);
            else if (!noChecksSince.has(id)) noChecksSince.set(id, now);
            const without = now - (noChecksSince.get(id) ?? now);
            if (!isSettled(watch.until, standing, without)) return;
            const woke = { expired: false, value: standing };
            if (!(yield* store.waitSignalled(wait.run_id, wait.name, woke))) return;
            lookedAt.delete(id);
            noChecksSince.delete(id);
            yield* wake(wait, woke);
          }),
        ),
        // The wait's own timeout is what ends a wait on something that cannot be read.
        Effect.catch((error) =>
          Effect.logWarning("A workflow could not look at a pull request", { wait: id, error }),
        ),
      );
    }
  }).pipe(Effect.withSpan("Workflows.fireWatches"));

  const hooks = yield* Effect.forEach(
    latestDefinitions.flatMap((definition) =>
      definition.triggers.flatMap((trigger) =>
        trigger.kind === "webhook" ? [{ definition, trigger }] : [],
      ),
    ),
    Effect.fnUntraced(function* ({ definition, trigger }) {
      const hookId = hookIdOf(definition.name, trigger.name);
      const token = yield* store.hookToken(hookId, yield* random.uuidV4());
      return {
        hookId,
        token,
        trigger,
        workflow: definition.name,
        name: trigger.name,
        path: `/api/hooks/${encodeURIComponent(hookId)}/${token}`,
      };
    }),
  );
  const deliver: Workflows["Service"]["deliver"] = Effect.fn("Workflows.deliver")(
    function* (delivery) {
      const hook = hooks.find((candidate) => candidate.hookId === delivery.hookId);
      // A wrong token reads the same as an unknown hook, so the URL does not say which exist.
      const known =
        hook !== undefined &&
        (yield* constantTimeEquals(delivery.token, hook.token).pipe(
          Effect.provideService(Digest.Digest, digest),
          Effect.orElseSucceed(() => false),
        ));
      if (!known) return Option.none();
      const authored = yield* Effect.try({
        try: () => hook.trigger.key?.(delivery.request),
        catch: (error) =>
          new WorkflowInputError({
            problem: `The key of hook ${hook.name} could not be read from the request: ${text(error)}`,
          }),
      });
      // A sender's own delivery id is kept on its retry, so the retry is the same run.
      const sent = DELIVERY_HEADERS.find((header) => delivery.request.headers[header]);
      const key =
        authored ??
        (sent === undefined ? undefined : `${sent}:${delivery.request.headers[sent]}`) ??
        delivery.deliveryId ??
        (yield* random.uuidV4());
      const idempotencyKey = `hook:${hook.hookId}:${key}`;
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* observations
        .record(
          hook.workflow,
          hook.trigger,
          {
            ...initialOpenedCursorCoverage(now),
            coverageMode: "history_gap",
            gapReason: "Webhook delivery does not establish continuous history",
          },
          {
            key: idempotencyKey,
            occurredAt: now,
            title: `Workflow webhook: ${hook.name}`,
            payload: { method: delivery.request.method, body: delivery.request.body },
          },
        )
        .pipe(Effect.mapError(observationError));
      return Option.some(
        yield* start(
          hook.workflow,
          delivery.request,
          { idempotencyKey },
        ),
      );
    },
  );

  /** With `pause`, the sweep's own resume, which only resumes that pause and not a later one. */
  const resumeRun = Effect.fn("WorkflowEngine.resumeRun")(function* (
    runId: string,
    pause?: WorkflowStore.RunRow,
  ) {
    const row = yield* requireRun(runId);
    const engine = byTag.get(row.engine_tag);
    if (engine === undefined) {
      return yield* new WorkflowNotRegisteredError({ workflow: row.engine_tag });
    }
    if (definitionByTag.get(row.engine_tag)?.agent?.target.kind === "main") {
      const steps = yield* store.steps(runId);
      const step = steps.find((candidate) => candidate.kind === "agent" && candidate.status !== "completed");
      return yield* new WorkflowInputError({
        problem: `Migration required for workflow ${row.workflow}@${row.version}, step ${step?.name ?? "agent assignment"}. Select an authorized Worker target.`,
      });
    }
    if (row.ended_at !== null) return;
    resuming.add(runId);
    const resumed = yield* Effect.gen(function* () {
      // Marked first: once the engine is resumed, the step may fail again and pause the run, and
      // that must be the last word. A crash in between leaves `running`, which the sweep corrects.
      if (row.status === "paused") {
        const unpaused = yield* store.runUnpaused(
          runId,
          pause === undefined
            ? undefined
            : { pauses: Number(pause.pauses), updatedAt: pause.updated_at },
        );
        if (!unpaused && pause !== undefined) return false;
      }
      // The step marks its run paused from inside the engine, a moment before the engine records
      // the failure. Resuming in that moment would do nothing, so the record is waited for.
      yield* withEngine(engine.poll(runId)).pipe(
        Effect.repeat({
          until: (result) => Option.isSome(result) && result.value._tag === "Suspended",
          schedule: Schedule.spaced(RESUME_LOOK_EVERY),
          times: RESUME_LOOKS,
        }),
      );
      yield* withEngine(engine.resume(runId));
      yield* store.runUnheld(runId);
      return true;
    }).pipe(Effect.ensuring(Effect.sync(() => resuming.delete(runId))));
    // Read once `resuming` is clear, so a wake held back meanwhile is among them.
    if (!resumed) return;
    for (const wait of yield* store.waitsClaimed(runId)) {
      yield* send(wait, WorkflowStore.jsonValue(wait.woke_json ?? "null") as typeof Woke.Type);
    }
  });
  const resume: Workflows["Service"]["resume"] = (runId) => resumeRun(runId);

  /** A run the engine holds as failed while its row says it goes on: paused, after all. */
  const reconcile = Effect.fn("WorkflowEngine.reconcile")(function* (row: WorkflowStore.RunRow) {
    if (resuming.has(row.run_id)) return;
    const engine = byTag.get(row.engine_tag);
    if (engine === undefined) return;
    const result = yield* withEngine(engine.poll(row.run_id));
    if (Option.isNone(result) && row.status === "running" && row.input_json !== null &&
        row.idempotency_key.startsWith("observation:")) {
      const deliveryId = row.idempotency_key.slice("observation:".length);
      const [admitted] = yield* sql`
        SELECT 1 FROM exodus_observation_deliveries
        WHERE delivery_id = ${deliveryId} AND channel = 'deterministic_execution'
          AND status = 'admitted' AND execution_ref = ${row.run_id}
      `.pipe(Effect.orDie);
      if (admitted !== undefined) {
        yield* withEngine(engine.execute({
          idempotencyKey: row.idempotency_key,
          input: WorkflowStore.jsonValue(row.input_json),
        }, { discard: true }));
      }
      return;
    }
    if (Option.isNone(result) || result.value._tag !== "Suspended") return;
    if (result.value.failed !== true) return;
    const cause = result.value.cause;
    // Held as it was: a run that waited for a person still does.
    yield* store.runPaused(
      row.run_id,
      cause === undefined ? "A step failed." : text(Cause.squash(cause)),
    );
  });

  // A cancelled run's body is gone, so its `onEnd` runs here, outside the engine. The sweep asks
  // again after a failure or a restart, and `ending` keeps the two from running it at once.
  const ending = new Map<string, { readonly workflow: string; readonly version: number }>();
  const endCancelled = Effect.fn("WorkflowEngine.endCancelled")(function* (
    row: WorkflowStore.RunRow,
  ) {
    const definition = definitionByTag.get(row.engine_tag);
    if (definition?.onEnd === undefined || ending.has(row.run_id)) return;
    const onEnd = definition.onEnd;
    ending.set(row.run_id, { workflow: row.workflow, version: Number(row.version) });
    yield* Effect.gen(function* () {
      // A step still running would race the cleanup: a machine deleted before it is made.
      yield* link.inFlight.settled(row.run_id);
      // The body may have run its own `onEnd` just as the run was cancelled: once is enough.
      const steps = yield* store.steps(row.run_id);
      if (steps.some((step) => step.name === END_STEP && step.status === "completed")) return;
      yield* store.stepStarted(row.run_id, END_STEP, "step");
      const payloadCodec = Schema.toCodecJson(definition.payload);
      const decode = Schema.decodeEffect(payloadCodec);
      yield* decode(row.input_json === null ? null : WorkflowStore.jsonValue(row.input_json)).pipe(
        Effect.flatMap((input) =>
          onEnd(input as never, {
            id: row.run_id,
            outcome: "cancelled",
            reason: row.detail ?? undefined,
          }),
        ),
        Effect.provideContext(forStep(store, keyValues, link, forge, row.run_id, END_STEP)),
        // The sweep that runs it reads the engine's BigInts; the cleanup's own code must not.
        Effect.provideService(SqlClient.SafeIntegers, false),
        Effect.matchCauseEffect({
          onSuccess: () => store.stepEnded(row.run_id, END_STEP, "completed", null),
          onFailure: (cause) =>
            store.stepEnded(row.run_id, END_STEP, "failed", text(Cause.squash(cause))),
        }),
      );
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => ending.delete(row.run_id)).pipe(
          Effect.andThen(PubSub.publish(store.changes, row.run_id)),
        ),
      ),
    );
  });

  const prune = Effect.fn("WorkflowEngine.prune")(function* (at: DateTime.Utc) {
    if (Option.isNone(messages) || Option.isNone(sharding)) return;
    const before = DateTime.formatIso(DateTime.subtractDuration(at, PRUNE_AFTER));
    for (const row of yield* store.prunable(before, PRUNE_BATCH)) {
      const entityId = EntityId.make(row.run_id);
      const shardId = sharding.value.getShardId(entityId, "default");
      // Its sleeps are entities of their own under the same id.
      yield* Effect.forEach(
        [`Workflow/${row.engine_tag}`, "Workflow/-/DurableClock"],
        (type) =>
          messages.value.clearAddress(
            EntityAddress.make({ shardId, entityType: EntityType.make(type), entityId }),
          ),
        { discard: true },
      ).pipe(
        Effect.andThen(store.enginePruned(row.run_id)),
        // Left unmarked, so the next sweep tries it again.
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not prune a workflow run's engine journal", cause),
        ),
      );
    }
  });

  const sweepLock = yield* Semaphore.make(1);
  const sweep: Workflows["Service"]["sweep"] = Effect.gen(function* () {
    for (const wait of yield* store.waitsPastDeadline) {
      const woke = { expired: true, value: null };
      if (yield* store.waitSignalled(wait.run_id, wait.name, woke)) yield* wake(wait, woke);
    }
    // A claim whose wake a crash swallowed: the wake is made again. Waking twice is harmless.
    for (const wait of yield* store.waitsToWake) {
      if (wait.woke_json === null) continue;
      yield* wake(wait, WorkflowStore.jsonValue(wait.woke_json) as typeof Woke.Type);
    }
    // A cancel that was cut short before it reached what the run had invoked.
    for (const child of yield* store.orphans) {
      yield* Effect.ignore(cancel(child.run_id, "the run that invoked it was cancelled"));
    }
    // A cancel cut short after the run was ended: what it had not stopped yet is stopped here.
    for (const row of yield* store.cancelsCutShort(END_STEP)) {
      if (cancelling.has(row.run_id) || ending.has(row.run_id)) continue;
      const engine = byTag.get(row.engine_tag);
      if (engine !== undefined) yield* withEngine(engine.interrupt(row.run_id));
      yield* stopSteps(row.run_id, yield* store.runningThreads(row.run_id));
    }
    // A run that ended without its parent hearing of it. Telling twice is harmless.
    for (const child of yield* store.untold) yield* ended(child.run_id);
    yield* store.mailExpire;
    yield* fireSchedules;
    yield* fireOpened;
    yield* fireWatches;
    const at = yield* DateTime.now;
    // A run with a step still going is ended by its cancel, which waits for that step.
    for (const row of yield* store.runsToEnd(END_STEP, END_TRIES)) {
      const rest = END_AFTER[Number(row.end_attempts ?? 0) - 1];
      if (row.end_ended_at !== null && rest !== undefined) {
        const due = DateTime.addDuration(
          DateTime.makeUnsafe(row.end_ended_at),
          Duration.fromInputUnsafe(rest),
        );
        if (DateTime.isLessThan(at, due)) continue;
      }
      if (!link.inFlight.busy(row.run_id)) yield* endCancelled(row);
    }
    for (const row of yield* store.everyRun("running")) yield* reconcile(row);
    for (const row of yield* store.everyRun("waiting")) yield* reconcile(row);
    for (const row of yield* store.everyRun("paused")) {
      const due = resumesAt(row);
      if (due === undefined || DateTime.isLessThan(at, due)) continue;
      yield* Effect.ignore(resumeRun(row.run_id, row));
    }
    yield* prune(at);
  }).pipe(sweepLock.withPermits(1), Effect.withSpan("Workflows.sweep"));

  const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const triggerText = (trigger: WorkflowDefinition["triggers"][number]) => {
    if (trigger.kind === "webhook") return `webhook ${trigger.name}`;
    if (trigger.kind !== "schedule") {
      return `new ${trigger.kind === "issues" ? "issues" : "pull requests"} in ${trigger.project}`;
    }
    if (trigger.schedule.type === "interval") {
      return `every ${Duration.format(Duration.millis(trigger.schedule.everyMs))}`;
    }
    const days = trigger.schedule.weekdays;
    return `daily at ${trigger.schedule.timeOfDay}${
      days === undefined ? "" : ` on ${days.map((day) => WEEKDAYS[day] ?? day).join(", ")}`
    }`;
  };
  const summaries = [...new Set(registered.map(([definition]) => definition.name))].flatMap(
    (name) => {
      const found = latest(name);
      return found === undefined
        ? []
        : [{ name, version: found[0].version, triggers: found[0].triggers.map(triggerText) }];
    },
  );
  const storeReaders = readFromStore(store, {
    workflows: summaries,
    hasTag: (tag) => byTag.has(tag),
    resumesAt: (row) => {
      const due = resumesAt(row);
      return due === undefined ? null : DateTime.formatIso(due);
    },
  });

  const signal: Workflows["Service"]["signal"] = Effect.fn("Workflows.signal")(
    function* (address, value, options) {
      // A sender's retry of a signal that already woke a wait is not a second signal.
      if (yield* store.signalSeen(options.id)) return "delivered" as const;
      const valueJson = WorkflowStore.jsonText(value);
      const woke = { expired: false, value };
      // One signal per wait: a wait another signal took first sends this one to the next.
      while (true) {
        const wait = yield* store.waitAt(address);
        if (wait === undefined) break;
        const schema = WorkflowStore.jsonValue(wait.schema_json) as Record<string, Schema.Json>;
        const checked = yield* checkOutput(schema, valueJson);
        if (Result.isFailure(checked)) {
          return yield* new WorkflowInputError({
            problem: `The value does not fit what ${wait.name} waits for. ${rejectionText(checked.failure)}`,
          });
        }
        if (yield* store.waitSignalled(wait.run_id, wait.name, woke, options.id)) {
          yield* wake(wait, woke);
          return "delivered" as const;
        }
        // Refused for its id: the same signal, sent again at once, woke a wait.
        if (yield* store.signalSeen(options.id)) return "delivered" as const;
      }
      const expiresAt = DateTime.formatIso(
        DateTime.addDuration(
          yield* DateTime.now,
          Duration.fromInputUnsafe(options.ttl ?? DEFAULT_SIGNAL_TTL),
        ),
      );
      if (yield* store.signalSeen(options.id)) return "delivered" as const;
      yield* store.mailPut({ signalId: options.id, address, valueJson, expiresAt });
      // The wait may have opened and looked for mail between the look above and this write.
      while (true) {
        const late = yield* store.waitAt(address);
        if (late === undefined) return "buffered" as const;
        const schema = WorkflowStore.jsonValue(late.schema_json) as Record<string, Schema.Json>;
        // Kept for a wait it fits; this one, the oldest on the channel, is not it.
        if (Result.isFailure(yield* checkOutput(schema, valueJson))) return "buffered" as const;
        const outcome = yield* store.mailDeliver(options.id, late.run_id, late.name, woke);
        if (outcome === "delivered") {
          yield* wake(late, woke);
          return "delivered" as const;
        }
        // The kept copy went to a wait that opened, or was dropped as already delivered.
        if (outcome === "gone") return "delivered" as const;
      }
    },
  );
  const answer: Workflows["Service"]["answer"] = Effect.fn("Workflows.answer")(
    function* (runId, name, value) {
      const wait = yield* store.waitAt({ runId, wait: name });
      // Answered already, or never asked: kept, it would answer whatever asks there next.
      if (wait === undefined || wait.request_json === null) return;
      // Named by this asking of the question, so every answer to it is one signal.
      yield* signal({ runId, wait: name }, value, { id: `answer:${wait.token}` });
    },
  );
  const signalAll = Effect.fn("WorkflowEngine.signalAll")(function* (
    address: { readonly channel: string; readonly workflow?: string | undefined },
    value: Schema.Json,
    senderRunId: string,
  ) {
    const ancestry = yield* automationAncestry(senderRunId).pipe(Effect.option);
    if (Option.isNone(ancestry) || ancestry.value.length === 0 ||
        ancestry.value.some((run) => run.deliveryId !== null ||
          run.idempotencyKey.startsWith("observation:"))) return 0;
    const valueJson = WorkflowStore.jsonText(value);
    let woken = 0;
    for (const wait of yield* store.waitsOn(address.channel, address.workflow)) {
      const schema = WorkflowStore.jsonValue(wait.schema_json) as Record<string, Schema.Json>;
      // A wait this value does not fit was not waiting for it; the others are still woken.
      if (Result.isFailure(yield* checkOutput(schema, valueJson))) continue;
      const woke = { expired: false, value };
      if (!(yield* store.waitSignalled(wait.run_id, wait.name, woke))) continue;
      yield* wake(wait, woke);
      woken++;
    }
    return woken;
  });
  /** Tell the run that invoked this one, if one did, how it ended. */
  const ended = Effect.fn("WorkflowEngine.ended")(function* (runId: string) {
    const row = yield* store.run(runId);
    if (row === undefined || row.parent_run_id === null || row.parent_wait === null) return;
    if (row.ended_at === null) return;
    yield* signal(
      { runId: row.parent_run_id, wait: row.parent_wait },
      {
        outcome: row.status,
        value: row.result_json === null ? null : WorkflowStore.jsonValue(row.result_json),
        ...(row.detail === null ? {} : { reason: row.detail }),
      },
      { id: `${runId}/ended` },
    ).pipe(Effect.ignore);
  });

  /** A step in flight cannot be interrupted, so the agent it waits on is stopped instead. */
  const stopSteps = Effect.fn("WorkflowEngine.stopSteps")(function* (
    runId: string,
    threads: ReadonlyArray<Parameters<typeof stopTurn>[0]>,
  ) {
    yield* Effect.forEach(threads, (thread) => Effect.ignore(stopTurn(thread)), {
      discard: true,
    });
    yield* store.stepsCancelled(runId, END_STEP);
  });

  // Cancels under way, whose slow part the sweep must not take for one cut short.
  const cancelling = new Map<string, { readonly workflow: string; readonly version: number }>();
  const cancel: Workflows["Service"]["cancel"] = Effect.fn("Workflows.cancel")(
    function* (runId, reason) {
      const row = yield* requireRun(runId);
      if (row.ended_at !== null) return;
      const threads = yield* store.runningThreads(runId);
      const engine = byTag.get(row.engine_tag);
      cancelling.set(runId, { workflow: row.workflow, version: Number(row.version) });
      yield* Effect.gen(function* () {
        // Ended first, so nothing the run still does can be recorded as its outcome. A run that
        // finished in the meantime keeps its own ending, and its cleanup is its own. Not cut off
        // midway: the engine would go on with a cancelled run, or its parent wait forever.
        const cancelled = yield* Effect.uninterruptible(
          Effect.gen(function* () {
            if (!(yield* store.runEnded(runId, "cancelled", reason ?? null, null))) return false;
            if (engine !== undefined) yield* withEngine(engine.interrupt(runId));
            yield* ended(runId);
            return true;
          }),
        );
        if (!cancelled) return;
        yield* stopSteps(runId, threads);
        // What this run invoked was part of it.
        yield* Effect.forEach(
          yield* store.children(runId),
          (child) => Effect.ignore(cancel(child.run_id, reason)),
          { discard: true },
        );
        // Waited for briefly, so the caller usually hears of a run that is cleaned up. A cleanup
        // can take minutes; it goes on by itself, and the sweep finishes one that is cut short.
        const cleanup = yield* Effect.forkIn(
          endCancelled({ ...row, detail: reason ?? null }),
          scope,
        );
        yield* Fiber.join(cleanup).pipe(Effect.timeoutOption(CANCEL_WAITS));
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => cancelling.delete(runId)).pipe(
            Effect.andThen(PubSub.publish(store.changes, runId)),
          ),
        ),
      );
    },
  );

  // Steps were registered before this engine existed; now they can reach it.
  link.current = {
    signal,
    signalAll,
    start,
    ended,
    runScope: observations.runScope,
    cancel: (runId, reason) => cancel(runId, reason),
    list: Effect.fn("WorkflowEngine.list")(function* (filter) {
      return (yield* store.runsWhere(filter)).map((row) => ({
        id: row.run_id,
        workflow: row.workflow,
        key: row.idempotency_key,
        title: row.title,
        status: row.status,
        detail: row.detail,
        startedAt: row.started_at,
        endedAt: row.ended_at,
      }));
    }),
  };

  // Sweep runs when definitions are registered or unfinished runs still need supervision.
  const shouldSweep =
    registered.length > 0 ||
    (yield* store.unfinished).length > 0 ||
    (yield* store.cancelsCutShort(END_STEP)).length > 0;
  if (shouldSweep) {
    yield* sweep.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Workflow sweep failed", cause)),
      Effect.andThen(Effect.sleep(SWEEP_EVERY)),
      Effect.forever,
      Effect.forkScoped,
    );
  }

  return Workflows.of({
    start,
    hooks: Effect.succeed(hooks.map(({ workflow, name, path }) => ({ workflow, name, path }))),
    // A cancelled run whose cleanup has not worked yet still needs its version to run it.
    unfinished: Effect.map(
      Effect.all([store.unfinished, store.runsToEnd(END_STEP, END_TRIES)]),
      ([open, pendingEnd]) => [
        ...open,
        ...cancelling.values(),
        ...ending.values(),
        ...pendingEnd
          .filter((row) => definitionByTag.get(row.engine_tag)?.onEnd !== undefined)
          .map((row) => ({ workflow: row.workflow, version: Number(row.version) })),
      ],
    ),
    deliver,
    signal,
    answer,
    resume,
    cancel,
    get: storeReaders.get,
    list: storeReaders.list,
    waitFor: storeReaders.waitFor,
    questions: storeReaders.questions,
    counts: storeReaders.counts,
    stored: storeReaders.stored,
    storeSet: Effect.fn("Workflows.storeSet")(function* (key, value) {
      yield* keyValues.set(key, WorkflowStore.jsonText(value));
    }),
    storeDelete: Effect.fn("Workflows.storeDelete")(function* (key) {
      yield* keyValues.delete(key);
    }),
    triggerCursorCoverage: storeReaders.triggerCursorCoverage,
    watch: storeReaders.watch,
    sweep,
  });
});

/**
 * The workflow service with these definitions registered, on the SQLite database provided to it.
 * Only one process may run this layer against a database.
 */
export const layer = (
  definitions: ReadonlyArray<WorkflowDefinition>,
  store: typeof WorkflowStore.layer = WorkflowStore.layer,
) => {
  const registered = definitions.map(
    (definition) => [definition, engineWorkflow(definition)] as const,
  );
  const layerDefinitions = Layer.mergeAll(
    Layer.empty,
    ...registered.map(([definition, engine]) => layerDefinition(definition, engine)),
  );
  return Layer.effect(Workflows, make(registered)).pipe(
    Layer.provide(layerDefinitions.pipe(Layer.provide(layerRunAgents))),
    Layer.provide(store),
    Layer.provide(Layer.merge(layerKeyValues, layerEngineLink)),
    Layer.provide(
      registered.length === 0
        ? WorkflowEngine.layerMemory
        : ClusterWorkflowEngine.layer.pipe(
            // Merged so the sweep can prune ended runs' journals from the same storage.
            Layer.provideMerge(SingleRunner.layer({ runnerStorage: "sql" })),
          ),
    ),
    Layer.provide(Layer.succeed(SqlClient.SafeIntegers, true)),
  );
};
