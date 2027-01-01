import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { MainSendPayload } from "@exodus/contracts/conversation";
import { hasLeadingProviderCommand } from "@exodus/contracts/execution";
import { BindingId, PositiveInt, RunId, type RequestId } from "@exodus/contracts/protocol/identity";
import { OwnMatterFocusResult, type OwnMatterFocusCommand } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { readGrant } from "../../access/project-grants/ProjectGrants.ts";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import {
  hasMessageBoundPermission,
  readExecutionSnapshot,
} from "../../execution/binding/executionSnapshots.ts";
import {
  checkWorkLocationSwitchInTx,
  readWorkLocationPolicyInTx,
} from "../../workspace/location/workLocationPolicy.ts";
import { hasRunTransferBlockerInTx } from "./mainContextEvidence.ts";
import {
  hasActiveProjectGrantInTx,
  readCurrentMainBindingInTx,
  readOriginalMainRequestInTx,
} from "./mainStore.ts";

const NextMatterFocus = Schema.Struct({
  sourceBindingId: BindingId,
  pointerVersion: PositiveInt,
  bindingVersion: PositiveInt,
  locationPolicyVersion: PositiveInt,
  grantDigest: Schema.NullOr(Schema.String),
  runId: RunId,
  sourceDigest: Schema.String,
  matterId: Schema.String,
  matterVersion: PositiveInt,
});
export type NextMatterFocus = typeof NextMatterFocus.Type;
const decodeFocus = Schema.decodeUnknownEffect(Schema.fromJsonString(NextMatterFocus));
const encodeFocus = Schema.encodeEffect(Schema.fromJsonString(NextMatterFocus));
const decodeResult = Schema.decodeUnknownEffect(OwnMatterFocusResult);
const encodeResult = Schema.encodeEffect(OwnMatterFocusResult);
type Current = NonNullable<Effect.Success<ReturnType<typeof readCurrentMainBindingInTx>>>;
const denied = { _tag: "permission_denied" } as const;
const invalid = { _tag: "target_invalidated" } as const;

// New ordinary messages may carry uploads or explicit references. Neither can
// revive a closed matter, grant access, or move an accepted queue/steer operation.
export const ordinaryMainSend = (payload: MainSendPayload) =>
  payload.matterId === undefined &&
  payload.matterWork === undefined &&
  payload.editorDisclosure === undefined &&
  payload.publicFeedRequest === undefined &&
  payload.documentDraft === undefined &&
  payload.fileTaskReview === undefined &&
  payload.heldQueueDisposition === undefined &&
  payload.steerTargetRunId === undefined &&
  (payload.text.trim().length > 0 || (payload.attachments?.length ?? 0) > 0) &&
  !hasLeadingProviderCommand(payload.text);

// Pending focusNext is deliberately narrower than leaving a closed matter:
// references/uploads must not silently consume a Bot's suggested next target.
export const plainNextMatterSend = (payload: MainSendPayload) =>
  ordinaryMainSend(payload) &&
  payload.composerContext === undefined &&
  !payload.attachments?.length;

const readOwnedMatter = Effect.fn("MainNextMatterFocus.readOwn")(function* (
  current: Current,
  matterId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ version: number; status: string }>`
    SELECT m.version, m.status FROM exodus_matters m JOIN exodus_bots b
      ON b.bot_id=m.manager_bot_id
    WHERE m.matter_id=${matterId} AND m.manager_bot_id=${current.botId}
      AND b.lifecycle='active' AND b.deletion_barrier_at IS NULL`;
  return row;
});

