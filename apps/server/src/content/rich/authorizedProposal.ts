import type { RichViewId } from "@exodus/contracts/content";
import { EntityVersion, RequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  isVerifiedHumanPrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { readInternalReceipt } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import { RichContentService } from "./richContentService.ts";
import type { ToolExecutionCredential } from "./richContentSources.ts";

interface ProposalRef {
  readonly viewId: RichViewId;
  readonly sourceVersion: EntityVersion;
  readonly proposalDigest: string;
}
const unavailable = { _tag: "proposal_unavailable" } as const;

/** Only the non-sensitive identity is displayed in generic Rich UI. The full
 * structured proposal lives in the existing command receipt, not mutable view state. */
export const createProposalCarrier = Effect.fn("RichContent.createProposalCarrier")(
  function* (input: {
    readonly credential: ToolExecutionCredential;
    readonly requestId: RequestId;
    readonly marker: string;
    readonly proposalDigest: string;
    readonly title: string;
    readonly description: string;
  }) {
    const rich = yield* RichContentService;
    const { view } = yield* rich.createView({
      credential: input.credential,
      title: input.title,
      nodes: [["text", { id: "proposal-review", text: input.description }]],
      state: {
        [input.marker + "RequestId"]: input.requestId,
        [input.marker + "Digest"]: input.proposalDigest,
      },
      reusable: false,
    });
    return {
      viewId: view.viewId,
      sourceVersion: view.sourceVersion,
      proposalDigest: input.proposalDigest,
    };
  },
);

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** An ordinary exodus_ui view can imitate a marker. It cannot invent an
 * admitted command receipt for another view, revision, digest, or command. */
export const readProposalReceipt = Effect.fn("RichContent.readProposalReceipt")(function* (input: {
  readonly ref: ProposalRef;
  readonly marker: string;
  readonly command: string;
  readonly principal: VerifiedHumanPrincipal;
}) {
  if (!isVerifiedHumanPrincipal(input.principal)) return yield* Effect.fail(unavailable);
  const rich = yield* RichContentService;
  const replayed = yield* rich
    .replayView({ viewId: input.ref.viewId, principal: input.principal })
    .pipe(Effect.mapError(() => unavailable));
  if (
    replayed.kind !== "ready" ||
    replayed.view.status !== "active" ||
    replayed.view.author.kind !== "bot" ||
    replayed.view.sourceVersion !== input.ref.sourceVersion ||
    replayed.view.state[input.marker + "Digest"] !== input.ref.proposalDigest
  )
    return yield* Effect.fail(unavailable);
  const requestId = replayed.view.state[input.marker + "RequestId"];
  if (typeof requestId !== "string" || !requestId.trim() || requestId.length > 256)
    return yield* Effect.fail(unavailable);
  const sql = yield* SqlClient.SqlClient;
  const stored = yield* readInternalReceipt(sql, RequestId.make(requestId)).pipe(
    Effect.mapError(() => unavailable),
  );
  if (stored?.command !== input.command || stored.receipt.outcome.kind !== "success")
    return yield* Effect.fail(unavailable);
  const value = stored.receipt.outcome.value;
  const ref = record(record(value)?.ref);
  if (
    ref?.viewId !== input.ref.viewId ||
    ref.sourceVersion !== input.ref.sourceVersion ||
    ref.proposalDigest !== input.ref.proposalDigest
  )
    return yield* Effect.fail(unavailable);
  return { view: replayed.view, value };
});
