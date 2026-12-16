import type { BotSkillConfig, ManagedSkillPackage } from "@exodus/contracts/bot";
import type { ServerConfig } from "@exodus/contracts/host";
import type { DocumentExtensionState } from "@exodus/contracts/observation";
import type { BotId } from "@exodus/contracts/protocol/identity";
import type { ExternalMcpServer } from "@exodus/contracts/protocol/mcp";

type Release = DocumentExtensionState["releases"][number];
export interface ExtensionDirectoryInput {
  readonly host: Pick<ServerConfig, "bundledApps" | "environment"> | undefined;
  readonly packages: readonly DocumentExtensionState[] | undefined;
  readonly skills: readonly ManagedSkillPackage[] | undefined;
  readonly skillGrants: readonly BotSkillConfig[] | undefined;
  readonly servers: readonly ExternalMcpServer[] | undefined;
}

function releaseDetails(state: DocumentExtensionState, release: Release) {
  const installed = state.installedDigest === release.digest;
  return {
    ...release,
    installed,
    permissions: [
      "selection",
      ...(release.preview ? ["manualInput"] : []),
      ...(release.summary ? ["observationSummary"] : []),
    ],
    capabilities: [
      "tool",
      ...(release.view ? ["view"] : []),
      ...(release.component ? ["richComponent"] : []),
      ...(release.navigation ? ["navigation"] : []),
      ...(release.summary ? ["automation"] : []),
    ],
    install:
      installed || release.withdrawn
        ? undefined
        : {
            action: "install" as const,
            id: state.id,
            expectedRevision: state.revision,
            digest: release.digest,
          },
  };
}

// Supply one environment's snapshots together. A missing read never means an empty registry.
// Retain each native record for details and mutation versions, without caching permissions.
export function extensionDirectory(input: ExtensionDirectoryInput) {
  const bundled = input.host?.bundledApps;
  const missing = (["bundled", "packages", "skills", "skillGrants", "servers"] as const).filter(
    (key) => (key === "bundled" ? bundled === undefined : input[key] === undefined),
  );
  const managed = new Set(input.skills?.map((skill) => skill.skillId));
  const skillGrants = input.skillGrants?.filter(
    (grant) => grant.enabled && managed.has(grant.skillId),
  );
  const entries = [
    ...(input.packages ?? []).map((state) => {
      const releases = state.releases.map((release) => releaseDetails(state, release));
      const installed = releases.find((release) => release.installed);
      return {
        kind: "package" as const,
        key: "package:" + state.id,
        title: installed?.title ?? releases[0]?.title ?? state.id,
        version: installed?.version ?? null,
        installed: state.installedDigest !== null,
        discoverable: releases.some((release) => !release.withdrawn),
        enabled: state.enabled,
        state,
        releases,
        actions:
          state.installedDigest === null ? [] : [state.enabled ? "disable" : "enable", "uninstall"],
      };
    }),
    ...(input.skills ?? []).map((skill) => ({
      kind: "skill" as const,
      key: "skill:" + skill.skillId,
      title: skill.name,
      version: skill.release,
      installed: true,
      enabled: skill.enabled,
      skill,
      capabilities: ["skill"] as const,
      botIds: skillGrants
        ?.filter((grant) => grant.skillId === skill.skillId)
        .map((grant) => grant.botId),
    })),
    ...(input.servers ?? []).map((server) => {
      const details = new Map(server.toolDetails?.map((detail) => [detail.name, detail]));
      return {
        kind: "mcp" as const,
        key: "mcp:" + server.serverId,
        title: server.name,
        version: server.version,
        connected: server.state === "available",
        server,
        capabilities: server.tools.map((name) => ({
          ...details.get(name),
          kind: "tool" as const,
          name,
        })),
      };
    }),
    ...(bundled ?? []).map((app) => ({
      kind: "bundled" as const,
      key: "bundled:" + app.id,
      title: app.id,
      version: input.host!.environment.serverVersion,
      installed: true,
      app,
    })),
  ];
  // Configuration survives disable/disconnect. Neither direction of this query is a
  // runtime permission check. Missing inputs remain visible alongside partial results.
  const grants = [
    ...(input.packages ?? []).flatMap((state) =>
      state.botIds.map((botId) => ({
        kind: "package" as const,
        key: "package:" + state.id,
        botId,
        revision: state.revision,
        digest: state.installedDigest,
      })),
    ),
    ...(skillGrants ?? []).map((grant) => ({
      kind: "skill" as const,
      key: "skill:" + grant.skillId,
      ...grant,
    })),
    ...(input.servers ?? []).flatMap((server) =>
      server.grants.map((grant) => ({
        kind: "mcp" as const,
        key: "mcp:" + server.serverId,
        version: server.version,
        ...grant,
      })),
    ),
  ];
  return {
    entries,
    missing,
    grantsForBot: (botId: BotId) => grants.filter((grant) => grant.botId === botId),
    grantsForExtension: (key: string) => grants.filter((grant) => grant.key === key),
  };
}