const inspectFocus = Effect.fn("MainNextMatterFocus.inspect")(function* (
  current: Current,
  runId: RunId,
  matterId: string,
  version: number,
  phase: "request" | "settled",
) {
  if (
    current.status !== "valid" ||
    current.environmentId !== "local" ||
    current.matterId === matterId ||
    (current.projectId !== null &&
      !(yield* hasActiveProjectGrantInTx(current.botId, current.projectId)))
  )
    return undefined;
  const owner = yield* readOwnedMatter(current, matterId);
  if (!owner || owner.version !== version || !["active", "ongoing"].includes(owner.status))
    return undefined;
  // Selecting an own matter in the same verified location does not move work.
  // The existing pointer transaction still rechecks the actual target location.
  const policy = yield* readWorkLocationPolicyInTx(current.conversationId).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  if (!policy) return undefined;
  if (
    policy.locked !== 0 &&
    !(yield* checkWorkLocationSwitchInTx(current.conversationId, current.bindingId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    ))
  )
    return undefined;
  const grant =
    current.projectId === null ? null : yield* readGrant(current.botId, current.projectId);
  if (current.projectId !== null && (!grant || grant.status !== "active")) return undefined;
  const grantDigest = grant === null ? null : canonicalJsonDigest(grant);

  const source = yield* readOriginalMainRequestInTx(runId);
  if (
    !source ||
    source.bindingId !== current.bindingId ||
    source.botId !== current.botId ||
    hasLeadingProviderCommand(source.text)
  )
    return undefined;
  const snapshot = yield* readExecutionSnapshot({ runId }).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  if (
    !snapshot ||
    snapshot.bindingId !== current.bindingId ||
    snapshot.bindingGeneration !== current.generation ||
    snapshot.t3ThreadId !== current.threadId ||
    hasMessageBoundPermission(snapshot) ||
    snapshot.disclosures?.length
  )
    return undefined;
  const sql = yield* SqlClient.SqlClient;
  const [ordinary] = yield* sql`
    SELECT 1 FROM exodus_runs r JOIN exodus_threads t ON t.thread_id=r.thread_id
      JOIN exodus_messages m ON m.run_id=r.run_id
        AND m.message_id=json_extract(r.payload_json,'$.userMessageId')
    WHERE r.run_id=${runId} AND r.thread_id=${current.threadId}
      AND r.status=${phase === "request" ? "running" : "completed"}
      AND (r.completed_at IS NULL)=${phase === "request" ? 1 : 0}
      AND t.deleted_at IS NULL AND t.archived_at IS NULL
      AND json_extract(t.payload_json,'$.queuePause.hold') IS NULL
      AND m.role='user' AND json_extract(m.payload_json,'$.createdBy')='user'
      AND json_extract(m.payload_json,'$.creationSource') IN ('web','mobile')
      AND json_extract(m.payload_json,'$.senderThreadId') IS NULL
      AND json_extract(m.payload_json,'$.linkedSender') IS NULL
      AND json_extract(m.payload_json,'$.idleCompaction') IS NULL
      AND coalesce(json_extract(m.payload_json,'$.workflowScript'),0)=0
      AND json_extract(m.payload_json,'$.delegatedCompletion') IS NULL
      AND json_extract(m.payload_json,'$.notification') IS NULL
      AND json_extract(m.payload_json,'$.workerQuestionOverride') IS NULL
      AND coalesce(json_array_length(m.payload_json,'$.attachments'),0)=0
      AND NOT EXISTS (
        SELECT 1 FROM exodus_messages other
        WHERE other.run_id=r.run_id AND other.role='user' AND other.message_id<>m.message_id
      )`;
  if (!ordinary || (yield* hasRunTransferBlockerInTx(current, runId))) return undefined;
  if (phase === "settled") {
    // A send can already have a durable outbox entry even before a native Run exists.
    const [pending] = yield* sql`
      SELECT 1 FROM exodus_effect_outbox
      WHERE thread_id=${current.threadId}
        AND (status IN ('pending','running') OR
          (outcome_code='unknown_native_effect' AND json_extract(payload_json,'$.snapshotId')=${snapshot.snapshotId}))
      UNION ALL
      SELECT 1 FROM exodus_execution_snapshots
      WHERE binding_id=${current.bindingId} AND run_id IS NULL
      LIMIT 1`;
    if (pending) return undefined;
  }
  return {
    sourceBindingId: current.bindingId,
    pointerVersion: current.pointerVersion,
    bindingVersion: current.version,
    locationPolicyVersion: policy.version,
    grantDigest,
    runId,
    sourceDigest: source.digest,
    matterId,
    matterVersion: version,
  } satisfies NextMatterFocus;
});

