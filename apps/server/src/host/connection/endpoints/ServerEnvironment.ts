import {
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_SCHEMA_FINGERPRINT,
  SERVER_SELF_UPDATE_CHANNEL_VERSION,
  type ExecutionEnvironmentDescriptor,
} from "@exodus/contracts/host";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@exodus/contracts/content";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import packageJson from "../../../../package.json" with { type: "json" };
import {
  ServerEnvironment,
  ServerEnvironmentIdPersistenceError,
  ServerEnvironmentIdentity,
  layerIdentity,
} from "../../../platform/identity/ServerEnvironmentTag.ts";
import { resolveServerInstallation } from "../../../platform/lifecycle/invocation.ts";
import * as RelayTransportPort from "../relay/RelayTransportPort.ts";
import { resolveServerSelfUpdateCapability } from "../update/selfUpdate.ts";
import { resolveServiceLauncherMode } from "../service/launcher/serviceLauncherClient.ts";
import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import { databaseMigrationHead } from "../../../platform/sqlite/databaseMigrationHead.ts";
import {
  getDefaultSqliteMigrator,
  SqliteMigrator,
} from "../../../platform/sqlite/SqliteMigrationSupport.ts";
import * as ProcessRunner from "../../../platform/process/processRunner.ts";
import { isSpeechPlatformSupported } from "../../../platform/lifecycle/speechPlatform.ts";
import { HostKeyPair } from "../../../platform/identity/HostKeyPair.ts";
import { resolveServerEnvironmentLabel } from "./ServerEnvironmentLabel.ts";
import { detectServerEnvironmentMachineKind } from "./ServerEnvironmentMachine.ts";

export {
  ServerEnvironment,
  ServerEnvironmentIdPersistenceError,
  ServerEnvironmentIdentity,
  layerIdentity,
};

function platformOs(platform: NodeJS.Platform): ExecutionEnvironmentDescriptor["platform"]["os"] {
  switch (platform) {
    case "darwin":
      return "darwin";
    case "linux":
      return "linux";
    case "win32":
      return "windows";
    default:
      return "unknown";
  }
}

function platformArch(
  architecture: NodeJS.Architecture,
): ExecutionEnvironmentDescriptor["platform"]["arch"] {
  switch (architecture) {
    case "arm64":
      return "arm64";
    case "x64":
      return "x64";
    default:
      return "other";
  }
}

