import type { UpdateRemoteAccessInput } from "@exodus/contracts/host";
import * as CloudflaredTunnelManager from "../../host/connection/tunnel/CloudflaredTunnelManager.ts";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import {
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_SCHEMA_FINGERPRINT,
} from "@exodus/contracts/host";
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import {
  SOCKET_FRAME_PARTS_QUERY_PARAM,
  splitLargeSocketFrames,
} from "@exodus/shared/socketFrameParts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../../access/session/EnvironmentAuth.ts";
import { PolicyEngine } from "../../access/policy/PolicyEngine.ts";
import * as SessionStore from "../../access/session/store/SessionStore.ts";
import { failEnvironmentAuthInvalid, failEnvironmentInternal } from "../http/auth/authHttp.ts";
import * as NpmRelease from "../../host/connection/update/npmRelease.ts";
import * as ServerSelfUpdate from "../../host/connection/update/selfUpdate.ts";
import * as IssueService from "../../workspace/source-control/issue/IssueService.ts";
import * as IssueTrackerConnections from "../../workspace/source-control/issue/IssueTrackerConnections.ts";
import * as DefectReporter from "../../host/diagnostics/tracing/DefectReporter.ts";
import * as OtlpEndpointCheck from "../../host/diagnostics/tracing/OtlpEndpointCheck.ts";
import { rpcInstrumentationLayer } from "../../host/diagnostics/tracing/RpcInstrumentation.ts";
import * as ThreadIssueService from "../../workspace/source-control/issue/ThreadIssueService.ts";
import * as BotHostGrants from "../../access/project-grants/BotHostGrants.ts";
import * as PeerClientPairing from "../../host/connection/peer/PeerClientPairing.ts";
import * as ExecutionHostRegistry from "../../host/connection/peer/ExecutionHostRegistry.ts";
import * as PeerLinkRequests from "../../host/connection/peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../host/connection/peer/PeerLinks.ts";
import * as SshManagedPeer from "../../host/connection/peer/SshManagedPeer.ts";
import * as PeerThreadRelay from "../../host/connection/peer/PeerThreadRelay.ts";
import * as ServerBrowser from "../../workspace/preview/browser/ServerBrowser.ts";
import * as DeviceService from "../../workspace/device/service/DeviceService.ts";
import * as SpaceLayoutStore from "../../host/settings/spaceLayout.ts";
import * as DraftProposalStore from "../../workspace/files/leases/draftProposalStore.ts";
import * as ResourceWriterLease from "../../workspace/files/leases/resourceWriterLease.ts";
import * as PullRequestMutationCoordinator from "../../workspace/source-control/pull-request/core/PullRequestMutationCoordinator.ts";
import * as PullRequestService from "../../workspace/source-control/pull-request/core/PullRequestService.ts";
import { requestUrl } from "../../platform/http/requestUrl.ts";
import { withSocketHeartbeat } from "./session/socketHeartbeat.ts";
import { withOutputWindow } from "../../workspace/terminal/OutputProtocol.ts";
import * as SourceControlDiscovery from "../../workspace/source-control/forge/SourceControlDiscovery.ts";
import * as SourceControlProviderRegistry from "../../workspace/source-control/forge/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "../../workspace/source-control/git/driver/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../../workspace/source-control/git/driver/VcsDriverRegistry.ts";
import * as VcsProjectConfig from "../../workspace/source-control/git/driver/VcsProjectConfig.ts";
import * as VcsStatusBroadcaster from "../../workspace/source-control/git/status/VcsStatusBroadcaster.ts";
import {
  resolveOpenDiscoveryForConfig,
  withLateConfigDiscovery,
} from "./session/environmentDiscovery.ts";
import { makeCollaborationHandlers } from "./handlers/collaborationHandlers.ts";
import { makeExodusQueryHandlers } from "./handlers/exodusQueryHandlers.ts";
import * as UserProfileStore from "../../host/profile/UserProfileStore.ts";
import { makeGitTerminalHandlers } from "./handlers/gitTerminalHandlers.ts";
import { makeExodusCommandHandlers, makeExecutionHandlers } from "./handlers/executionHandlers.ts";
import { makeProjectWorkspaceHandlers } from "./handlers/projectWorkspaceHandlers.ts";
import { makeSystemDevicePreviewHandlers } from "./handlers/systemDevicePreviewHandlers.ts";
import { PhysicalResourceAdmission } from "../../host/admission/resourceAdmission.ts";
import { makeWorkspaceCollaborationHandlers } from "./handlers/workspaceCollaborationHandlers.ts";
import {
  ServerCollaborationRpcGroup,
  ServerExodusCommandRpcGroup,
  ServerExodusQueryRpcGroup,
  ServerGitTerminalRpcGroup,
  ServerExecutionRpcGroup,
  ServerProjectWorkspaceRpcGroup,
  ServerSelfUpdateWsRpcGroup,
  ServerSystemDevicePreviewRpcGroup,
  ServerWorkspaceCollaborationRpcGroup,
  ServerAccountRpcGroup,
  ServerWsRpcGroup,
  assembleWsRpcHandlers,
  bindWsRpcHandlers,
  validateOrchestrationHandshake,
  readSettingsClient,
} from "./session/rpcSessionSetup.ts";
import { subscribeExecutionShell } from "./streams/shellStreams.ts";
import { subscribeExecutionThread } from "./streams/threadStreams.ts";

