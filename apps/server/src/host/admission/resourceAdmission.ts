// @effect-diagnostics nodeBuiltinImport:off -- flock must inherit the server's open file description.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  DEFAULT_RESOURCE_ADMISSION_SETTINGS,
  type ResourceAdmissionSettings,
} from "@exodus/contracts/host";
import {
  agentWorkloadDomain,
  HostResources,
  workloadControlGroup,
  type ResourceSample,
} from "../perception/telemetry/HostResources.ts";
import * as ServerSettings from "../settings/serverSettings.ts";

export class OperationWorkspaceReservation extends Context.Reference<
  ((path: Path.Path, canonicalCwd: string) => Effect.Effect<void> | null) | undefined
>("@exodus/server/host/admission/resourceAdmission/OperationWorkspaceReservation", {
  defaultValue: () => undefined,
}) {}
import {
  capOperationScope,
  drainOperationScope,
  operationGroupName,
  verifyOperationMember,
} from "../../platform/process/agentScope.ts";
import * as DomainEvents from "../../platform/sqlite/DomainEvents.ts";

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

const bounded = (value: number, minimum: number, maximum: number) =>
  Number.isSafeInteger(value) && value >= minimum && value <= maximum;

function safeAdmissionPolicy(
  policy: ResourceAdmissionSettings | undefined,
): ResourceAdmissionSettings {
  if (
    policy === undefined ||
    !bounded(policy.safetyWatermarkBytes, 256 * 1024 * 1024, 64 * 1024 ** 3) ||
    !bounded(policy.maxConcurrentHeavy, 1, 4) ||
    !bounded(policy.maxQueue, 1, 64)
  ) {
    return DEFAULT_RESOURCE_ADMISSION_SETTINGS;
  }
  return policy;
}

export function decideReservation(input: {
  sample: ResourceSample;
  epoch: string;
  now: number;
  requested: number;
  reserved: number;
  contained: boolean;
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
    input.now - sample.sampledAt > 6000
  )
    return "stale";
  if (
    !input.contained ||
    sample.guestHeadroomBytes === null ||
    sample.guestTotalBytes === null ||
    !sample.memoryDomains.length ||
    sample.memoryDomains.some((d) => d.headroomBytes === null || d.limitBytes === null)
  )
    return "containment";
  const limits = [
    sample.guestTotalBytes,
    ...sample.memoryDomains.flatMap((d) =>
      typeof d.limitBytes === "number" ? [d.limitBytes] : [],
    ),
  ];
  if (limits.some((limit) => limit - watermark < requested)) return "impossible";
  if (activeHeavy >= policy.maxConcurrentHeavy) return "slot";
  const headroom = [
    sample.guestHeadroomBytes,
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
  workspaceRelease?: Effect.Effect<void>;
  workspaceCwd?: string;
}

interface AdmissionNotice {
  readonly sequence: number;
  readonly occurredAt: number;
  readonly runId: string;
  readonly operationId: string;
  readonly phase: Phase;
  readonly reason: string;
}

interface AdmissionSnapshot {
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

// All servers lock the same cgroup2 root inode, independent of stateDir. flock(1) takes the
// lock on the inherited FD. The parent's open file description keeps it through helper exit.
async function lockPhysicalDomain() {
  const mounts = await NodeFSP.readFile("/proc/self/mountinfo", "utf8");
  if (
    !mounts
      .split("\n")
      .some(
        (line) =>
          line.split(" ")[3] === "/" &&
          line.split(" ")[4] === "/sys/fs/cgroup" &&
          line.includes(" - cgroup2 "),
      )
  )
    return null;
  // Only the actual hierarchy root lacks cgroup.type. A private namespace may show its
  // delegated subtree as "/" in mountinfo and would otherwise acquire an independent lock.
  try {
    await NodeFSP.stat("/sys/fs/cgroup/cgroup.type");
    return null;
  } catch (cause) {
    if (!(cause instanceof Error) || !("code" in cause) || cause.code !== "ENOENT") throw cause;
  }
  const fd = await NodeFSP.open("/sys/fs/cgroup", "r");
  try {
    const result = NodeChildProcess.spawnSync(
      "/usr/bin/flock",
      ["--exclusive", "--nonblock", "3"],
      {
        stdio: ["ignore", "ignore", "ignore", fd.fd],
        timeout: 2000,
      },
    );
    if (result.status === 0) return fd;
  } catch {
    // Unsupported locks leave protected launches unavailable.
  }
  await fd.close();
  return null;
}

interface DomainLock {
  close(): Promise<void>;
}

const encodeAdmissionNotice = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      sequence: Schema.Number,
      runId: Schema.String,
      operationId: Schema.String,
      phase: Schema.String,
      reason: Schema.String,
    }),
  ),
);

