import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Queue from "effect/Queue";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import {
  piRecordField as recordField,
  type PiRpcError,
  type PiRpcRecord,
} from "../../protocol/rpc.ts";
import { reconcileCancelledPiExtensionStatuses } from "../../protocol/extensionUi.ts";
import type { PiExtensionUiBridge } from "./extensionUiBridge.ts";
import {
  PI_PROVIDER,
  PI_REQUEST_TIMEOUT_MS,
  PI_SESSION_TIMEOUT_MS,
  type PiSessionCore,
} from "./sessionCore.ts";

type SessionCore = Pick<
  PiSessionCore,
  "deps" | "emit" | "lifecycle" | "state" | "updateProviderSession"
>;

type Dependencies = {
  readonly cancelPendingPrompts: PiExtensionUiBridge["cancelPendingPrompts"];
};

export class PiSessionRpc {
  private readonly core: SessionCore;
  private readonly dependencies: Dependencies;

  constructor(core: SessionCore, dependencies: Dependencies) {
    this.core = core;
    this.dependencies = dependencies;
  }

  readonly request = Effect.fnUntraced(
    { self: this },
    function* (this: PiSessionRpc, record: PiRpcRecord, timeoutMs = PI_REQUEST_TIMEOUT_MS) {
      const self = this;
      if (!self.core.state.initialActivationPending || self.core.state.initialRequestStarted)
        return yield* self.core.state.connection.request(record, timeoutMs);
      self.core.state.initialRequestStarted = true;
      return yield* self.core.state.connection.request(record, timeoutMs).pipe(
        Effect.catchTags({
          PiRpcError: Effect.fn("PiAdapter.recoverSpawnSession")(function* (error: PiRpcError) {
            if (
              self.core.state.closed ||
              self.core.state.stopRequested ||
              self.core.state.unsolicitedActivityDetected ||
              (error.operation !== "read" && error.operation !== "write")
            )
              return yield* error;
            // Pi can exit on an unusable --session before RPC starts.
            // Finish failing its queue before retiring the readers.
            yield* Queue.fail(self.core.state.connection.events, error);
            yield* Scope.close(self.core.state.started.scope, Exit.void);
            yield* self.core.deps.sessionEventPermit.withPermits(1)(
              self.dependencies.cancelPendingPrompts(yield* DateTime.now),
            );
            self.core.lifecycle.installConnection(yield* self.core.deps.startConnection());
            if (self.core.state.closed || self.core.state.stopRequested) {
              yield* self.core.state.connection.terminate;
              return yield* error;
            }
            return yield* self.core.state.connection.request(record, timeoutMs);
          }),
        }),
        Effect.ensuring(
          Effect.gen(function* () {
            self.core.state.initialActivationPending = false;
            yield* Deferred.succeed(self.core.deps.initialActivationDone, undefined);
          }),
        ),
      );
    },
  );

  get selectionCtx() {
    const self = this;
    return {
      request: self.request,
      protocolError: self.core.deps.protocolError,
      publishModel: (model: string, updatedAt: DateTime.Utc) => {
        self.core.state.sessionEntity = { ...self.core.state.sessionEntity, model, updatedAt };
        return self.core.emit({
          type: "provider_session.updated",
          driver: PI_PROVIDER,
          providerSession: self.core.state.sessionEntity,
        });
      },
    };
  }

  readonly lifecycleRequest = Effect.fn("PiAdapter.lifecycleRequest")(
    { self: this },
    function* (this: PiSessionRpc, record: PiRpcRecord) {
      const self = this;
      if (self.core.state.extensionStatusReset !== null)
        return yield* self.core.deps.protocolError(
          "A Pi session lifecycle request is already pending",
        );
      const reset = {
        previous: self.core.state.sessionEntity.extensionStatuses ?? [],
        touched: new Set<string>(),
        ready: yield* Deferred.make<void, ProviderAdapter.ProviderAdapterProtocolError>(),
      };
      self.core.state.extensionStatusReset = reset;
      return yield* Effect.gen(function* () {
        // RPC responses bypass the pump. Reset after all earlier native notifications.
        if (
          !(yield* Queue.offer(self.core.state.connection.events, {
            type: "exodus.extension_status_reset",
            reset,
          }))
        )
          return yield* self.core.deps.protocolError("Pi transport closed during status reset");
        yield* Deferred.await(reset.ready);
        const result = yield* self.request(record, PI_SESSION_TIMEOUT_MS);
        if (recordField(result, "cancelled") === true) {
          yield* self.core.deps.sessionEventPermit.withPermits(1)(
            Effect.gen(function* () {
              if (self.core.state.closed || self.core.state.stopRequested) return;
              const statuses = reconcileCancelledPiExtensionStatuses(
                reset.previous,
                reset.touched,
                self.core.state.sessionEntity.extensionStatuses ?? [],
              );
              if (statuses === null) return;
              self.core.state.sessionEntity = {
                ...self.core.state.sessionEntity,
                extensionStatuses: statuses,
              };
              yield* self.core.updateProviderSession(self.core.state.sessionEntity.status);
            }),
          );
        }
        return result;
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (self.core.state.extensionStatusReset === reset)
              self.core.state.extensionStatusReset = null;
          }),
        ),
      );
    },
    (effect, record) =>
      effect.pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Pi session lifecycle request failed", {
            providerSessionId: this.core.deps.input.providerSessionId,
            operation: record["type"],
            errorTag: error._tag,
          }),
        ),
        // A failed lifecycle RPC can leave Pi's previous native session disposed.
        Effect.tapError((error) =>
          error._tag === "PiRpcError" || error._tag === "PiRpcTimeoutError"
            ? this.core.state.connection.terminate
            : Effect.void,
        ),
        Effect.onInterrupt(() => this.core.state.connection.terminate),
      ),
  );
}
