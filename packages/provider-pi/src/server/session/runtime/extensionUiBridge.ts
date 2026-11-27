import type { OrchestrationV2RuntimeRequest } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import { piRecordString as recordString, type PiRpcRecord } from "../../protocol/rpc.ts";
import {
  applyPiExtensionStatusUpdate,
  buildPiExtensionUiPrompt,
  encodePiExtensionUiResponse,
  formatPiExtensionError,
  isPiExtensionUiPromptMethod,
  matchPiCustomAnswerFollowUpPrefix,
  parsePiExtensionNotify,
  parsePiExtensionStatusUpdate,
  piApprovalScopeKey,
  piExtensionUiResponseRecord,
  type PiBuiltUiPrompt,
} from "../../protocol/extensionUi.ts";
import { emitSystemNotice } from "../../execution/compaction.ts";
import { baseItemFields, emitItemNode, itemOrdinal } from "../../execution/streamProjection.ts";
import { updateAsyncSubagents } from "../../execution/subagentProjection.ts";

interface PendingPiPrompt extends Omit<PiBuiltUiPrompt, "runtimeRequest"> {
  expirationFiber: Fiber.Fiber<void> | null;
  runtimeRequest: OrchestrationV2RuntimeRequest;
}

import { PI_PROVIDER, type PiSessionCore } from "./sessionCore.ts";

type SessionCore = Pick<
  PiSessionCore,
  "deps" | "emit" | "projectionCtx" | "state" | "toolProjectionCtx" | "updateProviderSession"
>;

export class PiExtensionUiBridge {
  private readonly core: SessionCore;

  constructor(core: SessionCore) {
    this.core = core;
  }

  private readonly pendingPrompts = new Map<string, PendingPiPrompt>();

  // Custom answers waiting for their ask_user_question follow-up input, keyed by title prefix.
  // FIFO per prefix: the extension asks each follow-up right after its own select is answered.
  private readonly customAnswerFollowUps = new Map<string, string[]>();

  private readonly sessionApprovals = new Set<string>();

  readonly updateExtensionStatus = Effect.fnUntraced(
    { self: this },
    function* (this: PiExtensionUiBridge, event: PiRpcRecord) {
      const self = this;
      if (
        self.core.state.closed ||
        self.core.state.stopRequested ||
        self.core.state.runtimeRetired ||
        self.core.state.unsolicitedActivityDetected ||
        self.core.state.sessionEntity.status === "stopped"
      )
        return;
      const update = parsePiExtensionStatusUpdate(event);
      if (update === null) return;
      const statuses = self.core.state.sessionEntity.extensionStatuses ?? [];
      if (
        self.core.state.extensionStatusReset?.previous.some((status) => status.key === update.key)
      ) {
        self.core.state.extensionStatusReset.touched.add(update.key);
      }
      const nextStatuses = applyPiExtensionStatusUpdate(statuses, update);
      if (nextStatuses === null) return;
      self.core.state.sessionEntity = {
        ...self.core.state.sessionEntity,
        extensionStatuses: nextStatuses,
      };
      yield* self.core.updateProviderSession(self.core.state.sessionEntity.status);
    },
  );

  readonly clearExtensionStatuses = Effect.fn("PiAdapter.clearExtensionStatuses")(
    { self: this },
    function* (this: PiExtensionUiBridge) {
      const self = this;
      if (self.core.state.sessionEntity.extensionStatuses?.length === 0) return;
      self.core.state.sessionEntity = { ...self.core.state.sessionEntity, extensionStatuses: [] };
      yield* self.core.updateProviderSession(self.core.state.sessionEntity.status);
    },
  );

  private readonly settlePrompt = Effect.fnUntraced(
    { self: this },
    function* (
      this: PiExtensionUiBridge,
      pending: PendingPiPrompt,
      status: "resolved" | "cancelled",
      resolvedAt: DateTime.Utc,
    ) {
      const self = this;
      const itemStatus = status === "resolved" ? "completed" : "cancelled";
      pending.runtimeRequest = {
        ...pending.runtimeRequest,
        status,
        resolvedAt,
      };
      yield* self.core.emit({
        type: "runtime_request.updated",
        driver: PI_PROVIDER,
        threadId: pending.node.threadId,
        runtimeRequest: pending.runtimeRequest,
      });
      yield* self.core.emit({
        type: "node.updated",
        driver: PI_PROVIDER,
        node: { ...pending.node, status: itemStatus, completedAt: resolvedAt },
      });
      yield* self.core.emit({
        type: "turn_item.updated",
        driver: PI_PROVIDER,
        turnItem: {
          ...pending.turnItem,
          status: itemStatus,
          completedAt: resolvedAt,
          updatedAt: resolvedAt,
        },
      });
    },
  );