const recordOperationalNotices = Effect.fn("PhysicalResourceAdmission.observeNotices")(function* (
  epoch: string,
  snapshot: SubscriptionRef.SubscriptionRef<AdmissionSnapshot>,
) {
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  if (sql !== undefined) {
    let written = 0;
    const operational = new Set([
      "pressure",
      "confirmed_oom",
      "wait_entry",
      "wait_recovered",
      "workspace_conflict",
      "unverified_drain",
    ]);
    yield* SubscriptionRef.changes(snapshot).pipe(
      Stream.runForEach(
        Effect.fn("PhysicalResourceAdmission.recordNotices")(function* (value) {
          const pending = value.notices.filter(
            (item) => item.sequence > written && operational.has(item.reason),
          );
          if (pending.length === 0) return;
          const at = DateTime.formatIso(yield* DateTime.now);
          yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* DomainEvents.appendHostResourceNotices(
                  sql,
                  yield* Effect.forEach(pending, (notice) =>
                    encodeAdmissionNotice(notice).pipe(
                      Effect.map((payloadJson) => ({
                        eventId: epoch + ":" + notice.sequence,
                        streamId: epoch,
                        streamVersion: notice.sequence,
                        occurredAt: DateTime.formatIso(DateTime.makeUnsafe(notice.occurredAt)),
                        payloadJson,
                      })),
                    ),
                  ),
                );
                yield* DomainEvents.pruneHostResourceNotices(sql, at);
              }),
            )
            .pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  written = pending[pending.length - 1]!.sequence;
                }),
              ),
              Effect.catch((cause) =>
                Effect.logError("Could not record resource admission notices", cause),
              ),
            );
        }),
      ),
      Effect.forkScoped,
    );
  }
});