export {
  resolveOpenDiscoveryForConfig,
  subscribeExecutionShell,
  subscribeExecutionThread,
  withLateConfigDiscovery,
};

const makeUserProfileHandlers = Effect.fn("ws.handlers.userProfile")(function* () {
  const userProfile = yield* UserProfileStore.UserProfileStore;
  const tunnelManager = yield* Effect.serviceOption(
    CloudflaredTunnelManager.CloudflaredTunnelManager,
  );
  return {
    [WS_METHODS.accountGetProfile]: () => userProfile.getProfile(),
    [WS_METHODS.accountUpdateProfile]: userProfile.updateProfile,
    [WS_METHODS.remoteAccessGetStatus]: () =>
      Option.isSome(tunnelManager)
        ? tunnelManager.value.getStatus
        : Effect.succeed({
            mode: "disabled" as const,
            state: "disabled" as const,
            cloudflaredInstalled: false,
            publicUrl: null,
            namedHostname: null,
            hasNamedToken: false,
            protocol: null,
            lastCheckedAt: null,
            error: null,
            installHint: null,
          }),
    [WS_METHODS.remoteAccessConfigure]: (input: UpdateRemoteAccessInput) =>
      Option.isSome(tunnelManager)
        ? tunnelManager.value.configure(input)
        : Effect.succeed({
            mode: "disabled" as const,
            state: "error" as const,
            cloudflaredInstalled: false,
            publicUrl: null,
            namedHostname: null,
            hasNamedToken: false,
            protocol: null,
            lastCheckedAt: null,
            error: "当前主机未启用远程隧道管理服务。",
            installHint: null,
          }),
  };
});

export const layerWsRpc = (
  currentSession: EnvironmentAuth.AuthenticatedSession,
  serverBrowser: ServerBrowser.ServerBrowser["Service"],
  reportProfiles: ServerBrowser.ProfileReporter,
  settingsClient: { readonly secretReferences: boolean },
) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const vcsStatusBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const refreshGitStatus = (cwd: string, options?: { readonly localOnly: boolean }) =>
        vcsStatusBroadcaster
          .refreshStatus(cwd, options)
          .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach, Effect.asVoid);

      const exodusCommandHandlers = yield* makeExodusCommandHandlers({ currentSession });
      const exodusQueryHandlers = yield* makeExodusQueryHandlers({ currentSession });
      const executionHandlers = yield* makeExecutionHandlers();
      const projectWorkspaceHandlers = yield* makeProjectWorkspaceHandlers({
        currentSession,
        refreshGitStatus,
      });
      const gitTerminalHandlers = yield* makeGitTerminalHandlers({ refreshGitStatus });
      const collaborationHandlers = yield* makeCollaborationHandlers({
        currentSession,
        refreshGitStatus,
      });
      const systemDevicePreviewHandlers = yield* makeSystemDevicePreviewHandlers({
        currentSession,
        serverBrowser,
        reportProfiles,
        settingsClient,
      });

      return yield* assembleWsRpcHandlers(ServerWsRpcGroup, [
        bindWsRpcHandlers(ServerCollaborationRpcGroup, collaborationHandlers),
        bindWsRpcHandlers(ServerProjectWorkspaceRpcGroup, projectWorkspaceHandlers),
        bindWsRpcHandlers(
          ServerWorkspaceCollaborationRpcGroup,
          makeWorkspaceCollaborationHandlers({ currentSession }),
        ),
        bindWsRpcHandlers(ServerGitTerminalRpcGroup, gitTerminalHandlers),
        bindWsRpcHandlers(ServerSystemDevicePreviewRpcGroup, systemDevicePreviewHandlers),
        bindWsRpcHandlers(ServerAccountRpcGroup, yield* makeUserProfileHandlers()),
        bindWsRpcHandlers(ServerExecutionRpcGroup, executionHandlers),
        bindWsRpcHandlers(ServerExodusCommandRpcGroup, exodusCommandHandlers),
        bindWsRpcHandlers(ServerExodusQueryRpcGroup, exodusQueryHandlers),
      ]);
    }),
  );