/** @public */
export const make = Effect.gen(function* () {
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const identity = yield* ServerEnvironmentIdentity;
  const hostKeyPair = yield* Effect.serviceOption(HostKeyPair);
  const hostPublicIdentity = Option.isSome(hostKeyPair)
    ? yield* hostKeyPair.value.getPublicIdentity
    : null;
  const relayTransport = yield* Effect.serviceOption(RelayTransportPort.RelayTransportPort);
  const hostPlatform = yield* HostProcess.Platform;
  const hostArchitecture = yield* HostProcess.Architecture;
  const hostLibc = hostPlatform === "linux" ? yield* HostProcess.LinuxLibc : undefined;
  const environmentId = yield* identity.getEnvironmentId;
  const cwdBaseName = path.basename(serverConfig.cwd).trim();
  const label = yield* resolveServerEnvironmentLabel({ cwdBaseName });
  const machine = yield* detectServerEnvironmentMachineKind();
  const launcher = yield* resolveServiceLauncherMode();
  const serverSelfUpdate = resolveServerSelfUpdateCapability({
    desktopManaged: serverConfig.mode === "desktop",
    launcherManaged: launcher.managed,
  });
  const serverInstallation = serverSelfUpdate === null ? yield* resolveServerInstallation : null;
  // The desktop reports whether it can install updates; requests travel over its control fd.
  const desktopAppUpdate =
    serverSelfUpdate === "desktop-managed" &&
    serverConfig.desktopAppUpdate === true &&
    serverConfig.desktopTelemetryControlFd !== undefined;

  const migrator = (yield* SqliteMigrator) ?? getDefaultSqliteMigrator();
  const databaseMigration =
    migrator === undefined
      ? undefined
      : databaseMigrationHead(serverConfig.dbPath, migrator.buildMigrationHead);
  const descriptor: ExecutionEnvironmentDescriptor = {
    environmentId,
    label,
    platform: {
      os: platformOs(hostPlatform),
      arch: platformArch(hostArchitecture),
      ...(machine === null ? {} : { machine }),
    },
    serverVersion: packageJson.version,
    orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
    schemaFingerprint: ORCHESTRATION_SCHEMA_FINGERPRINT,
    ...(databaseMigration === undefined ? {} : { databaseMigration }),
    ...(hostPublicIdentity === null
      ? {}
      : {
          hostPublicKey: hostPublicIdentity.publicKey,
          hostKeyFingerprint: hostPublicIdentity.fingerprint,
        }),
    capabilities: {
      repositoryIdentity: true,
      connectionProbe: true,
      attachmentUploads: true,
      accessTokenRenewal: true,
      questionAttachments: true,
      fileAttachments: { maxUploadBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES },
      pullRequests: true,
      pullRequestChecks: true,
      issues: true,
      linkedThreadRefreshes: true,
      issueLinkedThreads: true,
      issueTrackerAccounts: true,
      sideChats: true,
      vcsBranchStatus: true,
      inlineMessageContext: true,
      requiredWorktreeBootstrap: true,
      threadSettlement: true,
      threadAutoSettlement: true,
      storageCleanup: true,
      storageCleanupRun: true,
      databaseStorage: true,
      otlpEndpointCheck: true,
      secretSourceCheck: true,
      projectWorktreeCleanup: true,
      settledWorktreeCleanup: true,
      worktreesDirectory: true,
      ...(hostPlatform === "darwin" ? { fastWorktreeCheckout: true } : {}),
      threadAutoSettlementScope: true,
      threadRestartContinuation: true,
      projectSettingsOverrides: true,
      projectProviderInstanceOverrides: true,
      threadSnooze: true,
      environmentThemes: true,
      providerWorkspaceSnapshotsOnDemand: true,
      modelCatalogRefresh: true,
      usagePriceOverrides: true,
      usageModelAliases: true,
      threadPinning: true,
      threadPinReorder: true,
      threadActiveReorder: true,
      threadAutoSettleOptOut: true,
      threadProjectFromScratch: true,
      threadTitleRegeneration: true,
      commandOutputStreaming: true,
      threadVisitedTracking: true,
      threadPullRequests: true,
      pullRequestStackActions: true,
      threadPullRequestLinking: true,
      serverResolvedCommandContext: true,
      threadStop: true,
      ...(hostPlatform === "win32" ? {} : { localServerStop: true }),
      previewTunnelSetting: true,
      environmentIcon: true,
      projectCloneTracking: true,
      projectOrganization: true,
      ignoredFileListing: true,
      ignoredFileSearch: true,
      freshContext: true,
      npmReleaseLookup: true,
      voiceTranscription: isSpeechPlatformSupported(hostPlatform, hostArchitecture, hostLibc),
      cloudVoiceTranscription: true,
      ...(serverSelfUpdate === null ? {} : { serverSelfUpdate }),
      ...(serverSelfUpdate !== null && (serverSelfUpdate !== "desktop-managed" || desktopAppUpdate)
        ? { serverSelfUpdateChannel: SERVER_SELF_UPDATE_CHANNEL_VERSION }
        : {}),
      ...(serverInstallation === null ? {} : { serverInstallation }),
      ...(serverSelfUpdate === "boot-service" || desktopAppUpdate
        ? { serverSelfUpdateProgress: true }
        : {}),
      ...(serverSelfUpdate === "boot-service" ? { serverUpdateStaging: true } : {}),
      ...(desktopAppUpdate ? { desktopAppUpdate: true, desktopAppChannelSwitch: true } : {}),
      serverBrowser: true,
      peerLinks: true,
      mcpModeLimitHeader: true,
      linkFence: true,
      linkThreadStream: true,
      linkClientPairing: true,
      linkPairingForLink: true,
      mcpApprovalCodes: true,
      peerLinkPairingCodes: true,
      mcpHostedApproval: true,
      shellThreadFamilies: true,
      shellOlderSettled: true,
    },
  };

  return ServerEnvironment.of({
    getEnvironmentId: Effect.succeed(environmentId),
    // Publishing opt-in and relay links change at runtime; read the capability per request.
    getDescriptor: Option.match(relayTransport, {
      onNone: () => Effect.succeed(false),
      onSome: (transport) => transport.isAgentActivityPublishingActive,
    }).pipe(
      Effect.map((agentActivityPublishing) => ({
        ...descriptor,
        capabilities: { ...descriptor.capabilities, agentActivityPublishing },
      })),
    ),
  });
});

export const layer = Layer.effect(ServerEnvironment, make).pipe(
  Layer.provideMerge(layerIdentity),
  Layer.provide(ProcessRunner.layer),
);
