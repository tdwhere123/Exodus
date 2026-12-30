import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  DEFAULT_RESOURCE_ADMISSION_SETTINGS,
  PHYSICAL_RESOURCE_NOTICE_MAX_RETENTION_COUNT,
  ResourceAdmissionSettings,
} from "@exodus/contracts/host";
import { resolveOperationScope } from "../../platform/process/scope/agentScope.ts";
import type { IsolatedExec } from "../../platform/process/scope/desktopOperationScope.ts";
import type { DomainLock } from "../../platform/process/scope/linuxOperationScope.ts";
import {
  HOST_RESOURCE_MAX_STALENESS_MS,
  HostResources,
  type ResourceSample,
} from "../perception/telemetry/HostResources.ts";
import * as ServerSettings from "../settings/serverSettings.ts";
import {
  recordOperationalNotices,
  mapOperationalNoticeKind,
  type AdmissionNotice,
} from "./resourceNotices.ts";

export class OperationWorkspaceReservation extends Context.Reference<
  | {
      readonly tryReserve: (path: Path.Path, canonicalCwd: string, directory: string) => boolean;
      readonly release: (directory: string) => Effect.Effect<void>;
    }
  | undefined
>("@exodus/server/host/admission/resourceAdmission/OperationWorkspaceReservation", {
  defaultValue: () => undefined,
}) {}

const GiB = 1024 ** 3;
const leaseMs = 30_000;
const monotonicMillis = Clock.monotonicTimeNanos.pipe(
  Effect.map((nanos) => Number(nanos / 1_000_000n)),
);

type Phase =
  | "waiting"
  | "reserved"
  | "launching"
  | "running"
  | "draining"
  | "cleanup_unknown"
  | "terminal";
type WaitReason = "slot" | "pressure" | "stale" | "containment";
type AdmissionDecision = WaitReason | "impossible" | "reserve";

type AuthorizedOperation =
  | { readonly kind: "bounded_read"; readonly maxBytes: number }
  | { readonly kind: "shell" | "build" | "test" | "typecheck" | "script" };

export function classifyAuthorizedOperation(operation: AuthorizedOperation) {
  return operation.kind === "bounded_read" &&
    Number.isSafeInteger(operation.maxBytes) &&
    operation.maxBytes >= 0 &&
    operation.maxBytes <= 64 * 1024
    ? "light"
    : "heavy";
}

const isAdmissionPolicy = Schema.is(ResourceAdmissionSettings);

function safeAdmissionPolicy(
  policy: ResourceAdmissionSettings | undefined,
): ResourceAdmissionSettings {
  return isAdmissionPolicy(policy) ? policy : DEFAULT_RESOURCE_ADMISSION_SETTINGS;
}

export function decideReservation(input: {
  sample: ResourceSample;
  epoch: string;
  now: number;
  requested: number;
  reserved: number;
  contained: boolean;
  desktop?: boolean;
  activeHeavy?: number;
  policy?: ResourceAdmissionSettings;
}): AdmissionDecision {
  const { sample, requested, reserved } = input;
  const policy = safeAdmissionPolicy(input.policy);
  const watermark = policy.safetyWatermarkBytes;
  const activeHeavy = input.activeHeavy ?? (reserved > 0 ? 1 : 0);
  if (!Number.isSafeInteger(requested) || requested <= 0) return "impossible";
  if (
    sample.epoch !== input.epoch ||
    sample.freshness !== "fresh" ||
    sample.sampledAt > input.now ||
    input.now - sample.sampledAt > HOST_RESOURCE_MAX_STALENESS_MS
  )
    return "stale";
  // A desktop host samples its own OS. The Linux VM cap is verified inside the container at launch.
  const total = input.desktop ? sample.totalMemoryBytes : sample.guestTotalBytes;
  const available = input.desktop ? sample.availableMemoryBytes : sample.guestHeadroomBytes;
  if (
    !input.contained ||
    total === null ||
    available === null ||
    (!input.desktop && !sample.memoryDomains.length) ||
    sample.memoryDomains.some((d) => d.headroomBytes === null || d.limitBytes === null)
  )
    return "containment";
  const limits = [
    total,
    ...sample.memoryDomains.flatMap((d) =>
      typeof d.limitBytes === "number" ? [d.limitBytes] : [],
    ),
  ];
  if (limits.some((limit) => limit - watermark < requested)) return "impossible";
  if (activeHeavy >= policy.maxConcurrentHeavy) return "slot";
  const headroom = [
    available,
    ...sample.memoryDomains.flatMap((d) =>
      typeof d.headroomBytes === "number" ? [d.headroomBytes] : [],
    ),
  ];
  return headroom.every((value) => value - watermark - reserved >= requested)
    ? "reserve"
    : "pressure";
}

