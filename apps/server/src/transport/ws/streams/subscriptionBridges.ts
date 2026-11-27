import type {
  DiscoveredLocalServerList,
  GitActionProgressEvent,
  GitManagerServiceError,
  GitRunStackedActionInput,
  GitRunStackedActionResult,
  TerminalAttachInput,
  TerminalAttachStreamEvent,
  TerminalCwdNotFoundError,
  TerminalError,
  TerminalMetadataStreamEvent,
  TerminalObserveInput,
} from "@exodus/contracts/workspace";
import {
  RelayClientInstallFailedError,
  type RelayClientInstallProgressEvent,
} from "@exodus/contracts/host";
import type * as RelayClient from "@exodus/shared/relayClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import type * as GitWorkflowService from "../../../workspace/source-control/git/workflows/GitWorkflowService.ts";
import type * as PortScanner from "../../../workspace/preview/session/PortScanner.ts";
import * as TerminalManager from "../../../workspace/terminal/Manager.ts";
import { terminalOutputStream } from "../../../workspace/terminal/OutputProtocol.ts";

export function subscribeDiscoveredLocalServersStream(
  input: { readonly configuredUrls?: ReadonlyArray<string> | undefined },
  portDiscovery: Pick<PortScanner.PortDiscovery["Service"], "retain" | "scan" | "subscribe">,
) {
  return Stream.callback<DiscoveredLocalServerList>((queue) =>
    Effect.gen(function* () {
      const configuredUrls = input.configuredUrls ?? [];
      yield* portDiscovery.retain;
      const initial = yield* portDiscovery.scan(configuredUrls);
      const initialScannedAt = DateTime.formatIso(yield* DateTime.now);
      yield* Queue.offer(queue, {
        servers: initial,
        scannedAt: initialScannedAt,
        configuredUrlProbing: true,
      });
      yield* portDiscovery.subscribe({ configuredUrls, initialSnapshot: initial }, (servers) =>
        Effect.gen(function* () {
          const scannedAt = DateTime.formatIso(yield* DateTime.now);
          yield* Queue.offer(queue, {
            servers,
            scannedAt,
            configuredUrlProbing: true,
          });
        }),
      );
    }),
  );
}

export function attachTerminalStream(
  input: TerminalAttachInput,
  viewerId: string,
  deps: {
    readonly prepareTerminalLaunch: (input: TerminalAttachInput) => Effect.Effect<{
      readonly input: TerminalAttachInput;
      readonly recover: (
        error: TerminalCwdNotFoundError,
      ) => Effect.Effect<void, TerminalCwdNotFoundError>;
    }>;
    readonly terminalManager: Pick<
      TerminalManager.TerminalManager["Service"],
      "attachOutputStream"
    >;
  },
) {
  return Stream.unwrap(
    deps
      .prepareTerminalLaunch(input)
      .pipe(
        Effect.map((launch) =>
          deps.terminalManager
            .attachOutputStream(launch.input, viewerId)
            .pipe(Stream.provideService(TerminalManager.TerminalCwdRecovery, launch.recover)),
        ),
      ),
  );
}

export function observeTerminalStream(
  input: TerminalObserveInput,
  terminalManager: Pick<
    TerminalManager.TerminalManager["Service"],
    "observeStream" | "resyncStream"
  >,
) {
  return terminalOutputStream<TerminalAttachStreamEvent, TerminalError>(
    (listener, registerCleanup) => terminalManager.observeStream(input, listener, registerCleanup),
    (listener, registerCleanup) => terminalManager.resyncStream(input, listener, registerCleanup),
  );
}

export function subscribeTerminalMetadataStream(
  terminalManager: Pick<TerminalManager.TerminalManager["Service"], "subscribeMetadata">,
) {
  return Stream.callback<TerminalMetadataStreamEvent>((queue) =>
    Effect.acquireRelease(
      terminalManager.subscribeMetadata((event) => Queue.offer(queue, event)),
      (unsubscribe) => Effect.sync(unsubscribe),
    ),
  );
}

export function streamRelayClientInstall(
  relayClient: Pick<RelayClient.RelayClient["Service"], "installWithProgress">,
) {
  return Stream.callback<RelayClientInstallProgressEvent, RelayClientInstallFailedError>((queue) =>
    relayClient
      .installWithProgress((event) => Queue.offer(queue, event).pipe(Effect.asVoid))
      .pipe(
        Effect.flatMap((status) =>
          Queue.offer(queue, {
            type: "complete",
            status,
          }),
        ),
        Effect.catchTags({
          RelayClientInstallError: (error) =>
            Queue.fail(
              queue,
              new RelayClientInstallFailedError({
                reason: error.reason,
                message: error.message,
              }),
            ),
        }),
        Effect.andThen(Queue.end(queue)),
        Effect.forkScoped,
      ),
  );
}

export function streamGitStackedAction<E, R>(
  input: GitRunStackedActionInput,
  deps: {
    readonly gitWorkflow: Pick<
      GitWorkflowService.GitWorkflowService["Service"],
      "runStackedAction"
    >;
    readonly refreshGitStatus: (cwd: string) => Effect.Effect<void>;
    readonly onSucceeded: (result: GitRunStackedActionResult) => Effect.Effect<void, E, R>;
  },
) {
  return Stream.callback<GitActionProgressEvent, GitManagerServiceError | E, R>((queue) =>
    deps.gitWorkflow
      .runStackedAction(input, {
        actionId: input.actionId,
        progressReporter: {
          publish: (event) => Queue.offer(queue, event).pipe(Effect.asVoid),
        },
      })
      .pipe(
        Effect.matchCauseEffect({
          // Earlier steps (branch, commit) may have landed before the failing one.
          onFailure: (cause) =>
            deps.refreshGitStatus(input.cwd).pipe(Effect.andThen(Queue.failCause(queue, cause))),
          onSuccess: (result) =>
            deps
              .onSucceeded(result)
              .pipe(
                Effect.andThen(deps.refreshGitStatus(input.cwd)),
                Effect.andThen(Queue.end(queue).pipe(Effect.asVoid)),
              ),
        }),
      ),
  );
}
