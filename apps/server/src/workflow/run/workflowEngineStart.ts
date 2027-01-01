// Start admission and webhook delivery handlers for WorkflowEngine.
// @effect-diagnostics nodeBuiltinImport:off -- Constant-time token verification uses synchronous crypto digest comparison.
import * as NodeCrypto from "node:crypto";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type { WorkflowEngine } from "effect/workflow";

import {
  AuthorizedObservationWorkflow,
  type WORKFLOW_ADMISSION_DENIED,
} from "../../observation/fact-sink/workflowAdmissionPort.ts";
import {
  type EngineWorkflow,
  engineTag,
  text,
  type WorkflowDefinition,
} from "../definition/workflow.ts";
import type { makeTriggerAccounting, TriggerAdmission } from "../observation/triggerAccounting.ts";
import { scheduledWorkflowInput } from "../observation/workflowScheduleSubscriptions.ts";
import { workflowTargetProblem } from "../signal/workflowTargetValidation.ts";
import {
  hookId as hookIdOf,
  initialOpenedCursorCoverage,
  WorkflowInputError,
  WorkflowNotRegisteredError,
  type Workflows,
} from "./Workflows.ts";
import * as WorkflowStore from "./WorkflowStore.ts";
import { authorizeHumanWorkflowStart, reviewedHumanRemoteScopeInTx } from "./humanWorkflowStart.ts";
import {
  encodeReviewedRemoteScope,
  freezeReviewedScheduleScopeInTx,
  reviewedRemoteScopeIsCurrentInTx,
  readReviewedRemoteScopeInTx,
  type ReviewedRemoteScope,
} from "../../work/remote/reviewedRemoteScope.ts";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";

// Delivery ids that common senders put on a request and keep when they send it again.
const DELIVERY_HEADERS = [
  "x-github-delivery",
  "x-gitea-delivery",
  "x-gitlab-event-uuid",
  "linear-delivery",
  "webhook-id",
  "idempotency-key",
];

function constantTimeEquals(left: string, right: string): boolean {
  const leftDigest = NodeCrypto.createHash("sha256").update(left, "utf8").digest();
  const rightDigest = NodeCrypto.createHash("sha256").update(right, "utf8").digest();
  return NodeCrypto.timingSafeEqual(leftDigest, rightDigest);
}

const observationError = (error: unknown) =>
  new WorkflowInputError({ problem: `Could not account for workflow trigger: ${text(error)}` });

type TriggerAccounting = Effect.Success<ReturnType<typeof makeTriggerAccounting>>;

export interface WorkflowStartDeps {
  readonly registered: ReadonlyArray<readonly [WorkflowDefinition, EngineWorkflow]>;
  readonly byTag: ReadonlyMap<string, EngineWorkflow>;
  readonly definitionByTag: ReadonlyMap<string, WorkflowDefinition>;
  readonly latest: (name: string) => readonly [WorkflowDefinition, EngineWorkflow] | undefined;
  readonly store: WorkflowStore.WorkflowStore["Service"];
  readonly sql: SqlClient.SqlClient;
  readonly observations: TriggerAccounting;
  readonly withEngine: <A, E>(
    effect: Effect.Effect<A, E, WorkflowEngine.WorkflowEngine>,
  ) => Effect.Effect<A, E>;
  readonly checkChildStartInTx: (
    parentRunId: string,
    definition: WorkflowDefinition,
  ) => Effect.Effect<void, SqlError | WorkflowInputError>;
}

const checkParentMatch = Effect.fnUntraced(function* (
  name: string,
  parent: WorkflowStore.RunParent | undefined,
  earlier: WorkflowStore.RunRow,
) {
  if (
    parent !== undefined &&
    (earlier.parent_run_id !== parent.runId || earlier.parent_wait !== parent.wait)
  ) {
    return yield* new WorkflowInputError({
      problem: `Run ${earlier.run_id} of ${name} was started by something else under this key. Give this child run a key of its own.`,
    });
  }
});