export const requestNextMatterFocus = Effect.fn("MainNextMatterFocus.request")(function* (
  caller: ExecutionCallerContext,
  runId: RunId,
  requestId: RequestId,
  input: OwnMatterFocusCommand,
  verifyCaller: Effect.Effect<boolean, never, SqlClient.SqlClient>,
) {
  const sql = yield* SqlClient.SqlClient;
  const admission = yield* CommandAdmission;
  const authorize = Effect.gen(function* () {
    if (caller.kind !== "bot_main" || !(yield* verifyCaller)) return yield* Effect.fail(denied);
    const current = yield* readCurrentMainBindingInTx(caller.conversationId);
    if (
      current?.bindingId !== caller.bindingId ||
      current.generation !== caller.generation ||
      !(yield* readOwnedMatter(current, input.matterId))
    )
      return yield* Effect.fail(denied);
  });
  const receipt = yield* admission.admitInternal(
    {
      command: "matter.own.focusNext",
      requestId,
      payload: { botId: caller.botId, runId, input },
      encodeValue: encodeResult,
    },
    Effect.gen(function* () {
      const current = yield* readCurrentMainBindingInTx(caller.conversationId);
      if (!current) return yield* Effect.fail(invalid);
      const focus = yield* inspectFocus(
        current,
        runId,
        input.matterId,
        input.expectedVersion,
        "request",
      );
      if (!focus) return yield* Effect.fail(invalid);
      const [saved] = yield* sql`
        UPDATE exodus_current_bindings SET next_matter_focus_json=${yield* encodeFocus(focus)}
        WHERE binding_id=${current.bindingId} AND version=${current.pointerVersion}
        RETURNING binding_id`;
      if (!saved) return yield* Effect.fail(invalid);
      return {
        value: {
          matterId: input.matterId,
          version: input.expectedVersion,
          focusRequested: true as const,
        },
        changes: [],
        effects: [],
      };
    }).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(invalid) })),
    authorize,
  );
  if (receipt.outcome.kind === "error") return yield* Effect.fail(receipt.outcome.error);
  return [
    yield* decodeResult(receipt.outcome.value).pipe(
      Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
    ),
  ];
});

export const resolveNextMatterFocusInTx = Effect.fn("MainNextMatterFocus.resolve")(function* (
  current: Current | undefined,
) {
  if (!current) return undefined;
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ pending: string | null }>`
    SELECT next_matter_focus_json AS pending FROM exodus_current_bindings
    WHERE binding_id=${current.bindingId} AND version=${current.pointerVersion}`;
  if (!row?.pending) return undefined;
  const stored = yield* decodeFocus(row.pending).pipe(Effect.orElseSucceed(() => undefined));
  if (
    !stored ||
    stored.sourceBindingId !== current.bindingId ||
    stored.pointerVersion !== current.pointerVersion
  )
    return undefined;
  const checked = yield* inspectFocus(
    current,
    stored.runId,
    stored.matterId,
    stored.matterVersion,
    "settled",
  );
  return checked !== undefined && canonicalJsonDigest(checked) === canonicalJsonDigest(stored)
    ? checked
    : undefined;
});

export const clearNextMatterFocusInTx = Effect.fn("MainNextMatterFocus.clear")(function* (
  current: Current,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE exodus_current_bindings SET next_matter_focus_json=NULL
    WHERE binding_id=${current.bindingId} AND version=${current.pointerVersion}
      AND next_matter_focus_json IS NOT NULL`;
});

// A Bot completing its own currently selected task does not lock the next ordinary chat.
// Human-owned matters retain their existing explicit selection contract.
export const closedOwnMatterInTx = Effect.fn("MainNextMatterFocus.closedOwn")(function* (
  current: Current | undefined,
) {
  if (!current?.matterId) return false;
  const own = yield* readOwnedMatter(current, current.matterId);
  return own !== undefined && (own.status === "paused" || own.status === "completed");
});