interface Operation {
  readonly operationId: string;
  readonly epoch: string;
  readonly runId: string;
  readonly sessionId: string;
  readonly requestedBytes: number;
  readonly directory: string;
  phase: Phase;
  waitReason: WaitReason | null;
  expiresAt: number;
  scopeCreated: boolean;
  workspaceCwd?: string;
  containerId?: string;
}

export interface AdmissionSnapshot {
  readonly epoch: string;
  readonly revision: number;
  readonly operations: readonly (Pick<
    Operation,
    "operationId" | "runId" | "phase" | "requestedBytes" | "waitReason"
  > & {
    queuePosition: number | null;
    containment: "verified" | "unknown";
  })[];
  readonly reservedBytes: number;
  readonly availableBytes: number | null;
  readonly heavyAdmissionFreeSlots: number | null;
  readonly notices: readonly AdmissionNotice[];
}

type Action = "reserve" | "launch" | "confirm" | "renew" | "finish";
export interface ResourceRequest {
  readonly cwd: string;
  readonly workload: AuthorizedOperation;
  readonly action: Action;
  readonly operationId: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly epoch?: string | undefined;
  readonly pid?: number | undefined;
  readonly exitSignal?: "SIGKILL" | undefined;
}

interface PermitResponse {
  readonly status: number;
  readonly reason: string;
  readonly epoch?: string;
  readonly directory?: string;
  readonly containerId?: string;
  readonly isolatedExec?: IsolatedExec;
  readonly operationId?: string;
}

export class PhysicalResourceAdmission extends Context.Service<
  PhysicalResourceAdmission,
  {
    readonly snapshot: SubscriptionRef.SubscriptionRef<AdmissionSnapshot>;
    readonly handle: (request: ResourceRequest) => Effect.Effect<PermitResponse>;
    readonly reconcileStartup: () => Effect.Effect<boolean>;
  }
>()("@exodus/server/host/admission/resourceAdmission/PhysicalResourceAdmission") {}