const approvedScheduleTargetMatches = (
  definition: WorkflowDefinition,
  authorization: typeof AuthorizedObservationWorkflow.Service,
) => {
  const claim = authorization?.remoteReadAdmission;
  if (!claim || !definition.plan?.remoteReadTarget || !definition.agent) return false;
  return (
    authorization?.subscriptionId === claim.subscriptionId &&
    authorization.workflowPlanDigest === claim.pin.planDigest &&
    canonicalJsonDigest(definition.plan) === claim.pin.planDigest &&
    canonicalJsonDigest(definition.plan.remoteReadTarget) ===
      canonicalJsonDigest(claim.pin.target) &&
    definition.plan.botId === claim.pin.botId &&
    definition.agent.botId === claim.pin.botId &&
    definition.agent.projectId === null &&
    (definition.plan.projectId ?? null) === null &&
    authorization.assigned?.botId === claim.pin.botId &&
    authorization.assigned.projectId === null &&
    definition.agent.target.kind === "worker" &&
    definition.agent.target.environment === undefined
  );
};

// Internal admission check executed inside Workflows.start's span.
const admitStartTarget = Effect.fnUntraced(function* (
  deps: WorkflowStartDeps,
  name: string,
  options: Parameters<Workflows["Service"]["start"]>[2],
) {
  const authorization = yield* AuthorizedObservationWorkflow;
  const admit =
    authorization?.name === name &&
    authorization.version === options.version &&
    authorization.key === options.idempotencyKey
      ? authorization.claimInTx
      : undefined;
  if (
    authorization &&
    (!admit ||
      (authorization.subscriptionId &&
        (yield* deps.observations
          .ownsDirectTrigger(
            name,
            deps.latest(name)?.[0].triggers ?? [],
            authorization.subscriptionId,
          )
          .pipe(Effect.mapError(observationError)))))
  ) {
    return yield* new WorkflowInputError({
      problem: "Invalid or duplicate workflow trigger admission.",
    });
  }
  // A parent written against one version of a child must not get another one's payload.
  const found =
    options.version === undefined
      ? deps.latest(name)
      : deps.registered.find(
          ([candidate]) => candidate.name === name && candidate.version === options.version,
        );
  if (found === undefined) {
    return yield* new WorkflowNotRegisteredError({
      workflow: name,
      ...(options.version === undefined ? {} : { version: options.version }),
    });
  }
  const [definition, engine] = found;
  const targetProblem = workflowTargetProblem(definition);
  if (targetProblem !== undefined) return yield* targetProblem;
  const remote = definition.plan?.remoteReadTarget !== undefined;
  const approvedSchedule =
    admit !== undefined && approvedScheduleTargetMatches(definition, authorization);
  if (
    (remote &&
      (options.parent !== undefined || (authorization !== undefined && !approvedSchedule))) ||
    (!remote && authorization?.remoteReadAdmission !== undefined)
  )
    return yield* new WorkflowInputError({
      problem:
        "The reviewed remote read workflow requires direct human review or its exact approved schedule.",
    });
  if (!approvedSchedule) yield* authorizeHumanWorkflowStart(deps.sql, definition);
  const pin = authorization?.workflowPlanDigest;
  if (
    pin !== undefined &&
    (definition.plan === undefined || canonicalJsonDigest(definition.plan) !== pin)
  ) {
    return yield* new WorkflowInputError({
      problem: "Approved workflow plan content has changed.",
    });
  }
  if (
    admit !== undefined &&
    definition.agent !== undefined &&
    !approvedSchedule &&
    !(
      pin !== undefined &&
      definition.plan !== undefined &&
      definition.agent.target.kind === "worker" &&
      definition.agent.target.environment === undefined &&
      definition.agent.remoteReadTarget === undefined &&
      authorization?.assigned?.botId === definition.agent.botId &&
      authorization?.assigned?.projectId === definition.agent.projectId &&
      (definition.plan.projectId ?? null) === definition.agent.projectId
    )
  ) {
    return yield* new WorkflowInputError({
      problem: `Workflow ${name}@${definition.version} is assigned to a Bot and cannot run as a deterministic action.`,
    });
  }
  return { authorization, admit, definition, engine };
});

const actionDigest = (definition: WorkflowDefinition, input: Schema.Json) =>
  canonicalJsonDigest([definition.name, definition.version, definition.agent, input]);

