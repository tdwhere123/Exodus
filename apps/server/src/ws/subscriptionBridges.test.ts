import {
  EnvironmentId,
  GitManagerError,
  type GitActionProgressEvent,
  type GitRunStackedActionResult,
  type ResourceTelemetrySnapshot,
  type ServerLifecycleStreamEvent,
  type TerminalMetadataStreamEvent,
} from "@t3tools/contracts";
import * as RelayClient from "@t3tools/shared/relayClient";
import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import {
  subscribeResourceTelemetryStream,
  subscribeServerLifecycleStream,
} from "./serverSubscriptions.ts";
import {
  streamGitStackedAction,
  streamRelayClientInstall,
  subscribeDiscoveredLocalServersStream,
  subscribeTerminalMetadataStream,
} from "./subscriptionBridges.ts";

const environment = {
  environmentId: EnvironmentId.make("env-test"),
  label: "Test Env",
  platform: { os: "linux", arch: "x64" },
  serverVersion: "0.0.0",
  capabilities: { repositoryIdentity: false },
} as const;

const lifecycleWelcome = (sequence: number): ServerLifecycleStreamEvent => ({
  version: 1,
  sequence,
  type: "welcome",
  payload: {
    environment,
    cwd: "/repo",
    projectName: "repo",
  },
});

const lifecycleReady = (sequence: number): ServerLifecycleStreamEvent => ({
  version: 1,
  sequence,
  type: "ready",
  payload: {
    at: "2026-11-01T00:00:00.000Z" as never,
    environment,
  },
});

it.effect(
  "subscribeServerLifecycleStream sorts snapshot events and buffers live events during snapshot read",
  () =>
    Effect.gen(function* () {
      const pubsub = yield* PubSub.unbounded<ServerLifecycleStreamEvent>();
      const subscribed = yield* Deferred.make<void>();
      const liveStream = Stream.unwrap(
        PubSub.subscribe(pubsub).pipe(
          Effect.tap(() => Deferred.succeed(subscribed, undefined)),
          Effect.map(Stream.fromSubscription),
        ),
      );
      const events = yield* subscribeServerLifecycleStream({
        stream: liveStream,
        snapshot: Effect.gen(function* () {
          yield* Deferred.await(subscribed);
          // Sequence 2 is already in the snapshot and must be filtered out of the live tail.
          yield* PubSub.publish(pubsub, lifecycleReady(2));
          yield* PubSub.publish(pubsub, {
            version: 1,
            sequence: 3,
            type: "legacyThreadMigration",
            payload: { status: "complete", totalThreadCount: 4 },
          });
          return {
            sequence: 2,
            events: [lifecycleReady(2), lifecycleWelcome(1)],
          };
        }),
      }).pipe(Stream.take(3), Stream.runCollect);

      assert.deepEqual(
        Array.from(events, (event) => [event.sequence, event.type]),
        [
          [1, "welcome"],
          [2, "ready"],
          [3, "legacyThreadMigration"],
        ],
      );
    }).pipe(Effect.scoped),
);

it.effect("subscribeResourceTelemetryStream emits latest snapshot before live changes", () =>
  Effect.gen(function* () {
    const latest = { sampleIntervalMs: 1_000 } as unknown as ResourceTelemetrySnapshot;
    const next = { sampleIntervalMs: 2_000 } as unknown as ResourceTelemetrySnapshot;
    const items = yield* subscribeResourceTelemetryStream({
      subscribe: Effect.succeed({
        latest,
        changes: Stream.make(next),
      }),
    }).pipe(Stream.runCollect);

    assert.deepEqual(Array.from(items), [latest, next]);
  }),
);

it.effect("subscribeTerminalMetadataStream forwards events and invokes unsubscribe on close", () =>
  Effect.gen(function* () {
    let unsubscribed = false;
    const event: TerminalMetadataStreamEvent = {
      type: "remove",
      threadId: "thread-1",
      terminalId: "term-1",
    };

    const items = yield* subscribeTerminalMetadataStream({
      subscribeMetadata: (listener) =>
        listener(event).pipe(
          Effect.as(() => {
            unsubscribed = true;
          }),
        ),
    }).pipe(Stream.take(1), Stream.runCollect);

    assert.deepEqual(Array.from(items), [event]);
    assert.isTrue(unsubscribed);
  }),
);

