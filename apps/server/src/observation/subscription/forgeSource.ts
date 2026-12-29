import {
  forgeSourceKind,
  type ForgeSourceRequest,
  type ForgeSourceResponse,
  type ObservationSubscription,
} from "@exodus/contracts/observation";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { readSubscriptionInTx } from "../truth/observationStore.ts";

type Ready = Extract<ForgeSourceResponse, { status: "ready" }>;
type ForgeRecord = Pick<Ready, "targetKey" | "filterDigest" | "credentialScopeKey" | "config">;
export interface ForgeBinding {
  readonly targetKey: string;
  readonly matchesTarget: (subscription: ObservationSubscription) => boolean;
}

// The driver checks live credentials and repository identity outside SQLite.
// Re-read the durable project and standalone tracker binding inside the committing transaction.
export const pinForgeProject = Effect.fn("ForgeSource.pinProject")(function* (
  sub: ObservationSubscription,
) {
  const kind = forgeSourceKind(sub.sourceKind);
  if (!kind) return;
  const sql = yield* SqlClient.SqlClient;
  const binding = sql<{ identity: string }>`
    SELECT json_array(p.workspace_root,p.created_at,p.updated_at,
      b.tracker,b.account_id,b.scope,b.additional_scopes,b.updated_at) AS identity
    FROM exodus_projects p
    LEFT JOIN issue_tracker_bindings b ON b.project_id = p.project_id AND ${kind === "issue" ? 1 : 0}
    WHERE p.project_id = ${sub.projectId} AND p.deleted_at IS NULL`;
  const [pinned] = yield* binding;
  return binding.pipe(
    Effect.map(([live]) => pinned !== undefined && live?.identity === pinned.identity),
  );
});

export class ForgeSource extends Context.Service<
  ForgeSource,
  {
    readonly prepare: (
      input: Extract<ForgeSourceRequest, { kind: "prepare" }>,
    ) => Effect.Effect<ForgeRecord | undefined>;
    readonly verify: (sub: ObservationSubscription) => Effect.Effect<ForgeBinding | undefined>;
    readonly stored: (sub: ObservationSubscription) => Ready["config"] | undefined;
  }
>()("@exodus/server/observation/subscription/forgeSource") {}

export const queryForgeSource = Effect.fn("ForgeSource.query")(function* (
  source: ForgeSource["Service"] | undefined,
  principal: VerifiedHumanPrincipal | undefined,
  input: ForgeSourceRequest,
) {
  if (!isVerifiedHumanOperatePrincipal(principal)) return { status: "restricted" } as const;
  if (!source) return { status: "unavailable" } as const;
  if (input.kind === "prepare") {
    const record = yield* source.prepare(input);
    if (!record) return { status: "invalid" } as const;
    const { projectId, sourceKind } = input;
    return { status: "ready", projectId, sourceKind, ...record } as const;
  }
  const sub = yield* readSubscriptionInTx(input.subscriptionId);
  if (
    !sub?.projectId ||
    sub.version !== input.version ||
    (sub.status !== "active" && sub.status !== "paused")
  )
    return { status: "invalid" } as const;
  const sourceKind = forgeSourceKind(sub.sourceKind);
  const config = source.stored(sub);
  if (!sourceKind || !config) return { status: "invalid" } as const;
  const { projectId, targetKey, filterDigest, credentialScopeKey } = sub;
  return {
    status: "ready",
    projectId,
    sourceKind,
    config,
    targetKey,
    filterDigest,
    credentialScopeKey,
  } as const;
});