const make = Effect.fn("PhysicalResourceAdmission.make")(function* (
  acquire: () => Promise<DomainLock | null> = lockPhysicalDomain,
  drainScope: typeof drainOperationScope = drainOperationScope,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const reserveWorkspace = yield* OperationWorkspaceReservation;
  const host = (yield* HostResources).perception;
  const epoch = NodeCrypto.randomUUID();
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
  const snapshot = yield* SubscriptionRef.make<AdmissionSnapshot>({
    epoch,
    revision,
    operations: [],
    notices: [],
    reservedBytes: 0,
    availableBytes,
    heavyAdmissionFreeSlots: null,
  });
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
    notices.push({
      sequence: ++noticeSequence,
      occurredAt: clock.currentTimeMillisUnsafe(),
      runId: op.runId,
      operationId: op.operationId,
      phase,
      reason,
    });
    if (notices.length > 256) notices.shift();
  };

  yield* recordOperationalNotices(epoch, snapshot);

  let lock: DomainLock | null = null;
  let owned = false;
  yield* Effect.addFinalizer(() =>
    lock === null ? Effect.void : Effect.promise(() => lock!.close()),
  );
  const quarantinedOps = new Set<string>();
  const drain = Effect.fn("PhysicalResourceAdmission.drain")(function* (
    op: Operation,
    exitSignal?: "SIGKILL",
  ) {
    if (op.phase !== "cleanup_unknown" && op.phase !== "draining") {
      transition(op, "draining", "release");
    }
    const result = op.scopeCreated
      ? yield* drainScope(op.directory, op.epoch === epoch).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.orElseSucceed(() => ({ empty: false, oomKilled: null })),
        )
      : { empty: true, oomKilled: false };
    if (result.empty) {
      quarantinedOps.delete(op.operationId);
      yield* op.workspaceRelease ?? Effect.void;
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
    // A different server (including another user manager) may have lost the host lock on crash.
    // Inaccessible prior domains quarantine admission. Missing inactive slices have no descendants.
    const root = "/sys/fs/cgroup/user.slice";
    const userSlices = yield* fs.readDirectory(root);
    for (const slice of userSlices) {
      const uid = /^user-(\d+)\.slice$/.exec(slice)?.[1];
      if (uid === undefined) continue;
      const domain = agentWorkloadDomain(Number(uid));
      const entries = yield* fs
        .readDirectory(domain)
        .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([])));
      for (const entry of entries) {
        if (!operationGroupName.test(entry)) {
          if ((yield* fs.stat(domain + "/" + entry)).type === "Directory") return false;
          continue;
        }
        const directory = domain + "/" + entry;
        if ([...operations.values()].some((existing) => existing.directory === directory)) {
          continue;
        }
        const op: Operation = {
          operationId: directory,
          epoch: "prior",
          runId: "",
          sessionId: "",
          requestedBytes: GiB,
          directory,
          phase: "cleanup_unknown",
          expiresAt: 0,
          waitReason: null,
          scopeCreated: true,
        };
        operations.set(op.operationId, op);
        yield* drain(op);
      }
    }
    yield* publish();
    return true;
  }).pipe(Effect.orElseSucceed(() => false));
  const claim = Effect.gen(function* () {
    if (owned || !host) return;
    lock ??= yield* Effect.tryPromise({
      try: acquire,
      catch: () => ({ _tag: "domain_lock_unavailable" }) as const,
    }).pipe(Effect.orElseSucceed(() => null));
    if (lock !== null) {
      owned = yield* reconcile;
      yield* publish();
    }
  }).pipe(Effect.uninterruptible);
  yield* claim;
  const prepareDomain = Effect.gen(function* () {
    // The agent slice must already exist under the user's delegated controller tree.
    const path = workloadControlGroup;
    if (!(yield* fs.exists("/usr/bin/bwrap"))) return false;
    const existing = yield* fs.exists(path);
    if (!existing)
      yield* fs
        .makeDirectory(path)
        .pipe(Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.void));
    const controllers = fs
      .readFileString(path + "/cgroup.subtree_control")
      .pipe(Effect.map((text) => text.trim().split(/\s+/)));
    if ((yield* controllers).includes("memory")) return true;
    yield* fs.writeFileString(path + "/cgroup.subtree_control", "+memory");
    return (yield* controllers).includes("memory");
  }).pipe(Effect.orElseSucceed(() => false));

  const updateWaiters = Effect.fn("PhysicalResourceAdmission.admit")(function* (
    sample: ResourceSample,
    expectedEpoch: string,
  ) {
    if (sample.revision < admittedSampleRevision) return;
    admittedSampleRevision = sample.revision;
    availableBytes =
      sample.guestHeadroomBytes === null
        ? null
        : Math.min(
            sample.guestHeadroomBytes,
            ...sample.memoryDomains.flatMap((d) =>
              typeof d.headroomBytes === "number" ? [d.headroomBytes] : [],
            ),
          );
    let drained = false;
    const leaseNow = yield* monotonicMillis;
    for (const op of operations.values()) {
      if (op.expiresAt <= leaseNow || op.phase === "cleanup_unknown") {
        const before = op.phase;
        yield* drain(op);
        drained ||= before !== op.phase;
      }
    }
    const policy = yield* admissionPolicy;
    for (const next of operations.values()) {
      if (next.phase !== "waiting") continue;
      let decision = decideReservation({
        sample,
        epoch: expectedEpoch,
        now: yield* Clock.currentTimeMillis,
        requested: next.requestedBytes,
        reserved: reserved(),
        contained: owned,
        activeHeavy: activeHeavy(),
        policy,
      });
      if (decision === "reserve") {
        next.scopeCreated = yield* fs.makeDirectory(next.directory).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        const verified =
          next.scopeCreated &&
          (yield* capOperationScope(next.directory, next.requestedBytes).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.orElseSucceed(() => false),
          ));
        if (!verified) decision = "containment";
      }
      if (decision === "reserve") {
        next.waitReason = null;
        transition(next, "reserved", "wait_recovered");
        drained = true;
      } else if (decision === "impossible" || decision === "containment") {
        refusals.set(next.operationId, {
          sessionId: next.sessionId,
          runId: next.runId,
          response: { epoch, status: decision === "impossible" ? 422 : 503, reason: decision },
        });
        if (refusals.size > 256) refusals.delete(refusals.keys().next().value!);
        yield* drain(next);
        drained = true;
      } else if (decision !== next.waitReason) {
        next.waitReason = decision;
        transition(next, "waiting", decision);
        drained = true;
      }
      if (decision !== "reserve" && decision !== "impossible" && decision !== "containment") break;
    }
    if (drained) yield* publish();
  });

  const sampleEpoch = host?.epoch;
  const handle = Effect.fn("PhysicalResourceAdmission.handle")(function* (req: ResourceRequest) {
    const response = (status: number, reason: string): PermitResponse => ({
      status,
      reason,
      epoch,
    });
    if (classifyAuthorizedOperation(req.workload) === "light") return response(204, "bounded_read");
    if (!owned) yield* guard.withPermits(1)(claim);
    if (!owned || host === undefined || sampleEpoch === undefined)
      return response(503, "containment_unavailable");
    if (req.action === "reserve" && req.epoch === undefined && !(yield* prepareDomain)) {
      return response(503, "containment_unavailable");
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
        const now = yield* Clock.currentTimeMillis;
        const leaseNow = yield* monotonicMillis;
        const refused =
          req.epoch === epoch && req.action === "reserve"
            ? refusals.get(req.operationId)
            : undefined;
        if (refused && req.sessionId === refused.sessionId && req.runId === refused.runId)
          return refused.response;
        let op = req.epoch === undefined ? undefined : operations.get(req.operationId);
        if (req.action === "reserve" && op === undefined && req.epoch === undefined) {
          const policy = yield* admissionPolicy;
          yield* updateWaiters(sample, sampleEpoch);
          const decision = decideReservation({
            sample,
            epoch: sampleEpoch,
            now,
            requested: GiB,
            reserved: reserved(),
            contained: owned,
            activeHeavy: activeHeavy(),
            policy,
          });
          if (decision === "impossible") return response(422, decision);
          if (decision === "containment") return response(503, decision);
          const waiting = [...operations.values()].filter((item) => item.phase === "waiting");
          if (decision !== "reserve" && waiting.length >= policy.maxQueue)
            return response(429, "queue_full");
          op = {
            operationId: NodeCrypto.randomUUID(),
            runId: req.runId,
            sessionId: req.sessionId,
            epoch,
            requestedBytes: GiB,
            directory: workloadControlGroup + "/operation-" + NodeCrypto.randomUUID(),
            phase: "waiting",
            expiresAt: leaseNow + leaseMs,
            scopeCreated: false,
            waitReason: null,
          };
          operations.set(op.operationId, op);
          transition(op, "waiting", "wait_entry");
          yield* publish();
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
          yield* updateWaiters(sample, sampleEpoch);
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
          const workspace =
            canonical === null
              ? null
              : reserveWorkspace === undefined
                ? Effect.void
                : reserveWorkspace(path, canonical);
          if (workspace === null || canonical === null) {
            transition(op, "draining", "workspace_conflict");
            yield* drain(op);
            yield* publish();
            return response(409, "workspace_conflict");
          }
          op.workspaceRelease = workspace;
          op.workspaceCwd = canonical;
          transition(op, "launching", "awaiting_membership");
          yield* publish();
          return { ...response(200, "launching"), directory: op.directory };
        }
        if (req.action === "confirm" && op.phase === "launching" && req.pid !== undefined) {
          const verified = yield* verifyOperationMember(
            op.directory,
            req.pid,
            op.requestedBytes,
          ).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.orElseSucceed(() => false),
          );
          const cwd = yield* fs
            .realPath(`/proc/${req.pid}/cwd`)
            .pipe(Effect.orElseSucceed(() => null));
          if (!verified || cwd !== op.workspaceCwd) {
            yield* drain(op);
            yield* publish();
            return response(409, "membership_unverified");
          }
          transition(op, "running", "membership_verified");
          yield* publish();
          return response(200, "running");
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
        yield* guard.withPermits(1)(updateWaiters(sample, sampleEpoch));
      }
    }).pipe(Effect.forkScoped);
    yield* Effect.addFinalizer(() =>
      guard.withPermits(1)(
        Effect.forEach(operations.values(), (operation) => drain(operation), { discard: true }),
      ),
    );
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

export const __testing = { make };
