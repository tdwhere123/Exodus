import type { BotSkillConfig, ManagedSkillPackage } from "@exodus/contracts/bot";
import type { ServerConfig } from "@exodus/contracts/host";
import type { DocumentExtensionState } from "@exodus/contracts/observation";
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
      botIds: input.skillGrants
        ?.filter((grant) => grant.enabled && grant.skillId === skill.skillId)
        .map((grant) => grant.botId),
    })),
    ...(input.servers ?? []).map((server) => ({
      kind: "mcp" as const,
      key: "mcp:" + server.serverId,
      title: server.name,
      connected: server.state === "available",
      server,
      capabilities: server.tools.map((name) => ({ kind: "tool" as const, name })),
    })),
    ...(bundled ?? []).map((app) => ({
      kind: "bundled" as const,
      key: "bundled:" + app.id,
      title: app.id,
      version: input.host!.environment.serverVersion,
      installed: true,
      app,
    })),
  ];
  return { entries, missing };
}