export const make = Effect.fn("PhysicalResourceAdmission.make")(function* () {
  const epoch = uuidV4Unsafe();
  const snapshot = yield* SubscriptionRef.make<AdmissionSnapshot>({
    epoch,
    revision: 0,
    operations: [],
    notices: [],
    reservedBytes: 0,
    availableBytes: null,
    heavyAdmissionFreeSlots: null,
  });
  const scope = yield* resolveOperationScope();
  const response = (status: number, reason: string): PermitResponse => ({ status, reason, epoch });
  const boundedRead = response(204, "bounded_read");
  const unavailable = response(
    503,
    scope?.kind === "desktop" ? "linux_runtime_unavailable" : "containment_unavailable",
  );
  if (!scope) {
    return PhysicalResourceAdmission.of({
      snapshot,
      handle: Effect.fn("PhysicalResourceAdmission.handle")((req: ResourceRequest) =>
        Effect.succeed(
          classifyAuthorizedOperation(req.workload) === "light" ? boundedRead : unavailable,
        ),
      ),
      reconcileStartup: Effect.fn("PhysicalResourceAdmission.reconcileStartup")(() =>
        Effect.succeed(false),
      ),
    });
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspace = yield* OperationWorkspaceReservation;
  const host = (yield* HostResources).perception;
  const guard = yield* Semaphore.make(1);
  const operations = new Map<string, Operation>();
  const notices: AdmissionNotice[] = [];
  const clock = yield* Clock.Clock;
  const refusals = new Map<
    string,
    Pick<Operation, "sessionId" | "runId"> & { response: PermitResponse }
  >();
  let revision = 0;
  let noticeSequence = 0;
  let admittedSampleRevision = 0;
  let availableBytes: number | null = null;
  const reserved = () =>
    [...operations.values()].reduce(
      (total, op) =>
        op.phase === "waiting" || op.phase === "terminal" ? total : total + op.requestedBytes,
      0,
    );
  const activeHeavy = () =>
    [...operations.values()].filter((op) => op.phase !== "waiting" && op.phase !== "terminal")
      .length;
  const settings = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  const admissionPolicy = Effect.gen(function* () {
    if (settings === undefined) return DEFAULT_RESOURCE_ADMISSION_SETTINGS;
    return yield* settings.getSettings.pipe(
      Effect.map((value) => safeAdmissionPolicy(value.resourceAdmission)),
      Effect.orElseSucceed(() => DEFAULT_RESOURCE_ADMISSION_SETTINGS),
    );
  });
  const waiterWakes = yield* Queue.sliding<void>(1);
  let waitersActive = false;

  const publish = Effect.fn("PhysicalResourceAdmission.publish")(function* () {
    let position = 0;
    const items = [...operations.values()].map((op) => ({
      operationId: op.operationId,
      runId: op.runId,
      phase: op.phase,
      requestedBytes: op.requestedBytes,
      containment: op.phase === "running" ? ("verified" as const) : ("unknown" as const),
      waitReason: op.waitReason,
      queuePosition: op.phase === "waiting" ? ++position : null,
    }));
    yield* SubscriptionRef.set(snapshot, {
      epoch,
      revision: ++revision,
      operations: items,
      reservedBytes: reserved(),
      availableBytes,
      heavyAdmissionFreeSlots: owned
        ? Math.max(0, (yield* admissionPolicy).maxConcurrentHeavy - activeHeavy())
        : null,
      notices: notices.slice(),
    });
    yield* host?.setHeavyActivity(items.length > 0) ?? Effect.void;
    if (items.length > 0 || waitersActive) {
      waitersActive = items.length > 0;
      yield* Queue.offer(waiterWakes, undefined);
    }
  });
  const transition = (op: Operation, phase: Phase, reason: string) => {
    op.phase = phase;
    // Phase churn must not evict user-visible transitions before the journal drains.
    if (mapOperationalNoticeKind(reason, phase) === null) return;
    notices.push({
      sequence: ++noticeSequence,
      occurredAt: clock.currentTimeMillisUnsafe(),
      runId: op.runId,
      operationId: op.operationId,
      phase,
      reason,
    });
    if (notices.length > PHYSICAL_RESOURCE_NOTICE_MAX_RETENTION_COUNT) notices.shift();
  };

  yield* recordOperationalNotices(epoch, SubscriptionRef.changes(snapshot));

  let lock: DomainLock | null = null;
  let owned = false;
  yield* Effect.addFinalizer(() =>
    lock === null ? Effect.void : Effect.promise(() => lock!.close()),
  );
  const quarantinedOps = new Set<string>();
  const drainScope = Effect.fn("PhysicalResourceAdmission.drainScope")(
    function* (directory: string, current: boolean, containerId?: string) {
      if (scope.kind === "desktop") return yield* scope.drainOperationScope(directory, containerId);
      return yield* scope.drainOperationScope(directory, current);
    },
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.orElseSucceed(() => ({ empty: false, oomKilled: null })),
  );
  const drain = Effect.fn("PhysicalResourceAdmission.drain")(function* (
    op: Operation,
    exitSignal?: "SIGKILL",
  ) {
    if (op.phase !== "cleanup_unknown" && op.phase !== "draining") {
      transition(op, "draining", "release");
    }
    const result = op.scopeCreated
      ? yield* drainScope(op.directory, op.epoch === epoch, op.containerId)
      : { empty: true, oomKilled: false };
    if (result.empty) {
      quarantinedOps.delete(op.operationId);
      if (op.scopeCreated && workspace) yield* workspace.release(op.directory);
      const reason = result.oomKilled
        ? "confirmed_oom"
        : exitSignal === "SIGKILL"
          ? "unexplained_sigkill"
          : "released";
      transition(op, "terminal", reason);
      operations.delete(op.operationId);
      return reason;
    } else if (!quarantinedOps.has(op.operationId)) {
      quarantinedOps.add(op.operationId);
      transition(op, "cleanup_unknown", "unverified_drain");
    }
    return "cleanup_unknown";
  });

  const reconcile = Effect.gen(function* () {
    const scan = yield* scope.scanOperationScopes();
    if (!scan.ok) return false;
    for (const { directory, capBytes: requestedBytes } of scan.scopes) {
      if ([...operations.values()].some((existing) => existing.directory === directory)) {
        continue;
      }
      if (requestedBytes === null) {
        // A surviving unbounded or unreadable scope cannot safely share this domain.
        // Remove only an empty scope. A later claim can retry after its descendants exit.
        const result = yield* drainScope(directory, false);
        if (!result.empty) return false;
        if (workspace) yield* workspace.release(directory);
        continue;
      }
      const op: Operation = {
        operationId: directory,
        epoch: "prior",
        runId: "",
        sessionId: "",
        requestedBytes,
        directory,
        phase: "cleanup_unknown",
        expiresAt: 0,
        waitReason: null,
        scopeCreated: true,
      };
      operations.set(op.operationId, op);
      yield* drain(op);
    }
    yield* publish();
    return true;
  }).pipe(
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.orElseSucceed(() => false),
  );
  const claim = Effect.gen(function* () {
    if (owned || !host) return;
    lock ??= yield* Effect.tryPromise({
      try: scope.lockPhysicalDomain,
      catch: () => ({ _tag: "domain_lock_unavailable" }) as const,
    }).pipe(Effect.orElseSucceed(() => null));
    if (lock !== null) {
      owned = yield* reconcile;
      yield* publish();
    }
  }).pipe(Effect.uninterruptible);
  const prepareDomain =
    scope.kind === "desktop"
      ? scope.prepareWorkloadDomain().pipe(Effect.orElseSucceed(() => false))
      : scope.prepareWorkloadDomain().pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.orElseSucceed(() => false),
        );

  const updateWaiters = Effect.fn("PhysicalResourceAdmission.admit")(function* (
    sample: ResourceSample,
    expectedEpoch: string,
    incoming?: Operation,
  ) {
    if (sample.revision < admittedSampleRevision)
      return incoming ? { status: 503, reason: "stale", epoch } : undefined;
    admittedSampleRevision = sample.revision;
    availableBytes =
      scope.kind === "desktop"
        ? sample.availableMemoryBytes
        : sample.guestHeadroomBytes === null
          ? null
          : Math.min(
              sample.guestHeadroomBytes,
              ...sample.memoryDomains.flatMap((d) =>
                typeof d.headroomBytes === "number" ? [d.headroomBytes] : [],
              ),
            );
    let changed = false;
    const leaseNow = yield* monotonicMillis;
    for (const op of operations.values()) {
      if (op.expiresAt <= leaseNow || op.phase === "cleanup_unknown") {
        const before = op.phase;
        yield* drain(op);
        changed ||= before !== op.phase;
      }
    }
    const policy = yield* admissionPolicy;
    // Run the new request last, under the same lock and policy as the FIFO head.
    let blocked: WaitReason | undefined;
    const candidates = incoming ? [...operations.values(), incoming] : operations.values();
    for (const next of candidates) {
      if (next.phase !== "waiting" || (blocked && next !== incoming)) continue;
      let decision: AdmissionDecision =
        blocked ??
        decideReservation({
          sample,
          epoch: expectedEpoch,
          now: yield* Clock.currentTimeMillis,
          requested: next.requestedBytes,
          reserved: reserved(),
          contained: owned,
          desktop: scope.kind === "desktop",
          activeHeavy: activeHeavy(),
          policy,
        });
      if (next === incoming) {
        if (
          decision !== "reserve" &&
          decision !== "containment" &&
          decision !== "impossible" &&
          [...operations.values()].filter((op) => op.phase === "waiting").length >= policy.maxQueue
        ) {
          if (changed) yield* publish();
          return { status: 429, reason: "queue_full", epoch };
        }
        operations.set(next.operationId, next);
      }
      if (decision === "reserve" && scope.kind === "linux") {
        const prepared = yield* scope
          .createOperationScope(next.directory, next.requestedBytes)
          .pipe(Effect.provideService(FileSystem.FileSystem, fs));
        next.scopeCreated = prepared.created;
        if (!prepared.capped) decision = "containment";
      }
      if (decision === "reserve") {
        next.waitReason = null;
        transition(next, "reserved", next === incoming ? "reserved" : "wait_recovered");
        changed = true;
      } else if (decision === "impossible" || decision === "containment") {
        refusals.set(next.operationId, {
          sessionId: next.sessionId,
          runId: next.runId,
          response: { epoch, status: decision === "impossible" ? 422 : 503, reason: decision },
        });
        if (refusals.size > 256) refusals.delete(refusals.keys().next().value!);
        yield* drain(next);
        changed = true;
      } else {
        if (next === incoming) transition(next, "waiting", "wait_entry");
        if (decision !== next.waitReason) {
          next.waitReason = decision;
          transition(next, "waiting", decision);
          changed = true;
        }
        if (!incoming) break;
        blocked = decision;
      }
    }
    if (changed) yield* publish();
    return undefined;
  });

  const sampleEpoch = host?.epoch;
  const handle = Effect.fn("PhysicalResourceAdmission.handle")(function* (req: ResourceRequest) {
    if (classifyAuthorizedOperation(req.workload) === "light") return boundedRead;
    if (!owned) yield* guard.withPermits(1)(claim);
    if (!owned || host === undefined || sampleEpoch === undefined) return unavailable;
    if (req.action === "reserve" && req.epoch === undefined && !(yield* prepareDomain)) {
      return unavailable;
    }
    let sample = yield* host.latest;
    if (
      req.action === "reserve" &&
      req.epoch === undefined &&
      (sample.freshness === "stale" ||
        sample.memoryDomains.some((domain) => domain.headroomBytes === null))
    ) {
      sample = yield* host.refresh.pipe(
        Effect.timeoutOption("1 second"),
        Effect.map(Option.getOrElse(() => sample)),
      );
    }
    return yield* guard.withPermits(1)(
      Effect.gen(function* () {
        const leaseNow = yield* monotonicMillis;
        const refused =
          req.epoch === epoch && req.action === "reserve"
            ? refusals.get(req.operationId)
            : undefined;
        if (refused && req.sessionId === refused.sessionId && req.runId === refused.runId)
          return refused.response;
        let op = req.epoch === undefined ? undefined : operations.get(req.operationId);
        if (req.action === "reserve" && op === undefined && req.epoch === undefined) {
          op = {
            operationId: uuidV4Unsafe(),
            runId: req.runId,
            sessionId: req.sessionId,
            epoch,
            requestedBytes: GiB,
            directory: scope.operationScopeDirectory(),
            phase: "waiting",
            expiresAt: leaseNow + leaseMs,
            scopeCreated: false,
            waitReason: null,
          };
        } else if (
          op === undefined ||
          req.epoch !== epoch ||
          req.sessionId !== op.sessionId ||
          req.runId !== op.runId
        ) {
          return response(409, "stale_operation");
        }
        if (op.expiresAt <= leaseNow || req.action === "finish") {
          const reason = yield* drain(op, req.action === "finish" ? req.exitSignal : undefined);
          if (op.phase === "terminal") yield* updateWaiters(sample, sampleEpoch);
          yield* publish();
          return response(op.phase === "terminal" && req.action === "finish" ? 200 : 409, reason);
        }
        if (op.phase === "cleanup_unknown" || op.phase === "draining") {
          const reason = yield* drain(op);
          if (reason !== "cleanup_unknown") yield* updateWaiters(sample, sampleEpoch);
          yield* publish();
          return response(409, reason);
        }
        op.expiresAt = leaseNow + leaseMs;
        if (req.action === "reserve") {
          // A concurrent sample may have been admitted while this request waited for the lock.
          if (sample.revision < admittedSampleRevision) sample = yield* host.latest;
          const rejected = yield* updateWaiters(
            sample,
            sampleEpoch,
            req.epoch === undefined ? op : undefined,
          );
          if (rejected) return rejected;
          const refused = refusals.get(op.operationId);
          if (refused) return refused.response;
          return {
            ...response(
              op.phase === "reserved" ? 200 : op.phase === "waiting" ? 202 : 409,
              op.phase,
            ),
            operationId: op.operationId,
          };
        }
        if (req.action === "launch" && op.phase === "reserved") {
          const canonical = yield* fs.realPath(req.cwd).pipe(Effect.orElseSucceed(() => null));
          if (
            canonical === null ||
            (workspace && !workspace.tryReserve(path, canonical, op.directory))
          ) {
            transition(op, "draining", "workspace_conflict");
            yield* drain(op);
            yield* publish();
            return response(409, "workspace_conflict");
          }
          op.workspaceCwd = canonical;
          transition(op, "launching", "awaiting_membership");
          if (scope.kind === "desktop") {
            // Even an interrupted create may leave a daemon-owned container behind.
            op.scopeCreated = true;
            const id = yield* scope
              .start(op.directory, op.requestedBytes, canonical)
              .pipe(Effect.orElseSucceed(() => undefined));
            if (!id) {
              yield* drain(op);
              yield* publish();
              return unavailable;
            }
            op.containerId = id;
          }
          yield* publish();
          return {
            ...response(200, "launching"),
            directory: op.directory,
            ...(op.containerId ? { containerId: op.containerId } : {}),
          };
        }
        if (req.action === "confirm" && op.phase === "launching") {
          const isolatedExec =
            scope.kind === "desktop" &&
            req.pid === undefined &&
            op.containerId &&
            op.workspaceCwd &&
            (yield* fs.realPath(req.cwd).pipe(Effect.orElseSucceed(() => null))) === op.workspaceCwd
              ? yield* scope
                  .confirm(op.directory, op.containerId, op.workspaceCwd, op.requestedBytes)
                  .pipe(Effect.orElseSucceed(() => undefined))
              : undefined;
          const verified =
            isolatedExec !== undefined ||
            (scope.kind === "linux" &&
              req.pid !== undefined &&
              op.workspaceCwd !== undefined &&
              (yield* scope
                .verifyOperationMember(op.directory, req.pid, op.requestedBytes, op.workspaceCwd)
                .pipe(
                  Effect.provideService(FileSystem.FileSystem, fs),
                  Effect.orElseSucceed(() => false),
                )));
          if (!verified) {
            yield* drain(op);
            yield* publish();
            return response(409, "membership_unverified");
          }
          transition(op, "running", "membership_verified");
          yield* publish();
          return { ...response(200, "running"), ...(isolatedExec ? { isolatedExec } : {}) };
        }
        return response(
          req.action === "renew" &&
            (op.phase === "reserved" || op.phase === "launching" || op.phase === "running")
            ? 200
            : 409,
          op.phase,
        );
      }).pipe(Effect.uninterruptible),
    );
  });

  if (host !== undefined && sampleEpoch !== undefined) {
    // Takeover can activate the shared sampler even if construction is cancelled.
    yield* Effect.addFinalizer(() =>
      guard.withPermits(1)(
        Effect.gen(function* () {
          for (const operation of operations.values()) yield* drain(operation);
          if (waitersActive) yield* host.setHeavyActivity(false);
        }),
      ),
    );
    yield* claim;
    yield* Effect.gen(function* () {
      while (true) {
        if (operations.size === 0) {
          yield* Queue.take(waiterWakes);
          continue;
        }
        yield* Queue.clear(waiterWakes);
        if (operations.size === 0) continue;
        yield* Queue.take(waiterWakes).pipe(Effect.timeoutOption("1 second"), Effect.asVoid);
        if (operations.size === 0) continue;
        const sample = yield* host.latest;
        // Once a group is removed, shutdown cannot rediscover it to release the lease.
        yield* guard.withPermits(1)(
          updateWaiters(sample, sampleEpoch).pipe(Effect.uninterruptible),
        );
      }
    }).pipe(Effect.forkScoped);
  }
  const reconcileStartup = () =>
    guard.withPermits(1)(
      Effect.gen(function* () {
        if (!owned) yield* claim;
        else {
          owned = yield* reconcile;
          yield* publish();
        }
        if (owned && host !== undefined && sampleEpoch !== undefined && operations.size > 0) {
          const sample = yield* host.latest;
          yield* updateWaiters(sample, sampleEpoch);
        }
        return owned;
      }).pipe(Effect.uninterruptible),
    );
  return PhysicalResourceAdmission.of({ snapshot, handle, reconcileStartup });
});

export const layer = Layer.effect(PhysicalResourceAdmission, make());
