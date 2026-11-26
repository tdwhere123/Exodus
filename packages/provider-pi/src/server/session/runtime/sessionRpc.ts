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
  | "initialActivationPending"
  | "initialRequestStarted"
  | "connection"
  | "closed"
  | "stopRequested"
  | "unsolicitedActivityDetected"
  | "started"
  | "sessionEventPermit"
  | "startConnection"
  | "initialActivationDone"
  | "sessionEntity"
  | "emit"
  | "extensionStatusReset"
  | "updateProviderSession"
  | "input"
  | "protocolError"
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
      if (!self.core.initialActivationPending || self.core.initialRequestStarted)
        return yield* self.core.connection.request(record, timeoutMs);
      self.core.initialRequestStarted = true;
      return yield* self.core.connection.request(record, timeoutMs).pipe(
        Effect.catchTags({
          PiRpcError: Effect.fn("PiAdapter.recoverSpawnSession")(function* (error: PiRpcError) {
            if (
              self.core.closed ||
              self.core.stopRequested ||
              self.core.unsolicitedActivityDetected ||
              (error.operation !== "read" && error.operation !== "write")
            )
              return yield* error;
            // Pi can exit on an unusable --session before RPC starts.
            // Finish failing its queue before retiring the readers.
            yield* Queue.fail(self.core.connection.events, error);
            yield* Scope.close(self.core.started.scope, Exit.void);
            yield* self.core.sessionEventPermit.withPermits(1)(
              self.dependencies.cancelPendingPrompts(yield* DateTime.now),
            );
            self.core.started = yield* self.core.startConnection();
            self.core.connection = self.core.started.connection;
            if (self.core.closed || self.core.stopRequested) {
              yield* self.core.connection.terminate;
              return yield* error;
            }
            return yield* self.core.connection.request(record, timeoutMs);
          }),
        }),
        Effect.ensuring(
          Effect.gen(function* () {
            self.core.initialActivationPending = false;
            yield* Deferred.succeed(self.core.initialActivationDone, undefined);
          }),
        ),
      );
    },
  );

  get selectionCtx() {
    const self = this;
    return {
      request: self.request,
      protocolError: self.core.protocolError,
      publishModel: (model: string, updatedAt: DateTime.Utc) => {
        self.core.sessionEntity = { ...self.core.sessionEntity, model, updatedAt };
        return self.core.emit({
          type: "provider_session.updated",
          driver: PI_PROVIDER,
          providerSession: self.core.sessionEntity,
        });
      },
    };
  }

  readonly lifecycleRequest = Effect.fn("PiAdapter.lifecycleRequest")(
    { self: this },
    function* (this: PiSessionRpc, record: PiRpcRecord) {
      const self = this;
      if (self.core.extensionStatusReset !== null)
        return yield* self.core.protocolError("A Pi session lifecycle request is already pending");
      const reset = {
        previous: self.core.sessionEntity.extensionStatuses ?? [],
        touched: new Set<string>(),
        ready: yield* Deferred.make<void, ProviderAdapter.ProviderAdapterProtocolError>(),
      };
      self.core.extensionStatusReset = reset;
      return yield* Effect.gen(function* () {
        // RPC responses bypass the pump. Reset after all earlier native notifications.
        if (
          !(yield* Queue.offer(self.core.connection.events, {
            type: "exodus.extension_status_reset",
            reset,
          }))
        )
          return yield* self.core.protocolError("Pi transport closed during status reset");
        yield* Deferred.await(reset.ready);
        const result = yield* self.request(record, PI_SESSION_TIMEOUT_MS);
        if (recordField(result, "cancelled") === true) {
          yield* self.core.sessionEventPermit.withPermits(1)(
            Effect.gen(function* () {
              if (self.core.closed || self.core.stopRequested) return;
              const statuses = reconcileCancelledPiExtensionStatuses(
                reset.previous,
                reset.touched,
                self.core.sessionEntity.extensionStatuses ?? [],
              );
              if (statuses === null) return;
              self.core.sessionEntity = { ...self.core.sessionEntity, extensionStatuses: statuses };
              yield* self.core.updateProviderSession(self.core.sessionEntity.status);
            }),
          );
        }
        return result;
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (self.core.extensionStatusReset === reset) self.core.extensionStatusReset = null;
          }),
        ),
      );
    },
    (effect, record) =>
      effect.pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Pi session lifecycle request failed", {
            providerSessionId: this.core.input.providerSessionId,
            operation: record["type"],
            errorTag: error._tag,
          }),
        ),
        // A failed lifecycle RPC can leave Pi's previous native session disposed.
        Effect.tapError((error) =>
          error._tag === "PiRpcError" || error._tag === "PiRpcTimeoutError"
            ? this.core.connection.terminate
            : Effect.void,
        ),
        Effect.onInterrupt(() => this.core.connection.terminate),
      ),
  );
}