it.effect(
  "subscribeDiscoveredLocalServersStream retains port discovery, emits initial scan, and forwards updates",
  () =>
    Effect.gen(function* () {
      const retained = yield* Deferred.make<void>();
      const released = yield* Deferred.make<void>();
      const scannedUrls: Array<ReadonlyArray<string> | undefined> = [];
      const initialServer = {
        pid: 100,
        port: 3000,
        url: "http://127.0.0.1:3000",
        source: "process",
      } as never;
      const updatedServer = {
        pid: 101,
        port: 4000,
        url: "http://127.0.0.1:4000",
        source: "process",
      } as never;

      const items = yield* subscribeDiscoveredLocalServersStream(
        { configuredUrls: ["http://localhost:5173"] },
        {
          retain: Effect.acquireRelease(
            Deferred.succeed(retained, undefined).pipe(Effect.asVoid),
            () => Deferred.succeed(released, undefined).pipe(Effect.asVoid),
          ),
          scan: (urls) =>
            Effect.sync(() => {
              scannedUrls.push(urls);
              return [initialServer];
            }),
          subscribe: ({ configuredUrls, initialSnapshot }, listener) =>
            Effect.gen(function* () {
              assert.deepEqual(configuredUrls, ["http://localhost:5173"]);
              assert.deepEqual(initialSnapshot, [initialServer]);
              yield* listener([updatedServer]);
            }),
        },
      ).pipe(Stream.take(2), Stream.runCollect);

      yield* Deferred.await(retained);
      yield* Deferred.await(released);
      assert.deepEqual(scannedUrls, [["http://localhost:5173"]]);
      assert.deepEqual(
        Array.from(items, (entry) => ({
          servers: entry.servers,
          configuredUrlProbing: entry.configuredUrlProbing,
        })),
        [
          { servers: [initialServer], configuredUrlProbing: true },
          { servers: [updatedServer], configuredUrlProbing: true },
        ],
      );
    }),
);

it.effect("streamRelayClientInstall emits progress events then completion status", () =>
  Effect.gen(function* () {
    const status = {
      status: "available" as const,
      executablePath: "/usr/local/bin/cloudflared",
      source: "managed" as const,
      version: "2026.1.0",
    };
    const items = yield* streamRelayClientInstall({
      installWithProgress: (onProgress) =>
        onProgress({ type: "progress", stage: "downloading" }).pipe(
          Effect.andThen(onProgress({ type: "progress", stage: "activating" })),
          Effect.as(status),
        ),
    }).pipe(Stream.runCollect);

    assert.deepEqual(Array.from(items), [
      { type: "progress", stage: "downloading" },
      { type: "progress", stage: "activating" },
      { type: "complete", status },
    ]);
  }),
);

it.effect(
  "streamRelayClientInstall maps RelayClientInstallError to RelayClientInstallFailedError",
  () =>
    Effect.gen(function* () {
      const exit = yield* streamRelayClientInstall({
        installWithProgress: () =>
          Effect.fail(
            new RelayClient.RelayClientInstallError({
              reason: "download_failed",
              message: "Network timeout",
            }),
          ),
      }).pipe(Stream.runCollect, Effect.exit);

      assert.isTrue(Exit.isFailure(exit));
      if (Exit.isFailure(exit)) {
        const error = Cause.squash(exit.cause) as {
          readonly _tag?: string;
          readonly reason?: string;
          readonly message?: string;
        };
        assert.equal(error._tag, "RelayClientInstallFailedError");
        assert.equal(error.reason, "download_failed");
        assert.equal(error.message, "Network timeout");
      }
    }),
);

it.effect("streamGitStackedAction emits progress and runs post-success hooks before ending", () =>
  Effect.gen(function* () {
    const events: Array<string> = [];
    const progress: GitActionProgressEvent = {
      actionId: "act-1",
      cwd: "/repo",
      action: "commit",
      kind: "phase_started",
      phase: "commit",
      label: "Committing changes",
    };
    const result = {
      action: "commit",
      branch: { status: "skipped_not_requested" },
      commit: { status: "created", commitSha: "abc123", subject: "test" },
      push: { status: "skipped_not_requested" },
      pr: { status: "skipped_not_requested" },
    } as unknown as GitRunStackedActionResult;

    const streamed = yield* streamGitStackedAction(
      { actionId: "act-1", cwd: "/repo", action: "commit" },
      {
        gitWorkflow: {
          runStackedAction: (_input, options) =>
            (options?.progressReporter?.publish(progress) ?? Effect.void).pipe(Effect.as(result)),
        },
        refreshGitStatus: (cwd) => Effect.sync(() => void events.push(`refresh:${cwd}`)),
        onSucceeded: (value) => Effect.sync(() => void events.push(`succeeded:${value.action}`)),
      },
    ).pipe(Stream.runCollect);

    assert.deepEqual(Array.from(streamed), [progress]);
    assert.deepEqual(events, ["succeeded:commit", "refresh:/repo"]);
  }),
);

it.effect("streamGitStackedAction refreshes git status and fails when action errors", () =>
  Effect.gen(function* () {
    const failure = new GitManagerError({ operation: "push", cwd: "/repo", detail: "rejected" });
    const refreshes = yield* Queue.unbounded<string>();

    const exit = yield* streamGitStackedAction(
      { actionId: "act-2", cwd: "/repo", action: "commit_push" },
      {
        gitWorkflow: {
          runStackedAction: () => Effect.fail(failure),
        },
        refreshGitStatus: (cwd) => Queue.offer(refreshes, cwd).pipe(Effect.asVoid),
        onSucceeded: () => Effect.die("must not run on failure"),
      },
    ).pipe(Stream.runCollect, Effect.exit);

    assert.isTrue(Exit.isFailure(exit));
    if (Exit.isFailure(exit)) {
      assert.deepEqual(Cause.squash(exit.cause), failure);
    }
    assert.equal(yield* Queue.take(refreshes), "/repo");
  }),
);