  private readonly cancelPrompt = Effect.fn("PiAdapter.cancelPrompt")(
    { self: this },
    function* (this: PiExtensionUiBridge, pending: PendingPiPrompt, resolvedAt: DateTime.Utc) {
      const self = this;
      if (pending.expirationFiber !== null) yield* Fiber.interrupt(pending.expirationFiber);
      yield* self.core.state.connection
        .send(piExtensionUiResponseRecord(pending.nativeRequestId, { cancelled: true }))
        .pipe(Effect.ignore);
      yield* self.settlePrompt(pending, "cancelled", resolvedAt);
    },
  );

  readonly cancelPendingPrompts = Effect.fn("PiAdapter.cancelPendingPrompts")(
    { self: this },
    function* (this: PiExtensionUiBridge, resolvedAt: DateTime.Utc) {
      const self = this;
      const pending = Array.from(self.pendingPrompts.values());
      self.pendingPrompts.clear();
      self.customAnswerFollowUps.clear();
      yield* Effect.forEach(pending, (prompt) => self.cancelPrompt(prompt, resolvedAt), {
        discard: true,
      });
    },
  );

  readonly handleExtensionUiRequest = Effect.fnUntraced(
    { self: this },
    function* (this: PiExtensionUiBridge, event: PiRpcRecord) {
      const self = this;
      const method = recordString(event, "method");
      const nativeRequestId = recordString(event, "id");
      if (method === undefined) return;
      if (method === "notify") {
        const state = self.core.state.threadState;
        const turn = state?.activeTurn ?? null;
        const notify = parsePiExtensionNotify(event);
        if (turn === null || notify === null) return;
        yield* emitSystemNotice(
          self.core.projectionCtx,
          turn,
          `notify:${turn.providerTurn.id}:${turn.nextItemOrdinal}`,
          notify.message,
          notify.level,
        );
        return;
      }
      if (method === "setWidget" && recordString(event, "widgetKey") === "subagent-async") {
        yield* updateAsyncSubagents(self.core.toolProjectionCtx, event);
        return;
      }
      if (!isPiExtensionUiPromptMethod(method)) {
        yield* Effect.logDebug("Ignoring pi extension UI update.", { method });
        return;
      }
      if (nativeRequestId === undefined) return;
      const followUpPrefix = matchPiCustomAnswerFollowUpPrefix(
        method,
        event,
        self.customAnswerFollowUps.keys(),
      );
      if (followUpPrefix !== undefined) {
        const queued = self.customAnswerFollowUps.get(followUpPrefix) ?? [];
        const value = queued.shift() ?? "";
        if (queued.length === 0) self.customAnswerFollowUps.delete(followUpPrefix);
        yield* self.core.state.connection.send(
          piExtensionUiResponseRecord(nativeRequestId, { value }),
        );
        return;
      }
      const approvalKey = piApprovalScopeKey(event);
      if (method === "confirm" && self.sessionApprovals.has(approvalKey)) {
        yield* self.core.state.connection.send(
          piExtensionUiResponseRecord(nativeRequestId, { confirmed: true }),
        );
        return;
      }
      const state = self.core.state.threadState;
      const turn = state?.activeTurn ?? null;
      const createdAt = yield* DateTime.now;
      const requestId = yield* self.core.deps.idAllocator.allocate.runtimeRequest({
        driver: PI_PROVIDER,
        ...(turn === null ? {} : { providerTurnId: turn.providerTurn.id }),
        nativeRequestId,
      });
      const prompt = buildPiExtensionUiPrompt({
        method,
        nativeRequestId,
        event,
        approvalKey,
        requestId,
        nodeId: self.core.deps.idAllocator.derive.approvalNode({ requestId }),
        turnItemId: self.core.deps.idAllocator.derive.approvalTurnItem({ requestId }),
        threadId:
          turn?.turnInput.threadId ??
          state?.providerThread.appThreadId ??
          self.core.deps.input.threadId,
        runId: turn?.turnInput.runId ?? null,
        rootNodeId: turn?.turnInput.rootNodeId ?? null,
        providerSessionId: self.core.deps.input.providerSessionId,
        providerThreadId: state?.providerThread.id ?? null,
        providerTurnId: turn?.providerTurn.id ?? null,
        ordinal: turn === null ? 0 : itemOrdinal(turn, nativeRequestId),
        createdAt,
        toolArgs: turn?.toolArgs,
      });
      const pending: PendingPiPrompt = { ...prompt, expirationFiber: null };
      self.pendingPrompts.set(String(requestId), pending);
      yield* self.core.emit({
        type: "runtime_request.updated",
        driver: PI_PROVIDER,
        threadId: prompt.node.threadId,
        runtimeRequest: prompt.runtimeRequest,
      });
      yield* self.core.emit({ type: "node.updated", driver: PI_PROVIDER, node: prompt.node });
      yield* self.core.emit({
        type: "turn_item.updated",
        driver: PI_PROVIDER,
        turnItem: prompt.turnItem,
      });
      if (prompt.expiresAt !== null) {
        const now = yield* DateTime.now;
        pending.expirationFiber = yield* Effect.sleep(
          Duration.millis(Math.max(0, prompt.expiresAt - DateTime.toEpochMillis(now))),
        ).pipe(
          Effect.andThen(
            Queue.offer(self.core.state.connection.events, {
              type: "exodus.ui_request_expired",
              requestId: String(requestId),
              pending,
            }),
          ),
          Effect.asVoid,
          Effect.forkIn(self.core.deps.scope),
        );
      }
    },
  );

