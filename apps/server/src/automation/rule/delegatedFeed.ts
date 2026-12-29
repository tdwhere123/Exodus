import type { ExecutionCallerContext } from "@exodus/contracts/access";
import { publicFeedTarget, type NewsSourceCandidate } from "@exodus/contracts/observation";
import { RequestId, type RunId } from "@exodus/contracts/protocol/identity";
import { EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  publicFeedCommand,
  publicFeedRequestPrefix,
  readPublicFeedGrant,
} from "../../access/disclosure/publicFeedGrant.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import { NewsSource } from "../../observation/subscription/newsSource.ts";
import { createSubscription } from "../../observation/subscription/subscriptionCrud.ts";

const denied = { _tag: "permission_denied" } as const;
const invalid = { _tag: "target_invalidated" } as const;
const fault = { _tag: "internal_fault" } as const;
const saved = { status: "saved" } as const;

export const followPublicFeed = Effect.fn("ObservationCrud.followPublicFeed")(function* ({
  runId,
  verifyCaller,
}: {
  readonly runId: RunId;
  readonly verifyCaller: Effect.Effect<
    Pick<ExecutionCallerContext, "bindingId" | "botId" | "generation"> | undefined
  >;
}) {
  const sql = yield* SqlClient.SqlClient;
  const admission = yield* CommandAdmission;
  const news = yield* NewsSource;
  const registry = yield* EnvironmentSourceRegistry;
  const snapshot = yield* readExecutionSnapshot({ runId }).pipe(Effect.mapError(() => denied));
  const pin = snapshot?.publicFeedRequest;
  if (!snapshot || !pin || publicFeedTarget(pin.feedUrl) !== pin.feedUrl)
    return yield* Effect.fail(denied);
  const authorize = Effect.gen(function* () {
    const caller = yield* verifyCaller;
    if (
      !caller ||
      caller.botId !== pin.botId ||
      caller.bindingId !== snapshot.bindingId ||
      caller.generation !== snapshot.bindingGeneration
    )
      return yield* Effect.fail(denied);
    const grant = yield* readPublicFeedGrant(pin.botId);
    if (!grant.enabled || grant.revision !== pin.grantRevision) return yield* Effect.fail(denied);
    const [live] = yield* sql`
      SELECT 1 FROM exodus_runs r JOIN exodus_execution_snapshots s ON s.run_id=r.run_id
      WHERE r.run_id=${runId} AND r.thread_id=s.thread_id AND s.snapshot_id=${snapshot.snapshotId}
        AND json_extract(r.payload_json,'$.userMessageId')=${pin.messageId}`;
    if (!live) return yield* Effect.fail(denied);
  }).pipe(Effect.mapError(() => denied));
  const requestId = RequestId.make(`${publicFeedRequestPrefix}${runId}`);
  // Preparation belongs to this admission only. Replays never open the network.
  let checked: NewsSourceCandidate | undefined;
  const receipt = yield* admission
    .admitInternal(
      {
        command: publicFeedCommand,
        requestId,
        payload: { runId, ...pin },
        encodeValue: () => Effect.succeed(saved),
      },
      Effect.gen(function* () {
        if (!checked) return yield* Effect.fail(invalid);
        const { targetKey, filterDigest, credentialScopeKey } = checked;
        yield* createSubscription(
          {
            command: "observation.subscription.create",
            requestId,
            payload: {
              sourceKind: "external.news",
              targetKey,
              filterDigest,
              credentialScopeKey,
              ownerKind: "user_private",
              ownerId: "user",
              projectId: null,
            },
          },
          DateTime.formatIso(yield* DateTime.now),
          registry,
        ).pipe(Effect.catchTags({ SchemaError: () => Effect.fail(fault) }));
        // Never return a private subscription ID, samples or pre-existing status to the Bot.
        return { value: saved, changes: [], effects: [] };
      }),
      authorize,
      (commit) =>
        Effect.gen(function* () {
          yield* authorize;
          checked = yield* news.direct(pin.feedUrl);
          return yield* commit;
        }),
    )
    .pipe(Effect.mapError((error) => (error._tag === "permission_denied" ? denied : fault)));
  if (receipt.outcome.kind !== "success") return yield* Effect.fail(invalid);
  return saved;
});