// Default socket-level Defect frames end every pending client request.
export const WS_RPC_SERVER_OPTIONS = {
  disableTracing: true,
  disableFatalDefects: true,
} as const;

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const serverBrowser = yield* ServerBrowser.ServerBrowser;
    const serverSelfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
    const npmRelease = yield* NpmRelease.NpmRelease;
    const pullRequests = yield* PullRequestService.PullRequestService;
    const issues = yield* IssueService.IssueService;
    const threadIssues = yield* ThreadIssueService.ThreadIssueService;
    const issueTrackers = yield* IssueTrackerConnections.IssueTrackerConnections;
    const peerLinks = yield* PeerLinks.PeerLinks;
    const peerLinkRequests = yield* PeerLinkRequests.PeerLinkRequests;
    const peerThreadRelay = yield* PeerThreadRelay.PeerThreadRelay;
    const peerClientPairing = yield* PeerClientPairing.PeerClientPairing;
    const sshPeers = yield* SshManagedPeer.SshManagedPeer;
    const executionHosts = yield* ExecutionHostRegistry.ExecutionHostRegistry;
    const admission = yield* Effect.serviceOption(PhysicalResourceAdmission);
    const botHostGrants = yield* BotHostGrants.BotHostGrants;
    const sql = yield* SqlClient.SqlClient;
    const writerLeases = yield* ResourceWriterLease.ResourceWriterLease;
    const draftProposals = yield* DraftProposalStore.DraftProposalStore;
    const spaceLayout = yield* SpaceLayoutStore.SpaceLayoutStore;
    const devices = yield* DeviceService.DeviceService;
    const pullRequestCoordinator = Context.get(
      yield* Layer.build(PullRequestMutationCoordinator.layer),
      PullRequestMutationCoordinator.PullRequestMutationCoordinator,
    );
    return HttpRouter.add(
      "GET",
      "/ws",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = requestUrl(request);
        if (Option.isNone(url)) {
          return HttpServerResponse.jsonUnsafe(
            {
              code: "orchestration_protocol_incompatible",
              message: `Update this client to one that supports orchestration protocol ${ORCHESTRATION_PROTOCOL_VERSION}.`,
              orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
              expectedSchemaFingerprint: ORCHESTRATION_SCHEMA_FINGERPRINT,
              receivedSchemaFingerprint: null,
            },
            { status: 426 },
          );
        }
        const handshake = validateOrchestrationHandshake(url.value);
        if (!handshake.ok) {
          return HttpServerResponse.jsonUnsafe(
            {
              code: handshake.code,
              message: handshake.message,
              orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
              expectedSchemaFingerprint: ORCHESTRATION_SCHEMA_FINGERPRINT,
              receivedSchemaFingerprint: handshake.receivedSchemaFingerprint,
            },
            { status: 426 },
          );
        }
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const session = yield* serverAuth.authenticateWebSocketUpgrade(request, "rpc").pipe(
          Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
            failEnvironmentAuthInvalid(
              EnvironmentAuth.serverAuthCredentialReason(error),
              EnvironmentAuth.serverAuthDpopFailureReason(error),
            ),
          ),
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("internal_error", error),
          ),
        );
        // Desktop bootstrap sessions connect to their own backend, including same-machine WSL.
        if (session.subject === "desktop-bootstrap") {
          delete NodeHttpServerRequest.toIncomingMessage(request).headers[
            "sec-websocket-extensions"
          ];
        }
        const buildSelfUpdateRpcEffect = Effect.gen(function* () {
          const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
          yield* RpcServer.make(ServerSelfUpdateWsRpcGroup, WS_RPC_SERVER_OPTIONS).pipe(
            Effect.provideService(RpcServer.Protocol, withOutputWindow(protocol)),
            Effect.provide(
              Layer.merge(PolicyEngine.rpc.layer(session.scopes), rpcInstrumentationLayer),
            ),
            Effect.forkScoped,
          );
          return httpEffect;
        }).pipe(
          Effect.provide(
            Layer.effectContext(
              ServerSelfUpdateWsRpcGroup.toHandlers({
                [WS_METHODS.serverUpdateServer]: (input) => serverSelfUpdate.update(input),
                [WS_METHODS.serverUpdateServerWithProgress]: (input) =>
                  ServerSelfUpdate.updateProgressStream(serverSelfUpdate, input),
                [WS_METHODS.serverCommitDesktopUpdate]: (input) =>
                  serverSelfUpdate.commitDesktopUpdate(input.requestId),
              }),
            ).pipe(Layer.provideMerge(RpcSerialization.layerJson)),
          ),
        );
        const buildOrchestrationRpcEffect = Effect.gen(function* () {
          const reportProfiles = yield* serverBrowser.profileReporter;
          return yield* Effect.gen(function* () {
            const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
            yield* RpcServer.make(ServerWsRpcGroup, WS_RPC_SERVER_OPTIONS).pipe(
              Effect.provideService(RpcServer.Protocol, withOutputWindow(protocol)),
              Effect.provide(
                Layer.merge(PolicyEngine.rpc.layer(session.scopes), rpcInstrumentationLayer),
              ),
              Effect.forkScoped,
            );
            return httpEffect;
          }).pipe(
            Effect.provide(
              layerWsRpc(
                session,
                serverBrowser,
                reportProfiles,
                readSettingsClient(url.value),
              ).pipe(
                Layer.provideMerge(RpcSerialization.layerJson),
                // Handler-context reporters see only request defects, not server-wide defects.
                Layer.provide(DefectReporter.layer),
                Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
                (handlers) =>
                  Option.isSome(admission)
                    ? Layer.provide(
                        handlers,
                        Layer.succeed(PhysicalResourceAdmission, admission.value),
                      )
                    : handlers,
                Layer.provide(
                  Layer.mergeAll(
                    Layer.succeed(ResourceWriterLease.ResourceWriterLease, writerLeases),
                    Layer.succeed(DraftProposalStore.DraftProposalStore, draftProposals),
                    Layer.succeed(SpaceLayoutStore.SpaceLayoutStore, spaceLayout),
                    Layer.succeed(DeviceService.DeviceService, devices),
                  ),
                ),
                Layer.provide(Layer.succeed(NpmRelease.NpmRelease, npmRelease)),
                Layer.provide(Layer.succeed(ServerSelfUpdate.ServerSelfUpdate, serverSelfUpdate)),
                // Share server-lifetime PR caches so WS mutations invalidate every client's HTTP diffs.
                Layer.provide(Layer.succeed(PullRequestService.PullRequestService, pullRequests)),
                Layer.provide(
                  Layer.succeed(
                    PullRequestMutationCoordinator.PullRequestMutationCoordinator,
                    pullRequestCoordinator,
                  ),
                ),
                Layer.provide(Layer.succeed(IssueService.IssueService, issues)),
                Layer.provide(Layer.succeed(ThreadIssueService.ThreadIssueService, threadIssues)),
                Layer.provide(
                  Layer.succeed(IssueTrackerConnections.IssueTrackerConnections, issueTrackers),
                ),
                Layer.provide(OtlpEndpointCheck.layer),
                Layer.provide(Layer.succeed(PeerLinks.PeerLinks, peerLinks)),
                Layer.provide(Layer.succeed(PeerLinkRequests.PeerLinkRequests, peerLinkRequests)),
                Layer.provide(Layer.succeed(PeerThreadRelay.PeerThreadRelay, peerThreadRelay)),
                Layer.provide(
                  Layer.mergeAll(
                    Layer.succeed(PeerClientPairing.PeerClientPairing, peerClientPairing),
                    Layer.succeed(SshManagedPeer.SshManagedPeer, sshPeers),
                    Layer.succeed(ExecutionHostRegistry.ExecutionHostRegistry, executionHosts),
                    Layer.succeed(BotHostGrants.BotHostGrants, botHostGrants),
                  ),
                ),
                Layer.provide(
                  SourceControlDiscovery.layer.pipe(
                    Layer.provide(
                      SourceControlProviderRegistry.layer.pipe(
                        Layer.provideMerge(GitVcsDriver.layer),
                        Layer.provide(
                          VcsDriverRegistry.layer.pipe(Layer.provide(VcsProjectConfig.layer)),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          );
        });
        const rpcWebSocketHttpEffect =
          handshake.channel === "server-self-update"
            ? yield* buildSelfUpdateRpcEffect
            : yield* buildOrchestrationRpcEffect;
        const splitFrames = url.value.searchParams.has(SOCKET_FRAME_PARTS_QUERY_PARAM);
        const framedRpcWebSocketHttpEffect = rpcWebSocketHttpEffect.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            // The RPC server upgrades the request itself, so its socket is
            // wrapped through the request it reads.
            Object.create(request, {
              upgrade: {
                value: Effect.map(request.upgrade, (socket) =>
                  withSocketHeartbeat(splitFrames ? splitLargeSocketFrames(socket) : socket),
                ),
              },
            }),
          ),
        );
        return yield* Effect.acquireUseRelease(
          sessions.markConnected(session.sessionId),
          () =>
            Effect.raceFirst(
              framedRpcWebSocketHttpEffect,
              sessions.awaitInvalidation(session.sessionId, session.proofKeyThumbprint).pipe(
                Effect.as(HttpServerResponse.empty()),
                Effect.catchTags({
                  SessionCredentialVerificationError: (error) =>
                    failEnvironmentInternal("internal_error", error),
                }),
              ),
            ),
          () => sessions.markDisconnected(session.sessionId),
        );
      }).pipe(
        Effect.catchTags({
          EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
          EnvironmentInternalError: HttpServerRespondable.toResponse,
        }),
      ),
    );
  }),
).pipe(Layer.provide(NpmRelease.layer));