const remoteScopeKey = (scope: ReviewedRemoteScope) =>
  scope.kind === "automation_remote_read"
    ? canonicalJsonDigest(scope)
    : canonicalJsonDigest([
        scope.kind,
        scope.botId,
        scope.environmentId,
        scope.remoteProjectId,
        scope.planDigest,
        scope.hostGrantRevision,
        scope.peerLinkDigest,
      ]);

const freezeOrVerifyRemoteStart = Effect.fn("WorkflowStart.remoteReview")(function* (
  deps: WorkflowStartDeps,
  definition: WorkflowDefinition,
  earlier: WorkflowStore.RunRow | undefined,
  newRunId?: string,
) {
  if (
    definition.plan?.remoteReadTarget === undefined &&
    earlier?.reviewed_remote_scope_json == null
  )
    return undefined;
  const authorization = yield* AuthorizedObservationWorkflow;
  const runId = earlier?.run_id ?? newRunId;
  const admission = authorization?.remoteReadAdmission;
  const current =
    admission !== undefined &&
    runId !== undefined &&
    approvedScheduleTargetMatches(definition, authorization)
      ? yield* freezeReviewedScheduleScopeInTx(admission, runId).pipe(
          Effect.provideService(SqlClient.SqlClient, deps.sql),
        )
      : yield* reviewedHumanRemoteScopeInTx(deps.sql, definition);
  if (!current)
    return yield* new WorkflowInputError({ problem: "The reviewed remote scope is unavailable." });
  if (earlier !== undefined) {
    const saved = yield* readReviewedRemoteScopeInTx(earlier.run_id).pipe(
      Effect.provideService(SqlClient.SqlClient, deps.sql),
    );
    if (
      !saved ||
      remoteScopeKey(saved) !== remoteScopeKey(current) ||
      (saved.kind === "automation_remote_read" &&
        !(yield* reviewedRemoteScopeIsCurrentInTx(saved).pipe(
          Effect.provideService(SqlClient.SqlClient, deps.sql),
        )))
    )
      return yield* new WorkflowInputError({
        problem: "This run's reviewed remote scope cannot be re-authorized by replay.",
      });
  }
  return current;
});