  readonly emitExtensionError = Effect.fnUntraced(
    { self: this },
    function* (this: PiExtensionUiBridge, event: PiRpcRecord) {
      const self = this;
      const state = self.core.state.threadState;
      const turn = state?.activeTurn ?? null;
      if (turn === null) {
        self.core.state.outOfTurnExtensionErrors.push(event);
        return;
      }
      const emittedAt = yield* DateTime.now;
      const nativeItemId = `extension-error:${turn.providerTurn.id}:${turn.nextItemOrdinal}`;
      const { extensionName, message } = formatPiExtensionError(event);
      const failure = makeProviderFailure({
        message,
        class: "provider_error",
        retryable: false,
      });
      yield* emitItemNode(
        self.core.projectionCtx,
        turn,
        nativeItemId,
        "system",
        "failed",
        emittedAt,
        emittedAt,
      );
      yield* self.core.emit({
        type: "turn_item.updated",
        driver: PI_PROVIDER,
        turnItem: {
          ...baseItemFields(
            self.core.deps.idAllocator.derive,
            turn,
            nativeItemId,
            emittedAt,
            emittedAt,
          ),
          status: "failed",
          title: extensionName,
          completedAt: emittedAt,
          type: "error",
          failure,
        },
      });
    },
  );

  readonly expirePrompt = Effect.fnUntraced(
    { self: this },
    function* (this: PiExtensionUiBridge, event: PiRpcRecord) {
      const self = this;
      const requestId = recordString(event, "requestId");
      if (requestId === undefined) return;
      const pending = self.pendingPrompts.get(requestId);
      if (pending === undefined || pending !== event["pending"]) return;
      self.pendingPrompts.delete(requestId);
      yield* self.cancelPrompt(pending, yield* DateTime.now);
      return;
    },
  );

  readonly respondToRuntimeRequest: NonNullable<
    ProviderAdapter.ProviderAdapterV2SessionRuntime["respondToRuntimeRequest"]
  > = Effect.fn("PiAdapter.respondToRuntimeRequest")(
    { self: this },
    function* (this: PiExtensionUiBridge, requestInput) {
      const self = this;
      const pending = self.pendingPrompts.get(String(requestInput.requestId));
      if (pending === undefined) {
        return yield* self.core.deps.protocolError(
          `No pending Pi extension request ${requestInput.requestId}`,
        );
      }
      const answeredAt = yield* DateTime.now;
      if (pending.expiresAt !== null && DateTime.toEpochMillis(answeredAt) >= pending.expiresAt) {
        self.pendingPrompts.delete(String(requestInput.requestId));
        yield* self.cancelPrompt(pending, answeredAt);
        return yield* self.core.deps.protocolError(
          `Pi extension request ${requestInput.requestId} has expired`,
        );
      }
      const encoded = encodePiExtensionUiResponse(
        pending,
        requestInput.decision,
        requestInput.answers,
      );
      if (encoded.customAnswerFollowUp !== undefined) {
        const { titlePrefix, value } = encoded.customAnswerFollowUp;
        self.customAnswerFollowUps.set(titlePrefix, [
          ...(self.customAnswerFollowUps.get(titlePrefix) ?? []),
          value,
        ]);
      }
      yield* self.core.state.connection.send(encoded.record);
      self.pendingPrompts.delete(String(requestInput.requestId));
      if (pending.expirationFiber !== null) yield* Fiber.interrupt(pending.expirationFiber);
      if (pending.method === "confirm" && requestInput.decision === "acceptForSession") {
        self.sessionApprovals.add(pending.approvalKey);
      }
      yield* self.settlePrompt(pending, "resolved", yield* DateTime.now);
    },
    (effect, requestInput) =>
      effect.pipe(
        this.core.deps.sessionEventPermit.withPermits(1),
        Effect.mapError(
          (cause) =>
            new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
              driver: PI_PROVIDER,
              requestId: requestInput.requestId,
              cause,
            }),
        ),
      ),
  );
}