// Re-executing an interrupted start resumes it; an ended run's journal may already be pruned.
const reuseExistingRun = Effect.fnUntraced(function* (
  deps: WorkflowStartDeps,
  name: string,
  parent: WorkflowStore.RunParent | undefined,
  admit:
    | ((
        runId: string,
      ) => Effect.Effect<void, SqlError | typeof WORKFLOW_ADMISSION_DENIED, SqlClient.SqlClient>)
    | undefined,
  checkTrigger: boolean,
  admitting: <A, E>(
    effect: Effect.Effect<A, E, SqlClient.SqlClient>,
  ) => Effect.Effect<A, WorkflowInputError>,
  earlier: WorkflowStore.RunRow,
) {
  yield* checkParentMatch(name, parent, earlier);
  const savedDefinition = deps.definitionByTag.get(earlier.engine_tag);
  if (
    earlier.reviewed_remote_scope_json != null ||
    savedDefinition?.plan?.remoteReadTarget !== undefined
  ) {
    if (!savedDefinition)
      return yield* new WorkflowInputError({
        problem: "The reviewed remote definition is unavailable.",
      });
    yield* deps.sql
      .withTransaction(freezeOrVerifyRemoteStart(deps, savedDefinition, earlier))
      .pipe(
        Effect.provideService(SqlClient.SqlClient, deps.sql),
        Effect.mapError(observationError),
      );
  }
  if (admit !== undefined) yield* admitting(admit(earlier.run_id));
  else if (checkTrigger) yield* admitting(Effect.void);
  const its = deps.byTag.get(earlier.engine_tag);
  if (earlier.ended_at === null && its !== undefined && earlier.input_json !== null) {
    const problem = savedDefinition && workflowTargetProblem(savedDefinition);
    if (problem) return yield* problem;
    if (savedDefinition && savedDefinition.plan?.remoteReadTarget === undefined)
      yield* authorizeHumanWorkflowStart(deps.sql, savedDefinition);
    yield* deps.withEngine(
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

const commitWorkflowStart = Effect.fn("WorkflowStart.commit")(function* (
  deps: WorkflowStartDeps,
  input: {
    readonly name: string;
    readonly options: Parameters<Workflows["Service"]["start"]>[2];
    readonly definition: WorkflowDefinition;
    readonly targetTag: string;
    readonly payload: { readonly idempotencyKey: string; readonly input: Schema.Json };
    readonly action: string | undefined;
    readonly runId: string;
    readonly admit: Effect.Success<ReturnType<typeof admitStartTarget>>["admit"];
  },
) {
  const { name, options, definition, targetTag, payload, action, runId, admit } = input;
  const previous = yield* deps.store.runByKey(name, options.idempotencyKey);
  if (previous !== undefined && previous.engine_tag !== targetTag) return previous;
  const reviewedScope = yield* freezeOrVerifyRemoteStart(deps, definition, previous, runId);
  if (
    reviewedScope !== undefined &&
    previous !== undefined &&
    (previous.input_json === null ||
      canonicalJsonDigest(WorkflowStore.jsonValue(previous.input_json)) !==
        canonicalJsonDigest(payload.input))
  ) {
    return yield* new WorkflowInputError({
      problem: "The start key is bound to another reviewed remote input.",
    });
  }
  let shared: string | undefined;
  if (action !== undefined) {
    if (previous !== undefined) {
      const [receipt] = yield* deps.sql<{
        readonly action_digest: string;
        readonly run_id: string;
      }>`
              SELECT action_digest, run_id FROM workflow_start_receipts
              WHERE workflow = ${name} AND request_key = ${options.idempotencyKey} LIMIT 1
            `;
      const matches =
        receipt !== undefined
          ? receipt.action_digest === action && receipt.run_id === previous.run_id
          : previous.input_json !== null &&
            actionDigest(definition, WorkflowStore.jsonValue(previous.input_json)) === action;
      if (!matches) {
        return yield* new WorkflowInputError({
          problem: "The start key is already bound to another workflow action.",
        });
      }
      return previous;
    }
    const [match] = yield* deps.sql<{ run_id: string }>`
            SELECT run_id FROM workflow_start_receipts
            WHERE workflow = ${name} AND action_digest = ${action} LIMIT 1
          `;
    shared = match?.run_id;
  }
  if (previous === undefined && options.parent !== undefined) {
    yield* deps.checkChildStartInTx(options.parent.runId, definition);
  }
  if (shared === undefined)
    yield* deps.store.runStarted({
      runId,
      workflow: definition.name,
      version: definition.version,
      engineTag: targetTag,
      idempotencyKey: options.idempotencyKey,
      input: payload.input,
      ...(reviewedScope === undefined
        ? {}
        : { reviewedRemoteScopeJson: encodeReviewedRemoteScope(reviewedScope) }),
      parent: options.parent,
    });
  const current =
    shared === undefined
      ? yield* deps.store.runByKey(name, options.idempotencyKey)
      : yield* deps.store.run(shared);
  if (action !== undefined && current !== undefined) {
    yield* deps.sql`INSERT INTO workflow_start_receipts (workflow,request_key,action_digest,run_id)
            VALUES (${name},${options.idempotencyKey},${action},${current.run_id})`;
  }
  if (
    admit !== undefined &&
    current?.run_id === runId &&
    !(previous !== undefined && reviewedScope?.kind === "automation_remote_read")
  )
    yield* admit(runId);
  if (
    reviewedScope?.kind === "automation_remote_read" &&
    !(yield* reviewedRemoteScopeIsCurrentInTx(reviewedScope))
  )
    return yield* new WorkflowInputError({
      problem: "The reviewed schedule claim is unavailable.",
    });
  return current;
});

export function makeWorkflowStart(deps: WorkflowStartDeps) {
  return Effect.fn("Workflows.start")(function* (
    ...[name, input, options, triggerAdmission]: [
      ...Parameters<Workflows["Service"]["start"]>,
      TriggerAdmission?,
    ]
  ) {
    const { authorization, admit, definition, engine } = yield* admitStartTarget(
      deps,
      name,
      options,
    );
    // A child and a claimed Automation delivery each have their own causal and
    // reporting obligations. Only independent starts may share a run.
    const remoteReviewed = definition.plan?.remoteReadTarget !== undefined;
    if (remoteReviewed && triggerAdmission !== undefined)
      return yield* new WorkflowInputError({
        problem: "A remote read workflow cannot be started by this trigger.",
      });
    const byInput =
      !remoteReviewed &&
      definition.deduplicateByInput &&
      !admit &&
      !options.parent &&
      !options.idempotencyKey.startsWith("trigger:");
    const admitting = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      (!remoteReviewed &&
      !byInput &&
      triggerAdmission === undefined &&
      admit === undefined &&
      options.parent === undefined
        ? effect
        : deps.sql.withTransaction(
            triggerAdmission ? Effect.andThen(triggerAdmission.checkInTx, effect) : effect,
          )
      ).pipe(
        Effect.provideService(SqlClient.SqlClient, deps.sql),
        Effect.provideService(SqlClient.SafeIntegers, false),
        Effect.mapError(observationError),
      );
    const targetTag = engineTag(definition);
    const earlier = yield* deps.store.runByKey(name, options.idempotencyKey);
    // Keys span workflow versions even when the newer version opts into `deduplicateByInput`,
    // and an older version's payload may no longer fit the newer schema. Same-version `byInput`
    // replays still proceed below so parameter conflicts are rejected even after completion.
    if (
      earlier !== undefined &&
      (earlier.engine_tag !== targetTag ||
        (!remoteReviewed && !byInput && earlier.ended_at !== null))
    ) {
      return yield* reuseExistingRun(
        deps,
        name,
        options.parent,
        admit,
        triggerAdmission !== undefined,
        admitting,
        earlier,
      );
    }
    const payloadCodec = Schema.toCodecJson(definition.payload);
    const encode = Schema.encodeUnknownEffect(payloadCodec);
    const encoded = yield* encode(scheduledWorkflowInput(definition, authorization, input)).pipe(
      Effect.mapError(
        (error) =>
          new WorkflowInputError({
            problem: `The payload does not fit workflow ${name}: ${text(error)}`,
          }),
      ),
    );
    const payload = { idempotencyKey: options.idempotencyKey, input: encoded as Schema.Json };
    const action = byInput ? actionDigest(definition, payload.input) : undefined;
    // The row is written first, with who waits for it: the run's own first step writes the same
    // row without that, and whichever write lands first is the one that stays.
    const runId = yield* engine.executionId(payload);
    const holder = yield* admitting(
      commitWorkflowStart(deps, {
        name,
        options,
        definition,
        targetTag,
        payload,
        action,
        runId,
        admit,
      }),
    );
    if (holder !== undefined && (holder.run_id !== runId || holder.ended_at !== null)) {
      return yield* reuseExistingRun(
        deps,
        name,
        options.parent,
        holder.run_id === runId ? undefined : admit,
        false,
        admitting,
        holder,
      );
    }
    if (holder !== undefined) yield* checkParentMatch(name, options.parent, holder);
    yield* deps.withEngine(engine.execute(payload, { discard: true }));
    return { runId };
  });
}

export const makeWebhookHandlers = Effect.fn("WorkflowEngine.makeWebhookHandlers")(
  function* (deps: {
    readonly latestDefinitions: ReadonlyArray<WorkflowDefinition>;
    readonly store: WorkflowStore.WorkflowStore["Service"];
    readonly random: SecureRandom.SecureRandom["Service"];
    readonly observations: TriggerAccounting;
    readonly start: ReturnType<typeof makeWorkflowStart>;
  }) {
    const hooks = yield* Effect.forEach(
      deps.latestDefinitions.flatMap((definition) =>
        definition.triggers.flatMap((trigger) =>
          trigger.kind === "webhook" ? [{ definition, trigger }] : [],
        ),
      ),
      Effect.fnUntraced(function* ({ definition, trigger }) {
        const hookId = hookIdOf(definition.name, trigger.name);
        const token = yield* deps.store.hookToken(hookId, yield* deps.random.uuidV4());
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
        const known = hook !== undefined && constantTimeEquals(delivery.token, hook.token);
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
          (yield* deps.random.uuidV4());
        const idempotencyKey = `hook:${hook.hookId}:${key}`;
        const now = DateTime.formatIso(yield* DateTime.now);
        const recorded = yield* deps.observations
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
        if (!recorded) return Option.none();
        return Option.some(
          yield* deps.start(hook.workflow, delivery.request, { idempotencyKey }, recorded),
        );
      },
    );

    return { hooks, deliver };
  },
);
